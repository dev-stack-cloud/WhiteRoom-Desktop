import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { createUpdates } from '../src/updates.js';

function setup({ next = '1.0.1', enabled = true } = {}) {
  const updater = new EventEmitter();
  const calls = [];
  Object.assign(updater, {
    async checkForUpdates() {
      calls.push('check');
      updater.emit(next ? 'update-available' : 'update-not-available', { version: next ?? '1.0.0' });
    },
    async downloadUpdate() {
      calls.push('download');
      updater.emit('download-progress', { percent: 41.6 });
      updater.emit('update-downloaded', { version: next });
    },
    quitAndInstall: (...args) => calls.push(['install', ...args]),
  });
  const seen = [];
  const updates = createUpdates({ updater, version: '1.0.0', enabled, onChange: (state) => seen.push([state.phase, state.percent]) });
  return { updater, updates, calls, seen };
}

test('проверка, загрузка, установка по шагам', async () => {
  const { updates, calls, seen } = setup();
  assert.equal(updates.install().phase, 'idle');
  assert.equal((await updates.check()).phase, 'available');
  assert.equal((await updates.download()).phase, 'ready');
  assert.deepEqual(seen, [['checking', 0], ['available', 0], ['downloading', 0], ['downloading', 42], ['ready', 100]]);
  assert.equal((await updates.check()).phase, 'ready');
  assert.equal(updates.install().phase, 'installing');
  updates.install();
  await new Promise(setImmediate);
  assert.deepEqual(calls, ['check', 'download', ['install', true, true]]);
});

test('новой версии нет: скачивать нечего', async () => {
  const { updates, calls } = setup({ next: null });
  assert.equal((await updates.download()).phase, 'current');
  assert.deepEqual(calls, ['check']);
});

test('повреждённый файл не становится готовым к установке', async () => {
  const { updater, updates, calls } = setup();
  await updates.check();
  updater.downloadUpdate = async () => { throw Object.assign(new Error('sha512 checksum mismatch'), { code: 'ERR_CHECKSUM_MISMATCH' }); };
  const state = await updates.download();
  assert.equal(state.phase, 'error');
  assert.match(state.error, /целостности/);
  updates.install();
  assert.deepEqual(calls, ['check']);
});

test('нет сети и нет релизов', async () => {
  const { updater, updates } = setup();
  updater.checkForUpdates = async () => { throw new Error('net::ERR_INTERNET_DISCONNECTED'); };
  assert.match((await updates.check()).error, /Нет связи/);
  updater.checkForUpdates = async () => { throw Object.assign(new Error('x'), { code: 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' }); };
  assert.equal((await updates.check()).phase, 'current');
});

test('в режиме разработки обновления выключены', async () => {
  const { updates, calls } = setup({ enabled: false });
  assert.equal((await updates.check()).phase, 'disabled');
  assert.equal((await updates.download()).phase, 'disabled');
  assert.deepEqual(calls, []);
});
