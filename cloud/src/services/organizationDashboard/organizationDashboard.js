/**
 * The numbers behind Puente Manage's dashboard, for the signed-in member's own
 * organization.
 *
 * The browser cannot aggregate, so the page used to fire eight reads at once
 * and still saw only SurveyData: a partner syncing vitals every day was told
 * its last sync was months ago. Here each class is scanned once, one class at a
 * time, and only counts, dates, form names and community names go back.
 *
 * The caller never names an organization. It comes from their own account.
 */

const organizationService = require('../organization/organization');
const { RECORD_CLASSES, aliasSet } = require('../dataConnector/dataConnector');

const DAY_MS = 24 * 3600 * 1000;
const MONTHS = 12;
const TOP_COMMUNITIES = 8;
const MAX_REPEATED_IDS = 500;

// The Dominican Republic keeps UTC-4 all year. Manage's date filters use the
// same offset, so a month here is the month a coordinator means.
const DR_OFFSET = '-04:00';
const DR_OFFSET_MS = 4 * 3600 * 1000;

const toIso = (value) => {
  if (!value) return null;
  return new Date(value.iso || value).toISOString();
};

const aggregate = (className, pipeline) => new Parse.Query(className)
  .aggregate(pipeline, { useMasterKey: true });

/** Whose records the caller may see: their own organization, under all its names. */
const scopeFor = async (request) => {
  const { user } = request;
  if (!user) throw new Error('Sign in to see your organization.');
  if (user.get('deactivated') === true) throw new Error('This account is deactivated.');

  const name = user.get('organization');
  if (typeof name !== 'string' || !name.trim()) {
    throw new Error('This account has no organization.');
  }

  let resolved = null;
  try {
    resolved = organizationService.resolve({ name }, await organizationService.findAll());
  } catch (error) {
    // Two organizations claim this name. Guessing would show one the other's
    // numbers, so read only the exact string, as Manage does.
  }
  if (!resolved || resolved.status !== 'resolved') return { name, strings: [name] };
  return {
    name: resolved.organization.get('name'),
    strings: aliasSet(resolved.organization),
  };
};

/** The last twelve months in Dominican Republic time, oldest first, as YYYY-MM. */
const lastMonths = (now) => {
  const local = new Date(now.getTime() - DR_OFFSET_MS);
  return Array.from({ length: MONTHS }, (unused, i) => new Date(Date.UTC(
    local.getUTCFullYear(), local.getUTCMonth() - (MONTHS - 1 - i), 1,
  )).toISOString().slice(0, 7));
};

// Parse Server 4 turns a Date inside $group into an empty object, so sync times
// are compared as ISO text, which sorts the same way.
const SYNCED_AT = { $dateToString: { format: '%Y-%m-%dT%H:%M:%S', date: '$createdAt' } };
const isoSeconds = (ms) => new Date(ms).toISOString().slice(0, 19);

const tally = (now) => {
  const last30 = isoSeconds(now.getTime() - 30 * DAY_MS);
  const previous30 = isoSeconds(now.getTime() - 60 * DAY_MS);
  return {
    count: { $sum: 1 },
    last: { $max: '$createdAt' },
    last30: { $sum: { $cond: [{ $gte: [SYNCED_AT, last30] }, 1, 0] } },
    previous30: {
      $sum: {
        $cond: [
          { $and: [{ $gte: [SYNCED_AT, previous30] }, { $lt: [SYNCED_AT, last30] }] }, 1, 0,
        ],
      },
    },
  };
};

const MONTH = { $dateToString: { format: '%Y-%m', date: '$createdAt', timezone: DR_OFFSET } };

/** Adds grouped rows up into one record type's (or form's) figures. */
const summarize = (rows) => {
  const sum = (key) => rows.reduce((total, row) => total + (row[key] || 0), 0);
  const last = rows.map((row) => toIso(row.last)).filter(Boolean).sort().pop();
  return {
    total: sum('count'),
    last30Days: sum('last30'),
    previous30Days: sum('previous30'),
    lastSyncedAt: last || null,
  };
};

const byName = (a, b) => a.name.localeCompare(b.name);

const describeForms = async (rows) => {
  const byForm = new Map();
  rows.forEach((row) => {
    const formId = row.objectId && row.objectId.form;
    if (!formId) return;
    byForm.set(formId, (byForm.get(formId) || []).concat(row));
  });
  if (!byForm.size) return [];

  // By id, not by organization: results can come from a form shared by another.
  const specs = await new Parse.Query('FormSpecificationsV2')
    .containedIn('objectId', [...byForm.keys()])
    .select('name')
    .limit(byForm.size)
    .find({ useMasterKey: true });
  const names = new Map(specs.map((spec) => [spec.id, spec.get('name')]));

  return [...byForm.entries()]
    .map(([formId, formRows]) => ({
      formId, name: names.get(formId) || '', ...summarize(formRows),
    }))
    .sort((a, b) => b.last30Days - a.last30Days
      || (b.lastSyncedAt || '').localeCompare(a.lastSyncedAt || '')
      || byName(a, b));
};

