const services = require('../services');
const modules = require('../module');
const OneTimeToken = require('../services/one-time-token');

const VERIFY_PURPOSE = 'verify-account';

/** ******************************************
SIGN UP
Receives user attributes and registers user
Should send notification to admin (To be in=mplemented)

Input Paramaters:
  firstname - user's first name
  lastname - user's last name
  username - selectd username for the user
  email - email address for the user
  orginzation - nonprofit user belogns to
  role - role of user within organization
******************************************* */
Parse.Cloud.define('signup', (request) => new Promise((resolve, reject) => {
  const {
    firstname,
    lastname,
    password,
    email,
    phonenumber,
    organization,
    restParams,
  } = request.params;

  // A value no person would type - an option object, or "[object Object]" - is
  // a client bug. Filing it would put the account in no real organization (and
  // make the first such account that junk organization's administrator), so
  // refuse before anything is saved. Blank is left to the existing path: no
  // current client can send it, and changing it is a separate decision.
  const blankOrganization = typeof organization === 'string' && organization.trim() === '';
  if (!blankOrganization && !services.organization.isRealOrganizationName(organization)) {
    reject(new Error('Please choose your organization from the list.'));
    return;
  }

  const user = new Parse.User();
  user.set('firstname', String(firstname));
  user.set('lastname', String(lastname));
  user.set('password', String(password));
  if (String(email) !== '') {
    user.set('email', String(email));
  }
  user.set('phonenumber', String(phonenumber));

  // A phone number is NOT an identity. It is shared between colleagues,
  // reassigned when someone leaves, and often belongs to the organization
  // rather than the person - but Parse usernames must be unique, so making the
  // phone the username meant the second person to use a field phone could not
  // register at all, and the error named a field they never filled in.
  //
  // Email wins when there is one. Phone remains the fallback because Collect
  // does not require an email: a promotora signing up on a field phone may not
  // have one, and phone-only signup has to keep working.
  //
  // `signin` gains a phonenumber lookup alongside the email one, so anyone who
  // registered with a phone can still sign in by typing it.
  if (email) {
    user.set('username', String(email));
  } else if (phonenumber) {
    user.set('username', String(phonenumber));
  }

  let userRole = '';
  // Set when signup CREATES an organization, so the creator can be added to
  // that organization's admin role after the account exists.
  let newOrgShortCode = null;

  /**
   * Resolves the typed organization to a canonical `Organization`, or null.
   *
   * Never throws and never blocks the signup. An organization we cannot
   * identify is an ops problem; a person who cannot create an account is a
   * field problem, and Collect's signup screen is still a free-text box.
   */
  const resolveOrganization = async () => {
    try {
      const organizations = await services.organization.findAll();
      const result = services.organization.resolve({ name: organization }, organizations);
      return {
        canonical: result.status === 'resolved' ? result.organization : null,
        organizations,
      };
    } catch (error) {
      // Includes the deliberate ambiguous-alias throw from resolve(). A human
      // must fix that; it must not stop someone registering.
      modules.Error.logError(
        // String(error), not error.message: a non-Error throw would otherwise
        // log "undefined" and lose the only clue about what failed.
        `signup could not resolve organization "${organization}": ${String(error)}`,
      );
      return { canonical: null, organizations: [] };
    }
  };

  /**
   * A URL-safe, unique shortCode for a self-created organization.
   *
   * shortCode is immutable and the CSV exporter keys on it, so a collision
   * would make one organization's export unreachable. Suffixes on collision
   * rather than failing the signup.
   */
  const deriveShortCode = (name, organizations) => {
    const base = services.organization.normalizeOrganizationName(name)
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'org';
    const taken = new Set(organizations.map((o) => o.get('shortCode')));
    if (!taken.has(base)) return base;
    for (let n = 2; n < 1000; n += 1) {
      if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
    }
    return `${base}-${Date.now()}`;
  };

  resolveOrganization().then(async ({ canonical, organizations }) => {
    // A retired organization takes no new members. Its name still resolves to
    // it (historical records need that), so without this a newcomer would join
    // it, and become its admin when it has no members left.
    if (canonical && canonical.get('active') === false) {
      throw new Error(
        'This organization is no longer active on Puente. Email info@puente-dr.org for help.',
      );
    }

    let organizationRecord = canonical;

    if (!organizationRecord) {
      // The typed organization is not one we recognise. Before creating it,
      // check it is not a near-duplicate of one that already exists — that
      // check is the entire reason self-service creation is safe, because a
      // typo would otherwise become a second tenant whose records are
      // invisible to the first. See
      // puente-react-nextjs-platform/docs/self-service-organizations.md.
      const similar = services.organization.findSimilarOrganization(organization, organizations);

      if (similar) {
        // Refused. The ACCOUNT is still created — an unidentified organization
        // is an ops problem, a person who cannot register is a field problem.
        // The string is logged so staff can add an alias or create the org.
        modules.Error.logError(
          `signup refused to create organization "${organization}": too close to `
          + `"${similar.matched}" (${similar.reason}). Needs a human.`,
        );
        user.set('organization', String(organization));
        user.set('role', 'contributor');
        user.set('adminVerified', false);
        userRole = 'contributor';
        return user;
      }

      // Clearly distinct: create it, and the signer-up becomes its admin.
      const created = new Parse.Object('Organization');
      created.set('name', String(organization).trim());
      created.set('shortCode', deriveShortCode(organization, organizations));
      created.set('aliases', []);
      created.set('active', true);
      // Self-created organizations are never billable until staff say so.
      // Nobody is invoiced because they signed up to try the product.
      created.set('plan', 'no-charge');
      const orgAcl = new Parse.ACL();
      // Public read so the registration picker can list it; no public write.
      orgAcl.setPublicReadAccess(true);
      created.setACL(orgAcl);
      organizationRecord = await created.save(null, { useMasterKey: true });

      // The Parse role is what the server actually checks. The _User.role field
      // is kept for the existing UI and reporting, but it is NOT authorization:
      // updateUser takes no auth and can set that string on any account.
      await services.roles.createOrgAdminRole(organizationRecord.get('shortCode'));
      newOrgShortCode = organizationRecord.get('shortCode');

      user.set('organization', organizationRecord.get('name'));
      user.set('role', 'administrator');
      user.set('adminVerified', true);
      userRole = 'admin';
      return user;
    }

    // Store the CANONICAL name, not what was typed. Storing the typed string is
    // what split "Puente" from "Puento" across thousands of rows, and what makes
    // an account match no records and show an empty app with no error.
    user.set('organization', organizationRecord.get('name'));

    const userQuery = new Parse.Query(Parse.User);
    userQuery.equalTo('organization', organizationRecord.get('name'));
    // useMasterKey is load-bearing: without it this count is subject to the
    // _User CLP, and a restricted read returns 0 for an organization that
    // already has members — minting a SECOND administrator.
    const results = await userQuery.count({ useMasterKey: true });

    if (results === 0) {
      // First member of a known organization gets admin. A known organization
      // was created by staff (createOrganization) or by a signup whose name
      // findSimilarOrganization judged distinct; a retired one was refused
      // above. The Parse role is the authorization; _User.role is display only. This
      // applies to a staff-created organization exactly as it does to a
      // self-created one - otherwise the first member of a partner org would
      // read as administrator in the UI and be refused by every gate.
      await services.roles.createOrgAdminRole(organizationRecord.get('shortCode'));
      newOrgShortCode = organizationRecord.get('shortCode');

      user.set('role', 'administrator');
      user.set('adminVerified', true);
      userRole = 'admin';
    } else {
      // others need approval from admin
      user.set('role', 'contributor');
      user.set('adminVerified', false);
      userRole = 'contributor';
    }
    return user;
  }).then(async (userUpdated) => {
    // sign up user
    // Master key: organization, role and approval are set here, and the
    // _User beforeSave below accepts those fields only from the server.
    userUpdated.signUp(null, { useMasterKey: true }).then(async (result) => {
      console.log(`User created successfully with name ${result.get('username')} and email: ${result.get('email')}`); // eslint-disable-line
      const userObject = {
        objectId: result.id,
        firstname,
        email,
        phonenumber,
      };
      if (restParams) {
        // The verification email's link is built from its objectId merge
        // field. Send a single-use token there, redeemed by
        // verifyAccountWithToken, rather than the account's id.
        if (restParams.runMessaging && restParams.path === 'email' && email) {
          userObject.objectId = await OneTimeToken.issue({
            Parse, user: result, purpose: VERIFY_PURPOSE,
          });
        }
        // The account is created either way; a failed email is logged, not fatal.
        try {
          await services.Messaging.TextEmailMessaging.sendMessage(restParams, userObject);
        } catch (e) {
          console.error(`signup: verification message not sent for ${result.id}: ${e.message}`); // eslint-disable-line no-console
        }
      }

      // Only the owner writes their account directly. Organization admins and
      // staff act on members through Cloud Code (setUserActive, setOrgAdmin),
      // which uses the master key after its own permission check.
      const acl = new Parse.ACL();
      acl.setPublicReadAccess(true);
      acl.setWriteAccess(result, true);
      result.setACL(acl);
      result.save(null, { useMasterKey: true }).then(async (aclUser) => {
        // A self-created organization's admin role exists only for the creator
        // at this point. Membership is what the server checks; the legacy role
        // assignment below is unrelated and kept as-is.
        if (newOrgShortCode) {
          const orgRoleQuery = new Parse.Query(Parse.Role);
          orgRoleQuery.equalTo('name', services.roles.orgAdminRoleName(newOrgShortCode));
          const orgRole = await orgRoleQuery.first({ useMasterKey: true });
          if (orgRole) {
            orgRole.getUsers().add(aclUser);
            await orgRole.save(null, { useMasterKey: true });
          }
        }

        // An organization admin's authority is its organization's role above,
        // never the shared `admin` role. Contributors still join `contributor`,
        // which carries no permissions.
        if (userRole !== 'contributor') {
          resolve(aclUser);
          return;
        }

        const roleQuery = new Parse.Query(Parse.Role);
        roleQuery.equalTo('name', userRole);

        roleQuery.first({ useMasterKey: true }).then((role) => {
          role.getUsers().add(aclUser);
          role.save(null, { useMasterKey: true });
          resolve(aclUser);
        }).catch((error) => {
          console.log(`Error: ${error.code} ${error.message}`); // eslint-disable-line
          reject(error);
        });
      });
    }).catch((error) => {
      console.log(`Error: ${error.code} ${error.message}`); // eslint-disable-line
      reject(error);
    });
  }).catch((error) => {
    modules.Error.logError(`Error: ${error.code} ${error.message}`);
    reject(error);
  });
}));


