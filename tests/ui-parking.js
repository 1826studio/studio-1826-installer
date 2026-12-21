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
    const apiCalls = [];
    await page.exposeFunction('parkingGet', (key, fallback) => {
      return store.has(key) ? store.get(key) : fallback;
    });
    await page.exposeFunction('parkingSet', (key, value) => store.set(key, value));
    let productRows = [{ ID: 90, PRODUCT_ID: 65593, PRODUCT_NAME: 'Парковка (1 час) (П)', PRICE: 150, QUANTITY: 1 }, { ID: 91, PRODUCT_NAME: 'Зал 100 (П)', PRICE: 2000, QUANTITY: 1 }];
    const crmCalls = [];
    const deal = { ID: '42', TITLE: 'Тест парковки', COMMENTS: 'А123ВС777', CURRENCY_ID: 'RUB', UF_CRM_1726582733243: '111', STAGE_ID: 'NEW', UF_CRM_DATETIME_START: '2026-12-19T07:00:00+03:00', UF_CRM_DATETIME_END: '2026-12-19T08:00:00+03:00' };
    await page.exposeFunction('parkingRest', (method, params) => {
      crmCalls.push({ method, params });
      if (method === 'crm.deal.list') return [deal];
      if (method === 'crm.deal.get') return deal;
      if (method === 'crm.deal.productrows.get') return productRows;
      if (method === 'crm.product.get') return { NAME: 'Парковка (1 час) (П)', ACTIVE: 'Y' };
      if (method === 'crm.item.productrow.add') {
        productRows = [...productRows, { ID: 92, PRODUCT_ID: params.fields.productId, PRODUCT_NAME: 'Парковка (1 час) (П)', PRICE: params.fields.price, QUANTITY: params.fields.quantity }];
        return { productRow: { id: 92 } };
      }
      throw new Error('Unexpected REST method: ' + method);
    });
    await context.route('https://1826studio.bitrix24.ru/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<html><body><iframe src="https://app.bitrix24.ru/app.6805e7948ac458.97401951/test" width="900" height="700"></iframe></body></html>' }));
    await context.route('https://app.bitrix24.ru/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<html><body><div class="react-calendar__tile--active"><abbr aria-label="19 декабря 2026"></abbr></div><div class="time-line-container"><div class="time-line-coordinate-item"><span>10:00</span></div></div><div class="deal-item-contaner" style="position:relative;width:400px;height:180px"><div class="reserve-title-label">Зал 100 (П)</div><div class="reserve-phone-label">Парковка, 1 ч <b>КОМ: А123ВС777</b></div></div></body></html>' }));
    await context.route('https://my.avanguard.pro/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<html><body>Авангард — тест</body></html>' }));
    await context.route('https://api.avanguard.pro/api/**', route => {
      const request = route.request();
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,OPTIONS' };
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      apiCalls.push({ method: request.method(), url: request.url() });
      const result = request.url().includes('/log/access?') ? [
        { entity: { id: 1 }, time: '2026-12-19T07:00:00+03:00', event: 21 },
        { entity: { id: 1 }, time: '2026-12-19T08:16:00+03:00', event: 22 }
      ] : [{ id: 2, carNumber: 'В123ТТ', carRegion: '99' }, { id: 1, carNumber: 'A123BC', carRegion: '777' }];
      return route.fulfill({ contentType: 'application/json', headers, body: JSON.stringify({ result, paginator: { totalPages: 1 } }) });
    });
    const worker = await context.newPage();
    worker.on('pageerror', e => errors.push(String(e)));
    await worker.exposeFunction('parkingGet', (key, fallback) => store.has(key) ? store.get(key) : fallback);
    await worker.exposeFunction('parkingSet', (key, value) => store.set(key, value));
    await worker.goto('https://my.avanguard.pro/account/354/guests');
    await worker.clock.setFixedTime(new Date('2026-12-19T09:00:00+03:00'));
    await worker.evaluate(() => {
      localStorage.setItem('access_token', 'TEST_ONLY');
      window.GM = { getValue: window.parkingGet, setValue: window.parkingSet };
    });
    await worker.addScriptTag({ content: passes });
    console.log('opening fixture');
    await page.goto('https://1826studio.bitrix24.ru/marketplace/app/129/');
    await page.evaluate(() => { window.GM = { getValue: window.parkingGet, setValue: window.parkingSet }; window.BX = { rest: { callMethod: (method, params, cb) => window.parkingRest(method, params).then(data => cb({ data: () => data, error: () => null })) } }; });
    await page.addScriptTag({ content: main });
    await page.locator('#studio1826-widget-v3').waitFor({ state: 'attached' });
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
    await car.hover();
    await frame.waitForFunction(() => getComputedStyle(document.querySelector('.s26-ico-car')).transform !== 'none');
    assert.match(await car.evaluate(el => getComputedStyle(el).animationName), /shimmer/);
    await car.click();
    console.log('car clicked');
    const dialog = page.locator('dialog[data-s1826-parking]');
    await dialog.waitFor({ state: 'visible' });
    const animation = () => dialog.evaluate(node => getComputedStyle(node).animationName);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    assert.equal(await animation(), 's26-enter');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await animation(), 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    const toggle = () => page.locator('#s26-motion').evaluate(node => node.click());
    await toggle();
    assert.equal(await page.evaluate(() => localStorage.getItem('studio1826.motion')), 'off');
    await car.click();
    await dialog.waitFor({ state: 'visible' });
    assert.equal(await animation(), 'none');
    await toggle();
    assert.equal(await animation(), 's26-enter');
    console.log('PASS: motion settings and reduced motion');
    assert.equal(store.get('job'), undefined, 'до согласования задание не отправляется');
    assert.equal(await dialog.getByLabel('Номера парковок для согласования').inputValue(), 'А123ВС 777');
    await dialog.getByLabel('Номера парковок для согласования').fill('');
    await dialog.getByRole('button', { name: 'Подтвердить и рассчитать', exact: true }).click();
    assert.equal(store.get('job'), undefined);
    await dialog.getByLabel('Номера парковок для согласования').fill('А123ВС 777');
    await dialog.getByRole('button', { name: 'Подтвердить и рассчитать', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-s1826-parking] textarea')?.value.includes('300 ₽'));
    assert.deepEqual(store.get('job').numbers, ['123']);
    assert.equal(store.get('job').from, '2026-12-19');
    assert.equal(store.get('job').kind, 'parking');
    assert.equal(await dialog.locator('.parking-plate').textContent(), 'А123ВС 777');
    assert.match(await dialog.textContent(), /Актуально на 19.12.2026, 09:00:00 МСК/);
    assert.ok(apiCalls.length >= 2);
    assert.ok(apiCalls.every(call => call.method === 'GET'));
    const styles = await page.evaluate(() => {
      const menu = document.getElementById('studio1826-widget-v3');
      const board = document.getElementById('s1826-parking-board');
      return [menu, board].map(el => { const s = getComputedStyle(el); return [s.backgroundColor, s.color, s.fontFamily, s.borderRadius]; });
    });
    assert.deepEqual(styles[0], styles[1]);
    await dialog.screenshot({ path: '/private/tmp/1826-parking-design-light.png' });
    await page.evaluate(() => { document.getElementById('studio1826-widget-v3').dataset.skin = 'dark'; });
    await page.waitForFunction(() => document.getElementById('s1826-parking-board').dataset.skin === 'dark');
    assert.equal(await dialog.locator('.parking-plate').evaluate(el => getComputedStyle(el).color), await dialog.evaluate(el => getComputedStyle(el).color));
    await dialog.screenshot({ path: '/private/tmp/1826-parking-design-dark.png' });
    await dialog.getByText('Добавить 1 ч · 150 ₽', { exact: true }).waitFor();
    page.once('dialog', prompt => prompt.dismiss());
    await dialog.getByText('Добавить 1 ч · 150 ₽', { exact: true }).click();
    assert.equal(crmCalls.some(c => c.method === 'crm.item.productrow.add'), false);
    page.once('dialog', prompt => { assert.match(prompt.message(), /Бронь №42/); return prompt.accept(); });
    await dialog.getByText('Добавить 1 ч · 150 ₽', { exact: true }).click();
    await dialog.getByText('Парковка синхронизирована', { exact: true }).waitFor();
    assert.equal(crmCalls.filter(c => c.method === 'crm.item.productrow.add').length, 1);
    assert.equal(productRows[1].PRODUCT_NAME, 'Зал 100 (П)');
    assert.equal(productRows[1].PRICE, 2000);
    await dialog.getByText('Обновить сверку', { exact: true }).click();
    await dialog.getByText('Парковка синхронизирована', { exact: true }).waitFor();
    assert.equal(await dialog.getByText('Парковка синхронизирована', { exact: true }).isEnabled(), false);
    // Ошибка чтения товаров не затрагивает расчёт. Детали CRM не попадают в отчёт.
    await page.evaluate(() => {
      const call = BX.rest.callMethod;
      BX.rest.callMethod = (method, params, cb) => {
        if (method !== 'crm.deal.productrows.get') return call(method, params, cb);
        BX.rest.callMethod = call;
        cb({ error: () => ({ error_description: 'SECRET_CLIENT А123ВС 777' }) });
      };
    });
    await dialog.getByText('Обновить сверку', { exact: true }).click();
    await dialog.getByText('Не удалось получить товары брони.').waitFor();
    assert.doesNotMatch(await dialog.innerText(), /SECRET_CLIENT/);
    const download = page.waitForEvent('download');
    await dialog.getByText('Скачать диагностику').click();
    const raw = fs.readFileSync(await (await download).path(), 'utf8');
    assert.equal(JSON.parse(raw).operation, 'products_read');
    assert.equal(JSON.parse(raw).code, 'bitrix_error');
    assert.doesNotMatch(raw, /SECRET_CLIENT|ВС 777|TEST_ONLY|comment|https:/i);
    await dialog.getByText('Обновить сверку', { exact: true }).click();
    await dialog.getByText('Парковка синхронизирована', { exact: true }).waitFor();
    assert.equal(await dialog.locator('.s1826-diagnostic').count(), 0);
    assert.equal(crmCalls.filter(c => c.method === 'crm.item.productrow.add').length, 1);
    await dialog.getByText('Скопировать для чата').click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(await dialog.locator('.s1826p-copy-notice').textContent(), '✓ Скопировано\n' + copied);
    assert.doesNotMatch(copied, /Сверка с бронью|В товарах/);
    assert.match(copied, /300 ₽/);
    assert.match(copied, /А123ВС 777/);
    assert.match(copied, /19.12.2026, 09:00:00 МСК/);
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
    await page.setViewportSize({ width: 360, height: 740 });
    await page.evaluate(() => { document.getElementById('studio1826-widget-v3').dataset.skin = 'light'; });
    const f1 = page.frames().find(f => f.url().startsWith('https://app.bitrix24.ru'));
    await f1.locator('.s26-ico-car').click();
    await dialog.waitFor({ state: 'visible' });
    await dialog.getByRole('button', { name: 'Подтвердить и рассчитать', exact: true }).click();
    await page.waitForFunction(() => !!document.querySelector('.parking-plate'));
    assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await dialog.screenshot({ path: '/private/tmp/1826-parking-design-mobile.png' });
    await page.goto('https://1826studio.bitrix24.ru/crm/deal/details/42/');
    await page.evaluate(() => {
      window.GM = { getValue: window.parkingGet, setValue: window.parkingSet };
      window.BX = { rest: { callMethod: (method, params, cb) => window.parkingRest(method, params).then(data => cb({ data: () => data, error: () => null })) } };
    });
    await page.addScriptTag({ content: passes });
    await page.waitForTimeout(1200);
    assert.equal(await page.locator('#s1826-parking-deal-open').count(), 0, 'плавающая кнопка не появляется даже на URL сделки');
    assert.equal(crmCalls.filter(c => c.method === 'crm.item.productrow.add').length, 1);
    assert.deepEqual(errors, []);
    console.log('PASS: cross-origin click + actual worker on mocked API, full plates, timestamps, shared theme styles, hover, clipboard + fallback, mobile, missing-script notice; no page errors');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
