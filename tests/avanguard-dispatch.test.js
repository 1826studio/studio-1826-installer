'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(require.resolve('../studio1826-passes.user.js'), 'utf8');
const dispatch = source.slice(source.indexOf('  function protectWrite('), source.indexOf('  function passCount('));
const parking = { kind: 'parking', from: '2026-12-20', numbers: ['123'] };
const check = { kind: 'daily-passes', action: 'check', from: parking.from, labels: [] };
const create = { ...check, action: 'create' };

// Две страницы с общим GM-хранилищем. Исчезновение документа освобождает
// его Web Locks, но не даёт выполнить finally внутри прерванного задания.
function browser() {
  const values = new Map(), owners = new Map();
  function tab({ locks = true } = {}) {
    const owner = {};
    const close = () => {
      for (const [key, id] of owners) if (id === owner) owners.delete(key);
    };
    const navigator = locks ? { locks: { async request(key, options, fn) {
      assert.equal(options.ifAvailable, true);
      if (owners.has(key)) return fn(null);
      owners.set(key, owner);
      try { return await fn({ name: key }); } finally { close(); }
    } } } : {};
    const dialog = { tagName: 'DIALOG', open: true };
    const context = vm.createContext({
      navigator, safari: true, AV_PROTOCOL: 1, diagnostics: new Map([[dialog, {}]]),
      store: { get: async (k, fallback) => values.get(k) ?? fallback, set: async (k, v) => values.set(k, v) },
      sleep: () => new Promise(() => {}),
    });
    const run = vm.runInContext(dispatch + '\ndispatchOnce', context);
    return { start: () => run(parking, () => {}, dialog), close };
  }
  return { tab, values };
}

const tick = () => new Promise(resolve => setImmediate(resolve));
test('закрытие вкладки Битрикса освобождает расчёт без ожидания, живая вкладка защищена', async () => {
  const { tab, values } = browser();
  const first = tab(), second = tab();
  await Promise.race([first.start(), tick()]);
  const old = values.get('job').id;
  assert.ok(values.get('active:' + old));
  await assert.rejects(second.start(), { busy: true });
  assert.equal(values.get('job').id, old);
  first.close();
  await Promise.race([second.start(), tick()]);
  assert.notEqual(values.get('job').id, old);
});

test('старое чтение и расчёт без Web Locks освобождаются после трёх пропущенных сигналов', async () => {
  for (const previous of [parking, check]) {
    for (const locks of [true, false]) {
      const { tab, values } = browser();
      values.set('job', { ...previous, id: 'old', createdAt: Date.now() - 60000, taken: true });
      values.set('active:old', Date.now() - 5000);
      const page = tab({ locks });
      await assert.rejects(page.start(), { busy: true, message: /повторите через 10 с/ });
      values.set('active:old', Date.now() - 16000);
      await Promise.race([page.start(), tick()]);
      assert.notEqual(values.get('job').id, 'old');
    }
  }
});

test('незавершённое оформление и неизвестные задания сохраняют защиту две минуты', async () => {
  for (const previous of [create, {}, { ...parking, protocol: 2 }]) {
    const { tab, values } = browser();
    values.set('job', { ...previous, id: 'old', createdAt: Date.now() - 130000, taken: true });
    values.set('active:old', Date.now() - 90000);
    const page = tab();
    await assert.rejects(page.start(), { busy: true, message: /повторите через 30 с/ });
    assert.equal(values.get('job').id, 'old');
    values.set('active:old', Date.now() - 121000);
    await Promise.race([page.start(), tick()]);
    assert.notEqual(values.get('job').id, 'old');
    assert.equal(values.has('stop:old'), false);
  }
});

test('завершённое задание и отменённое чтение с запоздалым статусом не блокируют новый запуск', async () => {
  for (const previous of [parking, create]) {
    const { tab, values } = browser();
    values.set('job', { ...previous, id: 'old', createdAt: Date.now() });
    values.set('active:old', 0);
    values.set('result:old', { done: previous === create });
    await Promise.race([tab().start(), tick()]);
    assert.notEqual(values.get('job').id, 'old');
  }
});