/**
 * Destroys every session belonging to a user.
 *
 * Deactivation that only sets a flag is a control that lies: Collect holds a
 * session token and would keep syncing until it expired, which offline-first
 * means could be a very long time. The admin would believe they removed access
 * and they would be wrong.
 */
const destroySessionsFor = async (user) => {
  const sessions = new Parse.Query(Parse.Session);
  sessions.equalTo('user', user);
  const existing = await sessions.find({ useMasterKey: true });
  if (existing.length) {
    await Parse.Object.destroyAll(existing, { useMasterKey: true });
  }
  return existing.length;
};

/**
 * Refuses a deactivated account, and destroys the session the login just
 * created so the refusal is not merely advisory.
 */
const DEACTIVATED_MESSAGE = 'This account has been deactivated. Contact your organization administrator.';

const rejectIfDeactivated = async (result) => {
  if (result.get('deactivated') !== true) return result;
  await destroySessionsFor(result);
  throw new Error(DEACTIVATED_MESSAGE);
};

/**
 * Every sign-in, however it arrives (the signin function above, a client's
 * Parse.User.logIn, or the REST login endpoint), passes through here before a
 * session is created. A deactivated account is refused, so no session exists.
 */
Parse.Cloud.beforeLogin((request) => {
  const { object: user } = request;
  if (user && user.get('deactivated') === true) {
    throw new Parse.Error(Parse.Error.OPERATION_FORBIDDEN, DEACTIVATED_MESSAGE);
  }
});

