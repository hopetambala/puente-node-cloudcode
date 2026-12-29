const { Parse } = require('parse/node');
const { cloudFunctions } = require('../run-cloud');

const run = (name, params, options = {}) => Parse.Cloud.run(name, params, options);
const asUser = (session) => ({ sessionToken: session.getSessionToken() });
const userFor = (username) => new Parse.Query(Parse.User)
  .equalTo('username', username)
  .first({ useMasterKey: true });

describe('account functions act only on your own account', () => {
  let ana;
  let ben;
  let anaSession;

  beforeAll(async () => {
    await cloudFunctions.createAdminRole();
    await cloudFunctions.createContributorRole();
    await cloudFunctions.createOrganization({
      name: 'account-access-co', shortCode: 'account-access-co', aliases: [], active: true,
    });
    await cloudFunctions.signup({
      firstname: 'Ana',
      lastname: 'A',
      password: 'pw-ana',
      email: '',
      phonenumber: '9730000001',
      organization: 'account-access-co',
    });
    await cloudFunctions.signup({
      firstname: 'Ben',
      lastname: 'B',
      password: 'pw-ben',
      email: '',
      phonenumber: '9730000002',
      organization: 'account-access-co',
    });
    ana = await userFor('9730000001');
    ben = await userFor('9730000002');
    anaSession = await Parse.User.logIn('9730000001', 'pw-ana');
  });

  describe('retrieveUserByObjectId', () => {
    it('needs a signed-in caller', async () => {
      await expect(run('retrieveUserByObjectId', { objectId: ana.id })).rejects.toThrow(/your own account/i);
    });

    it('does not read someone else', async () => {
      await expect(run('retrieveUserByObjectId', { objectId: ben.id }, asUser(anaSession)))
        .rejects.toThrow(/your own account/i);
    });

    it('reads your own account', async () => {
      const me = await run('retrieveUserByObjectId', { objectId: ana.id }, asUser(anaSession));
      expect(me.get('firstname')).toEqual('Ana');
    });

    it('reads any account with the master key', async () => {
      const someone = await run('retrieveUserByObjectId', { objectId: ben.id }, { useMasterKey: true });
      expect(someone.get('firstname')).toEqual('Ben');
    });
  });

  describe('updateUser', () => {
    it('needs a signed-in caller', async () => {
      await expect(run('updateUser', { objectId: ana.id, userObject: { firstname: 'X' } }))
        .rejects.toThrow(/your own account/i);
      expect((await userFor('9730000001')).get('firstname')).toEqual('Ana');
    });

    it('does not change someone else', async () => {
      await expect(run('updateUser', { objectId: ben.id, userObject: { firstname: 'X' } }, asUser(anaSession)))
        .rejects.toThrow(/your own account/i);
      expect((await userFor('9730000002')).get('firstname')).toEqual('Ben');
    });

    it('changes your own details, as Account Settings sends them (organization unchanged)', async () => {
      await run('updateUser', {
        objectId: ana.id,
        userObject: {
          firstname: 'Ana María', lastname: 'A', phonenumber: '9730000001', email: '', organization: 'account-access-co',
        },
      }, asUser(anaSession));
      expect((await userFor('9730000001')).get('firstname')).toEqual('Ana María');
    });

    it('does not move you to another organization or change your role or verification', async () => {
      await expect(run('updateUser', { objectId: ana.id, userObject: { organization: 'other-co' } }, asUser(anaSession)))
        .rejects.toThrow(/can't be changed here/i);
      await expect(run('updateUser', { objectId: ana.id, userObject: { role: 'administrator' } }, asUser(anaSession)))
        .rejects.toThrow(/can't be changed here/i);
      await expect(run('updateUser', { objectId: ana.id, userObject: { adminVerified: true } }, asUser(anaSession)))
        .rejects.toThrow(/can't be changed here/i);

      const after = await userFor('9730000001');
      expect(after.get('organization')).toEqual('account-access-co');
    });

    it('ignores an empty password rather than failing the save', async () => {
      await run('updateUser', { objectId: ana.id, userObject: { lastname: 'Alvarez', password: '' } }, asUser(anaSession));
      expect((await userFor('9730000001')).get('lastname')).toEqual('Alvarez');
      // Signing in again replaces this test client's session (one per installation).
      anaSession = await Parse.User.logIn('9730000001', 'pw-ana');
      expect(anaSession).toBeDefined();
    });

    it('lets the master key change any field', async () => {
      await run('updateUser', { objectId: ben.id, userObject: { adminVerified: true } }, { useMasterKey: true });
      expect((await userFor('9730000002')).get('adminVerified')).toBe(true);
    });
  });

  describe('operator-only functions', () => {
    it('queryUser requires the master key', async () => {
      await expect(run('queryUser', { username: '9730000002' })).rejects.toThrow(/master key/i);
      await expect(run('queryUser', { username: '9730000002' }, asUser(anaSession))).rejects.toThrow(/master key/i);
    });

    it('sendMessage requires the master key', async () => {
      await expect(run('sendMessage', {
        user: { objectId: 'x', email: 'a@example.org' },
        restParamsData: { path: 'email', data: {} },
      }, asUser(anaSession))).rejects.toThrow(/master key/i);
    });
  });
});
