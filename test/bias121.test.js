import test from 'node:test';
import assert from 'node:assert/strict';
import { bias121 as b } from '../src/bias121.js';
import { applyBias121 as apply } from '../src/bias121-actions.js';
import { intradayV6 as v6 } from '../src/intraday-v6/index.js';
import { reviewModel } from '../src/review.js';
import { captureUi } from '../src/capture-ui.js';
import { renderHistoryArchive, assertArchiveRetention } from '../src/history-archive.js';
import { validateUnified, normalizeImport, exportLegacy121, assertCandidateRetention,
  PRE_BIAS121_KEY, UNIFIED_KEY, commitUnified } from '../src/capture-unified.js';
import { exportMarkdown } from '../src/capture-persistence.js';
import { blank121, chinaTime, review121, seed121, simStart } from './fixtures/bias121.js';

const minute=60000;
const evidenceError = /当时可见|越界|提前恢复|独立新依据|新增证据/;
const plan = (asOf, change={}) => ({type:'spb',kind:'return',zone:'昨日下沿',target:'最近 POC',invalidation:'边缘失守',space:'enough',evidence:'',asOf,...change});
function bullish() {
  const data=blank121();
  apply(data,'CL','review',review121({bias:'bullish',side:'long',rule:'carry'}),simStart);
  return data;
}
function neutralize(data, asOf=simStart+minute, rule='back') {
  return apply(data,'CL','review',review121({asOf,rule,bias:'neutral',invalidated:'原优势被破坏',
    proof:rule==='back'?['push','reenter']:['push','reject','balance']}),asOf);
}
test('候选：无偏见只看一侧，CL 与 ES 独立，旧两案数据保留',()=>{
  const data=seed121();
  assert.equal(b.latest(data.sections.bias121,'CL').side,'long');
  assert.equal(b.latest(data.sections.bias121,'ES').side,'none');
  assert.equal(b.gate(b.latest(data.sections.bias121,'ES')),'暂不选边');
  assert.equal(data.sections.dailyBias.cards.GC.conservative.permission,'paused');
  assert.throws(()=>apply(data,'ES','plan',plan(chinaTime('2026-12-18T10:40:00')),chinaTime('2026-12-18T10:41:00')));
});
test('GC 沿用单一判断，旧 CL／ES 候选档和 GC 双方案完整保留',()=>{
  const legacy=seed121();
  delete legacy.sections.bias121.cards.GC;
  const schemes=legacy.sections.dailyBias.cards.GC;
  Object.assign(schemes.conservative,{bias:'bullish',permission:'long_only'});
  Object.assign(schemes.aggressive,{bias:'bearish',permission:'short_only'});
  validateUnified(legacy);
  const restored=normalizeImport(legacy,blank121()).state;
  const board=restored.sections.bias121;
  assert.equal(b.latest(board,'GC'),null);
  const at=simStart+3*minute;
  apply(restored,'GC','manual-bias',{bias:'neutral',side:'long',basis:''},at);
  const row=b.latest(board,'GC');
  assert.equal(row.side,'long');
  assert.deepEqual(restored.sections.dailyBias.cards.GC,schemes);
  assertCandidateRetention(legacy,restored);
  const id=apply(restored,'GC','plan',plan(at),at+1);
  assert.equal(restored.sections.intraday.state.records.find(record=>record.id===id).symbol,'GC');
  validateUnified(restored);
});
test('精简偏见录入无需主区、VP、时点或依据，旧记录和暂停均可保留',()=>{
  const data=bullish(), board=data.sections.bias121;
  const old=structuredClone(b.latest(board,'CL'));
  const at=simStart+minute;
  apply(data,'CL','pause',{period:'5M',reason:'反向接管',until:'原方重新接管',asOf:at},at);
  apply(data,'CL','manual-bias',{bias:'bearish',side:'long',basis:''},at+minute);
  const changed=b.latest(board,'CL');
  assert.equal(changed.side,'short');
  assert.equal(changed.reference,null);
  assert.equal(changed.basis,'');
  assert.equal(changed.proof.length,0);
  assert.equal(changed.rule,'manual');
  assert.equal(b.gate(changed),'暂停新仓');
  assert.deepEqual(board.cards.CL[0],old);
  apply(data,'CL','manual-bias',{bias:'unknown',basis:''},at+2*minute);
  assert.equal(b.latest(board,'CL').side,'short');
  assert.equal(b.gate(b.latest(board,'CL')),'资料待核');
  apply(data,'ES','manual-bias',{bias:'neutral',side:'long',basis:''},at);
  assert.equal(b.latest(board,'ES').side,'long');
  assert.equal(b.latest(board,'ES').day,'2026-12-15');
  assert.throws(()=>apply(data,'ES','manual-bias',{bias:'neutral',side:'none',basis:'',tradeDay:'2026-12-15'},at+minute),/之后的交易日/);
  validateUnified(data);
});
test('重叠区：位置重叠写入合并 VP，保留昨日主区，修正必须留下理由',()=>{
  const data=seed121(), even=b.latest(data.sections.bias121,'CL');
  assert.match(even.merged,/共同厚区/);
  assert.deepEqual(even.reference,data.sections.bias121.cards.CL[0].reference);
  const changed=review121({asOf:even.asOf+minute,rule:'hold',side:'long',reference:{...even.reference,high:78}});
  assert.throws(()=>apply(data,'CL','review',changed,changed.asOf),/修正/);
  apply(data,'CL','review',{...changed,note:'复查原价档边界'},changed.asOf);
  assert.equal(even.reference.high,77.8);
  validateUnified(data);
});
test('短周期反向：5M 反向可以暂停，保留偏多方向及手动仓单',()=>{
  const data=blank121(), t=chinaTime('2026-12-16T17:38:00');
  apply(data,'CL','review',review121({day:'2026-12-16',asOf:t,bias:'bullish',side:'long',rule:'carry'}),t);
  apply(data,'CL','pause',{period:'5M',reason:'急跌穿过今日 HVN',until:'等买方重新接管',asOf:t},t+1);
  const row=b.latest(data.sections.bias121,'CL');
  assert.equal(row.bias,'bullish'); assert.equal(row.side,'long'); assert.equal(b.gate(row),'暂停新仓');
  assert.throws(()=>apply(data,'CL','plan',plan(t),t+2),/暂停/);
});
test('机会到期：回归过期，改做延续须说明新增证据',()=>{
  const data=blank121();
  const cl=chinaTime('2026-12-17T15:08:00'), es=chinaTime('2026-12-18T13:54:00');
  apply(data,'CL','review',review121({day:'2026-12-17',asOf:cl,bias:'bullish',side:'long',rule:'carry',position:'expired',
    basis:'模拟位置在主区上方并接近最近目标'}),cl);
  const esOpen=chinaTime('2026-12-18T08:50:00');
  apply(data,'ES','review',review121({day:'2026-12-18',asOf:esOpen,bias:'bullish',side:'long',rule:'carry',
    basis:'原先偏多，从昨日主峰内观察'}),esOpen);
  const esNeutral=chinaTime('2026-12-18T10:40:00');
  apply(data,'ES','review',review121({day:'2026-12-18',asOf:esNeutral,rule:'inside',proof:['push','reject','balance'],
    side:'long',invalidated:'反弹未收复昨日 POC',gained:'低位再探失败',basis:'主区下部出现均衡，优先观察低多'}),esNeutral);
  apply(data,'ES','review',review121({day:'2026-12-18',asOf:es,rule:'hold',side:'long',position:'expired',basis:'模拟回归机会已经过期'}),es);
  for (const [symbol,at] of [['CL',cl],['ES',es]]) {
    assert.throws(()=>apply(data,symbol,'plan',plan(at,{space:'none'}),at+1),/空间/);
    assert.throws(()=>apply(data,symbol,'plan',plan(at,{kind:'trend'}),at+1),evidenceError);
    assert.throws(()=>apply(data,symbol,'plan',plan(at),at+1),/过期/);
  }
  // A counterfactual new move can be entered only after recording independent evidence.
  assert.ok(apply(data,'CL','plan',plan(cl,{kind:'trend',evidence:'模拟例：收复局部前高，守住后再推'}),cl+1));
  validateUnified(data);
});
test('两条撤回路径，以及首次定向／反转三证齐全',()=>{
  for (const rule of ['back','inside']) {
    const data=bullish();
    neutralize(data,simStart+minute,rule);
    const short=review121({asOf:simStart+2*minute,bias:'bearish',side:'short',rule:'full',invalidated:'原待复核',
      gained:'卖方取得下沿并守住',proof:['push','beyond']});
    assert.throws(()=>apply(data,'CL','review',short,short.asOf),evidenceError);
    apply(data,'CL','review',{...short,proof:[...short.proof,'accept'],proofAt:{...short.proofAt,accept:short.asOf}},short.asOf);
    assert.equal(b.latest(data.sections.bias121,'CL').bias,'bearish');
  }
});
test('同日提前恢复只用于原方向，需要已收 30M 和后续跟进',()=>{
  const data=bullish();
  neutralize(data);
  const long=review121({asOf:simStart+2*minute,bias:'bullish',side:'long',rule:'restore',
    invalidated:'中性期间买方夺回上沿',gained:'收于上沿外并回测再推',proof:['close','follow']});
  assert.throws(()=>apply(data,'CL','review',{...long,bias:'bearish',side:'short'},long.asOf),evidenceError);
  assert.throws(()=>apply(data,'CL','review',{...long,day:'2026-12-16'},long.asOf),evidenceError);
  apply(data,'CL','review',long,long.asOf);
  apply(data,'CL','review',review121({asOf:long.asOf+minute,rule:'failed',proof:['failed'],invalidated:'快速跌回旧区'}),long.asOf+minute);
  assert.equal(b.latest(data.sections.bias121,'CL').bias,'neutral');
});
test('回放不能引用决策时点以后才知道的外侧新增接受',()=>{
  const data=bullish();
  neutralize(data);
  const cut=simStart+2*minute;
  const decision=review121({asOf:cut,bias:'bearish',side:'short',rule:'full',invalidated:'原理由失效',
    gained:'看见下沿外续推',proof:['push','beyond','accept'],
    proofAt:{push:cut-minute,beyond:cut,accept:cut+minute}});
  assert.throws(()=>apply(data,'CL','review',decision,cut+2*minute),/格式不正确/);
  assert.equal(b.latest(data.sections.bias121,'CL').bias,'neutral');
});
test('两项暂停只能各自解除，资料待核仍显示原方向，跨午夜不换 ETH',()=>{
  const data=bullish(), first=chinaTime('2026-12-15T23:59:00');
  apply(data,'CL','pause',{period:'5M',reason:'短周期接管',until:'原方反攻',asOf:first},first);
  apply(data,'CL','pause',{period:'30M',reason:'30M 有效反向',until:'守住原有结构',asOf:first+minute},first+minute);
  apply(data,'CL','release',{id:'r2',note:'5M 原方已夺回',asOf:first+2*minute},first+2*minute);
  const row=b.latest(data.sections.bias121,'CL');
  assert.equal(row.day,'2026-12-15'); assert.equal(row.pauses[0].period,'30M');
  assert.equal(b.gate(row),'暂停新仓');
  assert.throws(()=>apply(data,'CL','release',{id:'none',note:'不存在',asOf:first+3*minute},first+3*minute),/逐项/);
  apply(data,'CL','review',review121({asOf:first+3*minute,quality:'unknown',rule:'unknown',bias:'bullish',side:'long',
    basis:'分价量暂缺',next:'补对当时分价量'}),first+3*minute);
  assert.equal(b.latest(data.sections.bias121,'CL').bias,'bullish');
  assert.equal(b.gate(b.latest(data.sections.bias121,'CL')),'资料待核');
  assert.throws(()=>apply(data,'CL','review',review121({day:'2026-12-14',asOf:first+4*minute}),first+4*minute),/顺序/);
  apply(data,'CL','review',review121({day:'2026-12-16',asOf:first+4*minute}),first+4*minute);
  assert.equal(b.latest(data.sections.bias121,'CL').pauses.length,1);
});
test('机会独立留痕；同区重入拒绝复用旧证据，区间位置可用普通等待',()=>{
  const data=bullish();
  const first=apply(data,'CL','plan',plan(simStart),simStart+1);
  const state=data.sections.intraday.state;
  assert.throws(()=>apply(data,'CL','plan',plan(simStart),simStart+2),/独立新依据|已有/);
  v6.endOpportunity(state,first,'invalid',simStart+3);
  assert.throws(()=>apply(data,'CL','plan',plan(simStart+3),simStart+4),evidenceError);
  const second=apply(data,'CL','plan',plan(simStart+3,{evidence:'第二次低位试探失败，反攻守住'}),simStart+4);
  assert.equal(data.sections.bias121.trades[second].plan.retryOf,first);
  assert.notEqual(second,first);
  assert.ok(!state.records[1].dailyBiasAtRegistration);
});
test('挂单进入 5M；暂停期间实际成交可补记，触发缺 Delta 仍待核，退出后订单事实可查',()=>{
  const data=bullish(), state=data.sections.intraday.state;
  const id=apply(data,'CL','plan',plan(simStart),simStart+1);
  apply(data,'CL','order',{side:'long',link:id,note:'模拟限价单',asOf:simStart+2},simStart+2);
  assert.equal(reviewModel.status({focus:false,pending:b.openOrders(data.sections.bias121,'CL').length>0},false).period,5);
  apply(data,'CL','pause',{period:'5M',reason:'反推',until:'等待重新接管',asOf:simStart+3},simStart+3);
  const fill={type:'spb',side:'long',source:id,asOf:simStart+4,note:'成交已核，当时 Delta 缺失',trigger:'unknown',order:'order-1'};
  assert.throws(()=>apply(data,'CL','fill-plan',fill,simStart+4),/补记实际成交/);
  assert.equal(apply(data,'CL','fill-actual',fill,simStart+4),id);
  assert.equal(b.openOrders(data.sections.bias121,'CL').length,0);
  assert.equal(v6.activeTradesForSymbol(state,'CL').length,1);
  v6.recordInitialStop(state,id,77,simStart+5);
  v6.markTradeExited(state,id,'OTHER_EXIT',simStart+6,true);
  validateUnified(data);
  assert.match(renderHistoryArchive(state,'',data.sections.bias121),/触发待核/);
  assert.match(exportMarkdown(state,'all',simStart+6,data.sections.bias121),/成交已核/);
});
test('资料待核时新的事实和反向实际成交可补记，旧版回退等待双向活动记录核清',()=>{
  const data=blank121(), state=data.sections.intraday.state;
  const fill={type:'bof',side:'long',source:'',day:'2026-12-15',asOf:simStart,note:'模拟事实',trigger:'unknown',order:''};
  const first=apply(data,'ES','fill-actual',fill,simStart+1);
  const second=apply(data,'ES','fill-actual',{...fill,side:'short'},simStart+2);
  validateUnified(data);
  assert.equal(v6.activeTradesForSymbol(state,'ES').length,2);
  assert.throws(()=>exportLegacy121(data),/双向活动/);
  v6.markTradeExited(state,second,'UNKNOWN',simStart+3,true);
  assert.throws(()=>exportLegacy121(data),/仍有候选/);
  v6.markTradeExited(state,first,'UNKNOWN',simStart+4,true);
  assert.ok(exportLegacy121(data).sections.intraday.state.records.every(record=>!record.actualFill121));
});
test('旧方案未入场机会如实链接补记，旧登记快照保留且不伪造入场',()=>{
  const data=bullish(), state=data.sections.intraday.state, pair=data.sections.dailyBias.cards.CL;
  Object.assign(pair.conservative,{bias:'bullish',permission:'long_only'});
  const snapshot=v6.decisionSnapshot(pair,'conservative','long');
  const pending=v6.chooseSetup(state,'CL','spb',simStart+1,snapshot).opportunity;
  const next=apply(data,'CL','fill-actual',{type:'spb',side:'long',source:pending.id,order:'',trigger:'unknown',
    note:'旧机会已成交',asOf:simStart+2},simStart+2);
  assert.notEqual(next,pending.id);
  assert.equal(pending.enteredAt,null);
  assert.deepEqual(pending.dailyBiasAtRegistration,snapshot);
  assert.equal(data.sections.bias121.trades[next].fill.source,pending.id);
  validateUnified(data);
});
test('快照备份往返和回滚导出，拦截删改事实、后到写入和关联合约混淆',()=>{
  const base=blank121(), memory=new Map();
  const storage={getItem:key=>memory.get(key)??null,setItem:(key,value)=>memory.set(key,value),removeItem:key=>memory.delete(key)};
  const old=commitUnified(storage,base,{expectedRaw:null});
  const data=structuredClone(old);
  apply(data,'CL','review',review121(),simStart);
  apply(data,'CL','order',{side:'long',link:'',note:'挂单',asOf:simStart+1},simStart+1);
  const saved=commitUnified(storage,data,{expectedRaw:JSON.stringify(old)});
  assert.equal(storage.getItem(PRE_BIAS121_KEY),JSON.stringify(old));
  assert.deepEqual(normalizeImport(JSON.parse(storage.getItem(UNIFIED_KEY)),saved).state,saved);
  assertCandidateRetention(saved,saved);
  assertArchiveRetention(base.sections.intraday.state,saved.sections.intraday.state);
  assert.throws(()=>assertCandidateRetention(saved,old),/改写候选/);
  assert.throws(()=>commitUnified(storage,data,{expectedRaw:JSON.stringify(old)}),/其他页面/);
  const legacy=exportLegacy121(saved);
  assert.equal(legacy.sections.review.cards.CL.pending,true);
  assert.ok(!('bias121' in legacy.sections));
  assert.deepEqual(legacy.sections.dailyBias,saved.sections.dailyBias);
});
test('简版复用原卡片布局，候选判断简洁，仓单操作随原有详情折叠',()=>{
  const data=bullish(), row=b.latest(data.sections.bias121,'CL');
  const html=captureUi.renderCard(data.sections.intraday.state,'CL',{review:'<p>原有复核</p>',
    candidate:{row,rows:[row],orders:[],ordersHistory:[],trades:[],pending:null,metadata:{}}});
  assert.ok(html.indexOf('原有复核')<html.indexOf('30M 偏见'));
  assert.ok(html.indexOf('补记实际成交')>html.indexOf('当前持仓'));
  assert.match(html,/aria-expanded="false"/);
  assert.match(html,/class="active-trades"[^>]* hidden>/);
  assert.equal((html.match(/data-action="b121-plan"/g)||[]).length,3);
  assert.doesNotMatch(html,/保守 · 激进一致|b121-exposure|b121-next/);
});