/**
 * Fields that decide what an account can see and do. Only the server sets
 * them (signup, setOrgAdmin, setUserActive, updateUser), always with the
 * master key; a save made with a user's own session may not change them.
 */
const PROTECTED_USER_FIELDS = ['organization', 'role', 'adminVerified', 'deactivated'];

Parse.Cloud.beforeSave(Parse.User, (request) => {
  if (request.master) return;
  const { object, original } = request;
  PROTECTED_USER_FIELDS.forEach((field) => {
    const before = original ? original.get(field) : undefined;
    if (object.get(field) !== before) {
      throw new Parse.Error(Parse.Error.OPERATION_FORBIDDEN, `${field} can't be changed here.`);
    }
  });
});

/** ******************************************
SET USER ACTIVE
Deactivates or reactivates a member of an organization.

Input Paramaters:
  userId - objectId of the account
  active - false to deactivate, true to restore
******************************************* */
Parse.Cloud.define('setUserActive', async (request) => {
  const { userId, active } = request.params;
  if (!userId) throw new Error('setUserActive: userId is required');

  const userQuery = new Parse.Query(Parse.User);
  const target = await userQuery.get(String(userId), { useMasterKey: true });

  // Authorization is scoped to the TARGET's organization, not the caller's, so
  // an admin of one partner cannot reach into another.
  const organizations = await services.organization.findAll();
  let shortCode = null;
  try {
    const resolved = services.organization.resolve(
      { name: target.get('organization') }, organizations,
    );
    shortCode = resolved.status === 'resolved' ? resolved.organization.get('shortCode') : null;
  } catch (error) {
    // An ambiguous alias throws by design. Leaving shortCode null means only
    // the master key or puente_staff can act, which is the safe direction.
    shortCode = null;
  }

  if (!await services.roles.mayAdministerOrganization(request, shortCode)) {
    throw new Error(
      'setUserActive requires the master key, the puente_staff role, or the '
      + "organization's admin role",
    );
  }

  if (active === false && shortCode) {
    // An organization that deactivates its last admin locks itself out, and
    // only a master key gets it back. puente_staff can still do it deliberately.
    const roleQuery = new Parse.Query(Parse.Role);
    roleQuery.equalTo('name', services.roles.orgAdminRoleName(shortCode));
    const role = await roleQuery.first({ useMasterKey: true });
    if (role) {
      const admins = await role.getUsers().query().find({ useMasterKey: true });
      const targetIsAdmin = admins.some((a) => a.id === target.id);
      const staff = request.master || await services.roles.isStaff(request.user);
      if (targetIsAdmin && admins.length <= 1 && !staff) {
        throw new Error(
          'Cannot deactivate the last admin of an organization. Appoint another '
          + 'admin first, or ask Puente staff.',
        );
      }
    }
  }

  target.set('deactivated', active === false);
  await target.save(null, { useMasterKey: true });

  const destroyed = active === false ? await destroySessionsFor(target) : 0;
  return { objectId: target.id, deactivated: active === false, sessionsDestroyed: destroyed };
});

