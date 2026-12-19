'use strict';
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const path = require('node:path');

(async () => {
    const browser = process.env.WEBKIT ? await webkit.launch() : await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.route('**/*', route => route.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><html><head></head><body><div id="pagetitle">CRM</div></body></html>'
        }));
        await page.addInitScript(() => {
            localStorage.setItem('studio1826-theme-primary-color', '#46171c');
            localStorage.setItem('studio1826-hide-ui-state', 'true');
        });
        await page.addInitScript({ path: path.resolve(__dirname, '../studio1826.user.js') });
        const check = async step => {
            assert.deepEqual(await page.evaluate(() => [
                getComputedStyle(document.body).getPropertyValue('--ui-color-primary').trim(),
                getComputedStyle(document.querySelector('#pagetitle')).display,
                document.querySelectorAll('#studio1826-custom-theme-style').length
            ]), ['#46171c', 'none', 1], step);
        };
        await page.goto('https://1826studio.bitrix24.ru/crm/');
        await check('document-start');
        await page.evaluate(() => {
            history.pushState({}, '', '/stream/');
            document.head.replaceWith(document.createElement('head'));
            document.documentElement.className = 'bitrix';
        });
        await check('new head');
        await page.evaluate(() => document.getElementById('studio1826-custom-theme-style').remove());
        await check('removed style');
        await page.evaluate(() => {
            const css = document.createElement('style');
            css.textContent = 'body.bitrix { --ui-color-primary: blue !important }';
            document.body.className = 'bitrix';
            document.head.append(css);
        });
        await check('late styles');
        await page.evaluate(() => {
            localStorage.setItem('studio1826-theme-primary-color', '#abcdef');
            window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        });
        assert.equal(await page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--ui-color-primary').trim()), '#abcdef');
        assert.deepEqual(errors, []);
        console.log('Theme OK');
    } finally { await browser.close(); }
})();
