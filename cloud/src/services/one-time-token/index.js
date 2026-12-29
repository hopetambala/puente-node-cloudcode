const crypto = require('crypto');

/**
 * Single-use, expiring tokens for links sent by email (account verification).
 * Password reset uses Parse's own emailed link instead.
 *
 * Only a SHA-256 hash of each token is stored, in a class whose rows carry an
 * empty ACL, so they are readable by the master key alone. A token is deleted
 * when it is redeemed, so it works once; issuing a new one for the same user
 * and purpose replaces any earlier ones.
 *
 * Parse is passed in, so the same code runs in Cloud Code and in tests.
 */
const CLASS_NAME = 'OneTimeToken';
const DEFAULT_TTL_MS = 60 * 60 * 1000;
const INVALID = 'This link is invalid or has expired. Request a new one.';

const hashOf = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

async function issue({
  Parse, user, purpose, ttlMs = DEFAULT_TTL_MS,
}) {
  const earlier = await new Parse.Query(CLASS_NAME)
    .equalTo('user', user)
    .equalTo('purpose', purpose)
    .find({ useMasterKey: true });
  if (earlier.length) await Parse.Object.destroyAll(earlier, { useMasterKey: true });

  const token = crypto.randomBytes(32).toString('hex');
  const row = new Parse.Object(CLASS_NAME);
  row.set('user', user);
  row.set('purpose', purpose);
  row.set('tokenHash', hashOf(token));
  row.set('expiresAt', new Date(Date.now() + ttlMs));
  row.setACL(new Parse.ACL());
  await row.save(null, { useMasterKey: true });
  return token;
}

async function redeem({ Parse, token, purpose }) {
  if (typeof token !== 'string' || token === '') throw new Error(INVALID);

  const row = await new Parse.Query(CLASS_NAME)
    .equalTo('tokenHash', hashOf(token))
    .equalTo('purpose', purpose)
    .include('user')
    .first({ useMasterKey: true });
  if (!row) throw new Error(INVALID);

  // Used up even when expired, and only once: a second, concurrent redeem
  // fails here because the row is already gone.
  try {
    await row.destroy({ useMasterKey: true });
  } catch (e) {
    throw new Error(INVALID);
  }
  if (!(row.get('expiresAt') > new Date())) throw new Error(INVALID);

  const user = row.get('user');
  if (!user) throw new Error(INVALID);
  return user;
}

module.exports = {
  CLASS_NAME, DEFAULT_TTL_MS, INVALID, issue, redeem,
};
