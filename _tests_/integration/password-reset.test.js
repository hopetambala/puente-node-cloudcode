const axios = require('axios').default;
const { Parse } = require('parse/node');
const { cloudFunctions } = require('../run-cloud');

/**
 * Password reset goes through Parse's own reset email, the same one Collect's
 * "Forgot password" uses. The test server collects what Parse sends (see
 * setup/globalSetup.js), so these follow a real link.
 */
const serverRoot = () => process.env.PARSE_SERVER_URL.replace(/\/parse$/, '');
const mailTo = async (address) => {
  const { data } = await axios.get(`${serverRoot()}/outbox`);
  return data.filter((mail) => mail.to === address);
};
const linkIn = (mail) => new URL(mail.text.match(/https?:\/\/\S+/)[0]);

const makeUser = async (fields) => {
  const user = new Parse.User();
  await user.signUp({ password: 'old-password', firstname: 'Reset', ...fields }, { useMasterKey: true });
  await Parse.User.logOut();
  return user;
};

// What the hosted reset page posts when someone chooses a password.
const choosePassword = (link, password) => axios.post(
  `${link.origin}${link.pathname}`,
  new URLSearchParams({
    username: link.searchParams.get('username'),
    token: link.searchParams.get('token'),
    new_password: password,
  }).toString(),
  { headers: { 'X-Requested-With': 'XMLHttpRequest' }, validateStatus: () => true },
);

describe('requesting a password reset', () => {
  beforeAll(async () => {
    await makeUser({ username: 'by-email@example.org', email: 'by-email@example.org' });
    await makeUser({ username: 'by-phone@example.org', email: 'by-phone@example.org', phonenumber: '9710000001' });
    await makeUser({ username: '9710000002', phonenumber: '9710000002' });
    await makeUser({ username: 'shared-a@example.org', email: 'shared-a@example.org', phonenumber: '9710000003' });
    await makeUser({ username: 'shared-b@example.org', email: 'shared-b@example.org', phonenumber: '9710000003' });
  });

  it('emails a reset link to the address typed', async () => {
    await expect(cloudFunctions.requestPasswordReset({ username: ' by-email@example.org ' }))
      .resolves.toEqual({ ok: true });

    expect(await mailTo('by-email@example.org')).toHaveLength(1);
  });

  it('finds the account by phone number and emails its own address', async () => {
    await expect(cloudFunctions.requestPasswordReset({ username: '9710000001' }))
      .resolves.toEqual({ ok: true });

    expect(await mailTo('by-phone@example.org')).toHaveLength(1);
  });

  it('emails every account that shares the phone number, each at its own address', async () => {
    await cloudFunctions.requestPasswordReset({ username: '9710000003' });

    expect(await mailTo('shared-a@example.org')).toHaveLength(1);
    expect(await mailTo('shared-b@example.org')).toHaveLength(1);
  });

  it('gives the same answer when there is no account, no email on it, or nothing typed', async () => {
    const before = (await axios.get(`${serverRoot()}/outbox`)).data.length;

    await expect(cloudFunctions.requestPasswordReset({ username: 'no-account-for-reset@example.org' })).resolves.toEqual({ ok: true });
    await expect(cloudFunctions.requestPasswordReset({ username: '9710000002' })).resolves.toEqual({ ok: true });
    await expect(cloudFunctions.requestPasswordReset({ username: '' })).resolves.toEqual({ ok: true });
    await expect(cloudFunctions.requestPasswordReset({})).resolves.toEqual({ ok: true });

    const { data } = await axios.get(`${serverRoot()}/outbox`);
    expect(data.slice(before).filter((mail) => /no-account-for-reset|9710000002/.test(JSON.stringify(mail)))).toEqual([]);
  });
});

describe('the emailed link', () => {
  it('sets the new password, ends existing sessions, and works only once', async () => {
    const user = await makeUser({ username: 'link@example.org', email: 'link@example.org' });
    await Parse.User.logIn('link@example.org', 'old-password');
    const sessions = () => new Parse.Query('_Session').equalTo('user', user).count({ useMasterKey: true });
    expect(await sessions()).toBeGreaterThan(0);

    await cloudFunctions.requestPasswordReset({ username: 'link@example.org' });
    const link = linkIn((await mailTo('link@example.org'))[0]);
    expect(link.href).not.toContain(user.id);

    expect((await choosePassword(link, 'new-password')).status).toEqual(200);
    expect(await sessions()).toEqual(0);
    await expect(Parse.User.logIn('link@example.org', 'old-password')).rejects.toThrow();
    await expect(Parse.User.logIn('link@example.org', 'new-password')).resolves.toBeDefined();
    await Parse.User.logOut();

    await choosePassword(link, 'third-password');
    await expect(Parse.User.logIn('link@example.org', 'third-password')).rejects.toThrow();
  });
});
