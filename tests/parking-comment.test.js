const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parkingNumbers, parkingCharge, parkingReport, parkingPlate, parkingTotals } = require('../studio1826-passes.user.js');
test('номера: полный номер, три цифры, повторы, телефон', () => {
  assert.deepEqual(parkingNumbers('А123ВС 777, 456, 123; +79991234567'), ['123', '456']);
});
test('округление остатка строго больше 15 минут; итог по машинам', () => {
  for (const [minutes, hours] of [[15, 0], [16, 1], [60, 1], [75, 1], [76, 2], [120, 2], [135, 2], [136, 3]]) {
    assert.deepEqual(parkingCharge(minutes * 60000), { hours, amount: hours * 150 });
  }
  const text = parkingReport([{ number: '123', ms: 75 * 60000 }, { number: '456', ms: 76 * 60000 }], '2026-12-19');
  assert.match(text, /3 ч — 450 ₽/);
  assert.match(text, /2 ч 31 мин/);
});
test('неполный поиск не объявляет полный итог', () => {
  assert.match(parkingReport([{ number: '123', error: 'номер не найден' }], '2026-12-19'), /Подытог/);
});

test('полные номера нормализуются и дата актуальности попадает в текст', () => {
  assert.equal(parkingPlate({ carNumber: 'a123bc', carRegion: '777' }), 'А123ВС 777');
  const until = Date.parse('2026-12-19T09:00:00+03:00');
  const text = parkingReport([{ number: 'А123ВС 777', ms: 76 * 60000 }], '2026-12-19', { until, calculatedAt: until + 3000 });
  assert.match(text, /А123ВС 777/);
  assert.match(text, /19.12.2026, 09:00:00 МСК/);
  assert.match(text, /19.12.2026, 09:00:03 МСК/);
  assert.deepEqual(parkingTotals([{ ms: 75 * 60000 }, { ms: 76 * 60000 }, { error: 'нет данных' }]), { ms: 151 * 60000, hours: 3, amount: 450, incomplete: true });
});
