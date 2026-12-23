'use strict';
// Регрессия реального DOM: h-full у фильтров + flex-col justify-between у правой колонки.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    const errors = []; page.on('pageerror', e => errors.push(String(e)));
    await page.route('https://1826studio.bitrix24.ru/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<html><body style="margin:0"><iframe src="https://app.bitrix24.ru/app.6805e7948ac458.97401951/test" style="width:100%;height:100vh;border:0"></iframe></body></html>' }));
    const rooms = `<div id="rooms" class="place-select-container h-full flex flex-col"><div style="height:28px;flex:none">Помещения</div><div class="place-select-list overflow-scroll h-full" id="filters"><label><input type="checkbox" checked>Павелецкая</label><label><input type="checkbox" checked>Гримерные (Павелецкая)</label><label><input type="checkbox" checked>Оборудование на выезд</label></div></div>`;
    await page.route('https://app.bitrix24.ru/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<html><head><style>
      *{box-sizing:border-box}body{margin:0;background:#eef2f4}#branch,.react-calendar__tile--active{position:absolute;left:8px;top:8px}.flex{display:flex}.flex-col{flex-direction:column}.justify-between{justify-content:space-between}.h-full{height:100%}.overflow-scroll{overflow:scroll}label{display:block;height:42px;padding:10px;background:#edf7ff}.place-select-container{background:white;border-radius:10px;padding-top:12px}.desctop-right-bar{width:300px;height:calc(100vh - 16px);margin:8px 8px 8px auto}.desctop-right-bar2{height:310px;flex:none;background:white;border-radius:10px}.desctop-right-bar>div:last-child{height:34px;flex:none;background:white}
      </style></head><body><button id="branch" aria-pressed="true">Павелецкая</button><div class="react-calendar__tile--active"><abbr aria-label="19 декабря 2026 г.">19</abbr></div>
      <div class="desctop-right-bar flex flex-col justify-between"><div class="desctop-right-bar2">Календарь</div><div id="room-wrapper">${rooms}</div><div id="studio1826-notes">Старое поле заметок</div><div id="footer">Настройки приложения</div></div></body></html>` }));
    await page.goto('https://1826studio.bitrix24.ru/marketplace/app/129/');
    const script = fs.readFileSync(path.join(__dirname, '../studio1826.user.js'), 'utf8');
    await page.addScriptTag({ content: script });
    const frame = page.frames().find(f => f.url().startsWith('https://app.bitrix24.ru'));
    await frame.evaluate(() => localStorage.setItem('studio1826.notes', 'Сохранённый текст'));
    await frame.addScriptTag({ content: script });
    const button = frame.locator('#studio1826-daily-passes-button'); await button.waitFor();
    const verify = async () => {
      const state = await frame.evaluate(() => {
        const button = document.getElementById('studio1826-daily-passes-button');
        const host = document.querySelector('.place-select-container');
        const footer = document.getElementById('footer');
        const sidebar = document.querySelector('.desctop-right-bar');
        const rect = button.getBoundingClientRect(), hr = host.getBoundingClientRect(), fr = footer.getBoundingClientRect(), sr = sidebar.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width/2, rect.y + rect.height/2);
        return { count:document.querySelectorAll('#studio1826-daily-passes-button').length, inHost:button.parentElement===host,
          inside:rect.bottom<=hr.bottom+1 && hr.bottom<=fr.top+1 && fr.bottom<=sr.bottom+1 && fr.bottom<=innerHeight+1, clickable:hit===button,
          notes:!!document.getElementById('studio1826-notes'), text:localStorage.getItem('studio1826.notes') };
      });
      assert.deepEqual(state, { count:1, inHost:true, inside:true, clickable:true, notes:false, text:'Сохранённый текст' });
    };
    await verify();
    assert.equal(await page.locator('[data-feature="notes"]').count(), 0);
    await frame.locator('.desctop-right-bar').screenshot({ path:path.join(tmpdir(), '1826-sidebar-fixed.png') });
    await page.setViewportSize({ width:900, height:650 });
    await frame.waitForFunction(() => parseFloat(document.querySelector('.place-select-container').style.getPropertyValue('--s26-pass-list-max')) < 200);
    await verify();
    await frame.evaluate(() => { const filters=document.getElementById('filters'); for(let i=0;i<20;i++){const label=document.createElement('label'); label.textContent='Зал '+i; filters.append(label);} });
    await verify();
    await frame.locator('.desctop-right-bar').screenshot({ path:path.join(tmpdir(), '1826-sidebar-expanded-fixed.png') });
    await button.click();
    await frame.getByText('Нет ответа от скрипта', {exact:false}).waitFor();
    // React заменяет контейнер — кнопка возвращается в новый список, не в старый wrapper.
    await frame.evaluate(html => { document.getElementById('room-wrapper').innerHTML=html; }, rooms);
    await button.waitFor(); await verify();
    assert.deepEqual(errors, []);
    console.log('PASS: real h-full sidebar, collapsed/expanded filters, short viewport, clickable button, React replacement, no notes/settings, saved text preserved');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
