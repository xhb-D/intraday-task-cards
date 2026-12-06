// Use an installed Playwright and Chrome. The temporary browser context has its own storage.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
async function run() {
  const port = readFileSync(path.join(__dirname,'../.preview-port'),'utf8').trim();
  const browser = await chromium.launch({channel:'chrome'});
  try {
    const context = await browser.newContext();
    let page = await context.newPage();
    const home = 'http://127.0.0.1:' + port + '/#/home';
    const button = name => page.getByRole('button',{name,exact:true});
    await page.goto(home);
    await button('GC 当前交易权限 保守 · 激进一致 只找多').click();
    await page.getByRole('group',{name:'激进方案'}).getByRole('radio',{name:'暂停'}).check();
    await button('完成').click();
    await page.reload();
    await button('GC 当前交易权限 激进 暂停').waitFor();
    await page.close();
    page = await context.newPage();
    await page.goto(home);
    await button('GC 当前交易权限 激进 暂停').click();
    await page.getByRole('radio',{name:'只找多',exact:true}).check();
    await button('完成').click();
    await button('GC 当前交易权限 保守 · 激进一致 只找多').waitFor();
    for (const theme of ['light','dark']) {
      await page.getByRole('combobox',{name:'外观'}).selectOption(theme);
      for(const width of [1440,1280,1024,390,375,320]) {
        await page.setViewportSize({width,height:850});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
      }
    }
    console.log('PASS: independent permission edit, merge, reload, reopen, themes and six viewport widths');
  } finally { await browser.close(); }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
