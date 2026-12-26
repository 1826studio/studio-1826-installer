'use strict';
// Только фиктивные данные. Все обращения браузера перехватываются до открытия портала.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { gearItems } = require('../studio1826-passes.user.js');
const web = !!process.env.WEBKIT;
const mockDeal = (ID, branch, hall, contact) => ({
  ID, TITLE:'Тестовая съёмка', CONTACT_ID:contact, STAGE_ID:'NEW', CURRENCY_ID:'RUB',
  UF_CRM_DATETIME_START:'2035-09-11T12:00:00+03:00', UF_CRM_DATETIME_END:'2035-09-11T14:00:00+03:00',
  UF_CRM_1726582733243:branch, UF_CRM_PRODUCTCONTROL:'Зал ' + hall + (branch === '111' ? ' (П)' : ' (С)') + '(2300) - 2шт'
});
const a = mockDeal('31','111',70,'11'), b = mockDeal('32','113',70,'12');
const room = {...mockDeal('33','111',2,'0'),UF_CRM_PRODUCTCONTROL:'Гримерное место 2 (П)(400) - 1шт',
  UF_CRM_DATETIME_START:'2035-09-11T19:00:00+03:00',UF_CRM_DATETIME_END:'2035-09-11T20:00:00+03:00'};
const mockHall = d => ({ ID:Number(d.ID), PRODUCT_ID:100, PRODUCT_NAME:d.UF_CRM_PRODUCTCONTROL.split('(2300)')[0], PRICE:2300, QUANTITY:2 });
(async()=>{
  const browser = await (web ? webkit : chromium).launch({executablePath:web ? process.env.WEBKIT_PATH : process.env.CHROMIUM_PATH});
  try {
    const page = await browser.newPage({viewport:{width:1140,height:800}});
    page.setDefaultTimeout(8000);
    if (!web) await page.context().grantPermissions(['clipboard-read','clipboard-write']);
    const errors = [], writes = [], requests = [];
    let mode = 'one', extra = false, products = [mockHall(a)];
    page.on('pageerror', e=>errors.push(String(e)));
    await page.route('**/*',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:`
      <div class="bx-im-messenger__layout_content">
        <div class="bx-imol-list-recent__item --selected" aria-current="true" data-id="chat91"></div>
        <div class="bx-im-content-chat__container"><div class="bx-im-textarea__bottom">
          <div class="bx-imol-textarea-buttons"></div>
        </div></div>
      </div>`}));
    await page.exposeFunction('fixture', (method,p)=>{
      requests.push([method,p]);
      switch (method) {
        case 'imopenlines.dialog.get': return {entity_data_2:['manual','room'].includes(mode)?'':'CONTACT|11'};
        case 'crm.contact.list': return [{ID:'12',NAME:'Вера',LAST_NAME:'Тестовая'}];
        case 'crm.deal.list': return [a,mode==='many'?{...b,CONTACT_ID:'11'}:b,...(mode==='room'?[room]:[])];
        case 'crm.deal.get': return p.id==='33'?room:a;
        case 'crm.deal.productrows.get': return ['31','33'].includes(p.id)?products:[mockHall(b),
          {PRODUCT_NAME:'Aputure 600d Pro',QUANTITY:2}, ...(extra?[{PRODUCT_NAME:'Aputure Light Dome 90',QUANTITY:1}]:[])];
        case 'crm.product.list': {
          return gearItems.map((item,i)=>({ID:i+500, CATALOG_ID:15, NAME:item.name, ACTIVE:'Y',
            PRICE:mode==='price'?75:item.price,CURRENCY_ID:'RUB'})).filter(r=>r.NAME.includes(p.filter['%NAME']));
        }
        case 'catalog.catalog.list': return mode==='limited'?{denied:true}:{catalogs:[{iblockId:16,productIblockId:15}]};
        case 'crm.product.get': return {ID:String(p.id),CATALOG_ID:'15',NAME:'Соты 90 см',PRICE:'0.00000000',CURRENCY_ID:'RUB',ACTIVE:'Y'};
        case 'catalog.product.offer.list': return {offers:mode==='room'?
          [{id:901,name:'Отражатель',parentId:{value:p.filter.parentId},active:'Y'}]:[]};
        case 'catalog.price.list': return {prices:[{productId:901,price:0,currency:'RUB'}]};
        case 'crm.item.productrow.add': {
          writes.push(p.fields);
          const id = 1000+writes.length;
          products.push({ID:id,PRODUCT_NAME:mode==='room'?'Отражатель':gearItems[p.fields.productId-500].name,PRODUCT_ID:p.fields.productId,
            PRICE:p.fields.price,QUANTITY:p.fields.quantity});
          return {productRow:{id}};
        }
        default: throw Error(method);
      }
    });
    await page.goto('https://1826studio.bitrix24.ru/');
    await page.evaluate(()=>{
      const settings = new Map();
      window.GM = {getValue:(k,d)=>settings.get(k)??d,setValue:(k,v)=>settings.set(k,v)};
      window.BX={rest:{callMethod:(m,p,cb)=>window.fixture(m,p).then(value=>cb(value?.denied?
        {error:()=>({error:'ACCESS_DENIED'})}:{data:()=>value}))}};
      if (!/Chrome/.test(navigator.userAgent))
        Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{ window.copied=text; },readText:async()=>window.copied}});
    });
    await page.addScriptTag({path:require.resolve('../studio1826.user.js')});
    await page.addScriptTag({path:require.resolve('../studio1826-passes.user.js')});
    const dialog = page.locator('#s1826-gear');
    const open = ()=>page.getByRole('button',{name:'💡 Добавить оборудование',exact:true}).click();
    const click = name=>dialog.getByRole('button',{name,exact:true}).click();
    const close = async()=>{await click('Закрыть'); await dialog.waitFor({state:'detached'});};
    const shot = async name=>{if(process.env.GEAR_OUT) await dialog.screenshot({path:process.env.GEAR_OUT+'/'+name+'.png'});};
    const grid = dialog.locator('.grid');
    const search = dialog.getByLabel('Поиск оборудования');
    const submit = 'Добавить в бронирование';
    await open(); await search.waitFor();
    assert.equal(requests[0][1].CHAT_ID,'91');
    for (const [q,name] of [['амараны','Amaran 300c'],['фрострамы','Frost-frame 8x8'],['тфрейм','T-frame set'],['рамы','T-frame set']]) {
      await search.fill(q);
      assert.ok(await grid.getByText(name).isVisible(),q);
    }
    await search.fill('');
    await click('⚙ Количество');
    const stock=dialog.getByLabel('Aputure Light Dome 90',{exact:true});
    assert.equal(await stock.inputValue(),'3');
    await stock.fill('1');
    await click('Скопировать весь список');
    const stockText=await page.evaluate(()=>navigator.clipboard.readText());
    assert.match(stockText,/Aputure Light Dome 90\t1\n/);
    assert.match(stockText,/Octa 140\t4/);
    await shot('stock');
    await click('Сохранить');
    await search.waitFor();
    await close(); await open(); await search.waitFor();
    await click('⚙ Количество');
    assert.equal(await stock.inputValue(),'1');
    await stock.fill('3');
    await click('Сохранить');
    await search.waitFor();
    assert.equal(await grid.locator('button').count(),gearItems.length);
    await grid.getByText('Aputure Light Dome 90').click();
    await dialog.locator('.cart').getByText('Aputure Light Dome 90').waitFor();
    await click('Увеличить Aputure Light Dome 90');
    await click('Увеличить Aputure Light Dome 90');
    await click('Увеличить Aputure Light Dome 90');
    await dialog.getByRole('alert').getByText(/не хватает: 1/).waitFor();
    await click('Отмена');
    await click('Уменьшить Aputure Light Dome 90');
    await grid.getByText('Aputure 600d Pro').click();
    await dialog.locator('.warn').waitFor();
    assert.match(await dialog.locator('.warn').innerText(),/Серпуховская · Зал 70 × 2/);
    assert.equal(await grid.locator('[data-check]').count(),1);
    assert.equal(await dialog.getByRole('button',{name:submit}).isDisabled(),true);
    await dialog.getByText(/В это время уже забронировано в других залах/).waitFor();
    assert.match(await dialog.locator('.warn').innerText(),/На оба филиала: 7 · занято: 2 · в брони: 0 · останется: 4/);
    await shot('conflict');
    await click('Отмена');
    await search.fill('600d pro');
    assert.equal(await grid.locator('button:visible').count(),1);
    await grid.getByText('Aputure 600d Pro').click(); await click('Да, добавить');
    await search.fill('');
    assert.equal(await grid.locator('[aria-pressed=true]').count(),2);
    assert.equal(writes.length,0);
    extra = true;
    await click(submit);
    await dialog.getByText('Занятость изменилась').waitFor();
    assert.equal(writes.length,0);
    await click('Да, добавить');
    await click('Скопировать для клиента');
    await dialog.getByText('Скопировано',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),await dialog.locator('pre').textContent());
    assert.match(await dialog.locator('pre').textContent(),/Итого: 9\s300 ₽/);
    assert.equal(await dialog.locator('a').getAttribute('href'),'/crm/deal/details/31/');
    assert.deepEqual(writes.map(r=>[r.ownerId,r.quantity,r.price]),[[31,2,600],[31,1,3500]]);
    await shot('success'); await close();
    mode='many';
    await open(); await dialog.getByText(/несколько броней/).waitFor();
    assert.equal(await dialog.locator('.card').count(),2);
    await dialog.getByText(/Серпуховская/).click(); await search.waitFor(); await close();
    mode='manual'; await open();
    await dialog.locator('[type=date]').fill('2035-09-11');
    await dialog.getByLabel('Зал или имя').fill('вера 70');
    await dialog.getByLabel('Время в зале').fill('12:15');
    await dialog.getByText(/Вера Тестовая/).waitFor();
    assert.equal(await dialog.locator('.card').count(),1);
    await shot('search'); await dialog.locator('.card').click(); await search.waitFor();
    await page.setViewportSize({width:375,height:720});
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await shot('mobile');
    await page.locator('[data-id=chat91]').evaluate(el=>el.dataset.id='chat92');
    await dialog.waitFor({state:'detached'});
    await page.setViewportSize({width:1140,height:800});
    await page.evaluate(()=>{
      const widget = document.createElement('div');
      widget.id='studio1826-widget-v3'; widget.dataset.skin='dark';
      document.body.append(widget);
    });
    mode='one'; products=[mockHall(a)]; await open();
    await grid.getByText('Aputure 600d Pro').click();
    await dialog.locator('.warn').waitFor();
    await shot('dark');
    await click('Отмена'); await close();
    await page.locator('#studio1826-widget-v3').evaluate(el=>el.remove());
    mode='price'; products=[mockHall(a)]; await open();
    await grid.getByText('Aputure 300d II').click();
    await click(submit);
    await dialog.locator('.error').waitFor();
    await shot('error');
    const [download] = await Promise.all([page.waitForEvent('download'),click('Скачать файл и отправить Илье')]);
    const raw = fs.readFileSync(await download.path(),'utf8');
    assert.doesNotMatch(raw,/Вера|Тестовая|CONTACT|chat9|https:/i);
    const report = JSON.parse(raw);
    assert.equal(report.problems[0].candidates[0].price,75);
    assert.equal(report.catalog,require('../studio1826.user.js').VERSION);
    assert.equal(writes.length,2);
    await close();
    mode='room'; products=[{ID:33,PRODUCT_NAME:'Гримерное место 2 (П)',PRODUCT_ID:101,PRICE:400,QUANTITY:1}];
    await open();
    await dialog.locator('[type=date]').fill('2035-09-11');
    await dialog.getByLabel('Зал или имя').fill('гримёрное');
    await dialog.getByLabel('Время в зале').fill('19:00');
    await dialog.getByText(/Гримерное место 2/).click();
    await search.fill('отражатель');
    await grid.getByText('Отражатель').click();
    await dialog.locator('.cart').getByText('Отражатель').waitFor();
    assert.equal(writes.length,2);
    await click(submit); await click('Скопировать для клиента');
    assert.match(await dialog.locator('pre').innerText(),/Отражатель × 1 — 0 ₽/);
    assert.deepEqual(writes.slice(2),[{ownerId:33,ownerType:'D',productId:901,price:0,quantity:1}]);
    assert.equal(products.reduce((sum,r)=>sum+r.PRICE*r.QUANTITY,0),400);
    await close();
    mode='limited'; products=[mockHall(a),{ID:99,PRODUCT_NAME:'Отражатель',PRODUCT_ID:901,PRICE:0,QUANTITY:1}];
    await open(); await search.fill('отражатель'); await grid.getByText('Отражатель').click();
    await dialog.getByText(/В этой брони уже добавлено: 1 шт/).waitFor();
    await click('Отмена'); await search.fill('Соты 90'); await grid.getByText('Соты 90 см').click();
    await click(submit); await click('Скопировать для клиента');
    assert.match(await dialog.locator('pre').innerText(),/Соты 90 см × 1 — 0 ₽/);
    assert.match(await dialog.locator('pre').innerText(),/Забронировали для вас:[\s\S]*Отражатель × 1 — 0 ₽/);
    assert.equal(writes.length,4);
    assert.equal(products.length,3);
    assert.equal(products.at(-1).PRODUCT_NAME,'Соты 90 см');
    assert.deepEqual(errors,[]);
    console.log('PASS gear',browser.browserType().name(),browser.version());
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
