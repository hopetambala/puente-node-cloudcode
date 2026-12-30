const { Parse } = require('parse/node');
const { cloudFunctions } = require('../run-cloud');

// Collect names a repeated question <question>__loop<n>, counting from 0, and
// sends the questions in the order they were filled in, leaving out any that
// were not answered. Every answer must be stored with the entry it was given
// for, whether the form is posted online or uploaded from the queue.
const form = (name, answers, parentId) => ({
  parseClass: 'FormResults',
  parseParentClass: 'SurveyData',
  parseParentClassID: parentId,
  parseUser: 'undefined',
  loop: true,
  localObject: {
    title: name,
    surveyingOrganization: 'Puente',
    fields: Object.entries(answers).map(([title, answer]) => ({ title, answer })),
  },
});

const postOnline = async (name, answers) => {
  const parent = await cloudFunctions.postObjectsToClass({
    parseClass: 'SurveyData', parseUser: 'undefined', localObject: { fname: name },
  });
  await cloudFunctions.postObjectsToClassWithRelation(form(name, answers, parent.id));
};

const uploadQueued = async (name, answers) => {
  const queued = form(name, answers, `PatientID-${name}`);
  queued.localObject.objectId = `SupID-${name}`;
  await cloudFunctions.uploadOfflineForms({
    residentForms: [{
      parseClass: 'SurveyData', parseUser: 'undefined', localObject: { objectId: `PatientID-${name}`, fname: name },
    }],
    households: [],
    assetForms: [],
    residentSupplementaryForms: [queued],
    assetSupplementaryForms: [],
    metadata: {},
  });
};

const stored = async (name) => {
  const rows = await new Parse.Query('FormResults').equalTo('title', name).find({ useMasterKey: true });
  const answersOf = (row) => row.get('fields')
    .reduce((all, { title, answer }) => ({ ...all, [title]: answer }), {});
  return {
    main: rows.filter((row) => !row.get('loopClient')).map(answersOf)[0],
    entries: rows.filter((row) => row.get('loopClient')).map(answersOf)
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
};

describe.each([
  ['posted online', postOnline, 'online'],
  ['uploaded from the queue', uploadQueued, 'queued'],
])('answers of a form with repeated questions, %s', (_, send, prefix) => {
  it('stay with the main record and the entry they were given for', async () => {
    const name = `${prefix}-in-order`;
    await send(name, {
      home: 'Blue house', name: 'Ana', age: '30', name__loop0: 'Luis', age__loop0: '10', name__loop1: 'Rosa', age__loop1: '11',
    });

    const { main, entries } = await stored(name);
    expect(main).toMatchObject({ home: 'Blue house', name: 'Ana', age: '30' });
    expect(entries).toEqual([
      { home: 'Blue house', name: 'Luis', age: '10' },
      { home: 'Blue house', name: 'Rosa', age: '11' },
    ]);
  });

  it('are kept when a later entry was filled in first', async () => {
    const name = `${prefix}-out-of-order`;
    await send(name, {
      name: 'Ana', age: '30', name__loop1: 'Rosa', age__loop1: '11', name__loop0: 'Luis', age__loop0: '10',
    });

    const { main, entries } = await stored(name);
    expect(main).toMatchObject({ name: 'Ana', age: '30' });
    expect(entries).toEqual([{ name: 'Luis', age: '10' }, { name: 'Rosa', age: '11' }]);
  });

  it('are not borrowed from another entry when a question was left blank', async () => {
    const name = `${prefix}-blank-in-entry`;
    await send(name, {
      name: 'Ana', age: '30', name__loop0: 'Luis', age__loop0: '10', name__loop1: 'Rosa',
    });

    expect((await stored(name)).entries).toEqual([{ name: 'Luis', age: '10' }, { name: 'Rosa' }]);
  });

  it('are kept when the main record left that question blank', async () => {
    const name = `${prefix}-blank-in-main`;
    await send(name, { name: 'Ana', name__loop0: 'Luis', age__loop0: '10' });

    const { main, entries } = await stored(name);
    expect(main).not.toHaveProperty('age');
    expect(entries).toEqual([{ name: 'Luis', age: '10' }]);
  });
});