/** ******************************************
SIGN IN
Signs a user in with given username and password
Will also check the email to see if that is being used

Input Paramaters:
  username - selected username for the user
  password - user password
******************************************* */
Parse.Cloud.define('signin', (request) => new Promise((resolve, reject) => {
  Parse.User.logIn(String(request.params.username), String(request.params.password))
    .then((result) => {
      console.log(`User logged in successful with username: ${result.get('username')}`); // eslint-disable-line
      rejectIfDeactivated(result).then(resolve, reject);
    }, (error1) => {
      // If the user inputs their email instead of the username
      // attempt to get the username
      // Look up by email OR phone number. The username is the email whenever
      // one exists, so someone who registered with both will type their PHONE
      // and be told their password is wrong unless this finds them.
      const byEmail = new Parse.Query(Parse.User);
      byEmail.equalTo('email', request.params.username);
      const byPhone = new Parse.Query(Parse.User);
      byPhone.equalTo('phonenumber', request.params.username);
      const userQuery = Parse.Query.or(byEmail, byPhone);

      // find(), not first(). A phone number can now belong to several accounts -
      // that is the point of it no longer being an identity - and picking the
      // first match would try one person's password against another person's
      // account and report "Invalid username/password". That message sends
      // someone to reset a password that was never wrong.
      userQuery.limit(2);
      userQuery.find().then((matches) => {
        if (matches.length > 1) {
          reject(new Error(
            'That phone number belongs to more than one account. '
            + 'Please sign in with your email address instead.',
          ));
          return;
        }
        const success = matches[0];
        // No account with that email: the original username failure is the
        // real answer. Without this guard success.toJSON() throws, and an
        // unhandled throw here takes the whole Parse process down.
        // Neither an email nor a phone number matched, so the original
        // username failure is the real answer. This is also the only place that
        // rejection can now happen for a missed lookup.
        if (!success) {
          reject(error1);
          return;
        }
        const { username } = success.toJSON();
        Parse.User.logIn(username, String(request.params.password)).then((result) => {
          console.log(`User logged in successful with email: ${result.get('email')}`); // eslint-disable-line
          rejectIfDeactivated(result).then(resolve, reject);
        }, (error2) => {
          modules.Error.logError(`Error: ${error2.code} ${error2.message}`);
          reject(error2);
        });
      }, (error3) => {
        modules.Error.logError(`Error: ${error3.code} ${error3.message}`);
        reject(error3);
      });
      // NOTE: no reject() here.
      //
      // This used to call reject(error1) immediately after kicking off the
      // lookup above - synchronously, before the query could resolve - so the
      // fallback could never win the race and was dead code. It looked like it
      // worked only because usernames used to BE phone numbers, so the direct
      // logIn above almost always succeeded and the fallback was never
      // exercised. Every rejection path is now inside the lookup's own
      // handlers, which is the only place that knows whether it failed.
      modules.Error.logError(`Error: ${error1.code} ${error1.message}`);
    });
}));

