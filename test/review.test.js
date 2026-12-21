import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewModel as m} from '../src/review.js';
import {commitUnified, loadBiasPreview, normalizeImport, UNIFIED_KEY, validateUnified} from '../src/capture-unified.js';
import {activeTradesForSymbol} from '../src/intraday-v6/queries.js';
import {markTradeExited,chooseSetup} from '../src/intraday-v6/model.js';
import {pair,ready,T} from './fixtures/intraday-v6.js';
const store = () => {
  const data=new Map();
  return {getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)};
};
test('Review: CL/ES independent, no plan-level settings',()=>{
  const r=m.initial();r.cards.CL.focus=true;assert.equal(m.status(r.cards.CL,false).period,5);assert.equal(m.status(r.cards.ES,false).period,30);
  r.cards.ES.focus=true;r.cards.CL.focus=false;assert.equal(m.status(r.cards.CL,false).period,30);assert.equal(m.status(r.cards.ES,false).period,5);
  assert.equal(m.status(r.cards.GC,false).period,30);assert.equal(r.enabled,false);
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
