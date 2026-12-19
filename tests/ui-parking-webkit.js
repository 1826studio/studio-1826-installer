'use strict';
const assert = require('node:assert/strict');
const { webkit } = require('playwright');
(async () => {
  const browser = await webkit.launch();
  try {
    const context = await browser.newContext();
    const store = new Map(), popups = [], methods = [], errors = [];
    await context.exposeBinding('retrieve', (_, key, fallback) => store.get(key) ?? fallback);
    await context.exposeBinding('persist', (_, key, value) => { store.set(key, value); });
    await context.addInitScript(() => {
      window.GM = { getValue: window.retrieve, setValue: window.persist };
      if (location.hostname === 'my.avanguard.pro') localStorage.setItem('access_token', 'TEST_ONLY');
    });
    await context.addInitScript({ path: require.resolve('../studio1826-passes.user.js') });
    context.on('page', p => p.on('pageerror', e => errors.push(e.message)));
    await context.route('**/*', route => {
      const req = route.request();
      if (!req.url().startsWith('https://api.avanguard.pro/')) return route.fulfill({ contentType: 'text/html', body: '<body></body>' });
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type' };
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      methods.push(req.method());
      const result = req.url().includes('/log/access?') ? [
        { entity: { id: 1 }, time: '2025-12-19T07:00:00+03:00', event: 21 },
        { entity: { id: 1 }, time: '2025-12-19T08:16:00+03:00', event: 22 }
      ] : [{ id: 1, carNumber: 'A123BC', carRegion: '777' }];
      return route.fulfill({ headers, json: { result } });
    });
    const page = await context.newPage();
    page.on('popup', p => popups.push(p));
    page.setDefaultTimeout(7500);
    await page.goto('https://1826studio.bitrix24.ru/marketplace/app/129/');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('s1826-parking-request', {
      detail: JSON.stringify({ comment: 'А123ВС777', day: '2025-12-19' })
    })));
    assert.equal(popups.length, 0);
    await page.getByText('Подтвердить и рассчитать').click();
    await page.getByText('Открыть Авангард').waitFor();
    assert.equal(popups.length, 0);
    assert.equal(context.pages().length, 1);
    const worker = await context.newPage();
    await worker.goto('https://my.avanguard.pro/account/354/guests');
    await page.locator('.s-payout').filter({ hasText: '300 ₽' }).waitFor();
    assert.equal(store.get('job').target, 'existing');
    assert.equal(popups.length, 0);
    assert.equal(worker.isClosed(), false);
    await page.getByText('Закрыть', { exact: true }).click();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('s1826-parking-request', {
      detail: JSON.stringify({ comment: 'А123ВС777', day: '2025-12-19' })
    })));
    await page.getByText('Подтвердить и рассчитать').click();
    await page.locator('.s-payout').filter({ hasText: '300 ₽' }).waitFor();
    assert.equal(worker.isClosed(), false);
    assert.equal(context.pages().length, 2);
    assert.deepEqual(methods, ['GET', 'GET', 'GET', 'GET']);
    await page.getByText('Закрыть', { exact: true }).click();
    store.set('job', { id: 'busy', createdAt: Date.now() });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('s1826-parking-request', {
      detail: JSON.stringify({ comment: 'А123ВС777', day: '2025-12-19' })
    })));
    await page.getByText('Подтвердить и рассчитать').click();
    await page.getByText('Авангард выполняет предыдущее задание', { exact: false }).waitFor();
    assert.equal(store.get('job').id, 'busy');
    assert.equal(popups.length, 0);
    assert.deepEqual(methods, ['GET', 'GET', 'GET', 'GET']);
    assert.deepEqual(errors, []);
    console.log('PASS WebKit: approval, no popups, late and existing tabs, 76 min = 300 RUB, GET only');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
