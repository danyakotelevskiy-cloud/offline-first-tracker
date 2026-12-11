# Offline-first Трекер заявок и задач

Веб-приложение с архитектурой **Offline-first** на базе **IndexedDB**, очереди синхронизации **Outbox**, **Optimistic UI**, **Service Worker** (App Shell) и **Express REST API** с идемпотентностью по клиентскому `id` (`crypto.randomUUID()`).

## Структура проекта

- `server.js` — Express-сервер с раздачей `public/`, сохранением в `data/tasks.json` и идемпотентными маршрутами `GET`, `POST` (201/200 по `id`), `PATCH`, `DELETE` (204).
- `data/tasks.json` — серверное файловое хранилище задач.
- `public/db.js` — Promise-обёртка над IndexedDB (`offline-tracker-db`, хранилища `tasks` и `outbox`).
- `public/sync.js` — движок последовательной FIFO-синхронизации очереди `outbox` с защитой от гонки (`isSyncing`), подсчётом `retries` при сбое и обновлением статуса `synced`.
- `public/sw.js` — Service Worker для кэширования оболочки App Shell (`index.html`, `styles.css`, `app.js`, `db.js`, `sync.js`) без кэширования `/api/*`.
- `public/app.js` — Optimistic UI, обработчики `online`/`offline`, счётчик очереди и лог синхронизации.
- `public/index.html`, `public/styles.css` — интерфейс трекера.

## Запуск

```bash
npm install
npm start
```

Приложение откроется на `http://localhost:3000`.
Для режима разработки с автоперезапуском:

```bash
npm run dev
```

## Проверка сценариев

1. **Offline + перезагрузка (`F5`)**: включите `Offline` в DevTools → `Network`, создайте/измените/удалите задачи. Записи сохраняются в IndexedDB (`tasks` со статусом «Ожидает отправки», `outbox` копит операции в FIFO) и сохраняются после `F5`.
2. **Автосинхронизация**: снимите `Offline` — событие `online` автоматически запустит `syncOutbox()`, очередь обнулится, бейджи сменятся на «Синхронизировано», изменения запишутся в `data/tasks.json`.
3. **Идемпотентность**: повторный `POST /api/tasks` с тем же `id` возвращает `200 OK` с существующей записью без создания дубликата.
