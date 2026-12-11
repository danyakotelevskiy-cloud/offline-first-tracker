import {
  deleteTaskLocal,
  enqueueOp,
  getAllTasks,
  getOutbox,
  getTask,
  putTask,
  replaceAllSyncedTasks,
} from './db.js';
import { isSyncInProgress, syncOutbox } from './sync.js';

const netBadgeEl = document.getElementById('net-badge');
const outboxCountEl = document.getElementById('outbox-count');
const syncBtnEl = document.getElementById('sync-btn');
const taskFormEl = document.getElementById('task-form');
const taskTitleInputEl = document.getElementById('task-title');
const taskPrioritySelectEl = document.getElementById('task-priority');
const tasksListEl = document.getElementById('tasks-list');
const syncLogEl = document.getElementById('sync-log');

const PRIORITY_LABELS = {
  high: 'Высокий',
  medium: 'Средний',
  low: 'Низкий',
};

const logEntries = [];

function formatTime(date = new Date()) {
  return date.toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function addLog(message, level = 'info') {
  logEntries.unshift({
    time: formatTime(),
    message,
    level,
  });
  if (logEntries.length > 30) {
    logEntries.length = 30;
  }
  renderLog();
}

function renderLog() {
  if (logEntries.length === 0) {
    syncLogEl.innerHTML = '<li class="log-empty">Событий пока нет.</li>';
    return;
  }

  syncLogEl.innerHTML = logEntries
    .map(
      (entry) =>
        `<li class="log-item log-${entry.level}"><span class="log-time">${entry.time}</span> — ${escapeHtml(entry.message)}</li>`
    )
    .join('');
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function updateNetworkStatusUI() {
  const online = navigator.onLine;
  netBadgeEl.textContent = online ? 'Онлайн' : 'Офлайн';
  netBadgeEl.className = online ? 'badge badge-online' : 'badge badge-offline';
  syncBtnEl.disabled = isSyncInProgress();
}

async function renderStateFromDB() {
  const [tasks, outbox] = await Promise.all([getAllTasks(), getOutbox()]);
  outboxCountEl.textContent = String(outbox.length);
  syncBtnEl.disabled = isSyncInProgress();

  if (tasks.length === 0) {
    tasksListEl.innerHTML =
      '<div class="empty-state">Задач пока нет. Создайте первую заявку выше — она сохранится даже без интернета.</div>';
    return;
  }

  tasksListEl.innerHTML = tasks
    .map((task) => {
      const isSynced = task.syncStatus === 'synced';
      const statusBadgeClass = isSynced ? 'badge-synced' : 'badge-pending';
      const statusText = isSynced ? 'Синхронизировано' : 'Ожидает отправки';
      const priorityLabel = PRIORITY_LABELS[task.priority] || task.priority;
      const formattedDate = new Date(task.updatedAt).toLocaleString('ru-RU');

      return `
        <article class="task-card ${task.done ? 'task-done' : ''}" data-id="${escapeHtml(task.id)}">
          <label class="task-check-wrap">
            <input type="checkbox" class="task-toggle" ${task.done ? 'checked' : ''} />
            <span class="task-title">${escapeHtml(task.title)}</span>
          </label>
          <div class="task-meta">
            <span class="badge priority-${escapeHtml(task.priority)}">${escapeHtml(priorityLabel)}</span>
            <span class="badge ${statusBadgeClass}">${statusText}</span>
            <span class="task-date">${escapeHtml(formattedDate)}</span>
            <button type="button" class="btn btn-danger btn-sm task-delete">Удалить</button>
          </div>
        </article>
      `;
    })
    .join('');
}

async function pullServerTasks() {
  if (!navigator.onLine) {
    return;
  }

  try {
    const response = await fetch('/api/tasks');
    if (!response.ok) {
      return;
    }
    const serverTasks = await response.json();
    const outbox = await getOutbox();
    const pendingDeleteIds = new Set(
      outbox.filter((op) => op.type === 'DELETE').map((op) => op.taskId)
    );
    await replaceAllSyncedTasks(serverTasks, pendingDeleteIds);
    await renderStateFromDB();
  } catch {
    // Если сервер недоступен — остаёмся на локальных данных IndexedDB
  }
}

async function runSync({ pullAfter = false } = {}) {
  if (!navigator.onLine) {
    addLog('Синхронизация отложена: устройство в режиме Офлайн.', 'warn');
    updateNetworkStatusUI();
    return;
  }

  updateNetworkStatusUI();
  const result = await syncOutbox({
    onProgress: renderStateFromDB,
    onLog: addLog,
  });
  updateNetworkStatusUI();
  await renderStateFromDB();

  if (pullAfter && !result.skipped && result.errorCount === 0) {
    await pullServerTasks();
  }
}

// --- Обработчики событий UI ---

taskFormEl.addEventListener('submit', async (event) => {
  event.preventDefault();
  const title = taskTitleInputEl.value.trim();
  const priority = taskPrioritySelectEl.value;

  if (!title) {
    return;
  }

  const newTask = {
    id: crypto.randomUUID(),
    title,
    priority,
    done: false,
    updatedAt: new Date().toISOString(),
    syncStatus: 'pending',
  };

  await putTask(newTask);
  await enqueueOp({
    type: 'CREATE',
    taskId: newTask.id,
    payload: newTask,
    createdAt: Date.now(),
    retries: 0,
  });

  taskTitleInputEl.value = '';
  const modeLabel = navigator.onLine ? 'Онлайн' : 'Офлайн';
  addLog(`${modeLabel}: операция CREATE добавлена в очередь («${newTask.title}»).`, 'info');

  await renderStateFromDB();

  if (navigator.onLine) {
    await runSync();
  }
});

tasksListEl.addEventListener('change', async (event) => {
  const checkbox = event.target.closest('.task-toggle');
  if (!checkbox) {
    return;
  }

  const card = checkbox.closest('.task-card');
  const taskId = card?.dataset.id;
  if (!taskId) {
    return;
  }

  const existingTask = await getTask(taskId);
  if (!existingTask) {
    return;
  }

  const updatedTask = {
    ...existingTask,
    done: checkbox.checked,
    updatedAt: new Date().toISOString(),
    syncStatus: 'pending',
  };

  await putTask(updatedTask);
  await enqueueOp({
    type: 'UPDATE',
    taskId: updatedTask.id,
    payload: updatedTask,
    createdAt: Date.now(),
    retries: 0,
  });

  const modeLabel = navigator.onLine ? 'Онлайн' : 'Офлайн';
  addLog(`${modeLabel}: операция UPDATE добавлена в очередь («${updatedTask.title}»).`, 'info');

  await renderStateFromDB();

  if (navigator.onLine) {
    await runSync();
  }
});

tasksListEl.addEventListener('click', async (event) => {
  const deleteBtn = event.target.closest('.task-delete');
  if (!deleteBtn) {
    return;
  }

  const card = deleteBtn.closest('.task-card');
  const taskId = card?.dataset.id;
  if (!taskId) {
    return;
  }

  const existingTask = await getTask(taskId);
  await deleteTaskLocal(taskId);
  await enqueueOp({
    type: 'DELETE',
    taskId,
    payload: null,
    createdAt: Date.now(),
    retries: 0,
  });

  const modeLabel = navigator.onLine ? 'Онлайн' : 'Офлайн';
  const titleHint = existingTask ? ` («${existingTask.title}»)` : '';
  addLog(`${modeLabel}: операция DELETE добавлена в очередь${titleHint}.`, 'info');

  await renderStateFromDB();

  if (navigator.onLine) {
    await runSync();
  }
});

syncBtnEl.addEventListener('click', async () => {
  await runSync({ pullAfter: true });
});

window.addEventListener('online', async () => {
  updateNetworkStatusUI();
  addLog('Сеть восстановлена: запуск автоматической синхронизации...', 'info');
  await runSync({ pullAfter: true });
});

window.addEventListener('offline', () => {
  updateNetworkStatusUI();
  addLog('Соединение потеряно: приложение перешло в режим Офлайн.', 'warn');
});

async function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    try {
      await navigator.serviceWorker.register('/sw.js');
    } catch (err) {
      addLog(`Не удалось зарегистрировать Service Worker: ${err.message}`, 'warn');
    }
  }
}

async function init() {
  updateNetworkStatusUI();
  renderLog();

  // 1. Сначала мгновенно показываем локальные данные из IndexedDB
  await renderStateFromDB();
  addLog(
    `Инициализация завершена (${navigator.onLine ? 'Онлайн' : 'Офлайн'}). Данные загружены из IndexedDB.`,
    'info'
  );

  // 2. Регистрируем Service Worker для офлайн-кэша App Shell
  await registerServiceWorker();

  // 3. При наличии сети сначала отправляем outbox, затем подтягиваем серверные данные
  if (navigator.onLine) {
    await runSync({ pullAfter: true });
  }
}

init();
