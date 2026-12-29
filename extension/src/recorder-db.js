// Test recordings, kept in this browser's IndexedDB. The service worker, the
// offscreen page and the recorder page share it; the recorder in the assistant's
// panel asks the service worker. Nothing here leaves the computer by itself: a
// person sends it, from the recorder page or in the assistant's chat.

let opening = null;

function open() {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open("voitta-recorder", 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("recordings", { keyPath: "id" });
      req.result.createObjectStore("steps", { keyPath: "key", autoIncrement: true }).createIndex("rec", "rec");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return opening;
}

// Runs `work(transaction)` and resolves with the result of the request it
// returns, once the transaction is on disk.
async function run(stores, mode, work) {
  const db = await open();
  const retval = await new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const req = work(tx);
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  return retval;
}

export async function getRecording(id) {
  const retval = await run(["recordings"], "readonly", (tx) => tx.objectStore("recordings").get(id));
  return retval;
}

export async function listRecordings() {
  const all = await run(["recordings"], "readonly", (tx) => tx.objectStore("recordings").getAll());
  const retval = all.sort((a, b) => b.started - a.started);
  return retval;
}

export async function addRecording(rec) {
  await run(["recordings"], "readwrite", (tx) => tx.objectStore("recordings").add(rec));
}

// Changes one record in place. One that was deleted meanwhile stays deleted.
function patch(store, key, change) {
  const retval = run([store], "readwrite", (tx) => {
    const s = tx.objectStore(store);
    const req = s.get(key);
    req.onsuccess = () => { if (req.result) s.put({ ...req.result, ...change }); };
    return req;
  });
  return retval;
}

export async function patchRecording(id, change) { await patch("recordings", id, change); }
export async function patchStep(key, change) { await patch("steps", key, change); }

export async function deleteRecording(id) {
  await run(["recordings", "steps"], "readwrite", (tx) => {
    tx.objectStore("recordings").delete(id);
    const cur = tx.objectStore("steps").index("rec").openCursor(IDBKeyRange.only(id));
    cur.onsuccess = () => { if (cur.result) { cur.result.delete(); cur.result.continue(); } };
    return cur;
  });
}

export async function addStep(step) {
  const retval = await run(["steps"], "readwrite", (tx) => tx.objectStore("steps").add(step));
  return retval;
}

export async function getStep(key) {
  const retval = await run(["steps"], "readonly", (tx) => tx.objectStore("steps").get(key));
  return retval;
}

export async function listSteps(rec) {
  const retval = await run(["steps"], "readonly", (tx) => tx.objectStore("steps").index("rec").getAll(rec));
  return retval;
}

export async function deleteStep(key) {
  await run(["steps"], "readwrite", (tx) => tx.objectStore("steps").delete(key));
}
