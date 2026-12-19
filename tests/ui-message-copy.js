'use strict';
const assert = require('node:assert/strict');
const playwright = require('playwright');
const source = require('node:fs').readFileSync(require.resolve('../studio1826-passes.user.js'), 'utf8');
(async () => {
  const engine = process.env.TEST_ENGINE || 'chromium';
  const browser = await playwright[engine].launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(4500);
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body:
      '<div class="bx-im-content-chat"><div class="bx-im-message-default-content__text">Другой Иван</div></div>' +
      '<div class="bx-imol-content-openlines"><div class="bx-im-message-default-content__container"><div class="bx-im-message-default-content__text" id="msg"><blockquote>Другой Пётр</blockquote>Добрый день! Иванов Иван Иванович<br>А123ВС777<br>+7 999 123 45 67</div></div>' +
      '<div class="bx-im-message-default-content__text">Можно перенести бронь?</div><form><textarea>Мой текст</textarea><div class="bx-imol-textarea-buttons"></div></form></div>' }));
    await page.goto('https://1826studio.bitrix24.ru/');
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { window.copied = t; } } });
      window.changed = 0;
      document.body.addEventListener('click', () => window.changed++);
    });
    await page.addScriptTag({ content: source });
    const area = page.locator('form textarea');
    const remind = page.getByRole('button', { name: /Напомнить о пропусках/ });
    await page.evaluate(() => {
      window.sent = 0;
      document.addEventListener('submit', event => { event.preventDefault(); window.sent++; });
    });
    await remind.click();
    const first = await area.inputValue();
    assert.match(first, /^Мой текст\n.*пропуск.*регион/i);
    await remind.click();
    const second = await area.inputValue();
    assert.notEqual(first, second);
    assert.equal(second.split('\n').length, 2);
    assert.ok(second.startsWith('Мой текст\n'));
    await page.locator('.s1826p-done').click();
    assert.doesNotMatch(await area.inputValue(), /регион/);
    await area.fill('Мой черновик');
    await remind.click();
    assert.ok((await area.inputValue()).startsWith('Мой черновик\n'));
    assert.equal(await page.evaluate(() => window.sent), 0);
    const buttons = page.locator('.s1826p-message-copy');
    await buttons.first().waitFor();
    assert.equal(await buttons.count(), 1);
    assert.equal(await page.evaluate(() => window.copied), undefined);
    await buttons.first().click();
    assert.equal(await page.evaluate(() => window.copied), 'Иванов Иван Иванович\nА123ВС 777');
    assert.equal(await page.evaluate(() => window.changed), 0);
    assert.equal(await page.locator('.s1826p-copy-notice').textContent(), '✓ Скопировано\n' + await page.evaluate(() => window.copied));
    await page.evaluate(() => {
      document.querySelector('#msg').textContent = 'Спасибо';
      document.querySelector('#msg').parentElement.insertAdjacentHTML('beforebegin','<div class="bx-im-message-text__container">Ольга</div>');
    });
    await page.locator('.bx-im-message-text__container + .s1826p-message-copy').click();
    assert.equal(await page.evaluate(() => window.copied), 'Ольга');
    assert.equal(await page.locator('.s1826p-copy-notice').textContent(), '✓ Скопировано\n' + await page.evaluate(() => window.copied));
    assert.equal(await buttons.count(), 1);
    await page.evaluate(() => {
      navigator.clipboard.writeText = async () => { throw Error('denied'); };
      document.execCommand = () => false;
      document.querySelector('.bx-im-message-text__container').firstChild.data = 'Кузнецова Анна';
    });
    await page.locator('button[title*="Кузнецова"]').click();
    assert.equal(await page.locator('dialog textarea').inputValue(), 'Кузнецова Анна');
    await page.getByText('Закрыть', { exact: true }).click();
    await page.evaluate(() => document.querySelector('.bx-imol-content-openlines').remove());
    await buttons.waitFor({ state: 'detached' });
    assert.equal(await page.locator('.s1826p-copy-notice').count(), 0);
    assert.deepEqual(errors, []);
    console.log('PASS', engine, 'lines only, copy on click, edits, history, clipboard refusal');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
