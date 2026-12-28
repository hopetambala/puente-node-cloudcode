/**
 * Read-only answers about ONE partner organization, for the Puente Data
 * connector (Claude) and later the in-Manage assistant.
 *
 * Every answer is a count, a date, or the name of a form or community. None of
 * them carries a patient field, and none of them lets the caller choose a class,
 * a field or a filter: each function below decides exactly what it reads.
 *
 * Who may ask about which organization comes from `DataConnectorGrant` rows,
 * which only Puente staff can create. Membership of an organization does not
 * grant it, and neither does any field on the user's own profile.
 */

const GRANT_CLASS = 'DataConnectorGrant';
const LOG_CLASS = 'DataConnectorLog';

/** Classes that carry `surveyingOrganization` and mean something to a partner. */
const RECORD_CLASSES = [
  'SurveyData', 'FormResults', 'Vitals', 'EvaluationMedical',
  'HistoryEnvironmentalHealth', 'Assets',
];

const MAX_RANGE_DAYS = 731; // 24 months
const MAX_MONTHS = 24;
const MAX_GRANT_DAYS = 366;
const SMALL_CELL = 5;
const TOP_COMMUNITIES = 25;

const NOT_AVAILABLE = 'That organization is not available to you through the data connector.';

/** An error the caller caused, logged as `refused` rather than `error`. */
const refusal = (message) => {
  const error = new Error(message);
  error.refused = true;
  return error;
};

/** Runs `fn` over `items` one at a time. Parallel reads are how production fell over. */
const mapSeries = async (items, fn) => {
  const out = [];
  for (let i = 0; i < items.length; i += 1) {
    out.push(await fn(items[i], i)); // eslint-disable-line no-await-in-loop
  }
  return out;
};

const unique = (values) => values.filter((v, i) => v && values.indexOf(v) === i);

/** The strings an organization's records may carry: its name, code and aliases. */
const aliasSet = (org) => unique([
  org.get('name'), org.get('shortCode'), ...(org.get('aliases') || []),
]);

const toIso = (value) => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object' && value.iso) return value.iso;
  if (typeof value === 'string') return new Date(value).toISOString();
  return null;
};

const parseDate = (value, name) => {
  if (value === undefined || value === null || value === '') return null;
  const raw = typeof value === 'object' && value.iso ? value.iso : value;
  const date = new Date(raw);
  if (typeof raw !== 'string' || Number.isNaN(date.getTime())) {
    throw refusal(`${name} is not a date. Use the form 2026-01-31.`);
  }
  return date;
};

/**
 * `{ from, to }` from request params. With neither, the range is all time. With
 * only `from`, it runs to now. A range may not exceed 24 months.
 */
const parseRange = (params) => {
  const from = parseDate(params.from, 'from');
  let to = parseDate(params.to, 'to');
  if (!from && !to) return { from: null, to: null };
  if (from && !to) to = new Date();
  if (from && to < from) throw refusal('from must be before to.');
  if (from && (to - from) / 86400000 > MAX_RANGE_DAYS) {
    throw refusal('A range can cover at most 24 months.');
  }
  return { from, to };
};

/** A `match` clause on the alias set and, when given, the sync-time range. */
const matchFor = (strings, range) => {
  const match = { surveyingOrganization: { $in: strings } };
  if (range && (range.from || range.to)) {
    match.createdAt = {};
    if (range.from) match.createdAt.$gte = range.from.toISOString();
    if (range.to) match.createdAt.$lte = range.to.toISOString();
  }
  return match;
};

const aggregate = (className, pipeline) => new Parse.Query(className)
  .aggregate(pipeline, { useMasterKey: true });

const countIn = async (className, strings, range) => {
  const query = new Parse.Query(className);
  query.containedIn('surveyingOrganization', strings);
  if (range && range.from) query.greaterThanOrEqualTo('createdAt', range.from);
  if (range && range.to) query.lessThanOrEqualTo('createdAt', range.to);
  return query.count({ useMasterKey: true });
};

/** Small counts are shown as "<5" so a cell cannot single out a person. */
const suppress = (n) => (n < SMALL_CELL ? `<${SMALL_CELL}` : n);

/** Common answer fields, so every number states its basis and scope. */
const envelope = (org, strings, range) => ({
  organization: org.get('name'),
  shortCode: org.get('shortCode'),
  matchedOn: strings,
  basis: 'synced',
  timezone: 'UTC',
  from: range && range.from ? range.from.toISOString() : null,
  to: range && range.to ? range.to.toISOString() : null,
  asOf: new Date().toISOString(),
  warnings: [],
});

