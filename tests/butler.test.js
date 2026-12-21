const test = require('node:test');
const assert = require('node:assert/strict');
const { butlerRequest, matchButler, parseNames } = require('../studio1826-passes.user.js');
const sample = `Пропуска на Павелецкую № 1826-2026-00100
пт, 25 декабря 2026 · Зал 70 м²
Контакт: Анна, +7 (000) 000-00-01
Участники (1):
Петрова Мария Ивановна`;
const request = butlerRequest(sample);

test('Дворецкий: в пропуск попадают только участники', () => {
  assert.equal(request.day, '2026-12-25');
  assert.equal(request.hall, 'Зал 70');
  assert.deepEqual(parseNames(request.text).names, ['Петрова Мария Ивановна']);
  for (const bad of ['Заявка на оборудование', 'Пропуска на другую площадку']) {
    assert.equal(butlerRequest(sample.replace('Пропуска на Павелецкую', bad)), null);
  }
  assert.equal(butlerRequest(sample.replace('(1)', '(2)')), null);
  assert.equal(butlerRequest(sample.replace('25 декабря', '30 февраля')), null);
  assert.equal(butlerRequest(sample + '\nМашины (1):\nА123ВС 77').text.split('\n').length, 2);
});

const row = { group:'Зал 70', id:'42', contact:'12' };
const rest = async (method, {id}) => {
  assert.equal(method, 'crm.contact.get');
  return { ID:id, NAME:'Анна', PHONE:[{VALUE:id === '12' ? '80000000001' : '80000000002'}] };
};
const find = (rows, req = request, api = rest) => matchButler(rows, req, api, () => true);

test('Дворецкий: единственное точное совпадение в нужном зале', async () => {
  const match = await find([row, {...row, id:'43', contact:'13'}, {...row, id:'44', group:'Зал 45'}]);
  assert.equal(match.selected, '42');
  assert.equal(match.matches.length, 1);
});

test('Дворецкий: неоднозначность, несовпадение или ошибка требуют ручного выбора', async () => {
  for (const result of [await find([row, {...row, id:'43'}]), await find([row, {...row, id:'44', contact:''}]),
    await find([row], {...request, name:'Елена'}), await find([row], {...request, phone:'0000000002'}),
    await find([row], request, async () => { throw Error('Нет доступа'); }),
    await find([row], {...request, hall:''})]) assert.ok(!result.selected);
});
