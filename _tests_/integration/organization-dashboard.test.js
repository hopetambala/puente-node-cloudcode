const { Parse } = require('parse/node');
require('../run-cloud');

// What Manage's dashboard shows: one signed-in member, one organization, every
// record type. The screen it replaces read SurveyData alone, so a partner that
// syncs vitals every day was told its last sync was months ago.

const run = (name, sessionToken) => Parse.Cloud.run(name, {}, sessionToken ? { sessionToken } : {});
const runMaster = (name, params) => Parse.Cloud.run(name, params, { useMasterKey: true });

const makeUser = async (username, organization) => {
  const user = new Parse.User();
  user.set({
    username, password: 'pw', email: `${username}@example.org`, organization,
  });
  await user.signUp(null, { useMasterKey: true });
  const session = await Parse.User.logIn(username, 'pw');
  const token = session.getSessionToken();
  await Parse.User.logOut();
  return token;
};

const save = (className, fields) => {
  const row = new Parse.Object(className);
  row.set(fields);
  return row.save(null, { useMasterKey: true });
};

const person = (fields) => save('SurveyData', { surveyingOrganization: 'ODASH', ...fields });

let member;
let empty;
let unlisted;
let intake;
let sharedForm;
let twins;

beforeAll(async () => {
  await runMaster('createOrganization', {
    name: 'Dash Clinic', shortCode: 'od-dash', aliases: ['ODASH'], active: true,
  });
  await runMaster('createOrganization', {
    name: 'Dash Empty', shortCode: 'od-empty', aliases: [], active: true,
  });
  member = await makeUser('od-member', 'dash clinic');
  empty = await makeUser('od-empty', 'Dash Empty');
  unlisted = await makeUser('od-unlisted', 'Od Never Registered');

  twins = await Promise.all([
    person({
      fname: 'Rosa', lname: 'Diaz', dob: '01/02/1980', communityname: 'El Cercado',
    }),
    person({
      fname: 'rosa', lname: 'DIAZ', dob: '01/02/1980', communityname: 'El Cercado',
    }),
  ]);
  await person({
    fname: 'Luz', lname: 'Mora', dob: '05/05/1999', communityname: 'el cercado ',
  });
  await person({
    fname: 'Ana', lname: 'Mora', dob: '05/05/1970', communityname: 'Las Flores', householdObjectIdOffline: 'Household-1',
  });
  // Same name, no date of birth: not enough to call one person.
  await person({
    fname: 'Ana', lname: 'Sosa', communityname: '  ', householdObjectIdOffline: 'Household-2', householdId: 'h2',
  });
  await person({ fname: 'Ana', lname: 'Sosa' });

  await save('Vitals', { surveyingOrganization: 'Dash Clinic', bloodPressure: '120/80' });
  await save('Vitals', { surveyingOrganization: 'ODASH', bloodPressure: '110/70' });

  intake = await save('FormSpecificationsV2', {
    name: 'Intake', organizations: ['Dash Clinic'], active: 'true',
  });
  sharedForm = await save('FormSpecificationsV2', {
    name: 'Shared', organizations: ['Someone Else'], active: 'true',
  });
  await save('FormSpecificationsV2', {
    name: 'Never used', organizations: ['Dash Clinic'], active: 'true',
  });
  await save('FormResults', { surveyingOrganization: 'ODASH', formSpecificationsId: intake.id });
  await save('FormResults', { surveyingOrganization: 'ODASH', formSpecificationsId: intake.id });
  await save('FormResults', { surveyingOrganization: 'ODASH', formSpecificationsId: sharedForm.id });

  // Another organization's rows, never counted here.
  await save('SurveyData', { surveyingOrganization: 'Dash Other', communityname: 'El Cercado' });
  await save('Vitals', { surveyingOrganization: 'Dash Other', bloodPressure: '1/1' });
  await save('SurveyData', { surveyingOrganization: 'Od Never Registered', communityname: 'X' });
});

