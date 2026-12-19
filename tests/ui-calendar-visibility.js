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
                '<button aria-pressed="true">Павелецкая</button><div class="place-select-container"></div><div class="deal-item-contaner"><div class="reserve-title-label">Зал 100 (П)</div><div class="reserve-phone-label">Парковка, 1 ч <b>КОМ: А123ВС777</b></div></div>' :
                url.pathname === '/popup' ? '<iframe src="/slider"></iframe>' : '<iframe src="' + app + '"></iframe>';
            const intercept = url.pathname === '/workspace' ?
                '<script>window.addEventListener("message", e => e.stopImmediatePropagation())</script>' : '';
            return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<html><body>' + intercept + body + '</body></html>' });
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
                !!document.querySelector('.s26-ico-car') !== hidden &&
                !!document.querySelector('#studio1826-daily-passes-button') !== hidden,
                off, { timeout: 5000 });
        }
        const toggle = page => page.locator('.s-head-toggle').evaluate(button => button.click());
        await verify(main, false);
        await toggle(main);
        await verify(main, true);
        const workspace = await context.newPage();
        await workspace.setViewportSize({ width: 750, height: 600 });
        await workspace.goto(portal + '/workspace');
        await verify(workspace, true);
        const child = workspace.frames().find(f => f.url() === app);
        await child.evaluate(() => {
            document.documentElement.className = 'workspace';
            const style = document.getElementById('studio1826-booking-style-v3');
            document.head.append(style);
            document.body.append(document.querySelector('.deal-item-contaner').cloneNode(true));
            window.dispatchEvent(new Event('resize'));
        });
        await verify(workspace, true);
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
        await verify(workspace, false);
        assert.equal(await main.locator('.s-head-toggle').getAttribute('aria-checked'), 'true');
        await toggle(main);
        await verify(popup, true);
        await verify(second, true);
        await verify(workspace, true);
        assert.deepEqual(errors, []);
        console.log('PASS', browser.browserType().name(), 'nested slider, reload, two calendar windows');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
