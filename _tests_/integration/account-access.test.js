const { Parse } = require('parse/node');
const { cloudFunctions } = require('../run-cloud');

/**
 * Account settings: reading and editing a person's own account.
 *
 * Manage's settings page reads the profile through retrieveUserByObjectId and
 * saves it through updateUser. Both run under the master key, so the function
 * itself has to decide whose account the caller may reach: their own, or any
 * account with the master key. Organization administration goes through the
 * dedicated endpoints (setUserActive, setOrgAdmin), not these.
 *
 * Calls are made with an explicit session token, as in organization.test.js:
 * cloudFunctions.signin logs in server-side and leaves the test client with
 * no session.
 */
const ORG = 'account-co';
const OTHER_ORG = 'elsewhere-co';
const OWNER_PHONE = '9710000000';
const MEMBER_PHONE = '9710000001';
const OUTSIDER_PHONE = '9710000002';

const idOf = (user) => JSON.parse(JSON.stringify(user)).objectId;
const sessionFor = async (phone) => {
  const user = await Parse.User.logIn(phone, 'pw');
  const token = user.getSessionToken();
  await Parse.User.logOut();
  return token;
};
const readDirectly = (objectId) => new Parse.Query(Parse.User)
  .get(objectId, { useMasterKey: true });

let ownerId;
let memberId;
let outsiderId;

beforeAll(async () => {
  await cloudFunctions.createAdminRole();
  await cloudFunctions.createContributorRole();
  await cloudFunctions.createOrganization({
    name: 'ACCOUNT-CO', shortCode: ORG, aliases: [], active: true,
  });
  await cloudFunctions.createOrganization({
    name: 'ELSEWHERE-CO', shortCode: OTHER_ORG, aliases: [], active: true,
  });

  const signup = (firstname, phonenumber, organization) => cloudFunctions.signup({
    firstname,
    lastname: 'Account',
    password: 'pw',
    email: '',
    phonenumber,
    organization,
  });

  // First member of each organization becomes its admin.
  ownerId = idOf(await signup('Owner', OWNER_PHONE, 'ACCOUNT-CO'));
  memberId = idOf(await signup('Member', MEMBER_PHONE, 'ACCOUNT-CO'));
  outsiderId = idOf(await signup('Outsider', OUTSIDER_PHONE, 'ELSEWHERE-CO'));
});

describe('retrieveUserByObjectId', () => {
  it('requires a signed-in caller', async () => {
    await expect(cloudFunctions.retrieveUserByObjectId({ objectId: memberId }))
      .rejects.toThrow(/sign/i);
  });

  it('returns the caller their own account', async () => {
    const token = await sessionFor(MEMBER_PHONE);

    const user = await cloudFunctions.retrieveUserByObjectIdAsSession(
      { objectId: memberId }, token,
    );

    expect(user.id).toEqual(memberId);
    expect(user.get('firstname')).toEqual('Member');
  });

  it("refuses a member another member's account", async () => {
    const token = await sessionFor(MEMBER_PHONE);

    await expect(cloudFunctions.retrieveUserByObjectIdAsSession({ objectId: ownerId }, token))
      .rejects.toThrow(/own account/i);
  });

  it('refuses an account in another organization, even to that organization admin', async () => {
    const token = await sessionFor(OUTSIDER_PHONE);

    await expect(cloudFunctions.retrieveUserByObjectIdAsSession({ objectId: memberId }, token))
      .rejects.toThrow(/own account/i);
  });

  it('still answers the master key', async () => {
    const user = await cloudFunctions.retrieveUserByObjectIdPrivileged({ objectId: memberId });

    expect(user.id).toEqual(memberId);
  });
});

describe('updateUser', () => {
  it('requires a signed-in caller, and changes nothing without one', async () => {
    await expect(cloudFunctions.updateUser({
      objectId: memberId, userObject: { firstname: 'Changed' },
    })).rejects.toThrow(/sign/i);

    expect((await readDirectly(memberId)).get('firstname')).toEqual('Member');
  });

  it("refuses a member another member's account, and changes nothing", async () => {
    const token = await sessionFor(MEMBER_PHONE);

    await expect(cloudFunctions.updateUserAsSession({
      objectId: ownerId, userObject: { firstname: 'Changed' },
    }, token)).rejects.toThrow(/own account/i);

    expect((await readDirectly(ownerId)).get('firstname')).toEqual('Owner');
  });

  it('refuses an account in another organization', async () => {
    const token = await sessionFor(OUTSIDER_PHONE);

    await expect(cloudFunctions.updateUserAsSession({
      objectId: memberId, userObject: { firstname: 'Changed' },
    }, token)).rejects.toThrow(/own account/i);

    expect((await readDirectly(memberId)).get('firstname')).toEqual('Member');
  });

  it('saves the profile fields of the caller own account', async () => {
    const token = await sessionFor(MEMBER_PHONE);

    await cloudFunctions.updateUserAsSession({
      objectId: memberId,
      userObject: { firstname: 'Renamed', lastname: 'Person', phonenumber: MEMBER_PHONE },
    }, token);

    const saved = await readDirectly(memberId);
    expect(saved.get('firstname')).toEqual('Renamed');
    expect(saved.get('lastname')).toEqual('Person');
  });

  it('accepts the organization Manage sends back unchanged', async () => {
    // The settings page submits the stored organization with every save.
    const token = await sessionFor(MEMBER_PHONE);

    await expect(cloudFunctions.updateUserAsSession({
      objectId: memberId,
      userObject: { firstname: 'Member', organization: 'ACCOUNT-CO' },
    }, token)).resolves.toBeDefined();
  });

  it.each([
    ['organization', 'ELSEWHERE-CO'],
    ['role', 'administrator'],
    ['adminVerified', true],
    ['deactivated', false],
  ])('refuses a change to %s from the account itself', async (field, value) => {
    const token = await sessionFor(MEMBER_PHONE);
    const before = (await readDirectly(memberId)).get(field);

    await expect(cloudFunctions.updateUserAsSession({
      objectId: memberId, userObject: { [field]: value },
    }, token)).rejects.toThrow(new RegExp(field));

    expect((await readDirectly(memberId)).get(field)).toEqual(before);
  });

  it('still lets the master key update any account', async () => {
    await cloudFunctions.updateUserPrivileged({
      objectId: outsiderId, userObject: { lastname: 'Updated' },
    });

    expect((await readDirectly(outsiderId)).get('lastname')).toEqual('Updated');
  });
});
