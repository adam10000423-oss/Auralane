(function (root) {
  "use strict";
  let connection;
  const recent = new Map();
  function open() {
    if (!connection) connection = new Promise((resolve,reject) => {
      const request = root.indexedDB.open("auralane-lyric-selections",1);
      request.onupgradeneeded = () => request.result.createObjectStore("selections");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); connection = null; };
        resolve(db);
      };
    }).catch(error => { connection = null; throw error; });
    return connection;
  }

  async function access(owner, mediaKey, mode, value) {
    const db = await open();
    const key = JSON.stringify([owner,mediaKey]);
    return new Promise((resolve,reject) => {
      const tx = db.transaction("selections",mode === "get" ? "readonly" : "readwrite");
      const store = tx.objectStore("selections");
      const request = mode === "put" ? store.put(value,key) : store[mode](key);
      tx.onabort = () => reject(tx.error || new Error("Lyrics transaction aborted"));
      // Only expose a selection after commit. An aborted write keeps the previous version.
      tx.oncomplete = () => {
        const record = mode === "put" ? value : request.result;
        recent.delete(key);
        if (record) recent.set(key,record);
        if (recent.size > 20) recent.delete(recent.keys().next().value);
        resolve(record);
      };
    });
  }
  root.AuralaneLyricSelections = {
    peek:(owner,key) => recent.get(JSON.stringify([owner,key])),
    load:(owner,key) => access(owner,key,"get"),
    save:(owner,key,value) => access(owner,key,"put",value),
    clear:(owner,key) => access(owner,key,"delete")
  };
})(window);
