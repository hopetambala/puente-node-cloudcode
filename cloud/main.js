Parse.Cloud.define('hello', () => new Promise((resolve) => {
  resolve('Hello world!');
}));

/** ********************************************
 * Create, Read, Update, and Delete Objects
 ******************************************** */
require('./src/definer/crud.definer');

/** ********************************************
 * Sign-in, Sign-out, Forget Password
 ******************************************** */

require('./src/definer/auth.definer');
require('./src/definer/password.definer');

/** ********************************************
 * Admin Verification
 ******************************************** */
require('./src/definer/verification.definer');

/** ********************************************
 * Roles Creator and Manager
 ******************************************** */
require('./src/definer/roles.definer');

/** ********************************************
 * Offline Uploader and Manager
 ******************************************** */
require('./src/definer/offline.definer');

/** ********************************************
 * Organization resolution — the canonical tenancy entity
 ******************************************** */
require('./src/definer/organization.definer');
require('./src/definer/rateCard.definer');
require('./src/definer/invoice.definer');
require('./src/definer/usage.definer');

/** ********************************************
 * Puente Data connector: read-only organization answers for Claude
 ******************************************** */
require('./src/definer/dataConnector.definer');

/** ********************************************
 * Puente Manage's dashboard: counts for the member's own organization
 ******************************************** */
require('./src/definer/organizationDashboard.definer');
