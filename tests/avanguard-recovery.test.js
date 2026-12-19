const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../studio1826-passes.user.js'), 'utf8');
const code = source.slice(source.indexOf('  let avReloading = false;'), source.indexOf('  /** Пропуска на день `iso`'));
function worker({ status = 401, network = false, session = new Map(), values = new Map(), method = 'GET' } = {}) {
  let reloads = 0, requests = 0;
  values.set('job', { id: 'test-job' }); session.set('s1826-job-id', 'test-job');
  const context = vm.createContext({
    location: { hostname: 'my.avanguard.pro', reload: () => reloads++ },
    Date, JSON, Number, Array, Promise, Error, AbortSignal,
    readSession: k => session.get(k), writeSession: (k, v) => session.set(k, v), JOB_KEY: 's1826-job-id',
    store: { get: async (k, fallback) => values.get(k) || fallback, set: async (k, v) => values.set(k, v) },
    accessToken: () => 'test-only', API_BASE: 'https://test.invalid/',
    setTimeout: fn => { fn(); },
    fetch: async () => { requests++; if (network) throw new Error('offline'); return { status, ok: status === 200, json: async () => ({ result: [] }) }; },
  });
  vm.runInContext(code + '\nthis.run = () => api("guests", {method: "' + method + '"});', context);
  return { run: context.run, values, session, counts: () => ({ reloads, requests }) };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
test('устаревшая сессия обновляет вкладку и сохраняет задание для продолжения чтения', async () => {
  const w = worker(); await assert.rejects(w.run(), { reloading: true }); await tick();
  assert.deepEqual(w.counts(), { reloads: 1, requests: 1 });
  assert.equal(w.values.get('result:test-job').done, false);
  assert.match(w.values.get('result:test-job').stage, /Перезагружаю/);
});
test('обрыв POST обновляет вкладку, останавливает задание и не повторяет запись', async () => {
  const w = worker({ network: true, method: 'POST' }); await assert.rejects(w.run(), { reloading: true }); await tick();
  assert.deepEqual(w.counts(), { reloads: 1, requests: 1 });
  assert.equal(w.values.get('result:test-job').done, true);
  assert.match(w.values.get('result:test-job').error, /результат последней записи/);
});
test('после двух обновлений за две минуты прекращает автоматические попытки', async () => {
  const session = new Map([['s1826-reloads', JSON.stringify([Date.now() - 1000, Date.now() - 500])]]);
  const w = worker({ session });
  await assert.rejects(w.run(), /Не удалось восстановить связь/);
  assert.equal(w.counts().reloads, 0);
});
test('успешный запрос не обновляет страницу', async () => {
  const w = worker({ status: 200 }); await w.run();
  assert.equal(w.counts().reloads, 0);
});
