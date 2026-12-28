const Batch = require('./batch/batch.js');
const Roles = require('./roles/roles.js');
const Aggregate = require('./aggregate/aggregate.js');
const Post = require('./post/post.js');
const Offline = require('./offline/offline.js');
const Messaging = require('./messaging/messaging');
const Organization = require('./organization/organization');
const DataConnector = require('./dataConnector/dataConnector');

const services = {
  batch: Batch,
  roles: Roles,
  aggregate: Aggregate,
  post: Post,
  Messaging,
  offline: Offline,
  organization: Organization,
  dataConnector: DataConnector,
};

module.exports = services;
