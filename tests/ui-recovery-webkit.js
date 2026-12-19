'use strict';
// Потеря ответа после реального POST к тестовому обработчику.
const assert = require('node:assert/strict');
const { webkit } = require('playwright');
const source = require('node:fs').readFileSync(require.resolve('../studio1826-passes.user.js'), 'utf8');
(async () => {
  const browser = await webkit.launch();
  try {
    const context = await browser.newContext();
    const store = new Map(), guests = [], jobs = [], errors = [], popups = [];
    let lost = false;
    await context.exposeBinding('retrieve', (_, key, fallback) => store.get(key) ?? fallback);
    await context.exposeBinding('persist', (_, key, value) => {
      if (key === 'job' && !value.taken) jobs.push(value.action);
      if (key.startsWith('result:') && guests.length && jobs.length === 1 && !value.error) {
        lost = true;
        return;
      }
      store.set(key, value);
    });
    await context.addInitScript(() => {
      window.GM = { getValue: window.retrieve, setValue: window.persist };
      if (location.hostname === 'my.avanguard.pro') localStorage.setItem('access_token', 'TEST_ONLY');
    });
    await context.addInitScript({ content: source });
    context.on('page', p => p.on('pageerror', e => errors.push(e.message)));
    await context.route('**/*', route => {
      const req = route.request();
      if (!req.url().startsWith('https://api.avanguard.pro/')) return route.fulfill({
        contentType: 'text/html', body: '<div style="margin-top:580px" class="bx-imol-textarea-buttons"></div>'
      });
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (req.method() === 'POST') guests.push({ ...req.postDataJSON(), id: guests.length + 1 });
      return route.fulfill({ headers, json: { result: req.method() === 'POST' ? { id: guests.length } : guests } });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    page.on('popup', p => popups.push(p));
    await page.goto('https://1826studio.bitrix24.ru/?IM_DIALOG=chat1');
    await page.getByText('🎫 Оформить пропуск').click();
    const ui = page.locator('#s1826p-bx');
    await ui.locator('textarea').fill('Тестовый Гость');
    await ui.locator('.start').click();
    await ui.getByText(/Safari откроет/).waitFor();
    await ui.locator('.yes').click();
    await ui.locator('.summary').getByText(/Оформляю|Проверяю:|загружаю список/).waitFor();
    for (let n = 0; n < 60 && !lost; n++) await page.waitForTimeout(100);
    assert.ok(lost);
    await page.waitForTimeout(600);
    // Ускорить только часы ожидающей вкладки, без изменения скрипта.
    await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 32000; });
    await ui.locator('.summary').getByText(/Авангард подтвердил оформление/).waitFor();
    assert.deepEqual(jobs, ['create', 'check']);
    assert.equal(guests.length, 1);
    assert.equal(popups.length, 2);
    assert.ok(popups.every(p => p.isClosed()));
    assert.deepEqual(errors, []);
    console.log('PASS: WebKit lost reply, read-only recovery, 1 POST, both temporary tabs closed');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
