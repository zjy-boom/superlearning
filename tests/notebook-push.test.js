import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

test('notification clicks open the saved exercise on the app origin; old and malformed notices open agreements', async () => {
  const worker = await readFile(new URL('../public/study-sw.js', import.meta.url), 'utf8');
  const listeners = {};
  let stored;
  const opened = [];
  const self = {
    location: new URL('https://workspace.example/study-sw.js'),
    addEventListener: (name, listener) => {
      listeners[name] = listener;
    },
    registration: {
      showNotification: async (_title, options) => {
        stored = options;
      },
    },
    clients: { matchAll: async () => [], openWindow: async (url) => opened.push(url) },
  };
  vm.runInNewContext(worker, { self, URL, URLSearchParams });
  async function event(name, fields) {
    let finished;
    listeners[name]({
      ...fields,
      waitUntil: (task) => {
        finished = task;
      },
    });
    await finished;
  }
  const exercise = {
    notebookId: '9431fbbf-bd75-4ee4-8b09-6d2e1855f1af',
    sectionId: '888d48dc-e62e-43d6-9f37-a3ec5caaae62',
  };
  await event('push', { data: { json: () => ({ body: '约好了', exercise }) } });
  await event('notificationclick', { notification: { data: stored.data, close() {} } });
  const expected =
    'https://workspace.example/companion.html#notebook=' +
    exercise.notebookId +
    '&section=' +
    exercise.sectionId +
    '&mode=quiz';
  assert.deepEqual(opened, [expected]);
  await event('notificationclick', { notification: { close() {} } });
  await event('notificationclick', {
    notification: {
      close() {},
      data: {
        exercise: { notebookId: 'https://elsewhere.example', sectionId: exercise.sectionId },
      },
    },
  });
  assert.equal(opened[1], 'https://workspace.example/companion.html#study');
  assert.equal(opened[2], opened[1]);
  const source = { documentId: 'a'.repeat(64), index: 3 };
  await event('push', { data: { json: () => ({ body: '约好了', source }) } });
  await event('notificationclick', { notification: { data: stored.data, close() {} } });
  assert.equal(
    opened[3],
    'https://workspace.example/companion.html#document=' + source.documentId + '&unit=3',
  );
  await event('notificationclick', {
    notification: { data: { source: { ...source, index: -1 } }, close() {} },
  });
  assert.equal(opened[4], opened[1]);
  let focused = false;
  self.clients.matchAll = async () => [
    {
      url: 'https://workspace.example/companion.html#study',
      navigate: async (url) => {
        assert.equal(url, expected);
        return {
          focus() {
            focused = true;
          },
        };
      },
    },
  ];
  await event('notificationclick', { notification: { close() {}, data: { exercise } } });
  assert.equal(focused, true);
  assert.equal(opened.length, 5);
  self.clients.matchAll = async () => [];
  await event('push', { data: { json: () => ({ agreementId: exercise.sectionId }) } });
  await event('notificationclick', { notification: { data: stored.data, close() {} } });
  assert.equal(
    opened.at(-1),
    'https://workspace.example/companion.html#agreement=' + exercise.sectionId,
  );
});
