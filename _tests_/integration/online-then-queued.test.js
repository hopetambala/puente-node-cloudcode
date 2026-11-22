const { Parse } = require('parse/node');
const { cloudFunctions } = require('../run-cloud');

// Collect gives a record its local id before posting it online, and sends it
// as objectIdOffline. If the reply never comes, the phone queues the same
// record under that id and uploads it later. The upload must find the record
// the online post saved, not create a second one.
describe('a record posted online and then uploaded from the queue', () => {
  it('saves once', async () => {
    const online = await cloudFunctions.postObjectsToClass({
      parseClass: 'SurveyData',
      parseUser: 'undefined',
      localObject: {
        fname: 'Timed', lname: 'Out', surveyingOrganization: 'Puente', objectIdOffline: 'PatientID-online-then-queued',
      },
    });

    await cloudFunctions.uploadOfflineForms({
      residentForms: [{
        parseClass: 'SurveyData',
        parseUser: 'undefined',
        localObject: {
          objectId: 'PatientID-online-then-queued', fname: 'Timed', lname: 'Out', surveyingOrganization: 'Puente',
        },
      }],
      households: [],
      assetForms: [],
      residentSupplementaryForms: [],
      assetSupplementaryForms: [],
      metadata: {},
    });

    const rows = await new Parse.Query('SurveyData')
      .equalTo('objectIdOffline', 'PatientID-online-then-queued')
      .find({ useMasterKey: true });
    expect(rows.map((row) => row.id)).toEqual([online.id]);
  });
});
