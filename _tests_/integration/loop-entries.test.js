const { Parse } = require('parse/node');
const { cloudFunctions } = require('../run-cloud');

// A form with repeated questions is stored as one main record plus one record
// per repeat (a "loop entry"), tied to the main record by loopClient.
const loopForm = (parentId, localObject) => ({
  parseClass: 'FormResults',
  parseParentClass: 'SurveyData',
  parseParentClassID: parentId,
  parseUser: 'undefined',
  loop: true,
  localObject: {
    title: 'Children',
    surveyingOrganization: 'Puente',
    fields: [
      { title: 'childName', answer: 'Ana' },
      { title: 'childName__loop1', answer: 'Luis' },
      { title: 'childName__loop2', answer: 'Rosa' },
      { title: 'childName__loop3', answer: 'Juan' },
    ],
    ...localObject,
  },
});

const person = (objectId) => ({
  parseClass: 'SurveyData',
  parseUser: 'undefined',
  localObject: {
    objectId, fname: 'Loop', lname: 'Parent', surveyingOrganization: 'Puente',
  },
});

const upload = (forms) => cloudFunctions.uploadOfflineForms({
  residentForms: [],
  households: [],
  assetForms: [],
  residentSupplementaryForms: [],
  assetSupplementaryForms: [],
  metadata: {},
  ...forms,
});

const first = (parseClass, offlineId) => new Parse.Query(parseClass)
  .equalTo('objectIdOffline', offlineId).ascending('createdAt').first({ useMasterKey: true });
const entriesOf = (main) => new Parse.Query('FormResults')
  .equalTo('loopClient', main).find({ useMasterKey: true });
const names = (entries) => entries.map((entry) => entry.get('fields')[0].answer).sort();
const clientIds = (rows) => rows.map((row) => row.get('client') && row.get('client').id);

describe('loop entries', () => {
  it('link to a resident saved in the same upload', async () => {
    await upload({
      residentForms: [person('PatientID-loop-together')],
      residentSupplementaryForms: [loopForm('PatientID-loop-together', { objectId: 'SupID-loop-together' })],
    });

    const resident = await first('SurveyData', 'PatientID-loop-together');
    const main = await first('FormResults', 'SupID-loop-together');
    const entries = await entriesOf(main);
    expect(names(entries)).toEqual(['Juan', 'Luis', 'Rosa']);
    expect(clientIds([main, ...entries])).toEqual(Array(4).fill(resident.id));
  });

  it('wait unlinked for a resident not saved yet, then link when the form is sent again', async () => {
    const form = () => loopForm('PatientID-loop-later', { objectId: 'SupID-loop-later' });
    await upload({ residentSupplementaryForms: [form()] });

    const main = await first('FormResults', 'SupID-loop-later');
    const waiting = await entriesOf(main);
    expect(names(waiting)).toEqual(['Juan', 'Luis', 'Rosa']);
    expect(clientIds(waiting)).toEqual([undefined, undefined, undefined]);
    waiting.forEach((entry) => {
      expect(entry.get('parseParentClassObjectIdOffline')).toEqual('PatientID-loop-later');
    });

    // Collect keeps a form queued until its resident has saved.
    await upload({
      residentForms: [person('PatientID-loop-later')],
      residentSupplementaryForms: [form()],
    });

    const resident = await first('SurveyData', 'PatientID-loop-later');
    const linked = await entriesOf(main);
    expect(linked.map((entry) => entry.id).sort())
      .toEqual(waiting.map((entry) => entry.id).sort());
    expect(clientIds(linked)).toEqual(Array(3).fill(resident.id));
  });

  it('are all kept, once, when a form carrying an offline id is posted twice', async () => {
    const resident = await cloudFunctions.postObjectsToClass({
      parseClass: 'SurveyData', parseUser: 'undefined', localObject: { fname: 'Loop', lname: 'Online' },
    });
    const form = () => loopForm(resident.id, { objectIdOffline: 'SupID-loop-online' });

    const main = await cloudFunctions.postObjectsToClassWithRelation(form());
    const again = await cloudFunctions.postObjectsToClassWithRelation(form());

    expect(again.id).toEqual(main.id);
    const entries = await entriesOf(main);
    expect(names(entries)).toEqual(['Juan', 'Luis', 'Rosa']);
    expect(clientIds(entries)).toEqual(Array(3).fill(resident.id));
  });
});
