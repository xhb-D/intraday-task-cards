import test from 'node:test';
import assert from 'node:assert/strict';
import {intradayV6 as model} from '../src/intraday-v6/index.js';
import {captureUi} from '../src/capture-ui.js';
import {renderHistoryArchive} from '../src/history-archive.js';
import {makeEnvelope} from '../src/capture-persistence.js';
import {makeUnified,withBiasBoard,normalizeImport,loadBiasPreview,commitUnified,UNIFIED_KEY,PRE_UPGRADE_KEY} from '../src/capture-unified.js';
import {pair} from './fixtures/intraday-v6.js';

const workspace = () => model.createWorkspace(0);
const board = () => model.createBiasBoard(workspace().cards,true);
const html = (symbol,plans) => captureUi.renderCard(workspace(),symbol,{plans});
const tags = (markup,field) => [...markup.matchAll(new RegExp('data-field="'+field+'"','g'))].length;
function store(raw = null) {
  const values = new Map(raw === null ? [] : [[UNIFIED_KEY,raw]]);
  return {getItem:k=>values.get(k) ?? null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
}
for (const [symbol,count] of [['GC',1],['CL',2],['ES',1]]) {
  test(symbol+' demo preview renders the correct number of independent labels',()=>{
    const markup = html(symbol,board().cards[symbol]);
    assert.equal(tags(markup,'bias'),count); assert.equal(tags(markup,'permission'),count);
    assert.doesNotMatch(markup,/data-action="structure"|HTF关键位|<details[^>]+ open/);
    if (symbol === 'CL') assert.match(markup,/暂时只找多/);
  });
}
test('Split and merge only the edited field, including temporary status',()=>{
  const plans = board().cards.GC;
  for (const [field,value] of [['bias','bearish'],['permission','paused'],['temporary',true]]) {
    const old = structuredClone(plans), key = field === 'bias' ? 'bias' : 'permission';
    plans.aggressive[field] = value;
    assert.equal(tags(html('GC',plans),key),2);
    assert.equal(tags(html('GC',plans),key === 'bias' ? 'permission' : 'bias'),1);
    assert.deepEqual(plans.conservative,old.conservative);
    plans.aggressive[field] = old.aggressive[field];
    assert.equal(tags(html('GC',plans),key),1);
  }
});
test('Preview unified JSON round trip preserves all six independent plans including escaped notes',()=>{
  const value = withBiasBoard(makeUnified(),true), plans = value.sections.dailyBias.cards;
  const before = structuredClone(plans);
  Object.assign(plans.CL.aggressive,{basis:'<img src=x>',reviewCondition:'复核\n撤销',updatedAt:123});
  assert.deepEqual(plans.GC,before.GC); assert.deepEqual(plans.ES,before.ES); assert.deepEqual(plans.CL.conservative,before.CL.conservative);
  assert.match(html('CL',plans.CL),/&lt;img src=x&gt;/); assert.doesNotMatch(html('CL',plans.CL),/<img src=x>/);
  assert.deepEqual(normalizeImport(JSON.parse(JSON.stringify(value)),makeUnified()).state,value);
  const storage=store(), saved=commitUnified(storage,value,{expectedRaw:null});
  assert.deepEqual(loadBiasPreview(storage,true).state,saved);
});
test('Old V6 migrates once with byte-exact backup, open trades and original snapshots',()=>{
  const {state} = pair(), old = makeUnified(makeEnvelope(state)), raw=JSON.stringify(old),storage=store(raw);
  const first=loadBiasPreview(storage,true),second=loadBiasPreview(storage,true);
  assert.deepEqual(first.state,second.state);assert.equal(storage.getItem(PRE_UPGRADE_KEY),raw);
  for (const key of ['intraday','riskManager','chime']) assert.deepEqual(first.state.sections[key],old.sections[key]);
  for (const [symbol,plans] of Object.entries(first.state.sections.dailyBias.cards)) {
    for(const plan of Object.values(plans)) {
      assert.equal(plan.bias,state.cards[symbol].bias);assert.equal(plan.permission,'paused');assert.match(plan.reviewCondition,/复核/);
    }
  }
});
for (const corrupt of ['{broken', 'bad plan', 'unknown version']) test('Corruption protection: '+corrupt,()=>{
  const active=withBiasBoard(makeUnified(),true);
  if(corrupt==='bad plan') active.sections.dailyBias.cards.ES.conservative.temporary=true;
  if(corrupt==='unknown version') active.sections.dailyBias.version=7;
  const raw=corrupt==='{broken'?corrupt:JSON.stringify(active),storage=store(raw);
  assert.equal(loadBiasPreview(storage,true).source,'recovery-required');assert.equal(storage.getItem(UNIFIED_KEY),raw);
});
test('Historical range snapshots remain readable while current range settings require a manual replacement',()=>{
  const plans=board().cards.GC, state=workspace();
  for(const plan of Object.values(plans)) plan.permission='range_edges';
  const historical={version:1,scheme:'both',direction:'long',plans};
  const rec=model.chooseSetup(state,'GC','spb',1,historical).opportunity;
  assert.doesNotThrow(()=>makeEnvelope(state));
  assert.equal(rec.dailyBiasAtRegistration.plans.conservative.permission,'range_edges');
  assert.deepEqual(model.executionChoices(plans),[]);
  assert.throws(()=>model.decisionSnapshot(plans,'both','long'));
  assert.match(html('GC',plans),/待重新设置/);
});
test('CL requires explicit choice; pending survives pause; history snapshots survive later edits',()=>{
  const plans=board().cards.CL, state=workspace();
  assert.throws(()=>model.decisionSnapshot(plans,'both','long'));
  assert.throws(()=>model.decisionSnapshot(plans,'conservative','long'));
  const pick = () => model.decisionSnapshot(plans,'aggressive','long');
  const rec=model.chooseSetup(state,'CL','spb',1,pick()).opportunity;
  assert.equal(rec.structure3mAtRegistration,'unjudged');assert.equal(rec.dailyBiasAtRegistration.plans.aggressive.temporary,true);
  const pending=structuredClone(rec);plans.aggressive.permission='paused';plans.aggressive.temporary=false;
  assert.deepEqual(model.executionChoices(plans),[]);assert.deepEqual(rec,pending);
  assert.equal(model.markEntered(state,rec.id,2,true).changed,false);
  plans.aggressive.permission='long_only';
  model.setOpportunityStage(state,rec.id,'signal',2);model.markEntered(state,rec.id,3,true,pick());
  const active=structuredClone(rec); plans.aggressive.permission='paused';assert.deepEqual(rec,active);
  model.recordInitialStop(state,rec.id,50,4);model.markTradeExited(state,rec.id,'UNKNOWN',5,true);
  assert.equal(rec.registeredAt,1);assert.equal(rec.enteredAt,3);assert.equal(rec.endedAt,5);
  assert.match(renderHistoryArchive(state),/登记：激进 · 无偏见 · 临时只找多/);
  assert.match(renderHistoryArchive(state),/入场：激进 · 无偏见 · 只找多/);
  assert.equal(rec.researchCapture.manualEvents.length,1);
});
test('Preview rejects conflicting record direction and malformed plan snapshots',()=>{
  const state=workspace(), plans=board().cards.GC;
  const pick=model.decisionSnapshot(plans,'both','long');
  const rec=model.chooseSetup(state,'GC','cpb',1,pick).opportunity;
  model.markEntered(state,rec.id,2,true,pick);
  for(const plan of Object.values(plans)) plan.permission='short_only';
  const other=model.decisionSnapshot(plans,'both','short'),before=structuredClone(state);
  assert.equal(model.chooseSetup(state,'GC','bof',3,other).reason,'locked');assert.deepEqual(state,before);
  rec.dailyBiasAtEntry.direction='short';assert.throws(()=>model.assertV6State(state));
});

test('Unset is independently selectable, distinguishable from neutral and paused, and survives restoration',()=>{
  const value=withBiasBoard(makeUnified(),true), plans=value.sections.dailyBias.cards.GC;
  for(const plan of Object.values(plans)) Object.assign(plan,{permission:'unset',bias:'unset'});
  assert.equal(tags(html('GC',plans),'bias'),1);
  assert.equal(tags(html('GC',plans),'permission'),1);
  assert.deepEqual(model.executionChoices(plans),[]);
  Object.assign(plans.aggressive,{permission:'paused',bias:'neutral'});
  assert.equal(tags(html('GC',plans),'bias'),2);
  assert.equal(tags(html('GC',plans),'permission'),2);
  const storage=store();
  commitUnified(storage,value,{expectedRaw:null});
  assert.deepEqual(loadBiasPreview(storage,true).state.sections.dailyBias,value.sections.dailyBias);
});
test('A permitted opportunity records an explicitly unset bias without fabricating a neutral judgment',()=>{
  const state=workspace(), plans=board().cards.GC;
  for(const plan of Object.values(plans)) plan.bias='unset';
  const pick=model.decisionSnapshot(plans,'both','long');
  const record=model.chooseSetup(state,'GC','spb',1,pick).opportunity;
  assert.equal(record.biasAtRegistration,'unset');
  model.markEntered(state,record.id,2,true,pick);
  model.recordInitialStop(state,record.id,50,3);
  model.markTradeExited(state,record.id,'UNKNOWN',4,true);
  assert.match(renderHistoryArchive(state),/未设置 · 只找多/);
  assert.doesNotThrow(()=>makeEnvelope(state));
});
