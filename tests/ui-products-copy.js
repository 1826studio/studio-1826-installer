'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage({permissions:['clipboard-read','clipboard-write']});
    page.setDefaultTimeout(5000);
    const rows=[
      {ID:'88',PRODUCT_NAME:'Гримёрное место',QUANTITY:1,PRICE:400},
      {ID:'89',PRODUCT_NAME:'Profoto D1 500 Air',QUANTITY:1,PRICE:1500},
      {ID:'90',PRODUCT_NAME:'Отражатель',QUANTITY:1,PRICE:0}
    ];
    await page.route('**/*',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:
      '<div id="deal_product_editor_crm_entity_product_list_container"><div class="crm-entity-product-list-wrapper-top-panel-left-buttons"><button>Добавить товар</button></div><table>'+
      rows.map(row=>'<tr class="main-grid-row-body"><td><input name="deal_product_editor_product_row_'+row.ID+'_QUANTITY" value="1"><input name="deal_product_editor_product_row_'+row.ID+'_SUM" value="'+(row.PRICE||'')+'"></td></tr>').join('')+
      '</table><span data-total="totalCost">1 900</span><span>К оплате 500</span></div>'}));
    await page.goto('https://1826studio.bitrix24.ru/crm/deal/details/31/');
    await page.evaluate(rows=>{
      window.BX={rest:{callMethod:(m,p,cb)=>{
        if(m!=='crm.deal.productrows.get'||p.id!=='31') throw Error('unexpected');
        cb({data:()=>rows});
      }}};
    },rows);
    await page.addScriptTag({path:require.resolve('../studio1826-passes.user.js')});
    const copy=page.getByText('Скопировать информацию для клиента');
    await copy.click();
    await page.getByText('Скопировано для клиента').waitFor();
    const text=await page.evaluate(()=>navigator.clipboard.readText());
    assert.equal(text,await page.locator('dialog pre').textContent());
    assert.match(text,/Profoto D1 500 Air × 1 — 1\s500 ₽/);
    assert.match(text,/Отражатель × 1 — 0 ₽/);
    assert.match(text,/Итого: 1\s900 ₽$/);
    await page.getByText('Закрыть',{exact:true}).click();
    await page.locator('input[name$="_QUANTITY"]').first().fill('2');
    await copy.click();
    await page.getByText(/Товары отличаются/).waitFor();
    assert.equal(text,await page.evaluate(()=>navigator.clipboard.readText()));
    console.log('PASS Chrome products: actual clipboard, total, changed quantities');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