describe('organizationDashboard', () => {
  it('needs a signed-in, active account', async () => {
    await expect(run('organizationDashboard')).rejects.toThrow(/sign in/i);
    // Deactivated mid-session: signing in is refused elsewhere, a live session is not.
    const gone = await makeUser('od-gone', 'Dash Clinic');
    const account = await new Parse.Query(Parse.User).equalTo('username', 'od-gone')
      .first({ useMasterKey: true });
    await account.save({ deactivated: true }, { useMasterKey: true });
    await expect(run('organizationDashboard', gone)).rejects.toThrow(/deactivated/i);
  });

  it('counts every record type under every name the organization uses', async () => {
    const d = await run('organizationDashboard', member);
    expect(d.organization).toBe('Dash Clinic');
    expect(d.types.SurveyData).toMatchObject({ total: 6, last30Days: 6, previous30Days: 0 });
    expect(d.types.Vitals).toMatchObject({ total: 2, last30Days: 2, previous30Days: 0 });
    expect(d.types.FormResults.total).toBe(3);
    expect(d.types.EvaluationMedical).toEqual({
      total: 0, last30Days: 0, previous30Days: 0, lastSyncedAt: null,
    });
    expect(Date.now() - new Date(d.types.Vitals.lastSyncedAt).getTime()).toBeLessThan(600000);
    expect(d.warnings).toEqual([]);
  });

  it('gives twelve months, the current one last, with each type in it', async () => {
    const { months } = await run('organizationDashboard', member);
    // Months are Dominican Republic months, UTC-4 all year.
    const now = new Date(Date.now() - 4 * 3600 * 1000).toISOString().slice(0, 7);
    expect(months).toHaveLength(12);
    expect(months[11].month).toBe(now);
    expect(months[11].counts).toMatchObject({
      SurveyData: 6, Vitals: 2, FormResults: 3, Assets: 0,
    });
    expect(months[0].counts.SurveyData).toBe(0);
  });

  it('lists the forms that have results, including shared ones', async () => {
    const { forms } = await run('organizationDashboard', member);
    expect(forms.map((f) => [f.formId, f.name, f.total, f.last30Days])).toEqual([
      [intake.id, 'Intake', 2, 2], [sharedForm.id, 'Shared', 1, 1],
    ]);
  });

  it('merges spellings of one community and counts people with none', async () => {
    const { communities } = await run('organizationDashboard', member);
    expect(communities.total).toBe(2);
    expect(communities.top[0]).toMatchObject({ name: 'El Cercado', people: 3, spellings: 2 });
    expect(communities.top[1]).toMatchObject({ name: 'Las Flores', people: 1, spellings: 1 });
  });

  it('counts what needs fixing', async () => {
    const { fixes } = await run('organizationDashboard', member);
    expect(fixes).toEqual({ noCommunity: 2, unresolvedParent: 1, registeredTwice: 2 });
  });

  it('says zero, not unknown, for an organization with no records', async () => {
    const d = await run('organizationDashboard', empty);
    expect(d.types.SurveyData.total).toBe(0);
    expect(d.forms).toEqual([]);
    expect(d.communities).toEqual({ total: 0, top: [] });
    expect(d.fixes).toEqual({ noCommunity: 0, unresolvedParent: 0, registeredTwice: 0 });
  });

  it('reads only the exact name when the organization is not on file', async () => {
    const d = await run('organizationDashboard', unlisted);
    expect(d.organization).toBe('Od Never Registered');
    expect(d.types.SurveyData.total).toBe(1);
  });

  it('carries no patient fields', async () => {
    const text = JSON.stringify(await run('organizationDashboard', member));
    expect(text).not.toMatch(/Rosa|Diaz|1980|120\/80/i);
  });
});

describe('organizationRepeatedPeople', () => {
  it('needs a signed-in account', async () => {
    await expect(run('organizationRepeatedPeople')).rejects.toThrow(/sign in/i);
  });

  it('returns the record ids behind the dashboard count', async () => {
    const { ids, truncated } = await run('organizationRepeatedPeople', member);
    expect(ids.sort()).toEqual(twins.map((r) => r.id).sort());
    expect(truncated).toBe(false);
  });
});
