// NODE_PATH=<путь к node_modules с jsdom> node tests/ui-butler.js
const { JSDOM } = require('jsdom');
const assert = require('node:assert/strict');
const script = require('node:fs').readFileSync(require.resolve('../studio1826-passes.user.js'), 'utf8');
const lib = require('../studio1826-passes.user.js');
const { window } = new JSDOM(`<div class="bx-im-content-chat__container">
  <div class="bx-im-chat-header__info"><span class="bx-im-elements-editable-chat-title__wrap">Дворецкий - Открытая линия</span></div>
  <button></button></div><main><input type="date" value="2027-01-03"><summary></summary><ol></ol></main>`, {url:'https://example.test/'});
const doc = window.document;
const title = doc.querySelector('span');
title.getClientRects = () => [{}];
const requests = [];
const deps = { ...lib, location:window.location, document: doc, Option: window.Option, dialogKey: () => '', textOf: el => el.textContent,
  DEAL_SELECT: [], dealCache: new Map(), bitrixRest: (method, params) => new Promise(resolve => requests.push({ method, params, resolve })) };
const install = Function(...Object.keys(deps), script.slice(script.indexOf('  function rentalIds('),
  script.indexOf('  async function manualPasses(')) + '\nreturn installCommentAction;')(...Object.values(deps));
const ui = { panel: doc.querySelector('main'), chat: '', anchor: doc.querySelector('button'), from: doc.querySelector('input'),
  status: doc.querySelector('ol'), summary: doc.querySelector('summary'), refresh() {} };
install(ui);
const check = doc.querySelector('[type=checkbox]');
const tick = () => new Promise(resolve => setImmediate(resolve));
async function run() {
  assert.equal(requests.length, 0);
  check.click();
  assert.equal(requests[0].params.filter['>=UF_CRM_DATETIME_START'], '2027-01-02T21:00:00.000Z');
  const change = day => { ui.from.value = day; ui.from.dispatchEvent(new window.Event('change')); };
  change('2027-01-04');
  assert.equal(requests[1].params.filter.UF_CRM_1726582733243, '111');
  const deal = { ID: '12', UF_CRM_1726582733243: '111', UF_CRM_PRODUCTCONTROL:'Зал 70 (П)(2300) - 1шт', UF_CRM_DATETIME_START: '2027-01-04T12:00:00+03:00' };
  requests[1].resolve([deal, {...deal, ID:'15', UF_CRM_1726582733243:'113'},
    {...deal, ID:'16', UF_CRM_PRODUCTCONTROL:'Зал 45 (П)(2300) - 1шт'},
    {...deal, ID:'13', STAGE_SEMANTIC_ID:'F'}, {...deal, ID:'14', UF_CRM_DATETIME_START:'2027-01-04T09:00:00+03:00'}]);
  await tick();
  requests[0].resolve([]);
  await tick();
  const cards = doc.querySelectorAll('.pass-agenda button');
  assert.deepEqual([...doc.querySelectorAll('.hall')].map(e => e.textContent), ['Зал 70', 'Зал 45']);
  assert.equal(cards.length, 3, doc.querySelector('.hint').textContent);
  assert.ok(ui.needsTarget());
  cards[0].click();
  assert.equal(ui.commentId(), '14');
  assert.ok(ui.validTarget('14'));
  title.textContent = 'Клиент';
  assert.ok(!ui.validTarget('14'));
  title.textContent = 'Дворецкий - Открытая линия';
  change('2027-01-05');
  assert.ok(ui.needsTarget());
  check.click();
  requests[2].resolve([]);
  await tick();
  assert.equal(ui.commentId(), null);
  title.textContent = 'Клиент';
  check.click();
  assert.equal(requests.length, 3);
  assert.equal(doc.querySelector('[aria-label="Бронь до оформления"]').hidden, false);
  check.click();
  title.textContent = 'Дворецкий - Открытая линия';
  ui.from.value = '2027-01-04';
  ui.openRequest({ day:ui.from.value, name:'Анна', number:'test', phone:'0000000001', hall:'Зал 70' });
  requests[3].resolve([{...deal, CONTACT_ID:'123'}]);
  await tick();
  assert.equal(requests[4].method, 'crm.contact.get');
  requests[4].resolve({ID:'123', NAME:'Анна', PHONE:[{VALUE:'+70000000001'}]});
  await tick();
  assert.equal(ui.commentId(), '12');
  assert.match(doc.querySelector('.pre-comment').textContent, /Совпали зал, телефон и имя/);
  change('2027-01-05');
  assert.ok(ui.needsTarget());
  assert.equal(requests.length, 6);
  check.click();
  title.textContent = 'Клиент';
  ui.anchor.getClientRects = () => [{}];
  doc.body.insertAdjacentHTML('beforeend', '<a href="/crm/deal/details/42/">Аренда №42</a>');
  doc.querySelector('a').getClientRects = () => [{}];
  check.click();
  const pre = doc.querySelector('[aria-label="Бронь до оформления"] button');
  pre.click();
  assert.equal(ui.commentId(), '42');
  assert.equal(pre.getAttribute('aria-pressed'), 'true');
  ui.setBatch({ key:'', anchor:ui.anchor, labels:['Тест'], day:'2027-01-05' });
  const post = doc.querySelector('[aria-label="Бронирование для комментария"] button');
  post.click();
  assert.equal(post.getAttribute('aria-pressed'), 'true');
  assert.equal(post.parentElement.nextElementSibling.disabled, false);
  console.log('OK');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
