const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { Parse } = require('parse/node');
const { cloudFunctions } = require('../run-cloud');
const { PARSE_APP_ID, PARSE_SERVER_URL, PARSE_MASTER_KEY } = require('../env.config');
const migration = require('../../cloud/src/services/migrations/account-permissions');

// Accounts created before the signup change carry an ACL entry for the shared
// `admin` role, and each organization's first member is in that role. Emptying
// the role makes those entries grant nothing, without rewriting any account.
// Role objects that carry write entries lose them.

const ORG = 'perm-migrate-co';
const PASSWORD = 'pw-migrate';

const userFor = (username) => new Parse.Query(Parse.User)
  .equalTo('username', username)
  .first({ useMasterKey: true });
const roleNamed = (name) => new Parse.Query(Parse.Role)
  .equalTo('name', name)
  .first({ useMasterKey: true });
const writersOf = (object) => Object.entries(object.getACL().toJSON())
  .filter(([, access]) => access.write)
  .map(([who]) => who);
const inSharedAdmin = async (user) => {
  const members = (await roleNamed('admin')).getUsers().query();
  members.equalTo('objectId', user.id);
  return Boolean(await members.first({ useMasterKey: true }));
};
const legacyAcl = (user) => {
  const acl = new Parse.ACL();
  acl.setPublicReadAccess(true);
  acl.setWriteAccess(user.id, true);
  acl.setRoleWriteAccess('admin', true);
  return acl;
};

describe('account permissions migration', () => {
  let first;
  let older;
  let probe;
  let firstSession;

  beforeAll(async () => {
    await cloudFunctions.createAdminRole();
    await cloudFunctions.createContributorRole();
    await cloudFunctions.createOrganization({
      name: ORG, shortCode: ORG, aliases: [], active: true,
    });
    const signup = (phonenumber) => cloudFunctions.signup({
      firstname: 'Legacy', lastname: phonenumber, password: PASSWORD, email: '', phonenumber, organization: ORG,
    });
    await signup('9760000001');
    await signup('9760000002');
    first = await userFor('9760000001');
    older = await userFor('9760000002');

    // The shapes signup used to write, recreated with the master key.
    first.setACL(legacyAcl(first));
    older.setACL(legacyAcl(older));
    await Parse.Object.saveAll([first, older], { useMasterKey: true });
    const admin = await roleNamed('admin');
    admin.getUsers().add(first);
    await admin.save(null, { useMasterKey: true });

    const roleAcl = new Parse.ACL();
    roleAcl.setPublicReadAccess(true);
    roleAcl.setRoleWriteAccess('contributor', true);
    probe = await new Parse.Role('perm_migrate_probe', roleAcl).save(null, { useMasterKey: true });

    firstSession = await Parse.User.logIn('9760000001', PASSWORD);
  });

  // The probe role is publicly readable; another suite counts public roles.
  afterAll(async () => {
    const role = await roleNamed('perm_migrate_probe');
    if (role) await role.destroy({ useMasterKey: true });
  });

  it('plan lists the shared role members and role writers, and writes nothing', async () => {
    const plan = await migration.plan({ Parse });

    expect(Object.keys(plan).sort()).toEqual(['classPermissionsNamingAdmin', 'roles', 'sharedAdminMembers']);
    expect(plan.sharedAdminMembers).toContain(first.id);
    expect(plan.roles.map((r) => r.id)).toContain(probe.id);
    expect(await inSharedAdmin(first)).toBe(true);
    expect(writersOf(await roleNamed('perm_migrate_probe'))).toEqual(['role:contributor']);
  });

  let backup;

  it('apply empties the shared role and strips role writes, and leaves accounts alone', async () => {
    const plan = await migration.plan({ Parse });
    const result = await migration.apply({ Parse, plan });
    ({ backup } = result);

    expect(await inSharedAdmin(first)).toBe(false);
    const role = await roleNamed('perm_migrate_probe');
    expect(writersOf(role)).toEqual([]);
    expect(role.getACL().getPublicReadAccess()).toBe(true);
    expect(writersOf(await userFor('9760000002'))).toEqual(expect.arrayContaining(['role:admin']));

    expect(backup.sharedAdminMembers).toContain(first.id);
    expect(backup.roleAcls[probe.id]).toEqual({ '*': { read: true }, 'role:contributor': { write: true } });
  });

  it('afterwards a former member cannot delete an older account', async () => {
    await expect(Parse.User.createWithoutData(older.id)
      .destroy({ sessionToken: firstSession.getSessionToken() })).rejects.toBeDefined();
    expect(await userFor('9760000002')).toBeDefined();
  });

  it('restore puts the members and role permissions back from the backup', async () => {
    await migration.restore({ Parse, backup });

    expect(await inSharedAdmin(first)).toBe(true);
    expect(writersOf(await roleNamed('perm_migrate_probe'))).toEqual(['role:contributor']);
  });

  it('keeps the shared role members while a class permission still names the role', async () => {
    const plan = await migration.plan({ Parse });
    plan.classPermissionsNamingAdmin = [{ className: 'SurveyData', operation: 'find' }];

    const result = await migration.apply({ Parse, plan });

    expect(await inSharedAdmin(first)).toBe(true);
    expect(result.sharedAdminKeptBecause).toMatch(/SurveyData\.find/);
    expect(writersOf(await roleNamed('perm_migrate_probe'))).toEqual([]);
    await migration.restore({ Parse, backup: result.backup });
  });

  describe('the script', () => {
    const script = path.join(__dirname, '../../scripts/account-permissions-migration.js');
    const thisAppHash = crypto.createHash('sha1').update(String(PARSE_APP_ID)).digest('hex').slice(0, 8);
    const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'perm-migrate-'));
    const keys = {
      PATH: process.env.PATH,
      PARSE_APP_ID,
      PARSE_SERVER_URL,
      PARSE_MASTER_KEY,
      BACKUP_DIR: backupDir,
    };
    const runScript = (env) => new Promise((resolve) => {
      execFile('node', [script], { env: { ...keys, ...env } }, (error, stdout, stderr) => resolve({
        code: error ? error.code : 0, stdout, stderr,
      }));
    });

    it('refuses keys for a different app', async () => {
      const { code, stderr } = await runScript({ EXPECT_APP_HASH: '07059151', APPLY: '1' });
      expect(code).not.toEqual(0);
      expect(stderr).toMatch(/Nothing was read or written/);
      expect(await inSharedAdmin(first)).toBe(true);
    });

    it('a dry run reports and writes nothing', async () => {
      const { code, stdout } = await runScript({ EXPECT_APP_HASH: thisAppHash });
      expect(code).toEqual(0);
      expect(stdout).toMatch(/Dry run/);
      expect(stdout).toMatch(/sharedAdminMembers/);
      expect(await inSharedAdmin(first)).toBe(true);
      expect(fs.readdirSync(backupDir)).toEqual([]);
    });

    it('APPLY=1 saves a backup first, and RESTORE puts it back', async () => {
      const applied = await runScript({ EXPECT_APP_HASH: thisAppHash, APPLY: '1' });
      expect(applied.code).toEqual(0);
      expect(await inSharedAdmin(first)).toBe(false);
      const [file] = fs.readdirSync(backupDir);
      expect(file).toMatch(new RegExp(`^account-permissions-backup-${thisAppHash}-.*\\.json$`));

      const restored = await runScript({
        EXPECT_APP_HASH: thisAppHash, RESTORE: path.join(backupDir, file),
      });
      expect(restored.code).toEqual(0);
      expect(await inSharedAdmin(first)).toBe(true);
    });
  });
});
