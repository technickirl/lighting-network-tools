'use strict';
// No browser dependency. Exercise the same scripts and deferred responses as the shell.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname,'public',name),'utf8');
const html = read('index.html');
const requests = [];
const elements = new Map();
function element(id) {
  if (!elements.has(id)) elements.set(id, {
    value:'', checked:false, disabled:false, dataset:{}, children:[], style:{},
    addEventListener(){}, querySelectorAll(){return [];}, classList:{toggle(){},add(){},remove(){},contains(){return false;}}
  });
  return elements.get(id);
}
const context = vm.createContext({
  onConfigureClick(){},console, assert, requests, clearTimeout, setTimeout, AbortController,
  document:{querySelector:element,addEventListener(){},querySelectorAll(){return [];}, getElementById:element},
  window:{addEventListener(){}}, load:(_,v)=>v, $:element,
  reportPageError:e=>{throw Error(e);}
});
const run = s => vm.runInContext(s,context);
for (const file of ['operator-api.js','fixtures.js','sacn-out.js','fx-layout.js']) {
  const source = read(file);
  for (const [,id] of source.matchAll(/\$\('([^']+)'\)/g)) assert.ok(html.includes('id="'+id+'"'),id);
  vm.runInContext(source,context,{filename:file});
}
run(`
  soDrawLevels = soRender = renderFxLayout = flNote = () => {};
  function refreshIdentify(){}
  const f = {uid:'A',model:'Dimmer',start:1,footprint:2};
  const node = {id:'a',ip:'10.0.0.1',ports:[{port:1,universe:7}],read:{1:{fixtures:[f]}}};
  const x = {key:'a',f,n:node,p:node.ports[0],url:'first'};
  const inventory = rigInventory([node,{...node,id:'b',read:{1:{fixtures:[{...f,uid:'B',start:2}]}}}]);
  assert.equal(inventory.slots.get(7)[1].length,2);
  assert.ok(inventory.records.every(r=>r.problems.includes('Overlap')));
  assert.equal(inventory.slots.get(7).length,512);
  const large = rigInventory(Array.from({length:100},(_,i)=>({...node,id:String(i),ports:[{port:1,universe:i+1}],
    read:{1:{fixtures:Array.from({length:10},(_,j)=>({...f,uid:i+'-'+j,start:j*2+1}))}}})));
  assert.equal(large.records.length,1000);
  assert.equal(large.slots.size,100);
  assert.equal(large.records.filter(x=>x.problems.length).length,0);
  soOn = true; so={fixtures:[{name:'Mover',universe:7,address:1,channels:[{},{}]}]};
`);
(async () => {
  await assert.rejects(run('sacnPatchOne(f,7)'),/Address occupied/);
  run('so.fixtures[0].rdmKey=fixtureIdentity(f)');
  assert.equal((await run('sacnPatchOne(f,7)')).status,'already');
  await assert.rejects(run('sacnPatchOne({...f,personality:2},7)'),/Address occupied/);
  run('operatorRequest=async (url,body)=>{requests.push(url.split("/").pop());return {}}');
  await run('soSet(7,[[1,255]]);soPost("release",{universe:7})');
  await run('soFlush();soWrites');
  assert.deepEqual(requests,['release']);
  requests.length=0;
  await run('soSet(7,[[1,255]]);soFlush();soPost("release",{universe:7})');
  assert.deepEqual(requests,['levels','release']);
  requests.length=0;
  const start = run('soPost("start")');
  await run('soPost("stop")');
  await assert.rejects(start,/Cancelled/);
  assert.deepEqual(requests,['stop']);
  requests.length=0;
  await run('flIdentOn={...x,x}; flCall=async url=>{requests.push(url);throw Error("offline")};flIdent({...x,key:"b",url:"second"})');
  assert.deepEqual(requests,['first','first']);
  assert.equal(run('flIdentOn.key'),'a');
  assert.ok(run('flUnconfirmed'));
  await run('flCall=async()=>({fixture:{...f,identify:false}});flIdent(null)');
  assert.equal(run('flIdentOn'),null);
  console.log('operator_test.js: ok');
})().catch(e=>{console.error(e);process.exitCode=1});
