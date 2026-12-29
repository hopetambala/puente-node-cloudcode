const services = require('../services');

Parse.Cloud.define('organizationUnverified', (request) => new Promise((resolve, reject) => {
  // const User = Parse.Object.extend(Parse.User);
  const userQuery = new Parse.Query(Parse.User);
  // find if there is a current user associated with organization
  userQuery.equalTo('organization', String(request.params.organization));
  userQuery.equalTo('adminVerified', false);
  userQuery.find().then((results) => {
    resolve(results);
  }, (error) => {
    reject(error);
  });
}));

Parse.Cloud.define('organizationVerified', (request) => new Promise((resolve, reject) => {
  // const User = Parse.Object.extend(Parse.User);
  const userQuery = new Parse.Query(Parse.User);
  // find if there is a current user associated with organization
  userQuery.equalTo('organization', String(request.params.organization));
  userQuery.equalTo('adminVerified', true);
  userQuery.find().then((results) => {
    resolve(results);
  }, (error) => {
    reject(error);
  });
}));

Parse.Cloud.define('queryRoles', () => new Promise((resolve, reject) => {
  const Role = Parse.Object.extend('_Role');
  const queryRole = new Parse.Query(Role);

  queryRole.find().then((result) => {
    resolve(result);
  }, (error) => {
    reject(error);
  });
}));

// Your own account, or any as Puente staff or with the master key.
Parse.Cloud.define('retrieveUserByObjectId', async (request) => {
  const { objectId } = request.params || {};
  const caller = request.user;
  const allowed = request.master
    || (caller && caller.id === objectId)
    || (caller && await services.roles.isStaff(caller));
  if (!allowed) throw new Error('You can only view your own account.');
  return new Parse.Query(Parse.User).get(objectId, { useMasterKey: true });
});