/** ******************************************
SIGN OUT
Attempts to log a user out and display success/reject message

Input Paramaters:
  none
******************************************* */
Parse.Cloud.define('signout', () => new Promise((resolve, reject) => {
  Parse.User.logOut().then((result) => {
    resolve(result);
  }, (error) => {
    reject(error);
  });
}));

/** ******************************************
FORGOT PASSWORD
Recevies a user email address and immediately send out a
reset email link to the user.

Input Paramaters:
  email - user's email associated with the account
******************************************* */
Parse.Cloud.define('forgotPassword', (request) => new Promise((resolve, reject) => {
  Parse.User.requestPasswordReset(String(request.params.email)).then(() => {
    console.log('Password reset request was sent successfully'); // eslint-disable-line
    resolve('Success');
  }, (error) => {
    console.log(`Error: ${error.code} ${error.message}`); // eslint-disable-line
    reject(error);
  });
}));

/** ******************************************
CURRENT USER
captures the cached current user object to avoid having to
log back in every time

Input Paramaters:
  none
******************************************* */
Parse.Cloud.define('currentUser', () => {
  const u = Parse.User.current();

  if (u) {
    const user = new Parse.User();
    user.id = u.id;
    user.name = u.get('username');
    user.email = u.get('email');
    user.organization = u.get('organization');
    user.role = u.get('role');
    return user;
  }
  return null;
});

// Deleting an account is an operator action. Checked in the handler rather
// than with a { requireMaster } validator, which older Parse Server versions
// ignore without error.
Parse.Cloud.define('deleteUser', (request) => new Promise((resolve, reject) => {
  if (!request.master) {
    reject(new Error('deleteUser requires the master key'));
    return;
  }
  const { userId } = request.params;
  const user = new Parse.User();
  user.set('id', userId);
  const query = new Parse.Query(Parse.User);
  query.get(userId)
    .then((userObj) => userObj.destroy({ useMasterKey: true }), { useMasterKey: true })
    .then(() => {
      resolve(user);
    }, (error) => {
      reject(error);
    });
}));

