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
    await page.locator('.s1826p-done').click();
    assert.ok((await area.inputValue()).startsWith('Мой текст\n'));
    assert.equal(await remind.count(), 0);
    const lineDraft = await area.inputValue();
    await page.evaluate(() => {
      history.replaceState(null, '', '/crm/deal/details/123/');
      document.body.insertAdjacentHTML('beforeend', `
        <textarea id="comment">Комментарий</textarea>
        <form class="messageservice-message-editor">
          <div data-test-role="message-text-input"><textarea id="draft">Мой текст</textarea></div>
          <div class="messageservice-message-editor__footer">
            <div class="messageservice-message-editor__footer__buttons"><button>Отправить</button><button>Отмена</button></div>
            <div>Отправим сообщение</div>
          </div>
        </form>`);
    });
    const draft = page.locator('#draft');
    await remind.click();
    assert.equal(await remind.evaluate(el => el.previousElementSibling.textContent), 'Отмена');
    const first = await draft.inputValue();
    assert.match(first, /^Мой текст\n.*пропуск.*регион/i);
    await remind.click();
    const second = await draft.inputValue();
    assert.notEqual(first, second);
    assert.equal(second.split('\n').length, 2);
    assert.ok(second.startsWith('Мой текст\n'));
    await draft.fill('Мой черновик');
    await remind.click();
    assert.ok((await draft.inputValue()).startsWith('Мой черновик\n'));
    if (process.env.LEXICAL_JS) {
      // Lexical 0.28.0, путь к Lexical.dev.js
      const lexical = require('node:fs').readFileSync(process.env.LEXICAL_JS, 'utf8');
      await page.addScriptTag({ content: '(function(exports){' + lexical + '})(window.L={});' });
      await page.evaluate(() => {
        window.BX = { UI: { Lexical: { Core: L } } };
        document.querySelector('#draft').outerHTML = '<div id="rich" contenteditable="true"></div>';
        const editor = window.editor = L.createEditor();
        editor.setRootElement(document.querySelector('#rich'));
        editor.registerUpdateListener(({ editorState }) => {
          window.message = editorState.read(() => L.$getRoot().getTextContent());
        });
        editor.update(() => {
          L.$getRoot().clear().append(L.$createParagraphNode().append(L.$createTextNode('Черновик')));
        }, { discrete:true });
      });
      await remind.click();
      const rich = await page.evaluate(() => window.message);
      assert.match(rich, /^Черновик\n.*пропуск.*регион/i);
      await remind.click();
      const next = await page.evaluate(() => window.message);
      assert.notEqual(next, rich);
      assert.equal(next.split('\n').length, 2);
      await page.evaluate(() => window.editor.update(() => {
        L.$getRoot().clear().append(L.$createParagraphNode());
      }, { discrete:true }));
      await remind.click();
      assert.match(await page.evaluate(() => window.message), /^(Здравствуйте|Добрый).*пропуск.*регион/i);
    }
    assert.equal(await page.locator('#comment').inputValue(), 'Комментарий');
    assert.equal(await page.locator('.bx-imol-content-openlines textarea').inputValue(), lineDraft);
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
    await page.evaluate(()=>{
      document.body.insertAdjacentHTML('beforeend','<section class="bx-imol-content-openlines" style="margin-top:320px"><div class="bx-im-message-default-content__text">Иванов Иван<br>Петров Пётр</div><div class="bx-imol-textarea-buttons"></div></section>');
    });
    await page.locator('.s1826p-request').click();
    const panel=page.locator('#s1826p-bx');
    assert.match(await panel.locator('textarea').inputValue(),/Иванов Иван\nПетров П[её]тр/);
    const grip=await panel.locator('h3').boundingBox();
    await page.mouse.move(grip.x+12,grip.y+10);
    await page.mouse.down(); await page.mouse.move(grip.x+170,grip.y+42,{steps:5});await page.mouse.up();
    assert.ok((await panel.locator('h3').boundingBox()).x>grip.x+100);
    await panel.locator('.close').click();
    assert.equal(await page.evaluate(()=>window.sent),0);
    assert.deepEqual(errors, []);
    console.log('PASS', engine, 'deal reminder, draft, no send, copy on click, edits, history, clipboard refusal');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
