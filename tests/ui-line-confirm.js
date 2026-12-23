'use strict';
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const code = require('node:fs').readFileSync(require.resolve('../studio1826-passes.user.js'), 'utf8');
async function run(mode) {
  const dom = new JSDOM(`<div class="bx-imol-content-default-openlines__container">
    <button data-testid="openlines-header-finish-btn"></button>
    <div class="bx-im-textarea__container"><div class="bx-imol-textarea-buttons"></div>
    <div class="bx-im-textarea-send-button"></div></div></div>`,
    {url:'https://1826studio.bitrix24.ru/?IM_DIALOG=chat10', runScripts:'outside-only'});
  const w = dom.window, d = w.document;
  try {
    w.HTMLElement.prototype.getClientRects = () => [{}];
    w.eval(`const LINES_BUTTONS='.bx-imol-textarea-buttons';
      const dialogKey=()=>new URL(location.href).searchParams.get('IM_DIALOG');
      ${code.slice(code.indexOf('  function lineKey('),code.indexOf('  let previewCache;'))}
      installLineClose()();`);
    let confirmed = 0;
    const modal = d.createElement('div');
    modal.className = 'popup-window';
    modal.innerHTML = (mode === 'other' ? 'Удалить диалог?' : 'Завершить этот диалог?') +
      '<button>Да</button><button>Отмена</button>';
    modal.querySelector('button').onclick = () => confirmed++;
    if (mode === 'existing') d.body.append(modal);
    d.querySelector('[data-testid]').onclick = () => {
      if (mode === 'switch') w.history.replaceState(null, '', '?IM_DIALOG=chat12');
      if (mode === 'escape') d.dispatchEvent(new w.KeyboardEvent('keydown', {key:'Escape'}));
      if (mode === 'sync') d.body.append(modal);
      else w.queueMicrotask(() => d.body.append(modal));
    };
    const close = d.querySelector('.s1826-line-close');
    close.click();
    assert.equal(confirmed, 0);
    close.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(confirmed, ['sync','async'].includes(mode) ? 1 : 0, mode);
  } finally { w.close(); }
}
(async () => {
  for (const mode of ['sync','async','existing','other','switch','escape']) await run(mode);
  console.log('PASS line confirm');
})().catch(err => { console.error(err); process.exitCode = 1; });
