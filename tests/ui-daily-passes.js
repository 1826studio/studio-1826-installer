'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const main = fs.readFileSync(path.join(__dirname, '../studio1826.user.js'), 'utf8');
    const passes = fs.readFileSync(path.join(__dirname, '../studio1826-passes.user.js'), 'utf8');
    const store = new Map(), posts = [], errors = [], queries = [];
    const guest = (id, name, carNumber = '', carRegion = '') => ({ id, name, carNumber, carRegion, isArchived: false, dateStart: '2027-01-02T21:00:00Z', dateFinish: '2027-01-03T20:59:59Z' });
    const guests = [guest(1, 'Иванов Иван'), guest(2, 'Владелец Другой', 'Х123ТТ', '99')];
    const deals = [{ ID: 1, TITLE: 'Аренда №1', COMMENTS: 'Иванов Иван\nПетров Петр\nА123ВС777\nВ456ЕН999\n590', CONTACT_ID: 9, UF_CRM_1726582733243: '111' },
      { ID: 2, TITLE: 'Аренда №2', COMMENTS: 'Иванов Иван\nА123ВС777\nПеренесли Съёмку', UF_CRM_1726582733243: '111' }];
    await context.exposeBinding('passStoreGet', (_, key, fallback) => store.has(key) ? store.get(key) : fallback);
    await context.exposeBinding('passStoreSet', (_, key, value) => store.set(key, value));
    await context.exposeBinding('passRest', (_, method, params) => {
      if (method === 'crm.deal.list') { if (params.filter.UF_CRM_1726582733243 !== '111') return []; assert.equal(params.filter.UF_CRM_1726582733243, '111'); assert.equal(params.filter['>=UF_CRM_DATETIME_START'], '2027-01-02T21:00:00.000Z'); return deals; }
      if (method === 'crm.contact.get') return { ID: 9, LAST_NAME: 'Сидорова', NAME: 'Анна' };
      throw new Error('Unexpected REST ' + method);
    });
    await context.route('https://1826studio.bitrix24.ru/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<html><body><iframe src="https://app.bitrix24.ru/app.6805e7948ac458.97401951/test" width="1150" height="850"></iframe></body></html>' }));
    await context.route('https://app.bitrix24.ru/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<html><body>
      <button id="branch" aria-pressed="true">Павелецкая</button><div class="react-calendar__tile--active"><abbr aria-label="3 января 2027 г.">3</abbr></div>
      <div id="side" style="width:300px;display:flex;flex-direction:column;background:#eef2f4;padding:12px">
        <div>Сегодня / Завтра</div><div id="rooms" class="place-select-container" style="background:white;border-radius:12px;padding:12px;margin-top:12px"><div><span>Помещения</span></div><div class="place-select-list" style="height:80px"><label><input type="checkbox" checked>Павелецкая</label></div></div><div>Настройки приложения</div>
      </div></body></html>` }));
    await context.route('https://my.avanguard.pro/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<html><body>Тест</body></html>' }));
    await context.route('https://api.avanguard.pro/api/**', async route => {
      const request = route.request();
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (request.method() === 'POST') {
        const body = request.postDataJSON(); posts.push(body);
        await new Promise(resolve => setTimeout(resolve, 900));
        assert.equal(body.dateStart, '2027-01-02T21:00:00.000Z'); assert.equal(body.dateFinish, '2027-01-03T20:59:59.000Z');
        const id = guests.length + 1; guests.push(guest(id, body.name, body.carNumber, body.carRegion));
        return route.fulfill({ contentType: 'application/json', headers, body: JSON.stringify({ result: { id } }) });
      }
      const url = new URL(request.url()); queries.push(request.url());
      assert.equal(url.searchParams.get('dateStart'), '2027-01-02T21:00:00.000Z');
      // Полный список со второй страницы: пропуск на машину не должен создаваться повторно.
      const result = url.searchParams.get('pageIndex') === '1' ? guests.slice(0, 1) : guests.slice(1);
      return route.fulfill({ contentType: 'application/json', headers, body: JSON.stringify({ result, paginator: { totalPages: 2 } }) });
    });
    const worker = await context.newPage(); worker.on('pageerror', e => errors.push(String(e)));
    await worker.goto('https://my.avanguard.pro/account/354/guests');
    await worker.evaluate(() => { localStorage.setItem('access_token', 'TEST_ONLY'); window.GM = { getValue: window.passStoreGet, setValue: window.passStoreSet }; });
    await worker.addScriptTag({ content: passes });
    const page = await context.newPage(); page.on('pageerror', e => errors.push(String(e)));
    await page.goto('https://1826studio.bitrix24.ru/marketplace/app/129/');
    await page.evaluate(() => {
      window.GM = { getValue: window.passStoreGet, setValue: window.passStoreSet };
      window.BX = { rest: { callMethod: (method, params, cb) => window.passRest(method, params).then(data => cb({ data: () => data, error: () => null })) } };
    });
    await page.addScriptTag({ content: main }); await page.addScriptTag({ content: passes });
    const frame = page.frames().find(f => f.url().startsWith('https://app.bitrix24.ru'));
    await frame.addScriptTag({ content: main });
    const button = frame.getByRole('button', { name: 'Сверить пропуска', exact: true });
    await button.waitFor();
    assert.equal(await button.evaluate(el => el.parentElement.id), 'rooms');
    assert.equal(await frame.locator('#studio1826-notes').count(), 0);
    await frame.evaluate(() => { document.getElementById('branch').textContent = 'Серпуховская'; });
    await button.waitFor({ state: 'detached' });
    await frame.evaluate(() => { document.getElementById('branch').textContent = 'Павелецкая'; });
    await button.waitFor();
    await button.click();
    const dialog = page.locator('#s1826-daily-passes'); await dialog.waitFor();
    await dialog.getByRole('button', { name: 'Оформить 3 пропуска', exact: true }).waitFor();
    assert.equal(posts.length, 0);
    assert.match(await dialog.textContent(), /Павелецкая · 03.01.2027/);
    assert.match(await dialog.textContent(), /590.*полный госномер/);
    assert.match(await dialog.textContent(), /Уже оформлено · 2/);
    assert.equal(await dialog.locator('input[type=checkbox]').count(), 3);
    const first = dialog.locator('input[type=checkbox]').first();
    await first.uncheck();
    await dialog.getByText('Оформить 2 пропуска', { exact: true }).waitFor();
    await first.check();
    await dialog.screenshot({ path: path.join(tmpdir(), '1826-daily-passes-preview.png') });
    await dialog.getByRole('button', { name: 'Оформить 3 пропуска', exact: true }).click();
    await dialog.getByText(/Оформляю:.*Готово 0 из 3/).waitFor();
    await page.keyboard.press('Escape');
    assert.ok(await dialog.isVisible());
    assert.ok(await first.isDisabled());
    await dialog.getByText(/✓ оформлен/).first().waitFor();
    assert.ok(posts.length < 3, 'готовые строки обновляются до окончания всей пачки');
    await page.waitForFunction(() => document.getElementById('s1826-daily-passes').textContent.includes('Оформлено: 3'));
    assert.equal(posts.length, 3);
    assert.equal(posts.filter(p => p.carNumber === 'А123ВС').length, 0);
    assert.equal(posts.find(p => p.carNumber === 'В456ЕН').carRegion, '999');
    await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    await button.click();
    await dialog.getByText('Осталось уточнить данные').waitFor();
    assert.equal(await dialog.locator('.s-footer').count(), 0);
    assert.equal(await dialog.locator('.daily-issue').count(), 2);
    assert.equal(await dialog.locator('.daily-issue a').first().getAttribute('href'), '/crm/deal/details/1/');
    assert.equal(await dialog.locator('details[open]').count(), 0);
    await dialog.screenshot({ path: path.join(tmpdir(), '1826-daily-review.png') });
    await dialog.locator('summary').click();
    assert.equal(await dialog.locator('details .daily-pass-line:visible').count(), 5);
    assert.equal(posts.length, 3); assert.ok(queries.length > 4); assert.deepEqual(errors, []);
    await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    guests.splice(2);
    await worker.evaluate(() => { const now = Date.now; Date.now = () => now() + 11000; });
    await button.click();
    await dialog.getByText('Оформить 3 пропуска', { exact: true }).click();
    await page.waitForFunction(() => document.getElementById('s1826-daily-passes').textContent.includes('Оформляю:'));
    await dialog.getByText('Остановить после текущего').click();
    await dialog.getByText('Остановлено по вашему запросу').waitFor();
    assert.equal(posts.length, 4, 'остановка во время первого POST предотвращает оставшиеся два');
    console.log('PASS: room-card position, P-only, selected full date, all bookings/contacts, paginated passes, preview, missing-only POSTs, repeat without duplicates');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
