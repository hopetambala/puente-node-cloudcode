const { Parse } = require('parse/node');
require('../run-cloud');

// The Puente Data connector lets a Claude Team member ask about ONE partner
// organization at a time, through fixed read functions that return counts and
// names of forms and communities - never a patient record.
//
// Scope comes from a DataConnectorGrant that Puente staff create. It does not
// come from which organization a login belongs to.

const run = (name, params, sessionToken) => Parse.Cloud.run(name, params || {}, { sessionToken });
const runMaster = (name, params) => Parse.Cloud.run(name, params || {}, { useMasterKey: true });

const inDays = (days) => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();

const NOT_AVAILABLE = /not available to you/i;

const makeUser = async (username, organization, extra = {}) => {
  const user = new Parse.User();
  user.set('username', username);
  user.set('password', 'pw');
  user.set('email', `${username}@example.org`);
  user.set('organization', organization);
  Object.keys(extra).forEach((key) => user.set(key, extra[key]));
  await user.signUp(null, { useMasterKey: true });
  const session = await Parse.User.logIn(username, 'pw');
  const token = session.getSessionToken();
  await Parse.User.logOut();
  return { id: user.id, token };
};

const save = (className, fields) => {
  const row = new Parse.Object(className);
  Object.keys(fields).forEach((key) => row.set(key, fields[key]));
  return row.save(null, { useMasterKey: true });
};

let staff;
let analyst;
let outsider;
let alphaForm;

beforeAll(async () => {
  await runMaster('createOrganization', {
    name: 'Alpha Clinic', shortCode: 'dc-alpha', aliases: ['ALPHA'], active: true,
  });
  await runMaster('createOrganization', {
    name: 'Beta Health', shortCode: 'dc-beta', aliases: [], active: true,
  });

  staff = await makeUser('dc-staff', 'Puente');
  const role = await runMaster('createPuenteStaffRole');
  const staffRole = await new Parse.Query(Parse.Role).get(role.id, { useMasterKey: true });
  staffRole.getUsers().add(Parse.User.createWithoutData(staff.id));
  await staffRole.save(null, { useMasterKey: true });

  // The analyst's PROFILE says Beta Health. That must not matter: only grants do.
  analyst = await makeUser('dc-analyst', 'Beta Health', { firstname: 'Ana', lastname: 'Lyst' });
  outsider = await makeUser('dc-outsider', 'Alpha Clinic');
  await makeUser('dc-alpha-admin', 'ALPHA', { firstname: 'Carmen', lastname: 'Coordinadora', role: 'administrator' });

  const adminRole = new Parse.Role('org_dc-alpha_admin', new Parse.ACL());
  const adminUser = await new Parse.Query(Parse.User).equalTo('username', 'dc-alpha-admin')
    .first({ useMasterKey: true });
  adminRole.getUsers().add(adminUser);
  await adminRole.save(null, { useMasterKey: true });

  // Alpha's records, under BOTH strings Alpha uses. Patient fields are set so
  // the tests can prove they never leave the server.
  const alphaRows = [];
  for (let i = 0; i < 6; i += 1) {
    alphaRows.push(save('SurveyData', {
      surveyingOrganization: i % 2 ? 'Alpha Clinic' : 'ALPHA',
      communityname: 'Consuelo',
      surveyingUser: 'Surveyor Sofia',
      fname: 'Rosa',
      telephoneNumber: '809-555-0100',
    }));
  }
  alphaRows.push(save('SurveyData', {
    surveyingOrganization: 'ALPHA', communityname: 'Batey Uno', surveyingUser: 'Surveyor Sofia', fname: 'Rosa',
  }));
  alphaRows.push(save('SurveyData', {
    surveyingOrganization: 'ALPHA', communityname: 'Batey Uno', surveyingUser: 'Surveyor Tomas', fname: 'Rosa',
  }));
  alphaRows.push(save('Vitals', { surveyingOrganization: 'Alpha Clinic', bloodPressure: '120/80' }));
  await Promise.all(alphaRows);

  alphaForm = await save('FormSpecificationsV2', {
    name: 'Vision exam', organizations: ['Alpha Clinic'], active: 'true', typeOfForm: 'Custom',
  });
  await save('FormSpecificationsV2', {
    name: 'Beta intake', organizations: ['Beta Health'], active: 'true', typeOfForm: 'Custom',
  });
  await save('FormResults', {
    surveyingOrganization: 'ALPHA', formSpecificationsId: alphaForm.id, surveyingUser: 'Surveyor Sofia', title: 'Vision exam',
  });
  await save('FormResults', {
    surveyingOrganization: 'Alpha Clinic', formSpecificationsId: alphaForm.id, surveyingUser: 'Surveyor Tomas', title: 'Vision exam',
  });

  // Beta's records: none of them may ever be counted for Alpha.
  await Promise.all([1, 2, 3].map(() => save('SurveyData', {
    surveyingOrganization: 'Beta Health', communityname: 'Consuelo', surveyingUser: 'Beta Person', fname: 'Beto',
  })));
  await save('FormResults', {
    surveyingOrganization: 'Beta Health', formSpecificationsId: alphaForm.id, surveyingUser: 'Beta Person',
  });
});

