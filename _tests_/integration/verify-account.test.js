const { Parse } = require('parse/node');
const { cloudFunctions } = require('../run-cloud');
const OneTimeToken = require('../../cloud/src/services/one-time-token');

const userFor = (username) => new Parse.Query(Parse.User)
  .equalTo('username', username)
  .first({ useMasterKey: true });

const verifyTokensFor = (user) => new Parse.Query(OneTimeToken.CLASS_NAME)
  .equalTo('user', user)
  .equalTo('purpose', 'verify-account')
  .find({ useMasterKey: true });

describe('account verification by emailed link', () => {
  beforeAll(async () => {
    await cloudFunctions.createAdminRole();
    await cloudFunctions.createContributorRole();
    await cloudFunctions.createOrganization({
      name: 'verify-co', shortCode: 'verify-co', aliases: [], active: true,
    });
    // The organization's first member (its admin) is verified at signup;
    // the second is not, and is the one under test.
    await cloudFunctions.signup({
      firstname: 'First',
      lastname: 'Member',
      password: 'pw',
      email: '',
      phonenumber: '9720000000',
      organization: 'verify-co',
    });
  });

  it('issues a verification token when signup sends the verification email', async () => {
    await cloudFunctions.signup({
      firstname: 'Second',
      lastname: 'Member',
      password: 'pw',
      email: 'verify-me@example.org',
      phonenumber: '9720000001',
      organization: 'verify-co',
      restParams: {
        runMessaging: true,
        path: 'email',
        data: { emailSubject: 'Verify', type: 'signup' },
      },
    });
    const user = await userFor('verify-me@example.org');

    expect(user.get('adminVerified')).toBe(false);
    expect(await verifyTokensFor(user)).toHaveLength(1);
  });

  it('still creates the account when the verification email cannot be sent', async () => {
    // In tests the messaging host does not exist, so every send fails.
    await expect(cloudFunctions.signup({
      firstname: 'Third',
      lastname: 'Member',
      password: 'pw',
      email: 'verify-unsent@example.org',
      phonenumber: '9720000002',
      organization: 'verify-co',
      restParams: {
        runMessaging: true,
        path: 'email',
        data: { emailSubject: 'Verify', type: 'signup' },
      },
    })).resolves.toBeDefined();
    expect(await userFor('verify-unsent@example.org')).toBeDefined();
  });

  it('verifies the account with the token, once', async () => {
    const user = await userFor('verify-me@example.org');
    const token = await OneTimeToken.issue({ Parse, user, purpose: 'verify-account' });

    await expect(cloudFunctions.verifyAccountWithToken({ token })).resolves.toEqual({ ok: true });
    expect((await userFor('verify-me@example.org')).get('adminVerified')).toBe(true);

    await expect(cloudFunctions.verifyAccountWithToken({ token }))
      .rejects.toThrow(/invalid or has expired/i);
  });

  it('refuses a token issued for another purpose', async () => {
    const user = await userFor('verify-me@example.org');
    const token = await OneTimeToken.issue({ Parse, user, purpose: 'something-else' });

    await expect(cloudFunctions.verifyAccountWithToken({ token }))
      .rejects.toThrow(/invalid or has expired/i);
  });
});
