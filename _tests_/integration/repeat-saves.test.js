const { Parse } = require('parse/node');
const { cloudFunctions } = require('../run-cloud');

// Collect sends each record's own id as objectIdOffline. When a reply never
// comes, the phone sends the record again under the same id, and the first copy
// can still land afterwards. However the copies arrive, one record is stored.
const resident = (objectIdOffline, extra = {}) => ({
  parseClass: 'SurveyData',
  parseUser: 'undefined',
  localObject: {
    fname: 'Repeat',
    lname: 'Save',
    surveyingOrganization: 'Puente',
    ...(objectIdOffline && { objectIdOffline }),
    ...extra,
  },
});

const vitals = (parentId, objectIdOffline, extra = {}) => ({
  parseClass: 'Vitals',
  parseParentClass: 'SurveyData',
  parseParentClassID: parentId,
  parseUser: 'undefined',
  localObject: {
    heartRate: '70',
    surveyingOrganization: 'Puente',
    ...(objectIdOffline && { objectIdOffline }),
    ...extra,
  },
});

// The same record as the phone queues it: the id travels as objectId.
const queued = ({ localObject: { objectIdOffline, ...localObject }, ...record }) => ({
  ...record, localObject: { ...localObject, objectId: objectIdOffline },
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

const idsWith = async (parseClass, key, value) => {
  const rows = await new Parse.Query(parseClass).equalTo(key, value).find({ useMasterKey: true });
  return rows.map((row) => row.id);
};
const idsOf = (parseClass, offlineId) => idsWith(parseClass, 'objectIdOffline', offlineId);

describe('a record sent more than once', () => {
  let parent;
  beforeAll(async () => {
    parent = await cloudFunctions.postObjectsToClass(resident());
  });

  it('postObjectsToClass returns the record already saved', async () => {
    const first = await cloudFunctions.postObjectsToClass(resident('PatientID-repeat-1'));
    const second = await cloudFunctions.postObjectsToClass(resident('PatientID-repeat-1'));

    expect(second.id).toEqual(first.id);
    expect(await idsOf('SurveyData', 'PatientID-repeat-1')).toEqual([first.id]);
  });

  it('postObjectsToClassWithRelation returns the record already saved', async () => {
    const first = await cloudFunctions.postObjectsToClassWithRelation(vitals(parent.id, 'SupID-repeat-1'));
    const second = await cloudFunctions.postObjectsToClassWithRelation(vitals(parent.id, 'SupID-repeat-1'));

    expect(second.id).toEqual(first.id);
    expect(await idsOf('Vitals', 'SupID-repeat-1')).toEqual([first.id]);
  });

  it('an online save landing after the queue upload adds nothing', async () => {
    const person = resident('PatientID-late');
    const form = vitals(parent.id, 'SupID-late');
    await upload({ residentForms: [queued(person)], residentSupplementaryForms: [queued(form)] });
    const [personId] = await idsOf('SurveyData', 'PatientID-late');
    const [formId] = await idsOf('Vitals', 'SupID-late');

    const latePerson = await cloudFunctions.postObjectsToClass(person);
    const lateForm = await cloudFunctions.postObjectsToClassWithRelation(form);

    expect([latePerson.id, lateForm.id]).toEqual([personId, formId]);
    expect(await idsOf('SurveyData', 'PatientID-late')).toHaveLength(1);
    expect(await idsOf('Vitals', 'SupID-late')).toHaveLength(1);
  });

  it('copies arriving at the same moment save once', async () => {
    const person = resident('PatientID-together');
    const form = vitals(parent.id, 'SupID-together');
    await Promise.all([
      cloudFunctions.postObjectsToClass(person),
      cloudFunctions.postObjectsToClass(person),
      upload({ residentForms: [queued(person)] }),
      cloudFunctions.postObjectsToClassWithRelation(form),
      cloudFunctions.postObjectsToClassWithRelation(form),
      upload({ residentSupplementaryForms: [queued(form)] }),
    ]);

    expect(await idsOf('SurveyData', 'PatientID-together')).toHaveLength(1);
    expect(await idsOf('Vitals', 'SupID-together')).toHaveLength(1);
  });

  it('a refused copy does not stop the next one from saving', async () => {
    await cloudFunctions.postObjectsToClass(resident(null, { repeatCount: 1 }));
    // repeatCount is a number now, so Parse refuses this first copy.
    const [, second] = await Promise.all([
      cloudFunctions.postObjectsToClass(resident('PatientID-refused', { repeatCount: 'no' })),
      cloudFunctions.postObjectsToClass(resident('PatientID-refused', { repeatCount: 2 })),
    ]);

    expect(await idsOf('SurveyData', 'PatientID-refused')).toEqual([second.id]);
  });

  it('records without an offline id are all stored', async () => {
    const people = [
      await cloudFunctions.postObjectsToClass(resident(null, { testMarker: 'no-offline-id' })),
      await cloudFunctions.postObjectsToClass(resident(null, { testMarker: 'no-offline-id' })),
    ];
    const forms = [
      await cloudFunctions.postObjectsToClassWithRelation(vitals(parent.id, null, { testMarker: 'no-offline-id' })),
      await cloudFunctions.postObjectsToClassWithRelation(vitals(parent.id, null, { testMarker: 'no-offline-id' })),
    ];

    expect((await idsWith('SurveyData', 'testMarker', 'no-offline-id')).sort())
      .toEqual(people.map((row) => row.id).sort());
    expect((await idsWith('Vitals', 'testMarker', 'no-offline-id')).sort())
      .toEqual(forms.map((row) => row.id).sort());
  });
});