describe('granting access', () => {
  it('only Puente staff can grant', async () => {
    await expect(run('grantDataConnectorAccess', {
      user: 'dc-analyst@example.org', shortCode: 'dc-alpha', expiresAt: inDays(30),
    }, analyst.token)).rejects.toThrow(/staff/i);
  });

  it('requires an expiry no more than a year away', async () => {
    await expect(run('grantDataConnectorAccess', {
      user: 'dc-analyst@example.org', shortCode: 'dc-alpha',
    }, staff.token)).rejects.toThrow(/expiresAt/i);
    await expect(run('grantDataConnectorAccess', {
      user: 'dc-analyst@example.org', shortCode: 'dc-alpha', expiresAt: inDays(400),
    }, staff.token)).rejects.toThrow(/year/i);
    await expect(run('grantDataConnectorAccess', {
      user: 'dc-analyst@example.org', shortCode: 'dc-alpha', expiresAt: inDays(-1),
    }, staff.token)).rejects.toThrow(/future/i);
  });

  it('refuses an organization that does not exist', async () => {
    await expect(run('grantDataConnectorAccess', {
      user: 'dc-analyst@example.org', shortCode: 'dc-nope', expiresAt: inDays(30),
    }, staff.token)).rejects.toThrow(/no organization/i);
  });

  it('staff grant one organization to one user, found by email', async () => {
    const grant = await run('grantDataConnectorAccess', {
      user: 'dc-analyst@example.org', shortCode: 'dc-alpha', expiresAt: inDays(180), note: 'APM client review',
    }, staff.token);
    expect(grant.shortCode).toBe('dc-alpha');
    expect(grant.userId).toBe(analyst.id);

    const grants = await run('listDataConnectorGrants', { shortCode: 'dc-alpha' }, staff.token);
    expect(grants.map((g) => g.userId)).toContain(analyst.id);
  });

  it('granting the same pair again extends the existing grant instead of adding a second', async () => {
    await run('grantDataConnectorAccess', {
      user: analyst.id, shortCode: 'dc-alpha', expiresAt: inDays(200),
    }, staff.token);
    const grants = await run('listDataConnectorGrants', { user: analyst.id }, staff.token);
    expect(grants.filter((g) => g.shortCode === 'dc-alpha' && !g.revokedAt)).toHaveLength(1);
  });

  it('a signed-in user cannot read, create or delete grant rows directly', async () => {
    const visible = await new Parse.Query('DataConnectorGrant').find({ sessionToken: analyst.token });
    expect(visible).toHaveLength(0);

    const forged = new Parse.Object('DataConnectorGrant');
    forged.set('user', Parse.User.createWithoutData(outsider.id));
    forged.set('shortCode', 'dc-beta');
    forged.set('expiresAt', new Date(inDays(30)));
    await expect(forged.save(null, { sessionToken: outsider.token })).rejects.toThrow();

    const real = await new Parse.Query('DataConnectorGrant').first({ useMasterKey: true });
    await expect(real.destroy({ sessionToken: analyst.token })).rejects.toThrow();
  });
});

