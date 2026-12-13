import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const key='trading-control-center:v1';
function boot(data = new Map(), time='21:23:45') {
  let now=0;
  const date=s=>Date.parse('2026-12-10T'+s+'+08:00');
  now=date(time);
  const handlers=new Map(), nodes=new Map(), errors=[];
  const add=(type,fn)=>handlers.set(type,[...(handlers.get(type)||[]),fn]);
  const element=()=>({hidden:true,dataset:{},options:[],children:[],attributes:{},parentElement:{},nextElementSibling:{},style:{setProperty(){}},
    classList:{add(){},toggle(){}}, listeners:{},addEventListener(type,fn){(this.listeners[type]??=[]).push(fn)},
    querySelector(){return element()}, querySelectorAll(){return []}, setAttribute(k,v){this.attributes[k]=v}, add(c){this.options.push(c)},
    appendChild(c){this.children.push(c);return c},append(...args){this.children.push(...args)},replaceChildren(...args){this.children=args},
    focus(){},showModal(){this.open=true},close(){this.open=false}});
  const $=s=>{if (!nodes.has(s)) nodes.set(s,element());return nodes.get(s)};
  const document={body:{dataset:{review:'v01'}},querySelector:$,querySelectorAll:()=>[],getElementById:id=>$('#'+id),createElement:element,addEventListener:add};
  const storage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
  const context={document,window:{addEventListener:add},location:{hash:'#/home',hostname:'xhb-d.github.io',search:''},localStorage:storage,console:{error(...args){errors.push(args)}},
    setInterval(){return 1},clearInterval(){},setTimeout(){return 1},clearTimeout(){},Option:function(){},Blob,URL,URLSearchParams,TextEncoder,Intl,structuredClone,
    Date:class extends Date{static now(){return now}}};
  vm.runInNewContext(readFileSync(new URL('../dist/app.bundle.js',import.meta.url),'utf8'),context);
  const fire=type=>handlers.get(type)?.forEach(fn=>fn({}));
  const change=(symbol,rv)=>{const el={dataset:{rv},closest:()=>({dataset:{symbol}})};
    for(const fn of $('#cards').listeners.click)fn({detail:1,target:{closest:sel=>sel==='button[data-rv]'?el:null}})};
  const order=(symbol,checked)=>$('#cards').listeners.change.forEach(fn=>fn({target:{matches:()=>true,checked,closest:()=>({dataset:{symbol}})}}));
  return {data,document,errors,$,change,order,fire,move:t=>{now=date(t);fire('pageshow')},saved:()=>JSON.parse(data.get(key)).sections,html:()=>$('#cards').innerHTML};
}
test('Release: production starts without demo or forced GC hiding',()=>{
  const data=new Map([['review-v01:trading-control-center:v1','untouched']]);
  const x=boot(data);
  assert.deepEqual(x.errors,[]);
  assert.deepEqual([...x.html().matchAll(/<article [^>]+data-symbol="(\w+)"/g)].map(a=>a[1]),['CL','ES','GC']);
  assert.equal(data.get('review-v01:trading-control-center:v1'),'untouched');
  assert.deepEqual([...data.keys()],['review-v01:trading-control-center:v1',key]);
  assert.equal(x.saved().review,undefined);assert.equal(x.$('#rv-on').attributes['aria-checked'],'false');
  assert.equal(x.saved().dailyBias.cards.CL.aggressive.permission,'paused');
  assert.ok(x.saved().dailyBias.cards.GC);
  assert.match(x.$('#review-host').innerHTML,/全局复核提醒/);
});
test('Release: switches, protection, persistence, visual alarm and no scope mutation',()=>{
  let x=boot(); const prior=x.saved();
  x.change('CL','low');x.change('ES','high');x.order('CL',true);
  x.$('#rv-sound').onclick();x.$('#rv-on').onclick();
  assert.deepEqual(x.errors,[]);
  x=boot(x.data);
  assert.equal(x.saved().review.sound,false);
  assert.equal(x.saved().review.enabled,true);
  assert.match(x.html(),/有待成交入场挂单[\s\S]*入场挂单待成交 · 锁定重点/);
  x.move('21:25:00');assert.match(x.$('#rv-message').textContent,/CL、ES.*5M/);
  x.order('CL',false);x.move('21:30:00');assert.match(x.$('#rv-message').textContent,/CL、ES、GC.*30M/);
  x.move('21:35:00');assert.match(x.$('#rv-message').textContent,/ES.*5M/);assert.doesNotMatch(x.$('#rv-message').textContent,/CL/);
  x.move('22:19:00');assert.match(x.$('#rv-warning').textContent,/跳过/);
  x.document.hidden=true;x.fire('visibilitychange');x.document.hidden=false;x.fire('visibilitychange');assert.match(x.$('#rv-warning').textContent,/后台/);
  x.$('#rv-on').onclick();x.move('22:30:00');assert.equal(x.$('#rv-message').textContent,'');
  for (const name of ['intraday','dailyBias','chime','riskManager']) assert.deepEqual(x.saved()[name],prior[name]);
});
test('Release: preserve prior canonical bytes on open and before first review write',()=>{
  const seed=boot(); const raw=seed.data.get(key);
  const data=new Map([[key,raw],['intraday-task-cards:v1:commodity-preferences',JSON.stringify({hiddenSymbols:['GC']})]]);
  const x=boot(data);
  assert.equal(data.get(key),raw);
  assert.doesNotMatch(x.html(),/<article [^>]+data-symbol="GC"/);
  x.change('CL','high');
  assert.equal(data.get(key+':before-review'),raw);
  x.change('ES','high');
  assert.equal(data.get(key+':before-review'),raw);
  assert.equal(x.saved().review.cards.CL.focus,true);
  assert.equal(x.saved().review.cards.ES.focus,true);
  assert.deepEqual(x.saved().dailyBias,JSON.parse(raw).sections.dailyBias);
});
test('Release: active legacy chime prevents duplicate clock, disabling review restores original control',()=>{
  const clock='trading-control-center:natural-chime:run:v1';
  const data=new Map([[clock,JSON.stringify({version:1,intent:'running',generation:1,updatedAt:0})]]);
  const x=boot(data);
  x.$('#rv-on').onclick();
  assert.match(x.$('#rv-warning').textContent,/暂停自然周期报时/);
  assert.equal(x.saved().review,undefined);
  data.delete(clock);
  x.$('#rv-sound').onclick(); x.$('#rv-on').onclick();
  assert.equal(x.$('#home-top-region').hidden,true);
  x.$('#rv-on').onclick();
  assert.equal(x.$('#home-top-region').hidden,false);
});
