/**
 * Who may reach an account through the account-settings functions
 * (retrieveUserByObjectId, updateUser).
 *
 * Both functions read and write `_User` under the master key, so the check
 * here is the only thing standing between a caller and someone else's
 * account. The rule is deliberately narrow: the signed-in person's own
 * account, or any account with the master key. Organization administration
 * has its own endpoints (setUserActive, setOrgAdmin, listOrganizationMembers)
 * with their own checks, and nothing in Manage or Collect uses these two
 * functions for anyone but the signed-in person.
 */

/**
 * Fields a person may change on their own account. Anything else is tenancy
 * or authorization (organization, role, adminVerified, deactivated) and
 * changes through staff or the organization endpoints. A field outside this
 * list is still accepted when its value is unchanged, because Manage's
 * settings page sends the stored organization back with every save.
 */
const SELF_EDITABLE_FIELDS = [
  'firstname',
  'lastname',
  'phonenumber',
  'email',
  'password',
  // Manage's "delete account" sets active: false on the caller's own account.
  'active',
];

const Account = {
  SELF_EDITABLE_FIELDS,

  /**
   * Throws unless the request may reach the account `objectId`.
   */
  assertMayAccessAccount(request, objectId, functionName) {
    if (request && request.master) return;

    const user = request && request.user;
    if (!user) {
      throw new Error(`${functionName} requires a signed-in user`);
    }
    if (!objectId || user.id !== String(objectId)) {
      throw new Error(`${functionName}: you can only reach your own account`);
    }
  },

  /**
   * Throws if a non-master request tries to change a field that is not
   * self-editable. `target` is the stored account.
   */
  assertSelfEditable(request, target, changes, functionName) {
    if (request && request.master) return;

    Object.keys(changes || {}).forEach((field) => {
      if (SELF_EDITABLE_FIELDS.includes(field)) return;
      if (target.get(field) === changes[field]) return;
      throw new Error(
        `${functionName}: ${field} cannot be changed from account settings`,
      );
    });
  },
};

module.exports = Account;
