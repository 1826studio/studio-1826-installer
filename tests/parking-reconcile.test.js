const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parkingReconciliation, addMissingParking } = require('../studio1826-passes.user.js');
const request = { day: '2026-12-19', comment: 'А123ВС777' };
const report = { rows: [{ number: 'А123ВС 777', ms: 136 * 60000 }] };
const deal = { ID: '42', COMMENTS: 'А123ВС777', CURRENCY_ID: 'RUB', UF_CRM_1726582733243: '111', STAGE_ID: 'NEW', UF_CRM_DATETIME_START: '2026-12-19T10:00:00+03:00' };
const parking = qty => ({ ID: '7', PRODUCT_ID: 65593, PRODUCT_NAME: 'Парковка (1 час) (П)', PRICE: 150, QUANTITY: qty });
const hall = { ID: '8', PRODUCT_NAME: 'Зал 100 (П)', PRICE: 2000, QUANTITY: 2, DISCOUNT_RATE: 10 };
function fake(initial) {
  let rows = structuredClone(initial); const calls = [];
  const rest = async (method, params) => {
    calls.push({ method, params });
    if (method === 'crm.deal.get') return structuredClone(deal);
    if (method === 'crm.deal.productrows.get') return structuredClone(rows);
    if (method === 'crm.product.get') return { NAME: 'Парковка (1 час) (П)', ACTIVE: 'Y' };
    if (method === 'crm.item.productrow.add') {
      rows.push({ ...parking(params.fields.quantity), ID: '9' }); return { productRow: { id: 9 } };
    }
    throw new Error('Unexpected REST: ' + method);
  };
  return { rest, calls, rows: () => structuredClone(rows) };
}
test('суммирует несколько строк парковки, остальные товары исключает', () => {
  assert.deepEqual(parkingReconciliation([parking(1), parking(1), hall], report), { bookedHours: 2, bookedAmount: 300, requiredHours: 3, requiredAmount: 450, deltaHours: 1, deltaAmount: 150, excessHours: 0, complete: true });
});
test('добавляет только разницу; повторный запуск ничего не пишет', async () => {
  const initial = [parking(1), hall]; const db = fake(initial);
  const added = await addMissingParking(db.rest, 42, request, report, initial);
  assert.equal(added.added, 2);
  assert.equal(db.calls.filter(c => c.method === 'crm.item.productrow.add').length, 1);
  assert.deepEqual(db.rows()[1], hall);
  assert.deepEqual(db.calls.find(c => c.method === 'crm.item.productrow.add').params.fields, { ownerId: 42, ownerType: 'D', productId: 65593, price: 150, quantity: 2, measureCode: 796 });
  await addMissingParking(db.rest, 42, request, report, db.rows());
  assert.equal(db.calls.filter(c => c.method === 'crm.item.productrow.add').length, 1);
});
test('при избытке ничего не уменьшает', async () => {
  const initial = [parking(6)]; const db = fake(initial);
  const result = await addMissingParking(db.rest, 42, request, report, initial);
  assert.equal(result.added, 0); assert.equal(result.plan.excessHours, 3);
});
test('неполный расчёт, изменённые товары и неверная дата блокируют запись', async () => {
  const initial = [parking(1)]; const db = fake(initial);
  await assert.rejects(() => addMissingParking(db.rest, 42, request, { rows: [...report.rows, { error: 'номер не найден' }] }, initial), /Не все машины/);
  await assert.rejects(() => addMissingParking(db.rest, 42, request, report, []), /Товары изменились/);
  await assert.rejects(() => addMissingParking(db.rest, 42, { ...request, day: '2026-12-20' }, report, initial), /Дата/);
  assert.equal(db.calls.some(c => c.method === 'crm.item.productrow.add'), false);
});
test('сбой подтверждения записи не приводит к автоматической повторной записи', async () => {
  const initial = [parking(1)]; const db = fake(initial);
  const broken = async (method, params) => method === 'crm.item.productrow.add' ? {} : db.rest(method, params);
  await assert.rejects(() => addMissingParking(broken, 42, request, report, initial), /Не удалось подтвердить/);
});

