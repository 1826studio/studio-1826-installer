const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../studio1826-passes.user.js'), 'utf8');
const code = source.slice(source.indexOf('  let avReloading = false;'), source.indexOf('  /** Пропуска на день `iso`'));
function worker({ status = 401, network = false, session = new Map(), values = new Map(), method = 'GET', background = false } = {}) {
  let reloads = 0, requests = 0;
  values.set('job', { id: 'test-job' }); session.set('s1826-job-id', 'test-job');
  const context = vm.createContext({
    location: { hostname: 'my.avanguard.pro', reload: () => reloads++ },
    background, Date, JSON, Number, Array, Promise, Error, AbortSignal,
    readSession: k => session.get(k), writeSession: (k, v) => session.set(k, v), JOB_KEY: 's1826-job-id',
    store: { get: async (k, fallback) => values.get(k) || fallback, set: async (k, v) => values.set(k, v) },
    accessToken: () => 'test-only', API_BASE: 'https://test.invalid/',
    setTimeout: fn => { fn(); },
    fetch: async () => { requests++; if (network) throw new Error('offline'); return { status, ok: status === 200, json: async () => ({ result: [] }) }; },
  });
  vm.runInContext(code + '\nthis.run = () => api("guests", {background, method: "' + method + '"});', context);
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

test('503 повторяет только GET один раз, POST не дублирует', async () => {
  for (const method of ['GET','POST']) {
    const w = worker({ status: 503, method });
    await assert.rejects(w.run(), { reloading: true });
    assert.equal(w.counts().requests, method === 'GET' ? 2 : 1);
  }
});

test('потерянный итог передаётся повторно без повторного вызова API', async () => {
  let writes = 0, result;
  const store = {
    get: async () => result || {},
    set: async (_, value) => { if (++writes === 2) result = value; }
  };
  const save = vm.runInNewContext(source.slice(source.indexOf('  async function saveWorkerResult'), source.indexOf('  let existingBusy')) + '\nsaveWorkerResult',
    { store, avReloading: false, sleep: async () => {} });
  await save({ id: 'test', confirmDelivery: true }, { done: true, results: [] });
  assert.equal(writes, 2);
  assert.equal(result.done, true);
});

test('сбой GM не выглядит как отсутствие активного задания или запроса остановки', async () => {
  const GM = { getValue: async () => { throw Error('disconnected'); } };
  const store = vm.runInNewContext(source.slice(source.indexOf('  const store ='), source.indexOf('  const safari =')) + '\nstore',
    { GM, setTimeout, clearTimeout, sleep: async () => {} });
  for (const key of ['job', 'stop:test', 'result:test', 'active:test'])
    await assert.rejects(store.get(key, false), { issue: 'storage' });
});

test('ошибка фонового запроса не перезагружает страницу с заданием', async () => {
  for (const status of [401, 503]) {
    const w = worker({ status, background: true });
    await assert.rejects(w.run(), { issue: status === 401 ? 'login' : 'server' });
    assert.equal(w.counts().reloads, 0);
    assert.equal(w.values.has('result:test-job'), false);
  }
});

test('неполный журнал нельзя использовать для подсчёта парковки или оформления', () => {
  const count = vm.runInNewContext(source.slice(source.indexOf('  function checkedPageCount'), source.indexOf('  async function parkingPages')) + '\ncheckedPageCount');
  const data = totalPages => ({ result: [{}], paginator: { totalPages } });
  assert.equal(count({ result: [] }, 1, 1), 1);
  assert.equal(count({ result: [], paginator: { totalPages: 0 } }, 1, 1), 1);
  assert.equal(count(data('3'), 2, 3), 3);
  for (const total of [-1, 1.5, 'err', 0, null]) assert.throws(() => count(data(total), 1, 1));
  assert.throws(() => count(data(2), 2, 3));
  assert.throws(() => count({ result: [] }, 2, 3));
});

test('зависшее чтение GM ограничено по времени, после восстановления читается команда остановки', async () => {
  let calls = 0;
  const GM = { getValue: () => ++calls === 1 ? new Promise(() => {}) : Promise.resolve(true) };
  const store = vm.runInNewContext(source.slice(source.indexOf('  const store ='), source.indexOf('  const safari =')) + '\nstore',
    { GM, setTimeout: fn => setTimeout(fn, 1), clearTimeout, sleep: async () => {} });
  assert.equal(await store.get('stop:test', false), true);
  assert.equal(calls, 2);
});
