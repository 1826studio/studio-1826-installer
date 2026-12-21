const test = require('node:test');
const assert = require('node:assert/strict');
const { equipmentRequest, checkEquipment } = require('../studio1826-passes.user.js');
const sample = `Заявка на оборудование № 1826-2026-00100 (без брони на сайте)
Павелецкая · Зал 70 м²
25.12.2026 · 18:00–19:00
Контакт: Анна
Телефон: +7 (000) 000-00-01
Номер брони для сверки: 42
Сделка в Битриксе: https://1826studio.bitrix24.ru/crm/deal/details/42/
• Profoto D1 500 Air × 2 · включено
• Sandbag 12 кг × 1 · включено
Предварительная сумма: 0 ₽`;
const req = equipmentRequest(sample);
const time = t => '2026-12-25T' + t + ':00+03:00';
const deal = (ID, from, to, branch='111') => ({ ID, UF_CRM_1726582733243:branch, CONTACT_ID:'1',
  UF_CRM_DATETIME_START:time(from), UF_CRM_DATETIME_END:time(to) });
const deals = [deal('42','18:00','19:00'),deal('43','17:00','18:30'),deal('44','18:30','19:00'),
  deal('45','18:20','18:40'),deal('46','19:00','20:00'),deal('47','18:00','19:00','113'),
  {...deal('48','18:00','19:00'), STAGE_SEMANTIC_ID:'F'}];
const ids = {42:70,43:45,44:45,45:110,47:70};
async function rest(method, {id,filter}) {
  if (method === 'crm.deal.list') {
    assert.equal(filter['>UF_CRM_DATETIME_END'], '2026-12-25T15:00:00.000Z');
    return deals;
  }
  if (method === 'crm.contact.get') return {ID:'1', PHONE:[{VALUE:'80000000001'}]};
  if (method !== 'crm.deal.productrows.get' || !ids[id]) throw Error('unexpected');
  return [{PRODUCT_NAME:'Зал ' + ids[id] + ' (П)',QUANTITY:1},
    {PRODUCT_NAME:'Profoto D1 500 Air', QUANTITY:id === '44' ? 3 : 1},
    {PRODUCT_NAME:'Profoto D1 1000 Air',QUANTITY:5}];
}
const run = (r, api=rest) => checkEquipment(r, api, () => true);
test('Оборудование: только другие залы, пик одновременного использования, без смежных и отменённых', async () => {
  const calls = [];
  const out = await run(req,(method,args) => { calls.push(method); return rest(method,args); });
  assert.equal(out.id,'42');
  assert.equal(out.partial,false);
  assert.deepEqual(out.items.map(i=>[i.qty,i.peak]), [[2,4],[1,0]]);
  assert.deepEqual(out.items[0].halls,['Зал 45 × 3','Зал 110 × 1']);
  assert.deepEqual(calls,['crm.deal.list',...Array(4).fill('crm.deal.productrows.get')]);
});
test('Оборудование: другой филиал, конфликт ссылок, поиск по телефону и отсутствие брони', async () => {
  const other = equipmentRequest(sample.replace('Павелецкая','Серпуховская'));
  assert.equal(other.branch,'113');
  assert.equal((await run(other)).id,undefined);
  assert.equal((await run({...other, ids:[]})).id,'47');
  assert.equal((await run(equipmentRequest(sample.replace('details/42','details/49')))).id,undefined);
  assert.equal((await run({...req, hall:'Зал 75'})).id,undefined);
  assert.equal((await run({...req, phone:'',ids:[]})).id,undefined);
});
test('Оборудование: ошибка загрузки товаров помечается, пустой шаблон не принимается', async () => {
  assert.equal((await run(req,(m,p)=>p.id==='43'?null:rest(m,p))).partial,true);
  assert.equal(equipmentRequest(sample.split('•')[0]),null);
});