test('согласование списка сохраняет ведущие нули и не пропускает ошибочные строки', () => {
  const { confirmedCars } = require('../studio1826-passes.user.js');
  assert.deepEqual(confirmedCars('A007BC 77\n345'), { numbers: ['007', '345'], plates: { '007': 'А007ВС 77', '345': null } });
  assert.throws(() => confirmedCars('123\nошибка'), /строку/);
  assert.throws(() => confirmedCars('А123ВС777\nВ123ТТ99'), /Совпадают/);
});

test('та же тройка цифр у другой машины и другая цена блокируют запись', async () => {
  const initial = [{ ...parking(1), PRICE: 120 }];
  const db = fake(initial);
  await assert.rejects(addMissingParking(db.rest, 42, { ...request, plates: { 123: 'В123ТТ 99' } }, report, initial), /номера/);
  await assert.rejects(addMissingParking(db.rest, 42, request, report, initial), /цену/);
  assert.equal(db.calls.some(c => c.method === 'crm.item.productrow.add'), false);
});

test('после ошибки чтения каталога сверяет активный товар по второму API', async () => {
  const db = fake([hall, parking(1)]);
  const rest = async (method, params) => {
    if (method === 'crm.product.get') throw Object.assign(new Error(), { issue: 'bitrix_error' });
    if (method === 'catalog.product.get') return { product: { id: 65593, active: 'Y', name: parking(1).PRODUCT_NAME } };
    return db.rest(method, params);
  };
  assert.equal((await addMissingParking(rest, 42, request, report, db.rows())).added, 2);
});

test('отказ каталога до отправки отличим от ошибки записи', async () => {
  const db = fake([hall]), trace = {};
  const rest = async (method, params) => {
    if (method.endsWith('product.get')) throw Object.assign(new Error('denied'), { issue: 'bitrix_error' });
    return db.rest(method, params);
  };
  await assert.rejects(addMissingParking(rest, 42, request, report, db.rows(), trace), /denied/);
  assert.equal(trace.phase, 'catalog_alt');
  assert.equal(trace.writeAttempted, false);
  assert.equal(db.calls.some(c => c.method.endsWith('.add')), false);
});

test('3 из 9 ч уже в товарах, ответ потерян и список обновился с задержкой — одна запись 6 ч', async () => {
  const initial = [hall, parking(3)], db = fake(initial), trace = {};
  let stale = false;
  const rest = async (method, params) => {
    if (stale && method === 'crm.deal.productrows.get') { stale = false; return initial; }
    const result = await db.rest(method, params);
    if (method === 'crm.item.productrow.add') {
      stale = true;
      throw Object.assign(new Error(), { issue: 'bitrix_error' });
    }
    return result;
  };
  const result = await addMissingParking(rest, 42, request, { rows: Array(3).fill(report.rows[0]) }, initial, trace);
  assert.equal(result.added, 6);
  assert.equal(result.plan.bookedAmount, 1350);
  assert.equal(db.calls.filter(c => c.method.endsWith('.add')).length, 1);
  assert.equal(trace.writeAttempted, true);
});

test('при отказе записи и неизменных товарах не повторяет добавление', async () => {
  const db = fake([hall]), trace = {};
  let attempts = 0;
  const rest = async (method, params) => {
    if (method !== 'crm.item.productrow.add') return db.rest(method, params);
    attempts++;
    throw Object.assign(new Error('denied'), { issue: 'bitrix_error', reason: 'rights' });
  };
  await assert.rejects(addMissingParking(rest, 42, request, report, db.rows(), trace), { reason: 'rights' });
  assert.equal(attempts, 1);
  assert.equal(trace.phase, 'add');
  assert.equal(trace.writeAttempted, true);
});
