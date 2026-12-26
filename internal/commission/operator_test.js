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
    addEventListener(){}, insertAdjacentElement(){}, querySelectorAll(){return [];}, classList:{toggle(){},add(){},remove(){},contains(){return false;}}
  });
  return elements.get(id);
}
const context = vm.createContext({
  onConfigureClick(){},console, assert, requests, clearTimeout, setTimeout, AbortController,
  document:{createElement:()=>element(Symbol()),body:{appendChild(){}},querySelector:element,addEventListener(){},querySelectorAll(){return [];}, getElementById:element},
  window:{addEventListener(){}}, save(){}, load:(_,v)=>v, $:element,
  reportPageError:e=>{throw Error(e);}
});
const run = s => vm.runInContext(s,context);
for (const file of ['operator-api.js','fixtures.js','rdm-universe.js','sacn-out.js','fx-layout.js']) {
  const source = read(file);
  for (const [,id] of source.matchAll(/\$\('([^']+)'\)/g)) assert.ok((html+source).includes('id="'+id+'"'),id);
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
  // One fixture found on two ports of a universe shares no slot with another fixture.
  const twice = rigInventory([node,{...node,id:'b'}]);
  assert.equal(twice.records.length,2);
  assert.ok(twice.records.every(r=>!r.problems.length));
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
  // A fixture that has gone does not hold up the next one, and stays listed for a retry.
  assert.deepEqual(requests,['first','first','second']);
  assert.equal(run('flIdentOn.key'),'b');
  assert.ok(run('flUnconfirmed'));
  assert.deepEqual(run('[...flLost.keys()].join()'),'a');
  requests.length=0;
  await run('flCall=async url=>{requests.push(url);return {fixture:{...f,identify:false}}};flIdent(null)');
  assert.deepEqual(requests,['second']);
  assert.equal(run('flIdentOn'),null);
  await run('flIdent(null,true)');
  assert.deepEqual(requests,['second','first']);
  assert.equal(run('flLost.size'),0);

  // A refused level shows until one is taken; levels dropped by Stop are no error.
  await run('operatorRequest=async()=>{throw Error("no")};soError="";soSet(7,[[1,1]]);soFlush();soWrites');
  assert.match(run('soLevelErrors.get(7)'),/Could not set levels on universe 7/);
  // A successful write in the same flush cannot acknowledge the failed universe.
  await run('operatorRequest=async(url,b)=>{if(b.universe===7)throw Error("refused");return {}};soSet(7,[[1,3]]);soSet(8,[[1,4]]);soFlush();soWrites');
  assert.match(run('soLevelErrors.get(7)'),/refused/);
  assert.equal(run('soLevelErrors.has(8)'),false);
  await run('operatorRequest=async()=>({});soSet(7,[[1,2]]);soFlush();soWrites');
  assert.equal(run('soLevelErrors.size'),0);
  assert.equal(run('soError'),'');
  await run('soSet(7,[[1,3]]);soFlush();soPost("stop").then(()=>soWrites)');
  assert.equal(run('soLevelErrors.size'),0);
  assert.equal(run('soError'),'');

  // Off Control, a refused patch says where the override is.
  await run('soOn=false;operatorRequest=async()=>{throw Error("Desk is sending universe 7. Nothing was sent. Tick \\"Send over other sources\\" to send anyway.")}');
  await assert.rejects(run('soPatchAdd({universe:7})'),/Nothing was sent\. To patch it anyway, open Control.*universe 7/);

  // A layout conflict reads the layouts again and can keep the edit as a copy.
  await run(`flLayouts=[{id:'L1',revision:1,name:'Front',squares:[]}];flId='L1';
    globalThis.answers=['Mine',null];operatorDialog=async()=>answers.shift();
    flCall=async(url,m,b)=>{if(url.endsWith('/save')&&b.id)throw Error('layout changed on another screen');
      const theirs={id:'L1',revision:2,name:'Front',squares:[]};
      return b?{id:'L2',layouts:[theirs,{...b,id:'L2',revision:1}]}:{layouts:[theirs]};}`);
  assert.equal(await run("flSave({...flLayouts[0],squares:[{x:1}]})"),true);
  assert.equal(run('flId'),'L2');
  assert.equal(run('flLayouts[1].squares.length'),1);
  assert.equal(await run("flId='L1';flSave({...flLayouts[0],revision:1})"),false);
  assert.equal(run('flLayouts[0].revision'),2);

  // A stale form cannot submit against the fallback layout after cancellation.
  for (const kind of ['rename','delete']) {
    requests.length=0;
    await run(`flLayouts=[{id:'A',name:'Front',revision:1,squares:[]}];flId='A';
      flForm={kind:'${kind}',name:'Revised front'};flSel=['1,1'];flSqPick='1.1';flPick='fixture';
      operatorDialog=async()=>null;
      flCall=async(url,m,b)=>{
        if(b){requests.push(b.id);throw Error('deleted on another screen')}
        return {layouts:[{id:'B',name:'Back',revision:2,squares:[]}]};
      };
      flFormGo()`);
    assert.equal(run('flId'),'B');
    assert.equal(run('flForm'),null);
    assert.ok(run('!flSel.length && !flSqPick && !flPick'));
    await run('flFormGo()');
    assert.deepEqual(requests,['A']);
  }

  // Opening a fixture from the inventory keeps RDM state this page changed since the inventory was read.
  await run(`renderRdmUni=()=>{};
    fixtureNodes=[{id:'n',ip:'1',at:new Date(1000),ports:[{port:1,rdm:true,source:'sACN U5',universe:5},{port:2,rdm:false,source:'sACN U6',universe:6}],read:{1:{fixtures:[f]}}}];
    ruNodes=[];ruTakeInventory();
    ruTakePorts(ruNodes[0],[{port:1,rdm:true,source:'sACN U5',universe:5},{port:2,rdm:true,source:'sACN U6',universe:6}]);
    ruSlot(ruNodes[0],{port:2}).read={fixtures:[f]};
    ruTakeInventory()`);
  assert.equal(run('ruNodes[0].ports[1].rdm'),true);
  assert.equal(run('ruPort["n|2"].read.fixtures.length'),1);
  await run('fixtureNodes[0].at=new Date(Date.now()+1000);ruTakeInventory()');
  assert.equal(run('ruNodes[0].ports[1].rdm'),false);
  console.log('operator_test.js: ok');
})().catch(e=>{console.error(e);process.exitCode=1});