describe('who can read', () => {
  it('lists only the organizations granted to the caller', async () => {
    const mine = await run('connectorMyOrganizations', {}, analyst.token);
    expect(mine.organizations.map((o) => o.shortCode)).toEqual(['dc-alpha']);
    expect(mine.organizations[0].name).toBe('Alpha Clinic');
  });

  it('ignores the profile organization: an ungranted organization is refused', async () => {
    // The analyst's profile says Beta Health, but there is no grant for it.
    await expect(run('connectorRecordCounts', { shortCode: 'dc-beta' }, analyst.token))
      .rejects.toThrow(NOT_AVAILABLE);
  });

  it('a member of an organization without a grant is refused for it', async () => {
    await expect(run('connectorRecordCounts', { shortCode: 'dc-alpha' }, outsider.token))
      .rejects.toThrow(NOT_AVAILABLE);
  });

  it('answers an unknown organization exactly like an ungranted one', async () => {
    await expect(run('connectorRecordCounts', { shortCode: 'dc-nope' }, analyst.token))
      .rejects.toThrow(NOT_AVAILABLE);
  });

  it('refuses a caller with no session, and the master key without a user', async () => {
    await expect(run('connectorRecordCounts', { shortCode: 'dc-alpha' }))
      .rejects.toThrow(/sign in/i);
    await expect(runMaster('connectorRecordCounts', { shortCode: 'dc-alpha' }))
      .rejects.toThrow(/sign in/i);
  });

  it('a revoked grant stops access on the next call', async () => {
    const temp = await makeUser('dc-temp', 'Puente');
    await run('grantDataConnectorAccess', { user: temp.id, shortCode: 'dc-alpha', expiresAt: inDays(10) }, staff.token);
    await expect(run('connectorRecordCounts', { shortCode: 'dc-alpha' }, temp.token)).resolves.toBeDefined();

    await run('revokeDataConnectorAccess', { user: temp.id, shortCode: 'dc-alpha' }, staff.token);
    await expect(run('connectorRecordCounts', { shortCode: 'dc-alpha' }, temp.token))
      .rejects.toThrow(NOT_AVAILABLE);
    const mine = await run('connectorMyOrganizations', {}, temp.token);
    expect(mine.organizations).toHaveLength(0);
  });

  it('an expired grant gives no access', async () => {
    const late = await makeUser('dc-late', 'Puente');
    await save('DataConnectorGrant', {
      user: Parse.User.createWithoutData(late.id), shortCode: 'dc-alpha', expiresAt: new Date(inDays(-1)),
    });
    await expect(run('connectorRecordCounts', { shortCode: 'dc-alpha' }, late.token))
      .rejects.toThrow(NOT_AVAILABLE);
  });

  it('a deactivated account gives no access', async () => {
    const gone = await makeUser('dc-gone', 'Puente');
    await run('grantDataConnectorAccess', { user: gone.id, shortCode: 'dc-alpha', expiresAt: inDays(10) }, staff.token);
    const user = await new Parse.Query(Parse.User).get(gone.id, { useMasterKey: true });
    user.set('deactivated', true);
    await user.save(null, { useMasterKey: true });
    await expect(run('connectorRecordCounts', { shortCode: 'dc-alpha' }, gone.token))
      .rejects.toThrow(/deactivated|not available|sign in/i);
  });

  it('records who asked what, and never the answer', async () => {
    await run('connectorRecordCounts', { shortCode: 'dc-alpha' }, analyst.token);
    const rows = await new Parse.Query('DataConnectorLog')
      .equalTo('function', 'connectorRecordCounts')
      .equalTo('userId', analyst.id)
      .equalTo('status', 'ok')
      .find({ useMasterKey: true });
    expect(rows.length).toBeGreaterThan(0);
    const row = rows[0].toJSON();
    expect(row.shortCode).toBe('dc-alpha');
    expect(row.status).toBe('ok');
    expect(JSON.stringify(row)).not.toMatch(/counts|SurveyData/);

    const refused = await new Parse.Query('DataConnectorLog')
      .equalTo('userId', analyst.id).equalTo('status', 'refused')
      .find({ useMasterKey: true });
    expect(refused.length).toBeGreaterThan(0);

    const visible = await new Parse.Query('DataConnectorLog').find({ sessionToken: analyst.token });
    expect(visible).toHaveLength(0);
  });
});

