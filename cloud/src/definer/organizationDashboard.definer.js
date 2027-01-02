const services = require('../services');

/** Counts for the signed-in member's own organization. See the service. */
Parse.Cloud.define('organizationDashboard', (request) => (
  services.organizationDashboard.dashboard(request)
));

/** Ids of the people registered more than once in that organization. */
Parse.Cloud.define('organizationRepeatedPeople', (request) => (
  services.organizationDashboard.repeatedPeopleIds(request)
));
