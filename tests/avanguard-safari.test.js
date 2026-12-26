'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync(require.resolve('../studio1826-passes.user.js'), 'utf8');
const parts = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)));
const code = parts("  const VERSION =", "  if (typeof module !== 'undefined'") +
  parts('  const safari =', '  async function openBackgroundTab(') +
  parts('  let previewCache;', '  function showWait(') +
  parts('  function protectWrite(', '  let dailyPassBusy =') +
  '\n({runDayPassJob, dispatchJob, offerDiagnostic, diagnostics})';

// Служебные вкладки и API имитируем в памяти. Часы управляемые, запросов к сайтам нет.
function setup() {
  let now = Date.now(), reads = 0, writes = 0;
  const values = new Map(), guests = [];
  const job = { id: 'test', kind: 'daily-passes', from: '2026-12-21', action: 'create',
    labels: ['Тестовый Посетитель'], target: 'new' };
  const advance = ms => { now += ms; };
  const beat = () => values.set('active:test', now);
  const add = () => guests.push({ name: job.labels[0], id: 1,
    dateStart: '2026-12-20T21:00:00Z', dateFinish: '2026-12-21T20:59:59Z' });
  values.set('job', job);
  beat();
  const env = {
    Date: class extends Date { static now() { return now; } },
    navigator: { userAgent: 'Version/27 Safari/605.1.15', onLine: true },
    location: { hostname: '1826studio.bitrix24.ru' },
    store: { get: async (k, fallback) => values.get(k) ?? fallback, set: async (k, v) => values.set(k, v) },
    onGuestsPage: () => true, accountId: () => 'test',
    sleep: async ms => { advance(ms); env.onSleep?.(); }, setTimeout: () => {},
    parkingPages: async (path, params, report) => {
      await report(1, 1);
      reads++;
      env.onRead?.(reads);
      return guests.slice();
    },
    api: async (path, opts) => { assert.equal(opts.method, 'POST'); writes++; add(); return { result: 1 }; }
  };
  const api = vm.runInNewContext(code, env);
  return { env, api, job, values, advance, beat, add, counts: () => [reads, writes],
    run: () => api.runDayPassJob(job, async () => {}) };
}

test('Safari после паузы ждёт Битрикс, обновляет список и отправляет один раз', async () => {
  const w = setup();
  w.env.onRead = n => { if (n === 2) w.advance(32000); };
  w.env.onSleep = w.beat;
  assert.equal((await w.run()).results[0].status, 'created');
  assert.deepEqual(w.counts(), [4, 1]);
});

test('пропуск, появившийся во время паузы, повторно не оформляется', async () => {
  const w = setup();
  w.advance(32000);
  w.env.onSleep = () => { w.beat(); w.add(); };
  assert.equal((await w.run()).results[0].status, 'existing');
  assert.deepEqual(w.counts(), [3, 0]);
});

test('закрытие, остановка, смена задания и отсутствие сигнала блокируют запись', async () => {
  for (const mode of ['closed', 'stopped', 'changed', 'timeout']) {
    const w = setup();
    w.advance(32000);
    w.env.onSleep = () => {
      if (mode === 'closed') w.values.set('active:test', 0);
      if (mode === 'stopped') w.values.set('stop:test', true);
      if (mode === 'changed') w.values.set('job', { id: 'other' });
    };
    assert.equal((await w.run()).results[0].status, 'error');
    assert.equal(w.counts()[1], 0);
  }
});

test('после пропажи ответа проверяем задержку списка только чтением', async () => {
  for (const visibleAfter of [1, 2, 3, 4]) {
    const w = setup();
    Object.assign(w.job, { action: 'check', verifyOnly: true });
    w.env.onRead = n => { if (n === visibleAfter) w.add(); };
    assert.equal((await w.run()).results[0].status, visibleAfter <= 3 ? 'existing' : 'missing');
    assert.deepEqual(w.counts(), [Math.min(visibleAfter, 3), 0]);
  }
  const w = setup();
  w.job.verifyOnly = true;
  await assert.rejects(w.run(), /только для чтения/);
  assert.deepEqual(w.counts(), [0, 0]);
});

function dialogMock(w) {
  const el = () => ({ style: {}, setAttribute() {}, append() {}, prepend() {}, remove() {} });
  w.env.document = { createElement: el };
  w.values.clear();
  return { ...el(), isConnected: true, tagName: 'DIALOG', open: true,
    querySelector: s => s.includes('footer') ? el() : null };
}

test('после пробуждения Битрикс обновляет сигнал до отмены работающей вкладки', async () => {
  const w = setup(), panel = dialogMock(w), actions = [];
  let slept = false;
  w.env.openBackgroundTab = async () => {
    const job = w.values.get('job');
    actions.push(job.action);
    w.values.set('result:' + job.id, { done: false, stage: 'Чтение' });
    return { closed: false };
  };
  w.env.onSleep = () => {
    if (!slept) { slept = true; w.advance(32000); return; }
    const job = w.values.get('job');
    if (w.env.Date.now() - w.values.get('active:' + job.id) < 1000)
      w.values.set('result:' + job.id, { done: true, results: [{ status: 'created' }] });
  };
  const out = await w.api.dispatchJob(w.job, () => {}, panel);
  assert.equal(out.results[0].status, 'created');
  assert.deepEqual(actions, ['create']);
});

