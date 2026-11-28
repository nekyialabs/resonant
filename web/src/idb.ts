// A small IndexedDB store for what this page keeps for itself: messages and Keep taps not yet
// taken by their machine (outbox.ts), and copies to read while a machine can't be reached
// (copies.ts). Where IndexedDB is missing or refused (a private window), it lasts this visit.

const DB = "clod-offline";
export type StoreName = "outbox" | "copies";

let opening: Promise<IDBDatabase | null> | null = null;
const memory: Record<StoreName, Map<string, unknown>> = { outbox: new Map(), copies: new Map() };

function open(): Promise<IDBDatabase | null> {
  if (opening) return opening;
  opening = new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("outbox")) db.createObjectStore("outbox");
        if (!db.objectStoreNames.contains("copies")) db.createObjectStore("copies");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

function run<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return open().then(
    (db) =>
      new Promise<T | undefined>((resolve) => {
        if (!db) return resolve(undefined);
        try {
          const req = fn(db.transaction(store, mode).objectStore(store));
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      }),
  );
}

export async function idbGet<T>(store: StoreName, key: string): Promise<T | undefined> {
  if (!(await open())) return memory[store].get(key) as T | undefined;
  return run<T>(store, "readonly", (s) => s.get(key) as IDBRequest<T>);
}

export async function idbPut(store: StoreName, key: string, value: unknown): Promise<void> {
  if (!(await open())) return void memory[store].set(key, value);
  await run(store, "readwrite", (s) => s.put(value, key));
}

export async function idbDelete(store: StoreName, key: string): Promise<void> {
  if (!(await open())) return void memory[store].delete(key);
  await run(store, "readwrite", (s) => s.delete(key));
}

/** Every [key, value] in a store. */
export async function idbAll<T>(store: StoreName): Promise<[string, T][]> {
  const db = await open();
  if (!db) return [...memory[store]] as [string, T][];
  return new Promise((resolve) => {
    const out: [string, T][] = [];
    try {
      const req = db.transaction(store, "readonly").objectStore(store).openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return resolve(out);
        out.push([String(c.key), c.value as T]);
        c.continue();
      };
      req.onerror = () => resolve(out);
    } catch {
      resolve(out);
    }
  });
}
