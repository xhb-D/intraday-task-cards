import test from 'node:test';
import assert from 'node:assert/strict';
import {intradayV6 as model} from '../src/intraday-v6/index.js';
import {captureUi} from '../src/capture-ui.js';
import {biasDashboard} from '../src/bias-dashboard.js';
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
test('Historical range snapshots with a directional bias remain readable while the current setting is unavailable',()=>{
  const plans=board().cards.GC, state=workspace();
  for(const plan of Object.values(plans)) plan.permission='range_edges';
  const historical={version:1,scheme:'both',direction:'long',plans:structuredClone(plans)};
  for (const plan of Object.values(historical.plans))
    for (const field of ['biasReason','pauseReason','resumeCondition','revokeCondition']) delete plan[field];
  const rec=model.chooseSetup(state,'GC','spb',1,historical).opportunity;
  assert.doesNotThrow(()=>makeEnvelope(state));
  assert.equal(rec.dailyBiasAtRegistration.plans.conservative.permission,'range_edges');
  assert.deepEqual(model.executionChoices(plans),[]);
  assert.throws(()=>model.decisionSnapshot(plans,'both','long'));
  assert.match(html('GC',plans),/待重新设置/);
});
test('Range permission is available only to a neutral plan and respects the direction lock', () => {
  const plans = board().cards.GC;
  Object.assign(plans.conservative, {bias:'neutral', permission:'range_edges'});
  for (const bias of ['unset', 'bullish', 'bearish']) {
    Object.assign(plans.aggressive, {bias, permission:'range_edges'});
    assert.deepEqual(model.executionChoices(plans), [
      {scheme:'conservative', direction:'long'}, {scheme:'conservative', direction:'short'}
    ]);
    assert.throws(() => model.decisionSnapshot(plans, 'aggressive', 'long'));
    assert.match(html('GC', plans), /当前交易权限 保守 低多高空/);
    assert.match(html('GC', plans), /当前交易权限 激进 待重新设置/);
  }
  plans.aggressive.bias = 'neutral';
  assert.match(html('GC', plans), /当前交易权限 保守 · 激进一致 低多高空/);
  assert.deepEqual(model.executionChoices(plans), [
    {scheme:'both', direction:'long'}, {scheme:'both', direction:'short'}
  ]);
  assert.deepEqual(model.executionChoices(plans, 'short'), [{scheme:'both', direction:'short'}]);
  const state = workspace();
  const choice = model.decisionSnapshot(plans, 'both', 'short');
  const record = model.chooseSetup(state, 'GC', 'spb', 1, choice).opportunity;
  assert.equal(record.direction, 'short');
  assert.deepEqual(record.dailyBiasAtRegistration, choice);
  assert.doesNotThrow(() => makeEnvelope(state));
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

test('Home shows only populated note rows and combines matching plans',()=>{
  const plans = board().cards.GC;
  assert.doesNotMatch(html('GC',plans),/<dt>复核条件/);
  plans.aggressive.reviewCondition = '等下一根收盘';
  const split = html('GC',plans);
  assert.match(split,/<b>激进<\/b><dl><dt>复核条件<\/dt><dd>等下一根收盘<\/dd>/);
  assert.doesNotMatch(split,/<dt>当前依据|<template>/);
  plans.conservative.reviewCondition = plans.aggressive.reviewCondition;
  assert.equal(html('GC',plans).split('等下一根收盘').length,2);
});

test('State-specific notes follow their own scheme, status and temporary flag',()=>{
  const plans=board().cards.CL;
  Object.assign(plans.conservative,{biasReason:'保守依据',pauseReason:'等待确认',resumeCondition:'确认后复核',revokeCondition:'隐藏撤销'});
  Object.assign(plans.aggressive,{biasReason:'激进依据',pauseReason:'隐藏暂停',revokeCondition:'许可撤销'});
  const split=html('CL',plans);
  for (const value of ['保守依据','等待确认','确认后复核','激进依据','许可撤销']) assert.ok(split.includes(value));
  assert.doesNotMatch(split,/隐藏撤销|隐藏暂停/);
  plans.aggressive.bias=plans.conservative.bias;
  assert.match(html('CL',plans),/激进 · 偏见依据/);
  plans.aggressive.biasReason=plans.conservative.biasReason;
  assert.equal(html('CL',plans).split('保守依据').length,2);
});
test('Old unclassified notes survive migration, reload and import',()=>{
  const old=withBiasBoard(makeUnified(),true), board=old.sections.dailyBias;
  board.version=1;
  for (const pair of Object.values(board.cards)) for (const plan of Object.values(pair))
    for (const key of ['biasReason','pauseReason','resumeCondition','revokeCondition']) delete plan[key];
  board.cards.GC.aggressive.reviewCondition='一段同时写有原因和条件的原文';
  const raw=JSON.stringify(old),storage=store(raw);
  const migrated=loadBiasPreview(storage,true).state;
  assert.equal(storage.getItem(PRE_UPGRADE_KEY),raw);
  assert.equal(migrated.sections.dailyBias.cards.GC.aggressive.pauseReason,'');
  assert.equal(migrated.sections.dailyBias.cards.GC.aggressive.reviewCondition,board.cards.GC.aggressive.reviewCondition);
  assert.deepEqual(withBiasBoard(old).sections.dailyBias,migrated.sections.dailyBias);
  assert.deepEqual(loadBiasPreview(storage,true).state,migrated);
});

test('Paused plans display one combined note, preserving old text order and independent plans',()=>{
  const plans=board().cards.ES;
  Object.assign(plans.conservative,{pauseReason:'等待',resumeCondition:'确认后复核'});
  plans.aggressive.pauseReason='等待\n确认后复核';
  const same=html('ES',plans);
  assert.equal(same.split('暂停原因和恢复条件').length,2);
  assert.match(same,/<dd>等待\n确认后复核<\/dd>/);
  plans.aggressive.pauseReason='';
  assert.match(html('ES',plans),/保守 · 暂停原因和恢复条件/);
  assert.doesNotMatch(html('ES',plans),/激进 · 暂停原因和恢复条件/);
});

test('Each board clears its own bias, trading permissions and saved notes', () => {
  const value = withBiasBoard(makeUnified(), true);
  const {cards} = value.sections.dailyBias;
  const fields = ['basis', 'reviewCondition', 'biasReason', 'pauseReason', 'resumeCondition', 'revokeCondition'];
  assert.match(html('GC', cards.GC), /aria-label="清空 GC 看板">/);
  for (const [symbol, plans] of Object.entries(cards)) {
    for (const [scheme, plan] of Object.entries(plans)) {
      for (const field of fields) plan[field] = `${symbol}-${scheme}-${field}`;
    }
    assert.equal((html(symbol, plans).match(/data-action="clear-plan"/g) || []).length, 1);
    assert.match(html(symbol, plans), new RegExp(`aria-label="清空 ${symbol} 看板">`));
  }
  const before = structuredClone(value);
  const updates = biasDashboard.clearPlanUpdates(cards.CL);
  assert.deepEqual(value, before);
  for (const [scheme, changes] of Object.entries(updates)) Object.assign(cards.CL[scheme], changes);

  const storage = store();
  commitUnified(storage, value, {expectedRaw:null});
  const saved = loadBiasPreview(storage, true).state.sections;
  for (const [symbol, plans] of Object.entries(before.sections.dailyBias.cards)) {
    for (const [scheme, plan] of Object.entries(plans)) {
      if (symbol === 'CL') {
        Object.assign(plan, {bias:'unset', permission:'unset', temporary:false});
        for (const field of fields) plan[field] = '';
      }
      assert.deepEqual(saved.dailyBias.cards[symbol][scheme], plan);
    }
  }
  assert.deepEqual(saved.intraday, before.sections.intraday);
  assert.deepEqual(model.executionChoices(saved.dailyBias.cards.CL), []);
  assert.deepEqual(biasDashboard.clearPlanUpdates(saved.dailyBias.cards.CL), {});
  assert.match(html('CL', saved.dailyBias.cards.CL), /aria-label="清空 CL 看板" disabled>/);
});