test('при пустой сверке отчёт различает причины, данные пропуска в JSON не попадают', async () => {
  for (const reason of ['response_timeout', 'tab_closed', 'login', 'connection', 'server', 'reload']) {
    const w = setup(), panel = dialogMock(w), actions = [];
    let report;
    w.env.JSON = { stringify(data) { report = JSON.stringify(data); return report; } };
    w.env.openBackgroundTab = async () => {
      const job = w.values.get('job');
      actions.push(job.action);
      const key = 'result:' + job.id;
      if (job.action === 'check') {
        w.values.set(key, { done: true, ...await w.api.runDayPassJob(job, async () => {}) });
      } else if (['response_timeout', 'tab_closed'].includes(reason)) {
        w.values.set(key, { done: false, stage: job.labels[0] });
      } else {
        w.values.set(key, { done: true, error: 'PRIVATE', verify: true, writeAttempted: true, issue: reason });
      }
      return { closed: reason === 'tab_closed' };
    };
    const out = await w.api.dispatchJob(w.job, () => {}, panel);
    assert.equal(out.results[0].status, 'error');
    assert.deepEqual(actions, ['create', 'check']);
    w.api.offerDiagnostic(panel, 'unconfirmed');
    const data = JSON.parse(report);
    assert.equal(data.recoveryReason, reason);
    assert.equal(data.phase, 'verify');
    assert.equal(data.acknowledged, true);
    assert.equal(data.writeAttempted, ['response_timeout', 'tab_closed'].includes(reason) ? null : true);
    assert.equal(data.requested, 1);
    assert.equal(data.confirmed, 0);
    assert.doesNotMatch(report, /Тестовый|PRIVATE|daily-passes-/);
  }
});

test('подсказка переводит в ту же вкладку, не открывает дубль и исчезает после прогресса', async () => {
  const w = setup(), panel = dialogMock(w);
  let hint, focused = 0, opened = 0;
  panel.querySelector = s => s.includes('footer') ? { prepend() {} } :
    s.includes('status') ? { after(el) { hint = el; } } : null;
  w.env.document.createElement = () => ({
    style: {}, children: [], setAttribute() {}, append(el) { this.children.push(el); },
    remove() { this.removed = true; }
  });
  w.env.openBackgroundTab = async () => {
    opened++;
    w.values.set('result:' + w.values.get('job').id, { stage: 'Чтение' });
    return { focus() { focused++; } };
  };
  w.env.onSleep = () => {
    if (!hint) return;
    const key = 'result:' + w.values.get('job').id;
    if (hint.removed) { w.values.set(key, { done: true, results: [] }); return; }
    const button = hint.children[1];
    assert.equal(button.textContent, 'Перейти в Авангард');
    button.onclick();
    w.values.set(key, { stage: 'Проверка', at: w.env.Date.now() });
  };
  const messages = [];
  await w.api.dispatchJob(w.job, msg => messages.push(msg), panel);
  assert.ok(messages.includes('Жду ответ Авангарда…'));
  assert.ok(hint.removed);
  assert.deepEqual([opened, focused], [1, 1]);
});

test('живой Авангард отвечает через 38 секунд без прерывания и второго окна', async () => {
  const w = setup(), panel = dialogMock(w);
  let opened = 0;
  w.env.openBackgroundTab = async () => {
    opened++;
    w.values.set('result:' + w.values.get('job').id, { stage: 'Оформляю' });
    return { closed: false };
  };
  w.env.onSleep = () => {
    const job = w.values.get('job'), now = w.env.Date.now();
    w.values.set('pulse:' + job.id, now);
    if (now - job.createdAt > 38000)
      w.values.set('result:' + job.id, { done: true, results: [{ status: 'created' }] });
  };
  assert.equal((await w.api.dispatchJob(w.job, () => {}, panel)).results[0].status, 'created');
  assert.equal(opened, 1);
  assert.equal([...w.values.keys()].some(k => k.startsWith('stop:')), false);
});

test('живой сигнал без результата ограничен минутой, затем только сверка двух пропусков', async () => {
  const w = setup(), panel = dialogMock(w), actions = [];
  w.job.labels.push('Второй Гость');
  w.add();
  w.env.openBackgroundTab = async () => {
    const job = w.values.get('job');
    actions.push(job.action);
    if (job.action === 'create') {
      w.values.set('write:' + job.id, true);
      w.values.set('result:' + job.id, { stage: 'Оформляю' });
    } else {
      w.values.set('result:' + job.id, { done: true, ...await w.api.runDayPassJob(job, async () => {}) });
    }
    return { closed: false };
  };
  w.env.onSleep = () => w.values.set('pulse:' + w.values.get('job').id, w.env.Date.now());
  const out = await w.api.dispatchJob(w.job, () => {}, panel);
  assert.deepEqual(actions, ['create', 'check']);
  assert.deepEqual(Array.from(out.results, r => r.status), ['existing', 'error']);
  const trace = w.api.diagnostics.get(panel);
  assert.ok(trace.beforeVerifyMs >= 60000 && trace.beforeVerifyMs < 61000);
  assert.equal(trace.writeAttempted, true);
  assert.equal(trace.confirmed, 1);
  assert.equal(w.counts()[1], 0);
});
