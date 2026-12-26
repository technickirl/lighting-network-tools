'use strict';
// Run with Playwright and Chromium installed. No server or show network required.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '../internal/commission/public');

async function smoke(browser, width) {
  const page = await browser.newPage({viewport:{width,height:900}});
  const failures = [], writes = [];
  let running = true;
  page.setDefaultTimeout(5000);
  page.on('pageerror', e => failures.push(e.message));
  await page.addInitScript(() => {
    window.EventSource = class {
      addEventListener() {}
      close() {}
    };
  });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    const p = url.pathname;
    if (url.hostname !== 'operator.test') return route.abort();
    if (!p.startsWith('/api/')) {
      if (p === '/favicon.ico') return route.fulfill({status:204});
      return route.fulfill({path:path.join(root,p==='/'?'index.html':p)});
    }
    if (req.method() === 'POST') writes.push(p);
    if (p === '/api/sacn/out/stop') running = false;
    const status = {running,universes:[],priority:100,interfaces:[],profiles:[],fixtures:[],types:[],unsaved:[],name:'Test',sendTo:'multicast'};
    return route.fulfill({json:p.startsWith('/api/sacn/out') ? status :
      p==='/api/sacn' ? {universes:[],interfaces:[],discovered:[],watch:''} : {}});
  });
  await page.goto('http://operator.test/');
  await page.evaluate(() => {
    takeState({version:'test',configureUrl:'/configure/',devices:[],interfaces:[],unticked:[],peers:[],ownClashes:[],linkLost:[],artnet:{nodes:[]},discovery:{}});
    fixtureNodes = [{id:'n',ip:'10.0.0.1',name:'Truss',ports:[{port:1,rdm:true,source:'sACN U7'}],
      read:{1:{fixtures:[{uid:'A',label:'Wash',start:1,footprint:8},{uid:'B',label:'Spot',start:7,footprint:8}]}}}];
    render();
  });
  await page.locator('#opsOverview').waitFor();
  await page.locator('[data-group="fixtures"]').click();
  await page.locator('#opsFind').fill('Wash');
  assert.equal(await page.locator('#opsTable tbody tr').count(),1);
  await page.locator('#opsTable tbody button').click();
  await page.locator('[data-view="patch"]').click();
  assert.equal(await page.locator('.opsChannels button').count(),512);
  assert.equal(await page.locator('.opsChannels .conflict').count(),2);
  await page.locator('[data-group="monitor"]').click();
  await page.locator('#opsStop').click();
  await page.locator('#opsTX[data-status="off"]').waitFor();
  assert.deepEqual(writes,['/api/sacn/out/stop']);
  assert.deepEqual(failures,[]);
  await page.close();
}
(async () => {
  const browser = await chromium.launch(process.env.CHROME_CHANNEL ? {channel:process.env.CHROME_CHANNEL} : {});
  try { for (const width of [1440,820,390]) await smoke(browser,width); }
  finally { await browser.close(); }
})().catch(e => {console.error(e);process.exitCode=1;});
