const services = require('../services');
const OneTimeToken = require('../services/one-time-token');

const RESET_PURPOSE = 'password-reset';

/**
 * Destroy every session a user holds, so a changed password signs them out
 * everywhere. Recent Parse Server versions already revoke sessions when a
 * password changes; this keeps the guarantee on whatever version Back4App
 * runs.
 */
const endSessionsFor = async (user) => {
  const sessions = await new Parse.Query('_Session')
    .equalTo('user', user)
    .find({ useMasterKey: true });
  if (sessions.length) await Parse.Object.destroyAll(sessions, { useMasterKey: true });
};

/** ******************************************
REQUEST PASSWORD RESET
Signed out. Finds the account by username, email or phone number and emails
it a single-use reset link.

Always answers { ok: true }, whether or not an account matched or the email
could be sent, so the answer never says which accounts exist.

The email template builds its link from a merge field named objectId; that
field carries the one-time token, so the template needs no change.

Input Paramaters:
  username - what the person typed: username, email or phone number
******************************************* */
Parse.Cloud.define('requestPasswordReset', async (request) => {
  const typed = String((request.params && request.params.username) || '').trim();
  if (!typed) return { ok: true };

  const byField = (field) => new Parse.Query(Parse.User).equalTo(field, typed);
  const user = await Parse.Query.or(byField('username'), byField('email'), byField('phonenumber'))
    .first({ useMasterKey: true });
  if (!user || !user.get('email')) return { ok: true };

  try {
    const token = await OneTimeToken.issue({ Parse, user, purpose: RESET_PURPOSE });
    await services.Messaging.TextEmailMessaging.sendMessage(
      {
        runMessaging: true,
        path: 'email',
        data: { emailSubject: 'Account Reset for Puente', type: 'passwordReset' },
      },
      { objectId: token, firstname: user.get('firstname'), email: user.get('email') },
    );
  } catch (e) {
    console.error(`requestPasswordReset: could not send for ${user.id}: ${e.message}`); // eslint-disable-line no-console
  }
  return { ok: true };
});

/** ******************************************
RESET PASSWORD WITH TOKEN
Signed out. Redeems a reset token, sets the new password and ends the
account's existing sessions.

Input Paramaters:
  token - the token from the emailed link
  password - the new password
******************************************* */
Parse.Cloud.define('resetPasswordWithToken', async (request) => {
  const { token, password } = request.params || {};
  if (typeof password !== 'string' || password === '') {
    throw new Error('A new password is required.');
  }

  const user = await OneTimeToken.redeem({ Parse, token, purpose: RESET_PURPOSE });
  user.set('password', password);
  await user.save(null, { useMasterKey: true });
  await endSessionsFor(user);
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

module.exports = { RESET_PURPOSE };
