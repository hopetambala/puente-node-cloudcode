// Collect gives every record its own id and sends it as objectIdOffline. The
// same record can arrive more than once: a reply that never came makes the
// phone send it again, and the first copy may still land later. The id is the
// key that tells a repeat from a new record.

// Saves under way in this process, by class and offline id.
const underWay = new Map();
// How long a copy waits for the one before it. Without a limit, one save that
// never finished would hold up every retry of that record.
const WAIT_MS = 10000;

const settledOrTimedOut = (promise) => new Promise((resolve) => {
  const timer = setTimeout(resolve, WAIT_MS);
  const done = () => { clearTimeout(timer); resolve(); };
  promise.then(done, done);
});

// Oldest first: loop entries stored by earlier versions share the id of their
// main record, which was saved before them.
const findExisting = (parseClass, objectIdOffline) => new Parse.Query(parseClass)
  .equalTo('objectIdOffline', objectIdOffline)
  .ascending('createdAt')
  .first({ useMasterKey: true });

/**
 * Runs `save` unless a record with this offline id is already stored in the
 * class, in which case that record is returned. Records without an offline id
 * are always saved.
 *
 * Copies that arrive together take turns, so the later one finds what the
 * earlier one stored, or saves the record itself if the earlier one was
 * refused. They only take turns within one server process: two processes
 * handling two copies at the same instant can still store both. Closing that
 * needs a unique index on objectIdOffline in the database.
 */
const saveOnce = async (parseClass, objectIdOffline, save) => {
  if (typeof objectIdOffline !== 'string' || !objectIdOffline) return save();

  const key = `${parseClass} ${objectIdOffline}`;
  const previous = underWay.get(key);
  const current = (async () => {
    if (previous) await settledOrTimedOut(previous);
    return (await findExisting(parseClass, objectIdOffline)) || save();
  })();
  underWay.set(key, current);
  try {
    return await current;
  } finally {
    if (underWay.get(key) === current) underWay.delete(key);
  }
};

module.exports = saveOnce;
