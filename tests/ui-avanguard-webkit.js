'use strict';
const assert = require('node:assert/strict');
const { webkit } = require('playwright');
const source = require('node:fs').readFileSync(require.resolve('../studio1826-passes.user.js'), 'utf8');
(async () => {
  const browser = await webkit.launch();
  try {
    const context = await browser.newContext();
    const url = 'https://my.avanguard.pro/account/354/guests';
    const day = '2027-01-03';
    let expired = false, existingGuest = false;
    const calls = [], errors = [];
    context.on('page', p => p.on('pageerror', e => errors.push(String(e))));
    await context.route('**/*', async route => {
      const req = route.request();
      if (!req.url().startsWith('https://api.avanguard.pro/')) return route.fulfill({ contentType: 'text/html', body: '<body>Test</body>' });
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization' };
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const page = new URL(req.url()).searchParams.get('pageIndex');
      if (page) {
        calls.push(req.method());
        if (expired) return route.fulfill({ status: 401, headers });
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      const result = existingGuest
        ? [{ id: 1, name: 'Тестовый Гость', dateStart: '2027-01-02T21:00:00Z', dateFinish: '2027-01-03T20:59:59Z' }] : [];
      return route.fulfill({ headers, json: { result, paginator: { totalPages: 2 } } });
    });
    const holder = await context.newPage();
    await holder.goto(url);
    await holder.evaluate(day => new Promise(resolve => {
      navigator.locks.request('s1826-passes-354-' + day, () => new Promise(release => { window.release = release; resolve(true); }));
    }), day);
    async function run(id, action, resource) {
      const p = await context.newPage();
      await p.goto(url + '#s1826-job=' + id);
      await p.evaluate(async ({ id, action, day, resource }) => {
        localStorage.setItem('access_token', 'TEST_ONLY');
        const values = { job: { id, kind: 'daily-passes', from: day, labels: ['Тестовый Гость'], action, target: 'new', createdAt: Date.now() } };
        window.states = [];
        window.GM = { getValue: async (k,d) => values[k] ?? d, setValue: async (k,v) => {
          values[k] = v;
          if (k === 'result:' + id) window.states.push(v);
        } };
        if (resource) await fetch('https://api.avanguard.pro/api/guests?initial=1').then(r => r.json());
      }, { id, action, day, resource });
      await p.addScriptTag({ content: source });
      if (expired) {
        await p.waitForFunction(() => window.states.some(s => s.stage?.includes('Перезагружаю')), null, { timeout: 4000 });
        const free = await holder.evaluate(day => navigator.locks.request('s1826-passes-354-' + day, { ifAvailable: true }, lock => !!lock), day);
        assert.equal(free, true, 'освобождает оформление до перезагрузки');
        const states = await p.evaluate(() => window.states);
        await p.close();
        return states;
      }
      try { await p.waitForFunction(() => window.states.some(s => s.done), null, { timeout: 4500 }); }
      finally { console.log(id, await p.evaluate(() => window.states.map(s => s.error || s.stage || 'done'))); }
      return p.evaluate(() => window.states);
    }
    const locked = await run('locked', 'create', true);
    assert.match(locked.at(-1).error, /другой вкладке/);
    assert.equal(calls.length, 0);
    await holder.evaluate(() => window.release());
    const loaded = await run('cached', 'check', false);
    assert.equal(loaded.at(-1).results[0].status, 'missing');
    assert.ok(loaded.some(s => /2 из 2/.test(s.stage)));
    assert.deepEqual(calls, ['GET','GET']);
    // Менеджер не вернул Bitrix объект вкладки. Проверяем реальное закрытие в WebKit.
    existingGuest = true;
    const popupEvent = holder.waitForEvent('popup', { timeout: 5000 });
    await holder.evaluate(url => { window.open(url + '#s1826-job=auto', '_blank'); }, url);
    const popup = await popupEvent;
    await popup.waitForLoadState();
    await popup.evaluate(day => {
      const job = { id: 'auto', kind: 'daily-passes', from: day, labels: ['Тестовый Гость'], action: 'create', target: 'new', createdAt: Date.now() };
      window.GM = {
        getValue: async (k,d) => k === 'job' ? job : d,
        setValue: async (k,v) => { if (k === 'result:auto' && v.done) localStorage.setItem('saved', JSON.stringify(v)); }
      };
    }, day);
    const closed = popup.waitForEvent('close', { timeout: 7000 });
    await popup.addScriptTag({ content: source });
    await closed;
    const saved = await holder.evaluate(() => JSON.parse(localStorage.getItem('saved')));
    assert.equal(saved.results[0].status, 'existing');
    assert.equal(holder.isClosed(), false);
    assert.deepEqual(calls.splice(2), ['GET', 'GET']);
    expired = true;
    const recovery = await run('expired', 'create', true);
    assert.equal(recovery.at(-1).done, false);
    assert.deepEqual(calls, ['GET','GET','GET']);
    assert.deepEqual(errors, []);
    console.log('PASS: no lock wait, cache fallback, pages and session recovery without POST');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
