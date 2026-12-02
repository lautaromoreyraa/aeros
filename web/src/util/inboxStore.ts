import { type InboxAlert, addAlert, markAllRead, unreadCount } from "./alertInbox";

const DATABASE = "aeros-alerts";
const STORE = "inbox";
const KEY = "alerts";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("indexedDB open failed"));
  });
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = work(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("indexedDB request failed"));
    });
  } finally {
    db.close();
  }
}

export async function readInbox(): Promise<InboxAlert[]> {
  try {
    const value = await run<unknown>("readonly", (store) => store.get(KEY));
    return Array.isArray(value) ? (value as InboxAlert[]) : [];
  } catch {
    return [];
  }
}

async function writeInbox(list: InboxAlert[]): Promise<InboxAlert[]> {
  await run("readwrite", (store) => store.put(list, KEY));
  return list;
}

export async function saveAlert(alert: InboxAlert): Promise<InboxAlert[]> {
  return writeInbox(addAlert(await readInbox(), alert));
}

export async function readAll(): Promise<InboxAlert[]> {
  return writeInbox(markAllRead(await readInbox()));
}

export async function clearInbox(): Promise<void> {
  await writeInbox([]);
}

export { unreadCount };
