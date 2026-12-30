/* eslint no-param-reassign: ["error", { "props": false }] */

const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

// The fields of one loop entry: the main record's, with this entry's answers in
// place of the repeated ones. Built from copies, because the main record still
// holds the originals and is saved again when it is linked to its parent.
//
// Unanswered questions are left out, as Collect leaves them out of any form. A
// question answered in some entry is known to be repeated, so an entry without
// an answer to it must not show someone else's.
const entryFields = (mainFields, answers, repeated) => {
  const kept = mainFields
    .filter(({ title }) => !repeated.has(title) || has(answers, title))
    .map((field) => (has(answers, field.title)
      ? { ...field, answer: answers[field.title] } : { ...field }));
  const inMain = new Set(mainFields.map(({ title }) => title));
  const added = Object.keys(answers)
    .filter((title) => !inMain.has(title))
    .map((title) => ({ title, answer: answers[title] }));
  return [...kept, ...added];
};

const Loop = {
  buildLoopFieldsParameter: function buildLoopFieldsParameter(obj, key,
    supplementaryForm, loopedJson, newFieldsArray) {
        obj.forEach((field, index) => { // eslint-disable-line
      if (field.title.indexOf('__loop') < 0) {
        newFieldsArray = newFieldsArray.concat(field); // eslint-disable-line
      } else {
        const originalKey = field.title.split('__loop');
        // Entries can come in any order: it is the order they were filled in.
        if (!has(loopedJson, originalKey[1])) loopedJson[originalKey[1]] = {};
        loopedJson[originalKey[1]][originalKey[0]] = field.answer;
      }
    });
    supplementaryForm.set(String(key), newFieldsArray);

    return [
      loopedJson,
      newFieldsArray,
    ];
  },

  postLoopedForm: function postLoopedForm(loopedJson, newFieldsArray, requestParams, mainObject) {
    const { localObject } = requestParams;
    const repeated = new Set([].concat(...Object.values(loopedJson).map(Object.keys)));
    // Resolves once every entry is saved, so the caller can link them all.
    return Promise.all(Object.entries(loopedJson).map(([key, value]) => {
      const newLocalObject = {
        ...localObject, fields: entryFields(newFieldsArray, value, repeated),
      };
      // An entry is a record of its own. Under its main record's offline id it
      // would be taken for a repeat of that record and never stored.
      if (localObject.objectIdOffline) {
        newLocalObject.objectIdOffline = `${localObject.objectIdOffline}-loop-${key}`;
      }
      return Parse.Cloud.run('postObjectsToClassWithRelation', {
        parseParentClassID: requestParams.parseParentClassID,
        parseParentClass: requestParams.parseParentClass,
        parseUser: requestParams.parseUser,
        parseClass: requestParams.parseClass,
        photoFile: requestParams.photoFile,
        localObject: newLocalObject,
        loop: false,
        loopParentID: JSON.parse(JSON.stringify(mainObject)).objectId,
      });
    }));
  },
};

module.exports = Loop;
