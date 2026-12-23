'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EQUIPMENT } = require('../studio1826.user.js');
const { gearCatalog, gearItems, gearDeal, gearBookings, gearSnapshot, gearWarning, saveGear, gearMessage } =
  require('../studio1826-passes.user.js');
const day='2035-09-11', at=t=>day+'T'+t+':00+03:00';
const raw = { ID:'42', CONTACT_ID:'53', STAGE_ID:'NEW', CURRENCY_ID:'RUB', UF_CRM_1726582733243:'111',
  UF_CRM_DATETIME_START:at('12:00'), UF_CRM_DATETIME_END:at('14:00'), UF_CRM_PRODUCTCONTROL:'Зал 70 (П)(2300) - 2шт' };
const deal=gearDeal(raw), ok=()=>true;
const [first,second,third] = gearItems.slice(0,3).map((i,n)=>({...i,qty:n+1}));
const free={...gearItems.find(i=>i.price===0),qty:1};
const base=[{ ID:'10', PRODUCT_NAME:'Зал 70 (П)', PRODUCT_ID:99, QUANTITY:2, PRICE:2300 }];
const product=(i,id,overrides)=>({ID:String(id), CATALOG_ID:'15', NAME:i.name, PRICE:String(i.price), CURRENCY_ID:'RUB', ACTIVE:'Y',...overrides});
function fixture(catalog,opts={}) {
  let rows=base;
  const writes=[], saved=[];
  async function rest(method,p) {
    switch (method) {
      case 'crm.product.list': return catalog;
      case 'catalog.catalog.list':
        if (opts.catalogError) throw Object.assign(new Error('Ошибка Битрикса'),{reason:opts.catalogError});
        return {catalogs:opts.offers?[{iblockId:16,productIblockId:15}]:[]};
      case 'crm.product.get': return opts.card || catalog.find(c=>Number(c.ID)===p.id);
      case 'catalog.product.offer.list': return {offers:opts.offers};
      case 'catalog.price.list': return {prices:opts.prices};
      case 'crm.deal.get': return opts.deal || raw;
      case 'crm.deal.productrows.get': return opts.rows || rows;
      case 'crm.item.productrow.add': {
        const {ownerType,ownerId,productId,price,quantity}=p.fields;
        assert.equal(ownerId,42); assert.equal(ownerType,'D');
        writes.push(productId);
        const id=10+writes.length;
        rows=[...rows,{ ID:id,PRODUCT_ID:productId,PRICE:opts.bad===productId?price+1:price,QUANTITY:quantity }];
        if (opts.lost) throw Object.assign(new Error('Timeout'),{issue:'bitrix_timeout'});
        return {productRow:{id}};
      }
      default: throw Error('Unexpected '+method);
    }
  }
  return { writes, saved, run:items=>saveGear(deal,items,base,rest,opts.current || ok,()=>{},saved) };
}
test('Прайс Линий совпадает с основным, повторы без отличий свёрнуты',()=>{
  assert.deepEqual(gearItems,gearCatalog(EQUIPMENT));
  assert.equal(gearItems.length,new Set(EQUIPMENT.map(i=>i[0])).size);
  assert.throws(()=>gearCatalog([['Товар',10],['Товар',20]]),/Неоднозначная/);
});
test('Линии · обе площадки, контакт, фильтрация даты, пагинация и отмены',async()=>{
  const rows=[raw,{...raw,ID:'43',UF_CRM_1726582733243:'113'}, {...raw,ID:'44',STAGE_ID:'C1:LOSE'},
    {...raw,ID:'45',STAGE_SEMANTIC_ID:'F'},{...raw,ID:'46',UF_CRM_1726582733243:'109'},
    {...raw,ID:'47',CONTACT_ID:'71'},{...raw,ID:'48',UF_CRM_DATETIME_END:at('11:00')}];
  const rest=async(_,p)=>p.start===0?Array(50).fill(raw):rows;
  assert.deepEqual((await gearBookings(rest,ok,{contact:'53',day})).map(r=>r.id),['42','43']);
  assert.deepEqual((await gearBookings(rest,ok,{day})).map(r=>r.id),['42','43','47']);
  assert.deepEqual(await gearBookings(rest,ok,{day:'2035-09-12'}),[]);
});
test('Линии · пересечения в двух филиалах, одинаковые номера залов, без своей брони, отмен и смежных интервалов',async()=>{
  const rows=[raw,{...raw,ID:'43',UF_CRM_1726582733243:'113'}, {...raw,ID:'44'},
    {...raw,ID:'45',STAGE_ID:'LOSE'},{...raw,ID:'46',UF_CRM_DATETIME_START:at('14:00'),UF_CRM_DATETIME_END:at('15:00')},
    {...raw,ID:'47',UF_CRM_DATETIME_END:at('12:00'),UF_CRM_DATETIME_START:at('10:00')},{...raw,ID:'48'}];
  const reads=[];
  const snap=await gearSnapshot(deal,async(m,p)=>{
    if (m==='crm.deal.list') return rows;
    reads.push(p.id);
    return [{PRODUCT_NAME:p.id==='44'?'Зал 45 (П)':'Зал 70'}, {PRODUCT_NAME:first.name+' (С)',QUANTITY:2}];
  },ok);
  assert.deepEqual(reads.sort(),['43','44','48']);
  assert.equal(gearWarning(deal,first,snap),'Павелецкая · Зал 45 × 2\nСерпуховская · Зал 70 × 2');
  assert.equal(gearWarning(deal,second,snap),'');
  assert.match(gearWarning(deal,second,{...snap,partial:true}),/не удалось/);
});
test('Линии · отсутствующий, неоднозначный товар и неверная цена попадают в один отчёт до записи',async()=>{
  const f=fixture([product(first,1),product(first,2,{NAME:first.name+' (П)'}),product(second,3,{PRICE:'10'}),
    product(third,4,{NAME:third.name+' (С)'}),product(third,5,{ACTIVE:'N'})]);
  await assert.rejects(f.run([first,second,third]),e=>{
    assert.equal(e.problems.length,3);
    assert.match(e.message,/несколько товаров/); assert.match(e.message,/в Битриксе 10/);
    assert.match(e.message,/не найден/); assert.equal(e.problems[0].candidates.length,5); return true;
  });
  assert.deepEqual(f.writes,[]);
  for (const data of [{PRICE:null},{PRICE:''},{CURRENCY_ID:'USD'}]) {
    const zero=fixture([product(free,11,data)]);
    await assert.rejects(zero.run([free]),/в списке/);
    assert.deepEqual(zero.writes,[]);
  }
});
test('Линии · потерянный ответ проверяется чтением, добавляем по одной строке с правильной ценой и количеством',async()=>{
  const f=fixture([product(first,1,{NAME:first.name+' (С)'}),product(first,2,{NAME:first.name+' (П)'}),
    product(second,3),product(free,4)],{lost:true});
  await f.run([first,second,free]);
  assert.deepEqual(f.writes,[2,3,4]);
  const msg=gearMessage(f.saved);
  assert.match(msg,/^Забронировали для вас:\n• Aputure 600d Pro × 1 — 3\s500 ₽/);
  assert.match(msg,/× 2 — 4\s000 ₽/); assert.match(msg,/× 1 — 0 ₽\n\nИтого: 7\s500 ₽$/);
});
test('Линии · изменения брони или чата останавливают запись',async()=>{
  for (const opts of [{deal:{...raw,CONTACT_ID:'99'}},{deal:{...raw,STAGE_ID:'LOSE'}},
    {deal:{...raw,UF_CRM_DATETIME_END:at('15:00')}},{rows:[]},{current:()=>false}]) {
    const f=fixture([product(first,11)],opts);
    await assert.rejects(f.run([first]),/измени/);
    assert.deepEqual(f.writes,[]);
  }
});
test('Линии · при отказе в доступе к списку каталогов сверяем явную цену с карточкой CRM',async()=>{
  const item={...gearItems.find(i=>i.name==='Соты 90 см'),qty:1};
  const card=product(item,521,{PRICE:'0.00000000'});
  const f=fixture([card,product(first,45)],{catalogError:'rights'});
  await f.run([item,first]);
  assert.deepEqual(f.writes,[521,45]);
  for (const change of [{PRICE:''},{PRICE:300},{CURRENCY_ID:'USD'},{NAME:'Соты 150 см'},{ID:99},
    {ACTIVE:'N'},{CATALOG_ID:'16'},{TYPE:3}]) {
    const bad=fixture([card],{catalogError:'rights',card:{...card,...change}});
    await assert.rejects(bad.run([item]),e=>e.problems[0].catalogDenied && e.problems[0].method==='crm.product.get');
    assert.deepEqual(bad.writes,[]);
  }
  for (const catalogError of ['limit','method','timeout']) {
    const bad=fixture([card],{catalogError});
    await assert.rejects(bad.run([item]),/Ошибка Битрикса/);
    assert.deepEqual(bad.writes,[]);
  }
  const noPrice=fixture([{...card,PRICE:null}],{catalogError:'rights',card});
  await assert.rejects(noPrice.run([item]),/цена не указана/);
  assert.deepEqual(noPrice.writes,[]);
});
test('Линии · при разных кодах в брони и CRM без доступа к вариациям записи нет',async()=>{
  const rows=[{...base[0],PRODUCT_NAME:free.name,PRODUCT_ID:302}];
  const rest=async method=>{
    if (method==='crm.product.list') return [product(free,301)];
    if (method==='catalog.catalog.list') throw Object.assign(new Error(),{reason:'rights'});
    assert.fail(method);
  };
  await assert.rejects(saveGear(deal,[free],rows,rest,ok,()=>{},[]),/другой код товара/);
});
test('Линии · ошибка цены после записи останавливает список и сообщает фактическую цену',async()=>{
  const f=fixture([product(first,1),product(second,2),product(third,3)],{bad:2});
  await assert.rejects(f.run([first,second,third]),e=>{
    assert.match(e.message,/Цена после записи/);
    assert.equal(e.problems[0].observed[0].price,second.price+1);
    return true;
  });
  assert.deepEqual(f.writes,[1,2]); assert.deepEqual(f.saved.map(i=>i.productId),[1]);
});
test('Линии · разные обозначения дробных размеров не объединяются при записи', async()=>{
  const item={...gearItems.find(i=>i.name.includes('1/2')),qty:1};
  const f=fixture([product(item,8,{NAME:item.name.replace('1/2','12')})]);
  await assert.rejects(f.run([item]),/название в Битриксе отличается/);
  assert.deepEqual(f.writes,[]);
});
test('Линии · бронь на Серпуховской получает только свой товар',async()=>{
  const rawS={...raw,UF_CRM_1726582733243:'113',UF_CRM_PRODUCTCONTROL:'Зал 70 (С)(2300) - 2шт'};
  const rows=[{...base[0],PRODUCT_NAME:'Зал 70 (С)'}], saved=[];
  const rest=async(m,p)=>{
    if (m==='crm.deal.get') return rawS;
    if (m==='catalog.catalog.list') return {catalogs:[]};
    if (m==='crm.product.list') return [product(first,12,{NAME:first.name+' (П)'}),product(first,13,{NAME:first.name+' (С)'})];
    if (m==='crm.deal.productrows.get') return rows.slice();
    assert.equal(m,'crm.item.productrow.add');
    assert.equal(p.fields.productId,13);
    rows.push({ID:55,PRODUCT_ID:13,PRICE:first.price,QUANTITY:1});
    return {productRow:{id:55}};
  };
  await saveGear(gearDeal(rawS),[first],rows.slice(),rest,ok,()=>{},saved);
  assert.equal(saved[0].productId,13);
});
test('Гримёрка без контакта · выбор по дате и времени, одна бесплатная вариация и прежняя стоимость',async()=>{
  const room={...raw,CONTACT_ID:'0',UF_CRM_DATETIME_START:at('19:00'),UF_CRM_DATETIME_END:at('20:00'),
    UF_CRM_PRODUCTCONTROL:'Гримерное место 2 (П)(400) - 1шт'};
  const [picked]=await gearBookings(async()=>[room],ok,{day});
  assert.equal(picked.hall,'Гримерное место 2 (П)');
  assert.equal(picked.time,'19:00–20:00');
  const item={...gearItems.find(i=>i.name==='Отражатель'),qty:1};
  const rows=[{ID:1,PRODUCT_ID:101,PRODUCT_NAME:picked.hall,QUANTITY:1,PRICE:400}], saved=[];
  const rest=async(m,p)=>{
    if (m==='crm.deal.get') return room;
    if (m==='crm.deal.productrows.get') return rows.slice();
    if (m==='crm.product.list') return [product(item,201,{PRICE:null})];
    if (m==='catalog.catalog.list') return {catalogs:[{iblockId:16,productIblockId:15}]};
    if (m==='catalog.product.offer.list') {
      assert.deepEqual(p.filter,{iblockId:16,parentId:201});
      return {offers:[{id:202,name:item.name,active:'Y',parentId:{value:'201'}}]};
    }
    if (m==='catalog.price.list') {
      assert.equal(p.filter.productId,202);
      return {prices:[{productId:202,price:'0.00',currency:'RUB'}]};
    }
    assert.equal(m,'crm.item.productrow.add');
    assert.deepEqual(p.fields,{ownerId:42,ownerType:'D',productId:202,price:0,quantity:1});
    rows.push({ID:2,PRODUCT_ID:202,PRODUCT_NAME:item.name,PRICE:0,QUANTITY:1});
    return {productRow:{id:2}};
  };
  await saveGear(picked,[item],rows.slice(),rest,ok,()=>{},saved);
  assert.equal(saved[0].productId,202);
  assert.equal(rows.reduce((n,r)=>n+r.PRICE*r.QUANTITY,0),400);
});
test('Вариации · не записываем при неоднозначности, несовпадении цены или отсутствии явного нуля',async()=>{
  const offer={id:202,name:free.name,active:'Y',parentId:{value:'201'}};
  for (const opts of [{offers:[offer,{...offer,id:203}]},{offers:[offer],prices:[]},
    {offers:[offer],prices:[{productId:202,currency:'RUB',price:100}]},{offers:[{...offer,parentId:207}]}]) {
    const f=fixture([product(free,201)],opts);
    await assert.rejects(f.run([free]),e=>{
      assert.equal(e.problems[0].offers[0].id,202);
      return true;
    });
    assert.deepEqual(f.writes,[]);
  }
});

test('Profoto D1 — только известная платная карточка, новые дубли блокируют запись', async () => {
  const item={...gearItems.find(i=>i.name==='Profoto D1 500 Air'),qty:1};
  const pair=[product(item,583,{PRICE:'0.00000000'}),product(item,41)];
  const f=fixture(pair,{catalogError:'rights'});
  const rows=await f.run([item]);
  assert.deepEqual(f.writes,[41]);
  assert.equal(rows.length,2);
  assert.equal(rows[1].PRICE,1500);
  await assert.rejects(fixture([...pair,product(item,99)]).run([item]),/несколько товаров/);
});
