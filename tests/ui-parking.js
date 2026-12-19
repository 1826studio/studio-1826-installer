'use strict';
// Реальный клик в iframe другого домена, окно в родителе, копирование и отсутствие обработчика.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--no-sandbox'] });
  try {
    console.log('browser launched');
    const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    const errors = []; page.on('pageerror', e => errors.push(String(e)));
    const main = fs.readFileSync(path.join(__dirname, '../studio1826.user.js'), 'utf8');
    const passes = fs.readFileSync(path.join(__dirname, '../studio1826-passes.user.js'), 'utf8');
    const store = new Map();
    await page.exposeFunction('parkingGet', (key, fallback) => {
      if (key.startsWith('result:') && store.get('job')?.id === key.slice(7)) return { done: true, text: 'А123ВС 777: 1 ч 16 мин → 2 ч × 150 ₽ = 300 ₽\nИтого: 1 ч 16 мин; к оплате 2 ч — 300 ₽.' };
      return store.has(key) ? store.get(key) : fallback;
    });
    await page.exposeFunction('parkingSet', (key, value) => store.set(key, value));
    await context.route('https://1826studio.bitrix24.ru/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<html><body><iframe src="https://app.bitrix24.ru/app.6805e7948ac458.97401951/test" width="900" height="700"></iframe></body></html>' }));
    await context.route('https://app.bitrix24.ru/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<html><body><div class="react-calendar__tile--active"><abbr aria-label="19 декабря 2026"></abbr></div><div class="time-line-container"><div class="time-line-coordinate-item"><span>10:00</span></div></div><div class="deal-item-contaner" style="position:relative;width:400px;height:180px"><div class="reserve-title-label">Зал 100 (П)</div><div class="reserve-phone-label">Парковка, 1 ч <b>КОМ: А123ВС777</b></div></div></body></html>' }));
    console.log('opening fixture');
    await page.goto('https://1826studio.bitrix24.ru/marketplace/app/129/');
    await page.evaluate(() => { window.GM = { getValue: window.parkingGet, setValue: window.parkingSet }; });
    await page.addScriptTag({ content: passes });
    console.log('passes injected');
    const frame = page.frames().find(f => f.url().startsWith('https://app.bitrix24.ru'));
    // BX24 обрабатывает сообщения как строки: ACK тоже должен быть строкой.
    await frame.evaluate(() => window.addEventListener('message', e => {
      if (e.origin === 'https://1826studio.bitrix24.ru') e.data.split(':');
    }));
    await frame.addScriptTag({ content: main });
    console.log('collector injected');
    const car = frame.locator('.s26-ico-car');
    console.log('clicking car', await frame.locator('.reserve-phone-label').textContent(), await car.count());
    await car.click();
    console.log('car clicked');
    const dialog = page.locator('dialog[data-s1826-parking]');
    await dialog.waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.querySelector('[data-s1826-parking] textarea')?.value.includes('300 ₽'));
    assert.deepEqual(store.get('job').numbers, ['123']);
    assert.equal(store.get('job').from, '2026-12-19');
    assert.equal(store.get('job').kind, 'parking');
    await dialog.getByText('Скопировать для чата').click();
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /300 ₽/);
    await page.evaluate(() => {
      document.execCommand = () => false;
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('denied'); } } });
    });
    await dialog.getByText('Скопировано', { exact: true }).click();
    await dialog.getByText('Текст выделен — нажмите ⌘C / Ctrl+C', { exact: true }).waitFor();
    assert.equal(await dialog.locator('textarea').evaluate(t => t.selectionEnd - t.selectionStart), (await dialog.locator('textarea').inputValue()).length);
    await dialog.getByText('Закрыть', { exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    // Без скрипта пропусков пользователь получает явное объяснение вместо тишины.
    const second = await context.newPage();
    await second.goto('https://1826studio.bitrix24.ru/marketplace/app/129/');
    const f2 = second.frames().find(f => f.url().startsWith('https://app.bitrix24.ru'));
    await f2.addScriptTag({ content: main });
    await f2.locator('.s26-ico-car').click();
    await f2.getByText('Нет ответа от скрипта', { exact: false }).waitFor();
    assert.deepEqual(errors, []);
    console.log('PASS: cross-origin click, selected day/comment, report dialog, clipboard, missing-script notice; no page errors');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
