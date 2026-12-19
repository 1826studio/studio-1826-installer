'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium, webkit } = require('playwright');

(async () => {
    const browser = process.env.WEBKIT ? await webkit.launch() :
        await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    try {
        const context = await browser.newContext();
        const errors = [];
        context.on('page', page => page.on('pageerror', e => errors.push(String(e))));
        const portal = 'https://1826studio.bitrix24.ru';
        const app = 'https://app.bitrix24.ru/app.6805e7948ac458.97401951/test';
        await context.route('**/*', route => {
            const url = new URL(route.request().url());
            if (!route.request().isNavigationRequest()) return route.abort();
            const body = url.href === app ?
                '<button aria-pressed="true">Павелецкая</button><div class="place-select-container"></div><div class="s26-icons">test</div>' :
                url.pathname === '/popup' ? '<iframe src="/slider"></iframe>' : '<iframe src="' + app + '"></iframe>';
            return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<html><body>' + body + '</body></html>' });
        });
        await context.addInitScript({ path: path.join(__dirname, '../studio1826.user.js') });
        const main = await context.newPage();
        const url = portal + '/marketplace/app/129/';
        await main.goto(url);
        async function verify(page, off) {
            const frame = page.frames().find(f => f.url() === app);
            assert.ok(frame);
            await frame.waitForFunction(hidden =>
                document.documentElement.classList.contains('s26-off') === hidden &&
                document.querySelector('#studio1826-booking-style-v3')?.sheet?.disabled === hidden &&
                (getComputedStyle(document.querySelector('.s26-icons')).display === 'none') === hidden &&
                !!document.querySelector('#studio1826-daily-passes-button') !== hidden,
                off, { timeout: 5000 });
        }
        const toggle = page => page.locator('.s-head-toggle').evaluate(button => button.click());
        await verify(main, false);
        await toggle(main);
        await verify(main, true);
        const popup = await context.newPage();
        await popup.setViewportSize({ width: 650, height: 480 });
        await popup.goto(portal + '/popup');
        await verify(popup, true);
        await popup.reload();
        await verify(popup, true);
        const second = await context.newPage();
        await second.goto(url);
        await verify(second, true);
        await toggle(second);
        await verify(main, false);
        await verify(popup, false);
        assert.equal(await main.locator('.s-head-toggle').getAttribute('aria-checked'), 'true');
        await toggle(main);
        await verify(popup, true);
        await verify(second, true);
        assert.deepEqual(errors, []);
        console.log('PASS', browser.browserType().name(), 'nested slider, reload, two calendar windows');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
