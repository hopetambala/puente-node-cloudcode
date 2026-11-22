const { Parse } = require('parse/node');
require('../run-cloud'); // initializes Parse (with the master key) for this worker
const OneTimeToken = require('../../cloud/src/services/one-time-token');

const makeUser = async (username) => {
  const user = new Parse.User();
  user.set('username', username);
  user.set('password', 'pw');
  await user.signUp(null, { useMasterKey: true });
  await Parse.User.logOut();
  return user;
};

describe('one-time tokens', () => {
  let user;

  beforeAll(async () => {
    user = await makeUser('ott-user-1');
  });

  it('redeems a token once, for the purpose it was issued for, and returns its user', async () => {
    const token = await OneTimeToken.issue({ Parse, user, purpose: 'password-reset' });

    const redeemed = await OneTimeToken.redeem({ Parse, token, purpose: 'password-reset' });
    expect(redeemed.id).toEqual(user.id);

    await expect(OneTimeToken.redeem({ Parse, token, purpose: 'password-reset' }))
      .rejects.toThrow(/invalid or has expired/i);
  });

  it('refuses a token issued for a different purpose', async () => {
    const token = await OneTimeToken.issue({ Parse, user, purpose: 'verify-account' });

    await expect(OneTimeToken.redeem({ Parse, token, purpose: 'password-reset' }))
      .rejects.toThrow(/invalid or has expired/i);
  });

  it('refuses an expired token', async () => {
    const token = await OneTimeToken.issue({
      Parse, user, purpose: 'password-reset', ttlMs: -1000,
    });

    await expect(OneTimeToken.redeem({ Parse, token, purpose: 'password-reset' }))
      .rejects.toThrow(/invalid or has expired/i);
  });

  it('refuses a made-up or empty token', async () => {
    await expect(OneTimeToken.redeem({ Parse, token: 'not-a-token', purpose: 'password-reset' }))
      .rejects.toThrow(/invalid or has expired/i);
    await expect(OneTimeToken.redeem({ Parse, token: '', purpose: 'password-reset' }))
      .rejects.toThrow(/invalid or has expired/i);
  });

  it('issues long random tokens and stores only their hash', async () => {
    const token = await OneTimeToken.issue({ Parse, user, purpose: 'password-reset' });
    expect(token).toMatch(/^[0-9a-f]{64}$/);

    const rows = await new Parse.Query(OneTimeToken.CLASS_NAME)
      .equalTo('user', user)
      .find({ useMasterKey: true });
    const stored = rows.map((r) => JSON.stringify(r.toJSON()));
    expect(stored.some((json) => json.includes(token))).toBe(false);
  });

  it('cannot be read without the master key', async () => {
    await OneTimeToken.issue({ Parse, user, purpose: 'password-reset' });

    const visible = await new Parse.Query(OneTimeToken.CLASS_NAME).find();
    expect(visible).toEqual([]);
  });
});