const foldCommunity = (value) => (
  organizationService.normalizeOrganizationName(value) || ''
).replace(/\s+/g, ' ');

/**
 * People per community, with the spellings of one place merged. Only case,
 * accents and spaces are folded: a real misspelling stays its own row, because
 * deciding that two names are one place is a person's call.
 */
const mergeCommunities = (rows) => {
  const places = new Map();
  let noCommunity = 0;
  rows.forEach((row) => {
    const key = foldCommunity(row.objectId);
    if (!key) {
      noCommunity += row.count;
      return;
    }
    const place = places.get(key) || { people: 0, spellings: 0, most: 0 };
    place.people += row.count;
    place.spellings += 1;
    if (row.count > place.most) {
      place.most = row.count;
      place.name = row.objectId.trim();
    }
    places.set(key, place);
  });
  const top = [...places.values()]
    .sort((a, b) => b.people - a.people || byName(a, b))
    .slice(0, TOP_COMMUNITIES)
    .map(({ name, people, spellings }) => ({ name, people, spellings }));
  return { noCommunity, communities: { total: places.size, top } };
};

/**
 * Groups of records with the same full name and date of birth. Same household
 * on the same day is not used: that is what registering a family looks like.
 */
const repeatedPeople = (strings) => aggregate('SurveyData', [
  {
    match: {
      surveyingOrganization: { $in: strings },
      fname: { $nin: ['', null] },
      lname: { $nin: ['', null] },
      dob: { $nin: ['', null] },
    },
  },
  {
    group: {
      objectId: { fname: { $toLower: '$fname' }, lname: { $toLower: '$lname' }, dob: '$dob' },
      count: { $sum: 1 },
      ids: { $push: '$_id' },
    },
  },
  { match: { count: { $gt: 1 } } },
]);

const dashboard = async (request) => {
  const { name, strings } = await scopeFor(request);
  const now = new Date();
  const warnings = [];
  const match = { surveyingOrganization: { $in: strings } };

  // null, never 0, when a read fails: "could not count" and "none" are
  // different answers, and the page words them differently.
  const attempt = async (what, read) => {
    try {
      return await read();
    } catch (error) {
      warnings.push(`Could not read ${what}.`);
      return null;
    }
  };

  const months = lastMonths(now).map((month) => ({ month, counts: {} }));
  const types = {};
  const fixes = {};
  let formRows = null;

  // One class at a time, to keep the load on the database low.
  for (let i = 0; i < RECORD_CLASSES.length; i += 1) {
    const className = RECORD_CLASSES[i];
    const group = { objectId: { month: MONTH }, ...tally(now) };
    if (className === 'FormResults') group.objectId.form = '$formSpecificationsId';
    if (className === 'SurveyData') {
      // The phone's household link arrived but was never matched to a
      // household. $type keeps this the same test as Manage's own filter.
      group.unresolvedParent = {
        $sum: {
          $cond: [{
            $and: [
              { $ne: [{ $type: '$householdObjectIdOffline' }, 'missing'] },
              { $eq: [{ $type: '$householdId' }, 'missing'] },
            ],
          }, 1, 0],
        },
      };
    }

    // eslint-disable-next-line no-await-in-loop
    const rows = await attempt(className, () => aggregate(className, [{ match }, { group }]));
    types[className] = rows && summarize(rows);
    months.forEach(({ month, counts }) => {
      counts[className] = rows && rows // eslint-disable-line no-param-reassign
        .filter((row) => row.objectId.month === month)
        .reduce((total, row) => total + row.count, 0);
    });
    if (className === 'FormResults') formRows = rows;
    if (className === 'SurveyData') {
      fixes.unresolvedParent = rows
        && rows.reduce((total, row) => total + row.unresolvedParent, 0);
    }
  }

  const forms = formRows && await attempt('forms', () => describeForms(formRows));

  const places = await attempt('communities', async () => mergeCommunities(
    await aggregate('SurveyData', [
      { match }, { group: { objectId: '$communityname', count: { $sum: 1 } } },
    ]),
  ));
  fixes.noCommunity = places && places.noCommunity;

  const repeated = await attempt('repeated people', () => repeatedPeople(strings));
  fixes.registeredTwice = repeated && repeated.reduce((total, row) => total + row.count, 0);

  return {
    organization: name,
    asOf: now.toISOString(),
    types,
    months,
    forms,
    communities: places && places.communities,
    fixes,
    warnings,
  };
};

/** The records behind `fixes.registeredTwice`, so Manage can list them. */
const repeatedPeopleIds = async (request) => {
  const { strings } = await scopeFor(request);
  const ids = [].concat(...(await repeatedPeople(strings)).map((row) => row.ids));
  return { ids: ids.slice(0, MAX_REPEATED_IDS), truncated: ids.length > MAX_REPEATED_IDS };
};

module.exports = { dashboard, repeatedPeopleIds };
