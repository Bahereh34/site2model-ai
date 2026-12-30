// Hands a drawn site to its own browser tab. The tab reads a saved copy, so it survives a refresh.
const KEEP = 10; // most recent sites

function store(mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('site2model', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('sites', {keyPath: 'id'});
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('sites', mode), request = run(tx.objectStore('sites'));
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

export async function saveSite(site) {
  await store('readwrite', s => s.put({...site, saved: Date.now()}));
  const ids = await store('readonly', s => s.getAllKeys()); // ids start with the time, so they sort by age
  for (const id of ids.slice(0, -KEEP)) await store('readwrite', s => s.delete(id));
}

// The tab opens before the copy is written, so wait for it for a while.
export async function loadSite(id) {
  for (let i = 0; i < 40; i++) {
    const site = await store('readonly', s => s.get(id));
    if (site) return site;
    await new Promise(done => setTimeout(done, 250));
  }
  return null;
}

// Keeps the wind speeds of one direction with their site, so that a refresh does not lose minutes of work.
export function saveWind(id, key, speeds) {
  return store('readwrite', s => { const get = s.get(id); get.onsuccess = () => { if (get.result) s.put({...get.result, wind: {...get.result.wind, [key]: speeds}}); }; return get; });
}
