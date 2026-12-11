import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.join(__dirname, 'data');
const TASKS_FILE = path.join(DATA_DIR, 'tasks.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.json());
app.use(express.static(PUBLIC_DIR));

// Сериализуем запись в файл, чтобы конкурентные запросы не повредили JSON
let writeQueue = Promise.resolve();

async function ensureDataFile() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    await fs.access(TASKS_FILE);
  } catch {
    await fs.writeFile(TASKS_FILE, '[]\n', 'utf8');
  }
}

async function readTasks() {
  await ensureDataFile();
  const raw = await fs.readFile(TASKS_FILE, 'utf8');
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeTasks(tasks) {
  const payload = JSON.stringify(tasks, null, 2) + '\n';
  writeQueue = writeQueue.then(async () => {
    await ensureDataFile();
    await fs.writeFile(TASKS_FILE, payload, 'utf8');
  });
  return writeQueue;
}

app.get('/api/tasks', async (_req, res) => {
  try {
    const tasks = await readTasks();
    res.json(tasks);
  } catch (err) {
    res.status(500).json({ error: 'Failed to read tasks', details: err.message });
  }
});

app.post('/api/tasks', async (req, res) => {
  try {
    const { id, title, priority, done, updatedAt } = req.body || {};

    if (!id || typeof id !== 'string') {
      return res.status(400).json({ error: 'Task id (UUID) is required' });
    }
    if (!title || typeof title !== 'string' || !title.trim()) {
      return res.status(400).json({ error: 'Task title is required' });
    }

    const tasks = await readTasks();
    const existing = tasks.find((t) => t.id === id);

    // Идемпотентность: при повторном POST с тем же clientId возвращаем существующую запись (200)
    if (existing) {
      return res.status(200).json(existing);
    }

    const newTask = {
      id,
      title: title.trim(),
      priority: priority || 'medium',
      done: Boolean(done),
      updatedAt: updatedAt || new Date().toISOString(),
    };

    tasks.unshift(newTask);
    await writeTasks(tasks);
    return res.status(201).json(newTask);
  } catch (err) {
    return res.status(500).json({ error: 'Failed to create task', details: err.message });
  }
});

app.patch('/api/tasks/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { title, done, priority, updatedAt } = req.body || {};

    const tasks = await readTasks();
    const index = tasks.findIndex((t) => t.id === id);

    if (index === -1) {
      return res.status(404).json({ error: 'Task not found' });
    }

    const current = tasks[index];
    const updated = {
      ...current,
      title: typeof title === 'string' && title.trim() ? title.trim() : current.title,
      priority: priority !== undefined ? priority : current.priority,
      done: done !== undefined ? Boolean(done) : current.done,
      updatedAt: updatedAt || new Date().toISOString(),
    };

    tasks[index] = updated;
    await writeTasks(tasks);
    return res.status(200).json(updated);
  } catch (err) {
    return res.status(500).json({ error: 'Failed to update task', details: err.message });
  }
});

app.delete('/api/tasks/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const tasks = await readTasks();
    const filtered = tasks.filter((t) => t.id !== id);

    // Идемпотентность: если задача уже удалена, возвращаем 204 без ошибки
    if (filtered.length !== tasks.length) {
      await writeTasks(filtered);
    }
    return res.status(204).send();
  } catch (err) {
    return res.status(500).json({ error: 'Failed to delete task', details: err.message });
  }
});

export function startServer(port = PORT) {
  return app.listen(port, () => {
    console.log(`Offline-first tracker listening on http://localhost:${port}`);
  });
}

if (process.argv[1] === __filename) {
  startServer();
}

export { app };
