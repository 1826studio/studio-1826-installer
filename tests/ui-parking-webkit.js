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
      if (location.hostname === '1826studio.bitrix24.ru') {
        window.BX = { rest: { callMethod(method, params, cb) {
          if (method !== 'crm.deal.list') throw new Error('Unexpected REST ' + method);
          cb({ data: () => [], error: () => null });
        } } };
      }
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
    const bitrix = 'https://1826studio.bitrix24.ru/marketplace/app/129/';
    const startParking = async tab => {
      await tab.evaluate(() => window.dispatchEvent(new CustomEvent('s1826-parking-request', {
        detail: JSON.stringify({ comment: 'А123ВС777', day: '2025-12-19' })
      })));
      await tab.getByText('Подтвердить и рассчитать').click();
    };
    // Вкладка Битрикса исчезает, пока ожидает открытия «Посетителей».
    const first = await context.newPage();
    await first.goto(bitrix);
    await startParking(first);
    await first.getByText('Открыть Авангард').waitFor({ timeout: 5000 });
    const abandoned = store.get('job').id;
    await page.goto(bitrix);
    await startParking(page);
    await page.getByText('Дождитесь завершения задания в другой вкладке Битрикса.').waitFor();
    assert.equal(store.get('job').id, abandoned, 'нельзя вытеснить живую вкладку');
    await first.close();
    await page.reload();
    await startParking(page);
    await page.getByText('Открыть Авангард').waitFor();
    assert.notEqual(store.get('job').id, abandoned, 'закрытая вкладка не блокирует расчёт');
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
    // Совместимая старая вкладка без protocol и новая с другим номером сборки.
    for (const peer of [{ version: '1.16.6' }, { version: '2.0.0', protocol: 1 }]) {
      await page.evaluate(peer => {
        const get = GM.getValue;
        GM.getValue = (k, fallback) => k === 'av-alive' ? { ...peer, t: Date.now() } : get(k, fallback);
        window.dispatchEvent(new CustomEvent('s1826-parking-request', {
          detail: JSON.stringify({ comment: 'А123ВС777', day: '2025-12-19' })
        }));
      }, peer);
      await page.getByText('Подтвердить и рассчитать').click();
      await page.locator('.s-payout').filter({ hasText: '300 ₽' }).waitFor();
      await page.getByText('Бронирование с такими номерами на выбранную дату не найдено.').waitFor();
      assert.equal(await page.locator('.s1826-diagnostic').count(), 0);
      await page.getByText('Закрыть', { exact: true }).click();
    }
    const previous = store.get('job').id;
    await page.evaluate(() => {
      GM.getValue = (k, fallback) => k === 'av-alive' ? {
        version: '2.0.1', protocol: 2, t: Date.now(), id: 'secret-tab-id'
      } : window.retrieve(k, fallback);
      window.dispatchEvent(new CustomEvent('s1826-parking-request', {
        detail: JSON.stringify({ comment: 'Иванов Иван А123ВС777', day: '2025-12-19' })
      }));
    });
    await page.getByText('Подтвердить и рассчитать').click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Скачать диагностику' }).click();
    const file = await download;
    const raw = require('node:fs').readFileSync(await file.path(), 'utf8');
    const data = JSON.parse(raw);
    assert.equal(data.code, 'incompatible');
    assert.equal(data.browser, 'Safari');
    assert.equal(data.peerVersion, '2.0.1');
    assert.equal(data.peerProtocol, 2);
    assert.equal(data.operation, 'parking');
    assert.equal(data.acknowledged, false);
    assert.doesNotMatch(raw, /secret-tab-id|Иван|ВС777|TEST_ONLY|https:|2025-12-19/);
    assert.equal(store.get('job').id, previous);
    assert.doesNotMatch(await page.locator('dialog').innerText(), /разные версии|2\.0\.1|Расчёт не выполнен/);
    await page.getByText('Закрыть', { exact: true }).click();
    await page.evaluate(() => { GM.getValue = window.retrieve; });
    store.set('job', { id: 'busy', createdAt: Date.now() });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('s1826-parking-request', {
      detail: JSON.stringify({ comment: 'А123ВС777', day: '2025-12-19' })
    })));
    await page.getByText('Подтвердить и рассчитать').click();
    await page.getByText(/Результат предыдущего задания пока неизвестен.*повторите через \d+ с/).waitFor();
    assert.equal(store.get('job').id, 'busy');
    assert.equal(popups.length, 0);
    assert.deepEqual(methods, Array(8).fill('GET'));
    assert.equal(await page.locator('.s1826-diagnostic').count(), 0);
    assert.deepEqual(errors, []);
    console.log('PASS WebKit: active and closed Bitrix tabs, approval, no popups, late and existing tabs, 76 min = 300 RUB, GET only, compatible versions, diagnostic download');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