/**
 * The access check every read function runs first.
 *
 * An unknown organization and one the caller has no grant for give the same
 * answer, so the connector cannot be used to discover which organizations exist.
 */
const authorize = async (request, shortCode) => {
  const { user } = request;
  if (!user) throw refusal('Sign in to Puente Manage to use the data connector.');
  if (user.get('deactivated') === true) throw refusal('This account is deactivated.');

  const code = typeof shortCode === 'string' ? shortCode.trim() : '';
  if (!code) throw refusal(NOT_AVAILABLE);

  const grant = await new Parse.Query(GRANT_CLASS)
    .equalTo('user', user)
    .equalTo('shortCode', code)
    .doesNotExist('revokedAt')
    .greaterThan('expiresAt', new Date())
    .first({ useMasterKey: true });
  if (!grant) throw refusal(NOT_AVAILABLE);

  const org = await new Parse.Query('Organization')
    .equalTo('shortCode', code)
    .first({ useMasterKey: true });
  if (!org) throw refusal(NOT_AVAILABLE);

  return { org, strings: aliasSet(org) };
};

const activeGrantsFor = (user) => new Parse.Query(GRANT_CLASS)
  .equalTo('user', user)
  .doesNotExist('revokedAt')
  .greaterThan('expiresAt', new Date())
  .limit(500)
  .find({ useMasterKey: true });

