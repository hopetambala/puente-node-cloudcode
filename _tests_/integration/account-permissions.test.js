const { Parse } = require('parse/node');
const { cloudFunctions } = require('../run-cloud');

const asSession = (session) => ({ sessionToken: session.getSessionToken() });
const userFor = (username) => new Parse.Query(Parse.User)
  .equalTo('username', username)
  .first({ useMasterKey: true });
const roleNamed = (name) => new Parse.Query(Parse.Role)
  .equalTo('name', name)
  .first({ useMasterKey: true });
const isMember = async (roleName, user) => {
  const role = await roleNamed(roleName);
  if (!role) return false;
  const members = role.getUsers().query();
  members.equalTo('objectId', user.id);
  return Boolean(await members.first({ useMasterKey: true }));
};
const writersOf = (object) => Object.entries(object.getACL().toJSON())
  .filter(([, access]) => access.write)
  .map(([who]) => who);

// Organizations and phone numbers unique to this file: suites share one server.
const ORG_A = 'perm-co-a';
const ORG_B = 'perm-co-b';

describe('account and role permissions', () => {
  let adminA;
  let adminB;
  let memberA;
  let adminBSession;
  let memberASession;

  beforeAll(async () => {
    await cloudFunctions.createAdminRole();
    await cloudFunctions.createManagerRole();
    await cloudFunctions.createContributorRole();
    await cloudFunctions.createOrganization({
      name: ORG_A, shortCode: ORG_A, aliases: [], active: true,
    });
    await cloudFunctions.createOrganization({
      name: ORG_B, shortCode: ORG_B, aliases: [], active: true,
    });
    const signup = (phonenumber, organization) => cloudFunctions.signup({
      firstname: 'Perm', lastname: phonenumber, password: `pw-${phonenumber}`, email: '', phonenumber, organization,
    });
    await signup('9750000001', ORG_A);
    await signup('9750000002', ORG_B);
    await signup('9750000003', ORG_A);
    adminA = await userFor('9750000001');
    adminB = await userFor('9750000002');
    memberA = await userFor('9750000003');
    adminBSession = await Parse.User.logIn('9750000002', 'pw-9750000002');
    memberASession = await Parse.User.logIn('9750000003', 'pw-9750000003');
  });

  describe('signup', () => {
    it("makes an organization's first member admin of that organization only", async () => {
      expect(adminA.get('role')).toEqual('administrator');
      expect(await isMember(`org_${ORG_A}_admin`, adminA)).toBe(true);
      expect(await isMember('admin', adminA)).toBe(false);
    });

    it('creates an account that only its owner can write', async () => {
      const fresh = await new Parse.Query(Parse.User).get(memberA.id, { useMasterKey: true });
      expect(writersOf(fresh)).toEqual([memberA.id]);
      expect(fresh.getACL().getPublicReadAccess()).toBe(true);
    });
  });

  describe('accounts written directly, without Cloud Code', () => {
    it("another organization's admin cannot change or delete an account", async () => {
      const target = Parse.User.createWithoutData(memberA.id);
      target.set('firstname', 'Changed');
      await expect(target.save(null, asSession(adminBSession))).rejects.toBeDefined();
      await expect(Parse.User.createWithoutData(memberA.id).destroy(asSession(adminBSession)))
        .rejects.toBeDefined();

      const after = await userFor('9750000003');
      expect(after).toBeDefined();
      expect(after.get('firstname')).toEqual('Perm');
    });

    it('an owner can change their own name', async () => {
      const me = Parse.User.createWithoutData(memberA.id);
      me.set('lastname', 'Renamed');
      await me.save(null, asSession(memberASession));
      expect((await userFor('9750000003')).get('lastname')).toEqual('Renamed');
    });

    it.each([
      ['organization', ORG_B],
      ['role', 'administrator'],
      ['adminVerified', true],
      ['deactivated', true],
    ])('an owner cannot change their own %s', async (field, value) => {
      const before = (await userFor('9750000003')).get(field);
      const me = Parse.User.createWithoutData(memberA.id);
      me.set(field, value);
      await expect(me.save(null, asSession(memberASession))).rejects.toThrow(/can't be changed here/i);
      expect((await userFor('9750000003')).get(field)).toEqual(before);
    });

    it('a new account cannot be created with an organization, role or approval already set', async () => {
      const user = new Parse.User();
      user.set('username', 'perm-direct-signup');
      user.set('password', 'pw');
      user.set('organization', ORG_A);
      user.set('adminVerified', true);
      await expect(user.signUp()).rejects.toThrow(/can't be changed here/i);
      await Parse.User.logOut();
      expect(await userFor('perm-direct-signup')).toBeUndefined();
    });
  });

  describe('roles', () => {
    it.each(['admin', 'manager', 'contributor'])('the %s role object is written only with the master key', async (name) => {
      const role = await roleNamed(name);
      expect(writersOf(role)).toEqual([]);
    });

    it('a member cannot add themselves to a role', async () => {
      const role = await roleNamed('admin');
      role.getUsers().add(Parse.User.createWithoutData(memberA.id));
      await expect(role.save(null, asSession(memberASession))).rejects.toBeDefined();
      expect(await isMember('admin', memberA)).toBe(false);
    });
  });

  it('organization admin functions still work for the organization admin', async () => {
    const adminASession = await Parse.User.logIn('9750000001', 'pw-9750000001');
    const members = await Parse.Cloud.run('listOrganizationMembers', { shortCode: ORG_A }, asSession(adminASession));
    const ids = JSON.parse(JSON.stringify(members)).map((m) => m.objectId || m.id);
    expect(ids).toEqual(expect.arrayContaining([adminA.id, memberA.id]));
    expect(adminB).toBeDefined();
  });
});
