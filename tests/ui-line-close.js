'use strict';
const assert = require('node:assert/strict');
const playwright = require('playwright');
(async () => {
  const engine = process.env.TEST_ENGINE || 'chromium';
  const browser = await playwright[engine].launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
      <style>
        .bx-im-textarea__container { position:relative; overflow:hidden; width:560px; padding:8px }
        .bx-im-textarea__top { height:36px } .bx-im-textarea__bottom { display:flex; justify-content:space-between }
        .bx-im-textarea-send-button { position:relative; display:inline-flex }
        #send { border:0; border-radius:50%; width:36px; height:36px; background:#2685ef; color:white }
      </style>
      <div class="bx-imol-content-default-openlines__container">
        <button data-testid="openlines-header-finish-btn" id="finish" onclick="window.finished++">Закрыть диалог</button>
        <form class="bx-im-textarea__container" onsubmit="event.preventDefault(); window.sent++">
          <div class="bx-im-textarea__content">
            <div class="bx-im-textarea__top"><textarea>Черновик</textarea></div>
            <div class="bx-im-textarea__bottom"><div class="bx-imol-textarea-buttons"></div>
            <div class="bx-im-textarea-send-button"><button id="send">➤</button></div></div>
          </div>
        </form>
      </div>
      <div class="bx-im-content-chat"><div class="bx-im-textarea-send-button"></div></div>` }));
    await page.goto('https://1826studio.bitrix24.ru/?IM_DIALOG=chat10');
    await page.evaluate(() => { window.sent = window.finished = 0; });
    await page.addScriptTag({ path: require.resolve('../studio1826-passes.user.js') });
    const close = page.locator('.s1826-line-close');
    await close.waitFor();
    assert.equal(await close.count(), 1);
    const send = await page.locator('#send').boundingBox();
    const rect = await close.boundingBox();
    assert.ok(rect.width < send.width && rect.y + rect.height < send.y && rect.y >= (await page.locator('form').boundingBox()).y);
    assert.ok(Math.abs(rect.x + rect.width / 2 - send.x - send.width / 2) < 1);
    const count = () => page.evaluate(() => [window.finished, window.sent]);
    await close.click();
    await page.getByText('Нажмите ещё раз', { exact:true }).waitFor();
    assert.deepEqual(await count(), [0, 0]);
    await page.keyboard.press('Escape');
    await close.click();
    await page.evaluate(() => history.replaceState(null, '', '?IM_DIALOG=chat11'));
    await close.click();
    assert.deepEqual(await count(), [0, 0]);
    await page.evaluate(() => document.querySelector('#finish').replaceWith(document.querySelector('#finish').cloneNode(true)));
    await close.click();
    assert.deepEqual(await count(), [0, 0]);
    await close.click();
    assert.deepEqual(await count(), [1, 0]);
    await close.click();
    await page.locator('[data-confirm]').waitFor({ state:'detached', timeout:5500 });
    await close.click();
    assert.deepEqual(await count(), [1, 0]);
    await page.locator('#finish').evaluate(el => el.remove());
    await close.waitFor({ state:'detached' });
    assert.equal(await page.locator('textarea').inputValue(), 'Черновик');
    assert.deepEqual(errors, []);
    console.log('PASS', engine, 'line close placement, two clicks, Escape, timeout, chat change, native control replacement, draft preserved');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
