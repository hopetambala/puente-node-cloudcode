const { Parse } = require('parse/node');
const { cloudFunctions } = require('../run-cloud');
const OneTimeToken = require('../../cloud/src/services/one-time-token');

const makeUser = async ({ username, email }) => {
  const user = new Parse.User();
  user.set('username', username);
  user.set('password', 'old-password');
  if (email) user.set('email', email);
  user.set('firstname', 'Reset');
  await user.signUp(null, { useMasterKey: true });
  await Parse.User.logOut();
  return user;
};

const resetTokensFor = (user) => new Parse.Query(OneTimeToken.CLASS_NAME)
  .equalTo('user', user)
  .equalTo('purpose', 'password-reset')
  .find({ useMasterKey: true });

describe('requesting a password reset', () => {
  let withEmail;
  let phoneOnly;

  beforeAll(async () => {
    withEmail = await makeUser({ username: '9710000001', email: 'reset-me@example.org' });
    phoneOnly = await makeUser({ username: '9710000002' });
  });

  it('answers the same for an account that does not exist', async () => {
    await expect(cloudFunctions.requestPasswordReset({ username: 'nobody@example.org' }))
      .resolves.toEqual({ ok: true });
  });

  it('issues a reset token for an account with an email, found by email or phone', async () => {
    await expect(cloudFunctions.requestPasswordReset({ username: 'reset-me@example.org' }))
      .resolves.toEqual({ ok: true });
    expect(await resetTokensFor(withEmail)).toHaveLength(1);

    await expect(cloudFunctions.requestPasswordReset({ username: '9710000001' }))
      .resolves.toEqual({ ok: true });
    // A new request replaces the earlier token.
    expect(await resetTokensFor(withEmail)).toHaveLength(1);
  });

  it('issues nothing for an account with no email to send it to', async () => {
    await expect(cloudFunctions.requestPasswordReset({ username: '9710000002' }))
      .resolves.toEqual({ ok: true });
    expect(await resetTokensFor(phoneOnly)).toHaveLength(0);
  });
});

describe('resetting a password with a token', () => {
  let user;

  beforeAll(async () => {
    user = await makeUser({ username: '9710000003', email: 'reset-two@example.org' });
  });

  it('sets the new password, ends existing sessions, and works only once', async () => {
    await Parse.User.logIn('9710000003', 'old-password');
    const before = await new Parse.Query('_Session').equalTo('user', user)
      .count({ useMasterKey: true });
    expect(before).toBeGreaterThan(0);
    const token = await OneTimeToken.issue({ Parse, user, purpose: 'password-reset' });

    await expect(cloudFunctions.resetPasswordWithToken({ token, password: 'new-password' }))
      .resolves.toEqual({ ok: true });

    const sessions = await new Parse.Query('_Session').equalTo('user', user)
      .count({ useMasterKey: true });
    expect(sessions).toEqual(0);
    await expect(Parse.User.logIn('9710000003', 'old-password')).rejects.toThrow();
    await expect(Parse.User.logIn('9710000003', 'new-password')).resolves.toBeDefined();
    await Parse.User.logOut();

    await expect(cloudFunctions.resetPasswordWithToken({ token, password: 'again' }))
      .rejects.toThrow(/invalid or has expired/i);
  });

  it('refuses a made-up token', async () => {
    await expect(cloudFunctions.resetPasswordWithToken({ token: 'nope', password: 'x1' }))
      .rejects.toThrow(/invalid or has expired/i);
  });

  it('refuses an empty password, and leaves the token usable', async () => {
    const token = await OneTimeToken.issue({ Parse, user, purpose: 'password-reset' });

    await expect(cloudFunctions.resetPasswordWithToken({ token, password: '' }))
      .rejects.toThrow(/password/i);
    await expect(cloudFunctions.resetPasswordWithToken({ token, password: 'third-password' }))
      .resolves.toEqual({ ok: true });
  });
});
