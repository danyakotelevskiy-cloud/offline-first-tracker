const DB_NAME = 'offline-tracker-db';
const DB_VERSION = 1;

export function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('tasks')) {
        db.createObjectStore('tasks', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('outbox')) {
        db.createObjectStore('outbox', { keyPath: 'opId', autoIncrement: true });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function runStore(storeName, mode, action) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = action(store);

    let result;
    req.onsuccess = () => {
      result = req.result;
    };
    tx.oncomplete = () => {
      db.close();
      resolve(result);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || req.error);
    };
  });
}

// --- API для Object Store "tasks" ---

export async function getAllTasks() {
  const tasks = await runStore('tasks', 'readonly', (store) => store.getAll());
  return tasks.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
}

export function getTask(id) {
  return runStore('tasks', 'readonly', (store) => store.get(id));
}

export function putTask(task) {
  return runStore('tasks', 'readwrite', (store) => store.put(task));
}

export function deleteTaskLocal(id) {
  return runStore('tasks', 'readwrite', (store) => store.delete(id));
}

// Обновляем локальный кэш серверными задачами, не перезатирая локальные pending-записи
export async function replaceAllSyncedTasks(serverTasks, pendingDeleteIds = new Set()) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('tasks', 'readwrite');
    const store = tx.objectStore('tasks');
    const getReq = store.getAll();

    getReq.onsuccess = () => {
      const localTasks = getReq.result || [];
      const pendingLocalMap = new Map();

      for (const local of localTasks) {
        if (local.syncStatus === 'pending') {
          pendingLocalMap.set(local.id, local);
        } else {
          // Удаляем старые synced-записи перед записью актуального среза сервера
          store.delete(local.id);
        }
      }

      for (const serverTask of serverTasks) {
        if (pendingDeleteIds.has(serverTask.id) || pendingLocalMap.has(serverTask.id)) {
          continue;
        }
        store.put({
          ...serverTask,
          syncStatus: 'synced',
        });
      }
    };

    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || getReq.error);
    };
  });
}

// --- API для Object Store "outbox" ---

export function enqueueOp(op) {
  return runStore('outbox', 'readwrite', (store) => store.add(op));
}

export function getOutbox() {
  return runStore('outbox', 'readonly', (store) => store.getAll());
}

export function removeOp(opId) {
  return runStore('outbox', 'readwrite', (store) => store.delete(opId));
}

export function updateOp(op) {
  return runStore('outbox', 'readwrite', (store) => store.put(op));
}
