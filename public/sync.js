import {
  getOutbox,
  getTask,
  putTask,
  removeOp,
  updateOp,
} from './db.js';

let isSyncing = false;

export function isSyncInProgress() {
  return isSyncing;
}

async function sendOperationToServer(op) {
  let url = '/api/tasks';
  let method = 'POST';
  let body = null;

  if (op.type === 'CREATE') {
    url = '/api/tasks';
    method = 'POST';
    body = JSON.stringify({
      id: op.taskId,
      title: op.payload.title,
      priority: op.payload.priority,
      done: op.payload.done,
      updatedAt: op.payload.updatedAt,
    });
  } else if (op.type === 'UPDATE') {
    url = `/api/tasks/${encodeURIComponent(op.taskId)}`;
    method = 'PATCH';
    body = JSON.stringify({
      title: op.payload.title,
      priority: op.payload.priority,
      done: op.payload.done,
      updatedAt: op.payload.updatedAt,
    });
  } else if (op.type === 'DELETE') {
    url = `/api/tasks/${encodeURIComponent(op.taskId)}`;
    method = 'DELETE';
  } else {
    return { status: 'logical_error', httpStatus: 400, message: `Неизвестный тип операции: ${op.type}` };
  }

  try {
    const response = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body,
    });

    if (response.ok) {
      return { status: 'ok', httpStatus: response.status };
    }

    if (response.status >= 500) {
      return {
        status: 'network_error',
        httpStatus: response.status,
        message: `Ошибка сервера ${response.status}`,
      };
    }

    return {
      status: 'logical_error',
      httpStatus: response.status,
      message: `Клиентская ошибка HTTP ${response.status}`,
    };
  } catch (err) {
    return {
      status: 'network_error',
      httpStatus: 0,
      message: err?.message || 'Сетевая ошибка',
    };
  }
}

export async function syncOutbox({ onProgress, onLog } = {}) {
  if (isSyncing || !navigator.onLine) {
    return {
      skipped: true,
      reason: isSyncing ? 'already_syncing' : 'offline',
      sentCount: 0,
      errorCount: 0,
    };
  }

  isSyncing = true;
  let sentCount = 0;
  let errorCount = 0;

  try {
    const queue = await getOutbox();
    if (queue.length === 0) {
      return { skipped: false, sentCount: 0, errorCount: 0 };
    }

    for (const op of queue) {
      const outcome = await sendOperationToServer(op);

      if (outcome.status === 'network_error') {
        errorCount += 1;
        const updatedOp = {
          ...op,
          retries: (op.retries || 0) + 1,
          lastAttemptAt: new Date().toISOString(),
          lastError: outcome.message,
        };
        await updateOp(updatedOp);
        if (onLog) {
          onLog(
            `Сбой сети при ${op.type} (${outcome.message}), попытка #${updatedOp.retries}. Очередь остановлена (FIFO).`,
            'error'
          );
        }
        // Прерываем цикл при сетевой/5xx ошибке, чтобы сохранить порядок FIFO
        break;
      }

      if (outcome.status === 'logical_error') {
        errorCount += 1;
        await removeOp(op.opId);
        if (onLog) {
          onLog(
            `Логическая ошибка при ${op.type} (${outcome.message}) — операция снята с очереди.`,
            'warn'
          );
        }
        if (onProgress) {
          await onProgress();
        }
        continue;
      }

      // Успешная операция (2xx)
      await removeOp(op.opId);
      sentCount += 1;

      if (op.type !== 'DELETE') {
        const remainingQueue = await getOutbox();
        const hasNewerOpsForTask = remainingQueue.some(
          (laterOp) => laterOp.taskId === op.taskId
        );

        if (!hasNewerOpsForTask) {
          const localTask = await getTask(op.taskId);
          if (localTask) {
            await putTask({
              ...localTask,
              syncStatus: 'synced',
            });
          }
        }
      }

      if (onProgress) {
        await onProgress();
      }
    }

    if (onLog && (sentCount > 0 || errorCount > 0)) {
      onLog(
        `Синхронизация завершена: отправлено ${sentCount} операц., ошибок ${errorCount}.`,
        errorCount === 0 ? 'success' : 'warn'
      );
    }

    return { skipped: false, sentCount, errorCount };
  } finally {
    isSyncing = false;
  }
}
