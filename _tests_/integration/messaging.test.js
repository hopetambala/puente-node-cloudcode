const { Parse } = require('parse/node');
require('../run-cloud'); // initializes Parse for this worker

describe('the sendMessage cloud function', () => {
  // In tests the messaging host does not exist, so every send fails. It used to
  // answer with the error text as if it were a result, so callers said "sent".
  it('rejects when the message cannot be sent', async () => {
    await expect(Parse.Cloud.run('sendMessage', {
      user: { objectId: 'x', firstname: 'Ana', email: 'ana@example.org' },
      restParamsData: { path: 'email', data: { emailSubject: 'S', type: 'passwordReset' } },
    }, { useMasterKey: true })).rejects.toThrow();
  });
});
