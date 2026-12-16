const services = require('../services');

/**
 * The Puente Data connector's server side: fixed read functions that answer
 * questions about ONE organization with counts, never records, plus the
 * staff-only functions that decide who may ask about which organization.
 *
 * See services/dataConnector/dataConnector.js for what each one reads.
 */

const connector = services.dataConnector;

// Grant and log rows are written only by this server, and nobody but the server
// reads them. The ACL is forced on every save, whoever created the row.
[connector.GRANT_CLASS, connector.LOG_CLASS].forEach((className) => {
  Parse.Cloud.beforeSave(className, (request) => {
    if (!request.master) {
      throw new Error(`${className} rows are managed by Puente staff through Cloud functions.`);
    }
    connector.lockRow(request.object);
  });
  Parse.Cloud.beforeDelete(className, (request) => {
    if (!request.master) {
      throw new Error(`${className} rows are managed by Puente staff through Cloud functions.`);
    }
  });
});

Object.keys(connector.reads).forEach((name) => {
  Parse.Cloud.define(name, async (request) => {
    const startedAt = Date.now();
    try {
      const answer = await connector.reads[name](request);
      await connector.audit(name, request, 'ok', startedAt);
      return answer;
    } catch (error) {
      await connector.audit(name, request, error.refused ? 'refused' : 'error', startedAt);
      throw error;
    }
  });
});

Object.keys(connector.grants).forEach((name) => {
  Parse.Cloud.define(name, (request) => connector.grants[name](request, services.roles));
});
