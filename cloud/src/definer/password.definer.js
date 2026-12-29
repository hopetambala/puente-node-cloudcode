const OneTimeToken = require('../services/one-time-token');

/** ******************************************
REQUEST PASSWORD RESET
Signed out. Finds the account by username, email or phone number and has Parse
email it a reset link: the same email, link and reset page Collect's "Forgot
password" uses.

A phone number can belong to several accounts, so every match is emailed, each
at its own address. An account with no email gets nothing.

Always answers { ok: true }, whether or not an account matched or the email
could be sent, so the answer never says which accounts exist.

Input Paramaters:
  username - what the person typed: username, email or phone number
******************************************* */
Parse.Cloud.define('requestPasswordReset', async (request) => {
  const typed = String((request.params && request.params.username) || '').trim();
  if (!typed) return { ok: true };

  try {
    const byField = (field) => new Parse.Query(Parse.User).equalTo(field, typed);
    const users = await Parse.Query.or(byField('username'), byField('email'), byField('phonenumber'))
      .find({ useMasterKey: true });

    await Promise.all(users
      .filter((user) => user.get('email'))
      .map((user) => Parse.User.requestPasswordReset(user.get('email')).catch((e) => {
        console.error(`requestPasswordReset: could not send for ${user.id}: ${e.message}`); // eslint-disable-line no-console
      })));
  } catch (e) {
    console.error(`requestPasswordReset: ${e.message}`); // eslint-disable-line no-console
  }
  return { ok: true };
});

/** ******************************************
VERIFY ACCOUNT WITH TOKEN
Signed out. Redeems the token from the signup email and marks the account
verified.

Input Paramaters:
  token - the token from the emailed link
******************************************* */
Parse.Cloud.define('verifyAccountWithToken', async (request) => {
  const { token } = request.params || {};
  const user = await OneTimeToken.redeem({ Parse, token, purpose: 'verify-account' });
  user.set('adminVerified', true);
  await user.save(null, { useMasterKey: true });
  return { ok: true };
});
