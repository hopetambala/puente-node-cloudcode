/**
 * Brings existing data to the permissions signup now writes, with as few
 * writes as possible.
 *
 * Accounts created before the signup change carry an ACL entry for the shared
 * `admin` role. Rather than rewrite every account, the role is emptied: an ACL
 * entry for a role with no members grants nothing. Role objects that carry
 * write entries lose them, so only the master key changes membership.
 *
 * `plan` reads and lists; it writes nothing. `apply` writes only what a plan
 * listed and returns a backup that `restore` puts back. The role is left alone
 * while any class-level permission still names it, since emptying it would
 * change what that permission allows. Run through
 * scripts/account-permissions-migration.js, which checks the target app.
 */

const SHARED_ADMIN_ROLE = 'admin';

const writeEntries = (object) => {
  const acl = object.getACL();
  if (!acl) return [];
  return Object.entries(acl.toJSON())
    .filter(([, access]) => access.write)
    .map(([who]) => who);
};

// ACL.toJSON() returns the ACL's live internal object; a backup must be a copy.
const aclCopy = (acl) => JSON.parse(JSON.stringify(acl.toJSON()));

const sharedAdminRole = (Parse) => new Parse.Query(Parse.Role)
  .equalTo('name', SHARED_ADMIN_ROLE)
  .first({ useMasterKey: true });

const classPermissionsNaming = async (Parse, roleName) => {
  const schemas = await Parse.Schema.all();
  const found = [];
  schemas.forEach(({ className, classLevelPermissions }) => {
    Object.entries(classLevelPermissions || {}).forEach(([operation, grants]) => {
      if (grants && typeof grants === 'object' && !Array.isArray(grants)
        && Object.prototype.hasOwnProperty.call(grants, `role:${roleName}`)) {
        found.push({ className, operation });
      }
    });
  });
  return found;
};

const plan = async ({ Parse }) => {
  const sharedAdminMembers = [];
  const admin = await sharedAdminRole(Parse);
  if (admin) {
    await admin.getUsers().query().each((user) => {
      sharedAdminMembers.push(user.id);
    }, { useMasterKey: true });
  }

  const roles = [];
  await new Parse.Query(Parse.Role).each((role) => {
    const writers = writeEntries(role);
    if (writers.length) roles.push({ id: role.id, name: role.get('name'), writers });
  }, { useMasterKey: true });

  return {
    sharedAdminMembers,
    roles,
    classPermissionsNamingAdmin: await classPermissionsNaming(Parse, SHARED_ADMIN_ROLE),
  };
};

/**
 * What `restore` needs to undo `apply` for this plan, read before anything is
 * written, so a run that stops halfway can still be undone.
 */
const backupFor = async ({ Parse, plan: listed }) => {
  const roleAcls = {};
  await Promise.all(listed.roles.map(async ({ id }) => {
    const role = await new Parse.Query(Parse.Role).get(id, { useMasterKey: true });
    roleAcls[id] = aclCopy(role.getACL());
  }));
  return { sharedAdminMembers: [...listed.sharedAdminMembers], roleAcls };
};

const apply = async ({ Parse, plan: listed }) => {
  const backup = { sharedAdminMembers: [], roleAcls: {} };

  await Promise.all(listed.roles.map(async ({ id }) => {
    const role = await new Parse.Query(Parse.Role).get(id, { useMasterKey: true });
    const writers = writeEntries(role);
    if (!writers.length) return;
    const acl = role.getACL();
    backup.roleAcls[id] = aclCopy(acl);
    writers.forEach((who) => acl.setWriteAccess(who, false));
    role.setACL(acl);
    await role.save(null, { useMasterKey: true });
  }));

  if (listed.classPermissionsNamingAdmin.length) {
    return {
      backup,
      sharedAdminKeptBecause: `a class permission still names role:${SHARED_ADMIN_ROLE}: ${
        listed.classPermissionsNamingAdmin.map((p) => `${p.className}.${p.operation}`).join(', ')}`,
    };
  }

  const admin = await sharedAdminRole(Parse);
  if (admin && listed.sharedAdminMembers.length) {
    listed.sharedAdminMembers.forEach((id) => {
      admin.getUsers().remove(Parse.User.createWithoutData(id));
    });
    await admin.save(null, { useMasterKey: true });
    backup.sharedAdminMembers = [...listed.sharedAdminMembers];
  }

  return { backup };
};

const restore = async ({ Parse, backup }) => {
  await Promise.all(Object.entries(backup.roleAcls || {}).map(async ([id, aclJSON]) => {
    const role = await new Parse.Query(Parse.Role).get(id, { useMasterKey: true });
    role.setACL(new Parse.ACL(aclJSON));
    await role.save(null, { useMasterKey: true });
  }));

  const members = backup.sharedAdminMembers || [];
  if (members.length) {
    const admin = await sharedAdminRole(Parse);
    members.forEach((id) => admin.getUsers().add(Parse.User.createWithoutData(id)));
    await admin.save(null, { useMasterKey: true });
  }
};

module.exports = {
  plan, backupFor, apply, restore, SHARED_ADMIN_ROLE,
};
