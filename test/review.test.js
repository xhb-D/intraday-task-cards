import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewModel as m} from '../src/review.js';
import {commitUnified, loadBiasPreview, normalizeImport, UNIFIED_KEY, validateUnified} from '../src/capture-unified.js';
import {activeTradesForSymbol} from '../src/intraday-v6/queries.js';
import {markTradeExited,chooseSetup} from '../src/intraday-v6/model.js';
import {pair,ready,T} from './fixtures/intraday-v6.js';
const at = hm=>Date.parse('2026-12-10T'+hm+'+08:00');
const high = {symbol:'CL',period:5}, low = {symbol:'ES',period:30}, rows=[high,low];
const store = () => {
  const data=new Map();
  return {getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)};
};
test('Review: CL/ES independent, no plan-level settings',()=>{
  const r=m.initial();r.cards.CL.focus=true;assert.equal(m.status(r.cards.CL,false).period,5);assert.equal(m.status(r.cards.ES,false).period,30);
  r.cards.ES.focus=true;r.cards.CL.focus=false;assert.equal(m.status(r.cards.CL,false).period,30);assert.equal(m.status(r.cards.ES,false).period,5);
  assert.equal(m.status(r.cards.GC,false).period,30);assert.equal(r.enabled,false);
});
test('Review: aligned boundary ignores click offset and resets at midnight',()=>{
  assert.equal(m.next(rows,at('21:23:42')),at('21:25:00'));
  assert.equal(m.next([low],at('21:23:42')),at('21:30:00'));
  assert.equal(m.next(rows,at('21:25:00')),at('21:30:00'));
  assert.equal(m.next(rows,at('23:59:59')),at('00:00:00')+86400000);
  assert.equal(m.next([],at('12:00:00')),null);
});
test('Review: 30M supersedes 5M, single event and explicit scope',()=>{
  const result=m.due(rows,at('10:30:00'));
  assert.deepEqual(result.names,['CL','ES']); assert.equal(result.full,true);
  assert.match(result.text,/30M 完整复核正式偏见及权限/);
  assert.deepEqual(m.due(rows,at('11:00:00')).names,['CL','ES']);
  assert.equal(m.due([low],at('10:25:00')),null);
});
test('Review: 5M high-only and both high',()=>{
  assert.deepEqual(m.due(rows,at('11:05:00')).names,['CL']);
  assert.deepEqual(m.due([high,{...low,period:5}],at('11:05:00')).names,['CL','ES']);
});
test('Review: combined pending order and holding locks, independent clearing',()=>{
  const c=m.initial().cards.ES; c.pending=true;
  assert.equal(m.status(c,true).period,5);assert.equal(m.status(c,false).period,5);
  c.pending=false;assert.equal(m.status(c,true).period,5);assert.equal(m.status(c,false).period,30);
  assert.equal(c.focus,false);
});
test('Review: final holding exit required, an opportunity alone is not an order',()=>{
  const {state,a,b}=pair(), c=m.initial().cards.GC;
  const period=()=>m.status(c,activeTradesForSymbol(state,'GC').length>0).period;
  assert.equal(period(),5);markTradeExited(state,a.id,'UNKNOWN',T+40,true);
  assert.equal(period(),5);markTradeExited(state,b.id,'UNKNOWN',T+50,true);assert.equal(period(),30);
  const s=ready('CL'); assert.ok(chooseSetup(s,'CL','spb',T+60).changed); assert.equal(activeTradesForSymbol(s,'CL').length,0);
});
test('Review: sleep or long delay skips all expired announcements and resumes',()=>{
  const step=m.advance(rows,at('09:25:00'),at('12:31:14'));
  assert.equal(step.stale,true);assert.equal(step.event,null);assert.equal(step.next,at('12:35:00'));
  const back=m.advance(rows,step.next,at('12:35:01')); assert.deepEqual(back.event.names,['CL']);
  assert.equal(m.advance(rows,back.next,at('12:35:01')).event,null);
});
test('Review: no stale output after change to low, repeated tick or early callback',()=>{
  const target=at('09:25:00');
  assert.equal(m.advance([low],target,target).event,null);assert.equal(m.advance(rows,target,target-1).event,null);
  assert.equal(m.advance(rows,target,target+3001).event,null);
  assert.equal(m.advance(rows,target,target+3000).event.at,target);
});
test('Review: cross-tab locking, timestamp persists across leadership handover',async()=>{
  const storage=store(); let plays=0;
  const locks={request:(name,opts,cb)=>cb({name})};
  const invoke=()=>m.once({locks,storage,at:at('12:00:00'),allowed:()=>true,play:()=>plays++});
  await Promise.all([invoke(),invoke(),invoke()]); await invoke();assert.equal(plays,1);
  await m.once({locks,storage,at:at('12:05:00'),allowed:()=>false,play:()=>plays++});assert.equal(plays,1);
  await assert.rejects(m.once({storage}),/协调/);
});
test('Review: lock contention, lost storage and mute fail closed',async()=>{
  let plays=0; const cfg={storage:store(),at:T,allowed:()=>true,play:()=>plays++};
  assert.equal(await m.once({...cfg,locks:{request:(n,o,cb)=>cb(null)}}),false);
  await assert.rejects(m.once({...cfg,storage:{getItem(){throw Error('unavailable')}},locks:{request:(n,o,cb)=>cb({})}}));
  assert.equal(plays,0);
});
test('Review: unified round trip keeps sound, switch, pending, notes, both plans, GC and old Chime',()=>{
  const storage=store();const u=loadBiasPreview(storage,true).state, before=structuredClone(u.sections);
  const r=m.initial();r.enabled=true;r.sound=false;r.cards.CL.pending=true;r.cards.ES.level='5980–5990';
  u.sections.review=r;commitUnified(storage,u,{expectedRaw:null});
  const restored=loadBiasPreview(storage,true).state;
  assert.deepEqual(restored.sections.review,r);
  const backup=normalizeImport(JSON.parse(storage.getItem(UNIFIED_KEY)),restored).state;
  assert.deepEqual(backup.sections.review,r);delete backup.sections.review;
  assert.deepEqual(backup.sections,before);validateUnified(backup);
});
test('Review: malformed settings isolate corrupt backup, preserve raw',()=>{
  const storage=store(),u=loadBiasPreview(storage,true).state; u.sections.review=m.initial();
  u.sections.review.cards.CL.pending='false';const raw=JSON.stringify(u);storage.setItem(UNIFIED_KEY,raw);
  assert.equal(loadBiasPreview(storage,true).source,'recovery-required');assert.equal(storage.getItem(UNIFIED_KEY),raw);
  assert.throws(()=>normalizeImport(u,u));assert.throws(()=>m.validate({...m.initial(),extra:1}));
});
