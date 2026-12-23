'use strict';
const assert = require('node:assert/strict');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const source = require('node:fs').readFileSync(require.resolve('../studio1826-passes.user.js'), 'utf8');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const context = await browser.newContext({ permissions: ['clipboard-read'] });
    context.setDefaultTimeout(9000);
    const store = new Map(), writes = [], errors = [], posts = [], opened = [];
    let failures = 1, loseReply = false;
    const guests = [{ id: 1, name: 'Другой Гость', carNumber: 'В123ТТ', carRegion: '99',
      dateStart: '2027-01-02T21:00:00Z', dateFinish: '2027-01-03T20:59:59Z' }];
    const deal = { ID: '42', CONTACT_ID:'1', UF_CRM_1726582733243:'111', TITLE: 'Аренда №42', COMMENTS: '<b>Сохранить текст</b><br>Иванов Иван', UF_CRM_DATETIME_START: '2027-01-03T12:00:00+03:00' };
    await context.exposeBinding('getJob', (_, k, d) => store.get(k) ?? d);
    await context.exposeBinding('setJob', (_, k, v) => { store.set(k, v); });
    await context.exposeBinding('openTab', (_, url) => { opened.push(url); });
    await context.exposeBinding('restMock', (_, method, params) => {
      if (method === 'crm.deal.list') return [deal];
      if (method === 'crm.deal.get') return deal;
      if (method === 'crm.deal.update') { writes.push(params); deal.COMMENTS = params.fields.COMMENTS; return true; }
      throw Error(method);
    });
    await context.addInitScript(() => {
      window.GM = { getValue: window.getJob, setValue: window.setJob, openInTab: async url => { await window.openTab(url); window.openedJob = url; } };
      window.BX = { rest: { callMethod: (method, params, cb) => window.restMock(method, params).then(data => cb({ data: () => data })) } };
    });
    context.on('page', p => p.on('pageerror', e => errors.push(String(e))));
    await context.route('**/*', route => {
      const req = route.request();
      if (req.url().startsWith('https://api.avanguard.pro/')) {
        const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        if (req.method() === 'GET' && failures > 0) { failures--; return route.abort('failed'); }
        if (req.method() === 'POST') {
          const body = req.postDataJSON(); posts.push(body);
          guests.push({ ...body, id: guests.length + 1 });
          if (loseReply) return route.abort('failed');
        }
        return route.fulfill({ headers, json: { result: req.method() === 'POST' ? { id: guests.length } : guests } });
      }
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<div style="margin-top:650px"><a class="bx-im-attach-link__link" href="/crm/deal/details/42/">Аренда №42</a><a href="/crm/deal/details/43/">Аренда №43</a><div class="bx-imol-textarea-buttons"></div></div>' });
    });
    const worker = await context.newPage();
    await worker.goto('https://my.avanguard.pro/account/354/guests');
    await worker.evaluate(() => localStorage.setItem('access_token', 'TEST_ONLY'));
    await worker.addScriptTag({ content: source });
    const page = await context.newPage();
    await page.goto('https://1826studio.bitrix24.ru/?IM_DIALOG=chat1');
    await page.addScriptTag({ content: source });
    await page.evaluate(() => {
      const rest = BX.rest.callMethod;
      let fail = true;
      BX.rest.callMethod = (method, params, cb) => {
        if (method !== 'imopenlines.dialog.get') return rest(method, params, cb);
        if (fail) { fail = false; return cb({ error: () => 'SECRET_CONTACT' }); }
        cb({ data: () => ({ entity_data_2: 'CONTACT|1' }) });
      };
    });
    await page.getByText('📅 Брони клиента').click();
    const bookings = page.locator('#s1826p-bk');
    await bookings.getByText('Скачать диагностику').waitFor();
    assert.equal(await bookings.locator('.s1826-error-status').evaluate(el => getComputedStyle(el).color), 'rgb(180, 35, 24)');
    assert.equal(await bookings.getByText('Скачать диагностику').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(180, 35, 24)');
    assert.doesNotMatch(await bookings.innerText(), /SECRET_CONTACT|Bitrix/);
    await bookings.locator('[data-f="reload"]').click();
    await bookings.locator('.card').waitFor();
    assert.equal(await bookings.locator('.s1826-diagnostic').count(), 0);
    await bookings.locator('.close').click();
    await page.getByText('🎫 Оформить пропуск').click();
    const ui = page.locator('#s1826p-bx');
    await ui.locator('.from').fill('2027-01-03');
    await ui.locator('textarea').fill('Иванов Иван А123ВС777\nПетров Петр');
    await ui.locator('.start').click();
    await ui.getByText('Да, оформить').click();
    await ui.getByText(/уже оформлен, пропускаю/).waitFor();
    const select = ui.getByLabel('Бронирование для комментария');
    await select.getByRole('button', { name:/Аренда №42/ }).click();
    assert.equal(await select.locator('button').count(), 1);
    assert.deepEqual(posts.map(p => p.name), ['Петров Петр']);
    assert.equal(opened.length, 0);
    const add = ui.getByText('Добавить имена к комментарию');
    await add.click();
    await ui.getByText('Отмена', { exact: true }).click();
    assert.equal(writes.length, 0);
    await add.click();
    await ui.getByText('Да, добавить').waitFor();
    deal.COMMENTS += '<br>Изменение оператора';
    await ui.getByText('Да, добавить').click();
    await ui.getByText(/комментарий изменился/).waitFor();
    assert.equal(writes.length, 0);
    await add.click();
    await ui.getByText('Да, добавить').click();
    await ui.getByText(/Прежний текст сохранён/).waitFor();
    assert.deepEqual(writes, [{ id: '42', fields: { COMMENTS: '<b>Сохранить текст</b><br>Иванов Иван<br>Изменение оператора<br>А123ВС 777<br>Петров Петр' } }]);
    await add.click();
    await ui.getByText(/Все имена и номера уже есть/).waitFor();
    assert.equal(writes.length, 1);
    const check = ui.getByLabel('Добавить в комментарий к брони');
    const target = ui.getByLabel('Бронь до оформления');
    const approve = ui.getByText('Оформить и дополнить бронь', { exact: true });
    assert.equal(await check.isChecked(), false);
    await ui.locator('textarea').fill('Соколова Анна\nПетров Петр');
    await check.check();
    await target.locator('[aria-pressed=true]').waitFor();
    await ui.locator('.from').fill('2027-01-04');
    await ui.getByText('На Павелецкой нет активных броней на эту дату.').waitFor();
    assert.ok(await ui.locator('.start').isDisabled());
    assert.equal(posts.length, 1);
    await ui.locator('.from').fill('2027-01-03');
    await ui.locator('.start').click();
    await ui.locator('.confirm-title').getByText(/Аренда №42/).waitFor();
    await ui.locator('.no').click();
    assert.equal(posts.length, 1);
    assert.equal(writes.length, 1);
    await ui.locator('.start').click();
    await approve.waitFor();
    deal.COMMENTS += '<br>Ручная правка';
    await approve.click();
    await ui.locator('.summary').getByText(/комментарий изменился/).waitFor();
    assert.equal(writes.length, 1);
    assert.equal(await check.isChecked(), false);
    await ui.locator('textarea').fill('Соколова Анна\nПетров Петр\nОрлова Мария');
    await check.check();
    await target.getByRole('button', { name:/Аренда №42/ }).click();
    await ui.locator('.start').click();
    await approve.click();
    await ui.locator('.summary').getByText(/Прежний текст сохранён/).waitFor();
    assert.equal(writes.length, 2);
    assert.equal(writes[1].id, '42');
    assert.equal(deal.COMMENTS, writes[0].fields.COMMENTS + '<br>Ручная правка<br>Соколова Анна<br>Орлова Мария');
    assert.equal(await check.isChecked(), false);
    assert.equal(posts.length, 3);
    await worker.evaluate(() => sessionStorage.setItem('s1826-reloads', JSON.stringify([Date.now(), Date.now()])));
    failures = 2;
    await ui.locator('textarea').fill('Новый Гость');
    await check.check();
    await target.getByRole('button', { name:/Аренда №42/ }).click();
    await ui.locator('.start').click();
    await approve.click();
    await ui.locator('.summary.warning').waitFor();
    assert.match(await ui.locator('.summary').innerText(), /Оформление не началось.*\nКомментарий к брони не изменён/);
    assert.equal(await ui.locator('progress').isVisible(), false);
    await ui.getByText('Скачать диагностику').waitFor();
    assert.equal(posts.length, 3);
    assert.equal(writes.length, 2);
    await ui.screenshot({ path: path.join(tmpdir(), '1826-chrome-error.png') });
    loseReply = true;
    await ui.locator('.start').click();
    await ui.getByText('Да, оформить').click();
    await ui.locator('.summary').getByText(/Авангард подтвердил оформление/).waitFor();
    assert.equal(posts.length, 4);
    assert.equal(writes.length, 2);
    assert.equal(await ui.locator('.s1826-diagnostic').count(), 0);
    await worker.close();
    await ui.locator('textarea').fill('Тестовый Гость');
    await ui.locator('.start').click();
    await ui.getByText('Да, оформить').click();
    await page.waitForFunction(() => !!window.openedJob);
    assert.equal(store.get('job').target, 'new');
    assert.equal(opened.length, 1);
    assert.deepEqual(errors, []);
    console.log('PASS: existing car, next guest, chat selection, cancel, preserve HTML, no duplicate, tab fallback');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