/** ******************************************
ADD USER PUSH TOKEN
Adds the users expo push notification to the user object

Input Paramaters:
  userId - objectId for the user
  expoPushToken - expo's generated push token for the user (frontend)
******************************************* */
Parse.Cloud.define('addUserPushToken', (request) => new Promise((resolve, reject) => {
  const { userId, expoPushToken } = request.params;
  const user = new Parse.User();
  user.set('id', userId);
  const query = new Parse.Query(Parse.User);
  query.get(userId)
    .then((userObj) => {
      userObj.set('expoPushToken', expoPushToken);
      userObj.save(null, { useMasterKey: true }).then((updatedUser) => {
        resolve(updatedUser);
      }, (error1) => {
        // unable to update user object
        reject(error1);
      });
    }, (error2) => {
      // unable to find userId
      reject(error2);
    });
}));

// What a signed-in person may change on their own account (and staff on
// anyone's). `active` stays until the account-deletion policy is settled; an
// empty password means "not changing it".
const SELF_EDITABLE_FIELDS = ['firstname', 'lastname', 'phonenumber', 'email', 'password', 'active'];

/**
 * May this request act on this account? The master key, the account's own
 * signed-in user, or Puente staff.
 */
const mayActOnAccount = async (request, objectId) => {
  if (request.master) return true;
  const caller = request.user;
  if (!caller) return false;
  if (caller.id === objectId) return true;
  return services.roles.isStaff(caller);
};

/** ******************************************
UPDATE USER
Changes details on an account: your own, or any as Puente staff or with the
master key. Without the master key only SELF_EDITABLE_FIELDS may change;
organization may be sent but not changed (Account Settings sends it back).

Input Paramaters:
  objectId - the account to change
  userObject - the fields to set
******************************************* */
Parse.Cloud.define('updateUser', async (request) => {
  const { objectId, userObject = {} } = request.params || {};
  if (!await mayActOnAccount(request, objectId)) {
    throw new Error('You can only change your own account.');
  }

  const user = await new Parse.Query(Parse.User).get(objectId, { useMasterKey: true });
  const changes = Object.keys(userObject).filter((key) => {
    const value = userObject[key];
    if (key === 'password' && (value === '' || value === undefined || value === null)) return false;
    if (request.master || SELF_EDITABLE_FIELDS.includes(key)) return true;
    if (key === 'organization' && value === user.get('organization')) return false;
    throw new Error(`${key} can't be changed here.`);
  });

  changes.forEach((key) => user.set(String(key), userObject[key]));
  await user.save(null, { useMasterKey: true });
  return JSON.parse(JSON.stringify(user));
});

Parse.Cloud.define('queryUser', async (request) => {
  if (!request.master) throw new Error('queryUser requires the master key');
  const { username } = request.params;
  const User = Parse.Object.extend(Parse.User);

  const phonenumber = new Parse.Query(User);
  const email = new Parse.Query(User);
  const userName = new Parse.Query(User);

  phonenumber.equalTo('phonenumber', username);
  email.equalTo('email', username);
  userName.equalTo('username', username);

  const query = Parse.Query.or(phonenumber, email, userName);
  const queriedUser = await query.first(null, { useMasterKey: true });

  try {
    const userQuery = new Parse.Query(Parse.User);
    const user = await userQuery.get(queriedUser.id, { useMasterKey: true });
    return JSON.parse(JSON.stringify(user));
  } catch (e) {
    return e.message;
  }
});

Parse.Cloud.define('sendMessage', async (request) => {
  if (!request.master) throw new Error('sendMessage requires the master key');
  const { user, restParamsData } = request.params;
  restParamsData.runMessaging = true;

  // A failed send rejects, so the caller can say it wasn't sent.
  const resp = await services.Messaging.TextEmailMessaging.sendMessage(restParamsData, user);
  return JSON.parse(JSON.stringify(resp));
});
