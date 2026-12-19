const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildDayPassCandidates, existingDayPass, reconcileDayPasses } = require('../studio1826-passes.user.js');
const { calendarPassDay } = require('../studio1826.user.js');
const day = '2027-01-03';
const guest = (name, plate = '') => ({ id: 1, name, carNumber: plate, carRegion: plate ? '777' : '', dateStart: '2027-01-02T21:00:00Z', dateFinish: '2027-01-03T20:59:59Z', isArchived: false });
test('дата берётся с годом из выбранного дня, без подстановки сегодня', () => {
  const doc = label => ({ querySelector: () => ({ getAttribute: () => label }) });
  assert.equal(calendarPassDay(doc('3 января 2027 г.')), day);
  assert.equal(calendarPassDay(doc('31 февраля 2027 г.')), null);
  assert.equal(calendarPassDay({ querySelector: () => null }), null);
});
test('все брони P, имена/контакты/машины; повторы и отменённые исключены; неполный номер отмечен', () => {
  const base = { UF_CRM_1726582733243: '111', STAGE_SEMANTIC_ID: 'P', TITLE: 'Аренда №1' };
  const result = buildDayPassCandidates([
    { ...base, ID: 1, COMMENTS: 'Иванов Иван\nПетров Петр\nА123ВС777\n590', CONTACT_ID: 9 },
    { ...base, ID: 2, COMMENTS: 'Иванов Иван\nА123ВС777' },
    { ...base, ID: 3, STAGE_SEMANTIC_ID: 'F', COMMENTS: 'Отменов Иван' },
    { ...base, ID: 4, UF_CRM_1726582733243: '113', COMMENTS: 'Другой Иван' }
  ], [{ ID: 9, LAST_NAME: 'Сидорова', NAME: 'Анна' }]);
  assert.deepEqual(new Set(result.entries.map(e => e.label)), new Set(['Иванов Иван', 'Петров Петр', 'Машина · А123ВС 777', 'Сидорова Анна']));
  assert.equal(result.duplicates, 2);
  assert.match(result.issues.join('\n'), /590.*полный госномер/);
});
test('марки машин и заметки не становятся людьми', () => {
  const result = buildDayPassCandidates([{ ID: 1, UF_CRM_1726582733243: '111', COMMENTS: 'Мерседес x643те799\nДобавить Красный Фон\nДжили х413вс977' }]);
  assert.deepEqual(result.entries.map(e => e.label), ['Машина · Х643ТЕ 799', 'Машина · Х413ВС 977']);
});
test('машина найдена независимо от имени владельца; другой день и архив не засчитываются', () => {
  const g = guest('Иванов Иван', 'А123ВС');
  assert.ok(existingDayPass([g], 'Машина · А123ВС 777', day));
  assert.ok(existingDayPass([guest('Другой Владелец', 'Х123ТТ')], 'Машина · А123ВС 99', day));
  assert.equal(existingDayPass([g], 'Машина · А124ВС 777', day), undefined);
  assert.ok(existingDayPass([g], 'Иван Иванов', day));
  assert.ok(existingDayPass([guest('Иванов Иван Иванович')], 'Иванов Иван', day));
  assert.ok(existingDayPass([guest('Старшинова Эльвира Викторовна')], 'Старшинова ЭВ', day));
  assert.equal(existingDayPass([g], 'Иванов Иван', '2027-01-04'), undefined);
  assert.equal(existingDayPass([{ ...g, isArchived: true }], 'Иванов Иван', day), undefined);
});
test('проверка ничего не создаёт; оформление только недостающих; повтор без дублей', async () => {
  let creates = 0; const guests = [guest('Иванов Иван')];
  const service = { list: async () => structuredClone(guests), create: async label => { creates++; guests.push({ ...guest(label), id: creates + 1 }); }, wait: async () => {} };
  const labels = ['Иванов Иван', 'Петров Петр'];
  const check = await reconcileDayPasses({ labels, day, create: false }, service);
  assert.deepEqual(check.results.map(r => r.status), ['existing', 'missing']); assert.equal(creates, 0);
  const made = await reconcileDayPasses({ labels, day, create: true }, service);
  assert.deepEqual(made.results.map(r => r.status), ['existing', 'created']); assert.equal(creates, 1);
  await reconcileDayPasses({ labels, day, create: true }, service); assert.equal(creates, 1);
});
test('проверяет ещё раз перед созданием; ошибка останавливает пакет', async () => {
  let reads = 0, writes = 0;
  const service = { list: async () => ++reads === 1 ? [] : [guest('Иванов Иван')], create: async () => { writes++; }, wait: async () => {} };
  const out = await reconcileDayPasses({ labels: ['Иванов Иван'], day, create: true }, service);
  assert.equal(out.results[0].status, 'existing'); assert.equal(writes, 0);
  const failed = await reconcileDayPasses({ labels: ['Иванов Иван', 'Петров Петр'], day, create: true }, { list: async () => [], create: async () => { throw new Error('offline'); }, wait: async () => {} });
  assert.equal(failed.results.length, 1); assert.equal(failed.results[0].status, 'error');
});
