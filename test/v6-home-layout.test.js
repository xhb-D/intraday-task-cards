import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { captureUi } from '../src/capture-ui.js';
import * as v6 from '../src/intraday-v6/model.js';
import { ready, T } from './fixtures/intraday-v6.js';

const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const css=readFileSync(new URL('../refinement.css',import.meta.url),'utf8');
const chimeCss=readFileSync(new URL('../natural-chime.css',import.meta.url),'utf8');
const big='<span class="field-label context-heading"><strong class="context-title">HTF关键位</strong><span class="context-note">趋势 FVG/震荡 OB 波段极值点</span></span>';
const small='<span class="field-label context-heading"><strong class="context-title">日内偏见</strong><span class="context-note">TPO 确认价格拒绝和接受（尾部&amp;单打印&amp;弱端点）</span></span>';
for(const symbol of ['GC','CL','ES'])for(const lifecycle of ['none','wait','signal','position'])test(`Home layout ${symbol}/${lifecycle}: exact intraday bias then HTF key-level headings, direction order, no canonical mutation`,()=>{
  const state=ready(symbol),beforeSetup=state.cards[symbol].structure3m;
  if(lifecycle!=='none'){
    const r=v6.chooseSetup(state,symbol,'cpb',T+2).opportunity;
    if(lifecycle==='signal')v6.setOpportunityStage(state,r.id,'signal',T+3);
    if(lifecycle==='position')v6.markEntered(state,r.id,T+4,true);
  }
  const before=structuredClone(state),output=captureUi.renderCard(state,symbol);
  assert.ok(output.includes(big));assert.ok(output.includes(small));
  assert.ok(output.indexOf(small)<output.indexOf(big));assert.ok(output.indexOf(big)<output.indexOf('交易方向</span>'));
  assert.ok(!output.includes('direction-note'));assert.ok(output.includes(`aria-label="${symbol} HTF关键位"`));assert.ok(output.includes(`aria-label="${symbol} 日内偏见"`));
  assert.equal((output.match(/data-action="structure"/g)||[]).length,3);assert.equal((output.match(/data-action="bias"/g)||[]).length,3);assert.equal((output.match(/data-action="setup"/g)||[]).length,3);
  assert.match(output, /aria-expanded="false"[^>]*>展开持仓与新交易机会/);
  assert.match(output, /class="active-trades"[^>]* hidden>/);
  assert.match(output, /class="new-opportunity" hidden>/);
  assert.equal(state.cards[symbol].structure3m,beforeSetup);assert.deepEqual(state,before);
});
test('Home layout DOM: unique Risk mount follows history inside home; Chime alone retains the top mount',()=>{
  assert.equal((html.match(/id="risk-dashboard-host"/g)||[]).length,1);assert.equal((html.match(/id="chime-summary-host"/g)||[]).length,1);
  const home=html.match(/<section data-route-view="home">([^]*?)<section data-route-view="history"/)[1];
  assert.match(home,/<div id="home-top-region" class="home-top-region"><div id="chime-summary-host"><\/div><\/div>/);
  assert.match(home,/<\/section>\s*<div id="risk-dashboard-host"><\/div><\/section>\s*$/);
  const positions=['chime-summary-host','commodity-dashboard','id="cards"','id="history"','risk-dashboard-host'].map(id=>home.indexOf(id));
  assert.ok(positions.every((p,i)=>p>=0&&(i===0||p>positions[i-1])));
  assert.match(html,/<section data-route-view="risk" hidden><div id="risk-full-host">[^]*?<div id="risk-manager-host"><\/div>/);
});
test('Home layout CSS: shared title hierarchy and natural wrapping; standalone Chime and original Risk grid retained',()=>{
  assert.match(css,/\.capture-card \.context-heading\{display:grid;gap:3px\}/);
  assert.match(css,/\.context-title\{font-size:13px;line-height:18px;font-weight:650;color:var\(--text-primary\)\}/);
  assert.match(css,/\.context-note\{font-size:11px;line-height:16px;font-weight:400;color:var\(--text-secondary\);white-space:normal;overflow-wrap:break-word\}/);
  assert.doesNotMatch(css.match(/\.context-note\{[^}]+\}/)[0],/ellipsis|overflow:hidden|nowrap/);
  assert.match(chimeCss,/#home-top-region\{display:grid;grid-template-columns:minmax\(0,1fr\)/);assert.doesNotMatch(chimeCss,/#risk-dashboard-host/);
  const riskCss=readFileSync(new URL('../risk-dashboard.css',import.meta.url),'utf8');
  assert.match(riskCss,/\.risk-dashboard\{display:grid;grid-template-columns:minmax\(260px,\.92fr\) minmax\(0,2\.08fr\)/);
  assert.match(riskCss,/\.risk-rail\{[^}]*overflow-x:auto/);assert.match(riskCss,/@media\(max-width:820px\)[^]*?\.risk-mobile-account\{display:grid/);
});

test('Home footer DOM: title, visible cards, unique hidden mount, history, Risk follow in order',()=>{
  const ids=['commodity-dashboard','cards','hidden-commodities','history','risk-dashboard-host'];
  const positions=ids.map(id=>html.indexOf(`id="${id}"`));
  assert.ok(positions.every((p,i)=>p>=0&&(i===0||p>positions[i-1])));
  assert.equal((html.match(/id="hidden-commodities"/g)||[]).length,1);
  assert.match(html,/<section id="hidden-commodities"[^>]* hidden><\/section>/);
  assert.match(css,/\.hidden-commodities\[hidden\]\{display:none\}/);
});
test('Home direction title: no priority explanation on any card',()=>{
  for(const symbol of ['GC','CL','ES']){
    const output=captureUi.renderCard(ready(symbol),symbol);
    assert.match(output,/<span class="field-label">交易方向<\/span>/);assert.doesNotMatch(output,/direction-note|小偏见方向|大偏见方向/);
    assert.doesNotMatch(output,/偏见方向&gt;HTF方向&gt;MTF方向/);
  }
});