const myOrganizations = async (request) => {
  if (!request.user) throw refusal('Sign in to Puente Manage to use the data connector.');
  if (request.user.get('deactivated') === true) throw refusal('This account is deactivated.');
  const grants = await activeGrantsFor(request.user);
  const codes = unique(grants.map((g) => g.get('shortCode')));
  const orgs = codes.length ? await new Parse.Query('Organization')
    .containedIn('shortCode', codes)
    .limit(codes.length)
    .find({ useMasterKey: true }) : [];
  const organizations = orgs.map((org) => {
    const grant = grants.find((g) => g.get('shortCode') === org.get('shortCode'));
    return {
      name: org.get('name'),
      shortCode: org.get('shortCode'),
      active: org.get('active') !== false,
      accessExpiresAt: toIso(grant.get('expiresAt')),
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return { organizations };
};

const organizationProfile = async (request) => {
  const { org, strings } = await authorize(request, request.params.shortCode);
  const answer = envelope(org, strings, null);

  const users = () => new Parse.Query(Parse.User).containedIn('organization', strings);
  const [total, deactivated] = await mapSeries([
    () => users().count({ useMasterKey: true }),
    () => users().equalTo('deactivated', true).count({ useMasterKey: true }),
  ], (fn) => fn().catch(() => null));

  // Admins come from the organization's admin ROLE, which only the server can
  // grant, not from the role string on a profile.
  let admins = [];
  try {
    const role = await new Parse.Query(Parse.Role)
      .equalTo('name', `org_${org.get('shortCode')}_admin`)
      .first({ useMasterKey: true });
    if (role) {
      const people = await role.getUsers().query()
        .select('firstname', 'lastname')
        .limit(50)
        .find({ useMasterKey: true });
      admins = people
        .map((p) => [p.get('firstname'), p.get('lastname')].filter(Boolean).join(' ').trim())
        .filter(Boolean)
        .sort();
    }
  } catch (error) {
    admins = null;
    answer.warnings.push('Could not read the administrator list.');
  }

  return {
    ...answer,
    name: org.get('name'),
    aliases: (org.get('aliases') || []).filter(Boolean),
    active: org.get('active') !== false,
    plan: org.get('plan') || null,
    createdAt: toIso(org.createdAt),
    members: {
      total,
      administrators: admins ? admins.length : null,
      deactivated,
      note: 'Members are accounts whose profile organization is one of matchedOn.',
    },
    admins,
  };
};

const recordCounts = async (request) => {
  const { org, strings } = await authorize(request, request.params.shortCode);
  const range = parseRange(request.params);
  const answer = envelope(org, strings, range);
  const counts = {};
  await mapSeries(RECORD_CLASSES, async (className) => {
    try {
      counts[className] = await countIn(className, strings, range);
    } catch (error) {
      // null, never 0: a failed count and an empty one must not look alike.
      counts[className] = null;
      answer.warnings.push(`Could not count ${className}.`);
    }
  });
  return { ...answer, counts };
};

/** The last `n` calendar months in UTC, oldest first, as YYYY-MM. */
const lastMonths = (n, now = new Date()) => {
  const months = [];
  for (let i = n - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    months.push(d.toISOString().slice(0, 7));
  }
  return months;
};

const activityByMonth = async (request) => {
  const { org, strings } = await authorize(request, request.params.shortCode);
  const n = request.params.months === undefined ? 12 : Number(request.params.months);
  if (!Number.isInteger(n) || n < 1 || n > MAX_MONTHS) {
    throw refusal(`months must be a whole number from 1 to ${MAX_MONTHS}.`);
  }
  const months = lastMonths(n);
  const range = { from: new Date(`${months[0]}-01T00:00:00.000Z`), to: null };
  const answer = envelope(org, strings, range);

  const byMonth = {};
  months.forEach((m) => { byMonth[m] = {}; });
  const lastSyncedAt = {};

  await mapSeries(RECORD_CLASSES, async (className) => {
    try {
      const groups = await aggregate(className, [
        { match: matchFor(strings, range) },
        {
          group: {
            objectId: { $dateToString: { format: '%Y-%m', date: '$createdAt' } },
            count: { $sum: 1 },
            last: { $max: '$createdAt' },
          },
        },
      ]);
      months.forEach((m) => { byMonth[m][className] = 0; });
      let last = null;
      groups.forEach((g) => {
        if (byMonth[g.objectId]) byMonth[g.objectId][className] = g.count;
        const at = toIso(g.last);
        if (at && (!last || at > last)) last = at;
      });
      if (!last) {
        // Nothing in the window: the last sync, if any, is older.
        const latest = await new Parse.Query(className)
          .containedIn('surveyingOrganization', strings)
          .descending('createdAt')
          .select('createdAt')
          .first({ useMasterKey: true });
        last = latest ? toIso(latest.createdAt) : null;
      }
      lastSyncedAt[className] = last;
    } catch (error) {
      months.forEach((m) => { byMonth[m][className] = null; });
      lastSyncedAt[className] = null;
      answer.warnings.push(`Could not read ${className} activity.`);
    }
  });

  return {
    ...answer,
    months: months.map((month) => ({ month, counts: byMonth[month] })),
    lastSyncedAt,
  };
};

const formsInUse = async (request) => {
  const { org, strings } = await authorize(request, request.params.shortCode);
  const range = parseRange(request.params);
  const answer = envelope(org, strings, range);

  const specs = await new Parse.Query('FormSpecificationsV2')
    .containedIn('organizations', strings)
    .select('name', 'active', 'typeOfForm')
    .limit(500)
    .find({ useMasterKey: true });

  const groups = await aggregate('FormResults', [
    { match: matchFor(strings, range) },
    {
      group: {
        objectId: '$formSpecificationsId',
        count: { $sum: 1 },
        last: { $max: '$createdAt' },
      },
    },
  ]);

  // Results can come from forms not assigned to this organization (shared
  // forms). Name them too, without listing anything else about them.
  const knownIds = specs.map((s) => s.id);
  const otherIds = groups.map((g) => g.objectId).filter((id) => id && knownIds.indexOf(id) < 0);
  const others = otherIds.length ? await new Parse.Query('FormSpecificationsV2')
    .containedIn('objectId', otherIds)
    .select('name', 'active', 'typeOfForm')
    .limit(otherIds.length)
    .find({ useMasterKey: true }) : [];

  const describe = (spec, assigned) => {
    const g = groups.find((x) => x.objectId === spec.id);
    return {
      formId: spec.id,
      name: spec.get('name') || '(unnamed form)',
      type: spec.get('typeOfForm') || null,
      active: String(spec.get('active')) !== 'false',
      assignedToOrganization: assigned,
      results: g ? g.count : 0,
      lastResultAt: g ? toIso(g.last) : null,
    };
  };

  const forms = specs.map((s) => describe(s, true))
    .concat(others.map((s) => describe(s, false)))
    .sort((a, b) => b.results - a.results || a.name.localeCompare(b.name));
  const unknown = groups.filter((g) => !g.objectId
    || (knownIds.indexOf(g.objectId) < 0 && !others.find((o) => o.id === g.objectId)));
  return {
    ...answer,
    forms,
    resultsWithUnknownForm: unknown.reduce((sum, g) => sum + g.count, 0),
  };
};

const communities = async (request) => {
  const { org, strings } = await authorize(request, request.params.shortCode);
  const range = parseRange(request.params);
  const answer = envelope(org, strings, range);

  const groups = await aggregate('SurveyData', [
    { match: matchFor(strings, range) },
    { group: { objectId: '$communityname', count: { $sum: 1 } } },
  ]);
  const sorted = groups
    .map((g) => ({ community: g.objectId || '(blank)', count: g.count }))
    .sort((a, b) => b.count - a.count || a.community.localeCompare(b.community));

  return {
    ...answer,
    totalPeople: sorted.reduce((sum, g) => sum + g.count, 0),
    spellings: sorted.length,
    communities: sorted.slice(0, TOP_COMMUNITIES)
      .map((g) => ({ community: g.community, people: suppress(g.count) })),
    note: 'Community names are listed exactly as stored. Different spellings of one place are not merged.',
  };
};

const surveyorActivity = async (request) => {
  const { org, strings } = await authorize(request, request.params.shortCode);
  const range = parseRange(request.params);
  const answer = envelope(org, strings, range);

  const totals = {};
  let unattributed = 0;
  await mapSeries(RECORD_CLASSES, async (className) => {
    try {
      const groups = await aggregate(className, [
        { match: matchFor(strings, range) },
        { group: { objectId: '$surveyingUser', count: { $sum: 1 } } },
      ]);
      groups.forEach((g) => {
        const name = typeof g.objectId === 'string' ? g.objectId.trim() : '';
        if (!name) {
          unattributed += g.count;
        } else {
          totals[name] = (totals[name] || 0) + g.count;
        }
      });
    } catch (error) {
      answer.warnings.push(`Could not read ${className} accounts.`);
    }
  });

  // Counts only: the names in surveyingUser are people, and v1 does not share them.
  const perAccount = Object.keys(totals)
    .map((name) => totals[name])
    .sort((a, b) => b - a)
    .map((records, i) => ({ account: `Account ${i + 1}`, records: suppress(records) }));

  return {
    ...answer,
    accounts: perAccount.length,
    perAccount,
    unattributedRecords: unattributed,
    note: 'surveyingUser is the account that synced a record, which may not be the person who collected it.',
  };
};

/* ---------- Grants (Puente staff only) ---------- */

const mayGrant = async (request, roles) => request.master || roles.isStaff(request.user);

const findUser = async (ref) => {
  const value = typeof ref === 'string' ? ref.trim() : '';
  if (!value) throw refusal('user is required: an objectId, email or username.');
  const byId = new Parse.Query(Parse.User).equalTo('objectId', value);
  const byEmail = new Parse.Query(Parse.User).equalTo('email', value);
  const byUsername = new Parse.Query(Parse.User).equalTo('username', value);
  const matches = await Parse.Query.or(byId, byEmail, byUsername)
    .limit(2)
    .find({ useMasterKey: true });
  if (matches.length === 0) throw refusal(`No user matches "${value}".`);
  if (matches.length > 1) throw refusal(`More than one user matches "${value}". Use the objectId.`);
  return matches[0];
};

const describeGrant = (grant) => ({
  grantId: grant.id,
  userId: grant.get('user') ? grant.get('user').id : null,
  username: (grant.get('user') && grant.get('user').get && grant.get('user').get('username'))
    || null,
  shortCode: grant.get('shortCode'),
  expiresAt: toIso(grant.get('expiresAt')),
  revokedAt: toIso(grant.get('revokedAt')),
  grantedBy: grant.get('grantedBy') || null,
  note: grant.get('note') || null,
});

const grantAccess = async (request, roles) => {
  if (!await mayGrant(request, roles)) {
    throw refusal('grantDataConnectorAccess requires the puente_staff role or the master key.');
  }
  const { shortCode, note } = request.params;
  if (!request.params.expiresAt) throw refusal('expiresAt is required.');
  const expiresAt = parseDate(request.params.expiresAt, 'expiresAt');
  const now = Date.now();
  if (expiresAt.getTime() <= now) throw refusal('expiresAt must be in the future.');
  if ((expiresAt.getTime() - now) / 86400000 > MAX_GRANT_DAYS) {
    throw refusal('expiresAt can be at most a year away.');
  }

  const org = await new Parse.Query('Organization')
    .equalTo('shortCode', typeof shortCode === 'string' ? shortCode.trim() : '')
    .first({ useMasterKey: true });
  if (!org) throw refusal(`There is no organization with shortCode "${shortCode}".`);
  const user = await findUser(request.params.user);

  const existing = await new Parse.Query(GRANT_CLASS)
    .equalTo('user', user)
    .equalTo('shortCode', org.get('shortCode'))
    .doesNotExist('revokedAt')
    .first({ useMasterKey: true });
  const grant = existing || new Parse.Object(GRANT_CLASS);
  grant.set('user', user);
  grant.set('organization', org);
  grant.set('shortCode', org.get('shortCode'));
  grant.set('expiresAt', expiresAt);
  grant.set('grantedBy', request.user ? request.user.id : 'master-key');
  if (note !== undefined) grant.set('note', String(note).slice(0, 500));
  await grant.save(null, { useMasterKey: true });
  return describeGrant(grant);
};

const revokeAccess = async (request, roles) => {
  if (!await mayGrant(request, roles)) {
    throw refusal('revokeDataConnectorAccess requires the puente_staff role or the master key.');
  }
  const query = new Parse.Query(GRANT_CLASS).doesNotExist('revokedAt');
  if (request.params.grantId) {
    query.equalTo('objectId', String(request.params.grantId));
  } else {
    query.equalTo('user', await findUser(request.params.user));
    if (request.params.shortCode) query.equalTo('shortCode', String(request.params.shortCode).trim());
  }
  const grants = await query.limit(500).find({ useMasterKey: true });
  await mapSeries(grants, (grant) => {
    grant.set('revokedAt', new Date());
    grant.set('revokedBy', request.user ? request.user.id : 'master-key');
    return grant.save(null, { useMasterKey: true });
  });
  return { revoked: grants.length };
};

const listGrants = async (request, roles) => {
  if (!await mayGrant(request, roles)) {
    throw refusal('listDataConnectorGrants requires the puente_staff role or the master key.');
  }
  const query = new Parse.Query(GRANT_CLASS).include('user').descending('createdAt').limit(1000);
  if (request.params.user) query.equalTo('user', await findUser(request.params.user));
  if (request.params.shortCode) query.equalTo('shortCode', String(request.params.shortCode).trim());
  if (!request.params.includeRevoked) query.doesNotExist('revokedAt');
  const grants = await query.find({ useMasterKey: true });
  return grants.map(describeGrant);
};

/* ---------- Storage rules and the audit log ---------- */

/** Rows of these classes are written by the server and read by nobody else. */
const lockRow = (object) => {
  const acl = new Parse.ACL();
  acl.setPublicReadAccess(false);
  acl.setPublicWriteAccess(false);
  object.setACL(acl);
};

const LOGGED_PARAMS = ['shortCode', 'from', 'to', 'months'];

const audit = async (name, request, status, startedAt) => {
  try {
    const params = {};
    LOGGED_PARAMS.forEach((key) => {
      if (request.params && request.params[key] !== undefined) {
        params[key] = String(typeof request.params[key] === 'object' && request.params[key].iso
          ? request.params[key].iso : request.params[key]).slice(0, 64);
      }
    });
    const row = new Parse.Object(LOG_CLASS);
    row.set('function', name);
    row.set('userId', request.user ? request.user.id : null);
    row.set('shortCode', params.shortCode || null);
    row.set('params', params);
    row.set('status', status);
    row.set('durationMs', Date.now() - startedAt);
    await row.save(null, { useMasterKey: true });
  } catch (error) {
    // The answer must not fail because the log could not be written.
  }
};

module.exports = {
  GRANT_CLASS,
  LOG_CLASS,
  RECORD_CLASSES,
  aliasSet,
  parseRange,
  lastMonths,
  suppress,
  lockRow,
  audit,
  authorize,
  reads: {
    connectorMyOrganizations: myOrganizations,
    connectorOrganizationProfile: organizationProfile,
    connectorRecordCounts: recordCounts,
    connectorActivityByMonth: activityByMonth,
    connectorFormsInUse: formsInUse,
    connectorCommunities: communities,
    connectorSurveyorActivity: surveyorActivity,
  },
  grants: {
    grantDataConnectorAccess: grantAccess,
    revokeDataConnectorAccess: revokeAccess,
    listDataConnectorGrants: listGrants,
  },
};