describe('what the read functions return', () => {
  const collectEverything = async () => {
    const answers = await Promise.all([
      run('connectorOrganizationProfile', { shortCode: 'dc-alpha' }, analyst.token),
      run('connectorRecordCounts', { shortCode: 'dc-alpha' }, analyst.token),
      run('connectorActivityByMonth', { shortCode: 'dc-alpha' }, analyst.token),
      run('connectorFormsInUse', { shortCode: 'dc-alpha' }, analyst.token),
      run('connectorCommunities', { shortCode: 'dc-alpha' }, analyst.token),
      run('connectorSurveyorActivity', { shortCode: 'dc-alpha' }, analyst.token),
    ]);
    return JSON.stringify(answers);
  };

  it('record counts cover the whole alias set and nothing from other organizations', async () => {
    const result = await run('connectorRecordCounts', { shortCode: 'dc-alpha' }, analyst.token);
    expect(result.counts.SurveyData).toBe(8);
    expect(result.counts.Vitals).toBe(1);
    expect(result.counts.FormResults).toBe(2);
    expect(result.matchedOn).toEqual(expect.arrayContaining(['Alpha Clinic', 'ALPHA']));
    expect(result.basis).toBe('synced');
  });

  it('record counts honour a date range', async () => {
    const result = await run('connectorRecordCounts', {
      shortCode: 'dc-alpha', from: '2019-01-01', to: '2019-12-31',
    }, analyst.token);
    expect(result.counts.SurveyData).toBe(0);
    expect(result.from).toMatch(/^2019-01-01/);
  });

  it('refuses a range longer than 24 months or a reversed one', async () => {
    await expect(run('connectorRecordCounts', {
      shortCode: 'dc-alpha', from: '2020-01-01', to: '2023-01-01',
    }, analyst.token)).rejects.toThrow(/24 months/i);
    await expect(run('connectorRecordCounts', {
      shortCode: 'dc-alpha', from: '2023-01-01', to: '2022-01-01',
    }, analyst.token)).rejects.toThrow(/before/i);
    await expect(run('connectorRecordCounts', {
      shortCode: 'dc-alpha', from: 'yesterday-ish',
    }, analyst.token)).rejects.toThrow(/date/i);
  });

  it('activity by month buckets this month, with the last sync per class', async () => {
    const result = await run('connectorActivityByMonth', { shortCode: 'dc-alpha', months: 3 }, analyst.token);
    const thisMonth = new Date().toISOString().slice(0, 7);
    const row = result.months.find((m) => m.month === thisMonth);
    expect(row.counts.SurveyData).toBe(8);
    expect(result.months).toHaveLength(3);
    expect(result.lastSyncedAt.SurveyData).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(result.lastSyncedAt.EvaluationMedical).toBeNull();
    await expect(run('connectorActivityByMonth', { shortCode: 'dc-alpha', months: 30 }, analyst.token))
      .rejects.toThrow(/24/);
  });

  it('forms in use counts only this organization\'s results', async () => {
    const result = await run('connectorFormsInUse', { shortCode: 'dc-alpha' }, analyst.token);
    const vision = result.forms.find((f) => f.name === 'Vision exam');
    expect(vision.results).toBe(2);
    expect(vision.lastResultAt).toMatch(/^\d{4}-/);
    expect(result.forms.find((f) => f.name === 'Beta intake')).toBeUndefined();
  });

  it('communities are listed as stored, with small counts suppressed', async () => {
    const result = await run('connectorCommunities', { shortCode: 'dc-alpha' }, analyst.token);
    expect(result.communities).toEqual([
      { community: 'Consuelo', people: 6 },
      { community: 'Batey Uno', people: '<5' },
    ]);
    expect(result.totalPeople).toBe(8);
  });

  it('surveyor activity reports how many accounts synced, never who', async () => {
    const result = await run('connectorSurveyorActivity', { shortCode: 'dc-alpha' }, analyst.token);
    expect(result.accounts).toBe(2);
    expect(JSON.stringify(result)).not.toMatch(/Sofia|Tomas/);
    expect(result.perAccount.map((a) => a.records)).toEqual([8, '<5']);
  });

  it('the profile gives members by role and admins\' names, without contact details', async () => {
    const result = await run('connectorOrganizationProfile', { shortCode: 'dc-alpha' }, analyst.token);
    expect(result.name).toBe('Alpha Clinic');
    expect(result.aliases).toEqual(['ALPHA']);
    expect(result.active).toBe(true);
    expect(result.members.total).toBe(2);
    expect(result.members.administrators).toBe(1);
    expect(result.admins).toEqual(['Carmen Coordinadora']);
    expect(JSON.stringify(result)).not.toMatch(/@example\.org/);
  });

  it('no answer ever carries a patient field', async () => {
    const everything = await collectEverything();
    expect(everything).not.toMatch(/Rosa|809-555|120\/80/);
  });
});
