import { bias121Ui } from './bias121-ui.js';
import { bias121 } from './bias121.js';
import { intradayV6 } from './intraday-v6/index.js';
import { biasDashboard } from './bias-dashboard.js';
import { BIASES, VISIBLE_STRUCTURES_3M, HTF_STRUCTURES_V2, HTF_STRUCTURES_V3, HTF_KEY_LEVELS, DIRECTIONS, CREATABLE_SETUPS, SETUP_LABELS, STAGES, isDirectionAllowed, effectiveInitialStop, effectiveBofToPbEvent, derivedManagementState, researchSetupClass, formatStopPrice } from './model.js';
import { renderHoldingReference } from './holding-reference.js';
import { timeText } from './capture-persistence.js';

export const CARD_DIRECTION_LABELS = Object.freeze({
  long: '只做多',
  short: '只做空',
  none: '低多高空',
});

export const captureUi = (() => {
  const cardHtfKeyLevels = ['htf_bull_breakout', 'htf_bear_breakout', 'htf_range_v2'];
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  // Card-only trading reminders; canonical Setup names and historical exports stay unchanged.
  const setupLabel = type => type === 'mtf_pb' ? 'MTF PB（仓位合适看5M，不合适1M+rsi）' : SETUP_LABELS[type];
  const tone = value => ['bullish','long'].includes(value) ? 'bullish' : ['bearish','short'].includes(value) ? 'bearish' : 'neutral';
  // Encode every code unit, including punctuation, to make DOM IDs injective for imported IDs.
  const domId = id => 'record-' + Array.from(id, c => c.codePointAt(0).toString(16)).join('-');
  const action = (symbol, name, label, id = null, value = null, cls = '') => `<button type="button" class="${cls}" data-action="${name}" data-symbol="${symbol}"${id === null ? '' : ` data-opportunity-id="${escape(id)}"`}${value === null ? '' : ` data-value="${escape(value)}"`}>${escape(label)}</button>`;
  const option = (symbol, name, value, label, selected, disabled = false) => `<button type="button" class="option ${name}${selected ? ' selected' : ''}" data-action="${name}" data-symbol="${symbol}" data-value="${value}" data-tone="${name === 'structure' ? 'neutral' : tone(value)}" aria-pressed="${selected}"${disabled ? ' disabled aria-disabled="true"' : ''}>${escape(label)}</button>`;
  function renderStop(record, editors) {
    const stop = effectiveInitialStop(record), editor = editors.get(record.id), id = domId(record.id);
    const controls = editor ? `<form class="research-stop-form" data-stop-form="${escape(record.id)}"><label class="sr-only" for="stop-${id}">${record.symbol} Initial Stop 价格</label><input id="stop-${id}" data-stop-input="${escape(record.id)}" type="number" step="any" min="0" required inputmode="decimal" value="${escape(editor.draft)}" aria-describedby="stop-error-${id}" placeholder="止损价格"><button type="submit">${stop === null ? '记录' : '保存修正'}</button>${action(record.symbol, 'stop-cancel', '取消', record.id)}</form>` : action(record.symbol, 'stop-edit', stop === null ? '填写' : '修改', record.id);
    const conversion = effectiveBofToPbEvent(record);
    return `<section class="research-capture" aria-label="${record.symbol} Research Capture"><div class="research-stop"><span>Initial Stop：${stop === null ? '未填写' : formatStopPrice(stop)}</span>${controls}</div><p class="research-error" id="stop-error-${id}" role="status"${editor?.error ? '' : ' hidden'}>${escape(editor?.error || '')}</p><div class="research-management"><span>当前管理：${intradayV6.currentManagement(record) || derivedManagementState(record) || '退出研究分类待确认'}</span>${record.type === 'bof' && intradayV6.currentManagement(record) === 'BOF' ? action(record.symbol,'management-switch','转为 SPB',record.id,'SPB') + action(record.symbol,'management-switch','转为 CPB',record.id,'CPB') : ''}${researchSetupClass(record.type) === 'BOF' ? (conversion ? action(record.symbol,'bof-revert','撤销 BOF → PB',record.id) : action(record.symbol,'bof-to-pb','BOF → PB',record.id)) : ''}</div></section>`;
  }
  function renderExpectationSummary(record) {
    const entry = intradayV6.entryExpectation(record), holding = intradayV6.currentHoldingExpectation(record), count = intradayV6.holdingExpectationHistory(record).length;
    return `<section class="expectation-summary" aria-label="交易预期"><div><span>入场预期：${entry ? `已记录 ${timeText(entry.current.recordedAt).slice(0,5)}` : '尚未记录'}</span>${action(record.symbol,'expectation-entry',entry ? '查看' : record.enteredAt === null ? '填写预期' : '补记预期',record.id)}</div>${entry ? `<small>${intradayV6.expectationTimingLabel(entry.original.payload.timing)}${entry.versions.length > 1 ? ' · 已更正' : ''}</small>` : ''}${record.enteredAt === null ? '' : `<div><span>${holding ? `当前预期：${intradayV6.HOLDING_EXPECTATION_STATES[holding.payload.status]}` : '预期跟踪：尚未记录'}</span>${action(record.symbol,'expectation-update','更新',record.id)}</div>${holding ? `<p>最近记录：${timeText(holding.recordedAt).slice(0,5)}${holding.payload.reason ? ' · ' + escape(holding.payload.reason) : ''}</p>` : ''}${count ? action(record.symbol,'expectation-history',`查看跟踪历史 · ${count}条`,record.id) : ''}`}</section>`;
  }
  function renderTrade(record, editors, metadata = null) {
    return `<section class="trade-row task state-position" id="${domId(record.id)}" data-record-id="${escape(record.id)}"><div class="trade-heading"><strong class="state-title" tabindex="-1">${setupLabel(record.type)}</strong><span>${DIRECTIONS[record.direction]} · 持仓中${record.actualFill121 ? ' · 实际成交补记' : ''}</span></div><div class="trade-layout"><div class="trade-main"><p class="trade-time">HTML 入场：${timeText(record.enteredAt)}</p>${metadata?.fill ? `<p>成交记录：${escape(metadata.fill.note)}</p>` : ''}${renderStop(record,editors)}${renderExpectationSummary(record)}${action(record.symbol,'trade-exit','该笔已退出',record.id,null,'trade-exit')}</div><aside class="trade-reference">${renderHoldingReference(record,'position')}</aside></div></section>`;
  }
  function renderCard(state, symbol, { collapsed = true, stopEditors = new Map(), review = "", plans = null, candidate = null } = {}) {
    const card = state.cards[symbol], trades = intradayV6.activeTradesForSymbol(state,symbol), opportunity = intradayV6.activeOpportunityForSymbol(state,symbol), direction = intradayV6.effectiveDirectionForSymbol(state,symbol);
    const locked = trades.length > 0 || opportunity !== null;
    const structure = card.structure3m;
    const structureOptions = cardHtfKeyLevels.map(key => option(symbol, 'structure', key, HTF_KEY_LEVELS[key], key === structure)).join('');
    let structureNote = '';
    if (!cardHtfKeyLevels.includes(structure) && structure !== 'unjudged') {
      const previousLabel = HTF_STRUCTURES_V3[structure] || HTF_STRUCTURES_V2[structure] || VISIBLE_STRUCTURES_3M[structure];
      structureNote = `<p class="migration-note structure-legacy-note">${previousLabel ? `旧分类：${escape(previousLabel)}；可重新选择 HTF关键位（不影响已有交易）` : '旧分类已停用，可重新选择 HTF关键位。'}</p>`;
    }
    const background = candidate ? bias121Ui.panel(symbol,candidate) : plans ? biasDashboard.card(symbol,plans) : `<div class="card-controls"><section class="classifier bias-field"><span class="field-label context-heading"><strong class="context-title">日内偏见</strong><span class="context-note">TPO 确认价格拒绝和接受（尾部&amp;单打印&amp;弱端点）</span></span><div class="segment" role="group" aria-label="${symbol} 日内偏见">${Object.entries(BIASES).map(([k,v]) => option(symbol,'bias',k,v,k===card.bias)).join('')}</div></section><section class="classifier structure-field"><span class="field-label context-heading"><strong class="context-title">HTF关键位</strong><span class="context-note">趋势 FVG/震荡 OB 波段极值点</span></span><div class="segment structure-segment" role="group" aria-label="${symbol} HTF关键位">${structureOptions}</div>${structureNote}</section><section class="direction-field"><span class="field-label">交易方向</span>${locked ? `<div class="readonly" data-tone="${tone(direction)}">${DIRECTIONS[direction]} · ${trades.length ? '跟随当前持仓' : '当前机会锁定'}</div>` : `<div class="segment" role="group" aria-label="${symbol} 交易方向">${Object.entries(CARD_DIRECTION_LABELS).map(([k,v]) => option(symbol,'direction',k,v,k===card.direction,!isDirectionAllowed(card.bias,k))).join('')}</div>`}</section></div>`;
    const toggleLabel = `${collapsed ? '展开' : '收起'}持仓与新交易机会`;
    const toggle = `<button class="card-toggle" data-action="toggle-collapse" data-symbol="${symbol}" type="button" aria-expanded="${!collapsed}" aria-label="${toggleLabel}（${symbol}）">${toggleLabel}<span class="card-chevron" aria-hidden="true"></span></button>`;
    const holdings = `<section class="active-trades" aria-label="${symbol} 当前持仓"${collapsed ? ' hidden' : ''}><div class="capture-section-heading"><h3>当前持仓 · ${trades.length} 笔</h3>${trades.length ? action(symbol,'flatten','全部已平仓',null,null,'flatten') : ''}</div>${trades.length ? trades.map(record => renderTrade(record,stopEditors,candidate?.metadata[record.id])).join('') : '<p class="holdings-empty">暂无持仓</p>'}${candidate ? bias121Ui.positionTools(symbol,candidate) : ''}</section>`;
    const status = opportunity?.attention ?? 'none';
    const setups = `<div class="segment setup-segment" role="group" aria-label="${symbol} 新交易机会">${Object.keys(CREATABLE_SETUPS).map(k => option(symbol,candidate?'b121-plan':'setup',k,candidate?k.toUpperCase():setupLabel(k),opportunity?.type===k,candidate ? Boolean(bias121Ui.planLock(candidate.row,trades,opportunity)) : plans ? intradayV6.executionChoices(plans,locked ? direction : null).length === 0 : !intradayV6.isSetupAllowed(direction,card.structure3m,k))).join('')}</div>`;
    const entrySignal = candidate ? '<p class="b121-execution-note">先核最近目标与失效位，再查接管。缺当时 Delta，触发待核。</p>' : '<div class="entry-signal readonly" aria-label="入场信号"><span class="entry-signal-label">入场信号</span><span class="entry-signal-lines"><span>均线一侧·BB收窄·气泡攻击&amp;吸收·流动性·信号K</span><span>原方向拒绝+新方向位移（COC）+价格接受（震荡）</span></span></div>';
    const pending = opportunity ? `<section class="pending-task task state-${status}" id="${domId(opportunity.id)}" data-record-id="${escape(opportunity.id)}"><div class="pending-heading"><strong class="state-title" tabindex="-1">${STAGES[status]}</strong><span>${setupLabel(opportunity.type)}${plans ? ' · ' + DIRECTIONS[opportunity.direction] : ''}</span></div>${renderHoldingReference(opportunity,status)}<div class="stage-row" role="group" aria-label="${symbol} 注意力阶段">${['wait','signal'].map(stage => `<button class="stage${stage===status ? ' selected' : ''}" data-action="stage" data-symbol="${symbol}" data-opportunity-id="${escape(opportunity.id)}" data-value="${stage}" type="button" aria-pressed="${stage===status}">${STAGES[stage]}</button>`).join('')}</div>${entrySignal}${renderExpectationSummary(opportunity)}${candidate ? (candidate.tradeMeta?.plan && !bias121.gate(candidate.row) && candidate.row?.side===opportunity.direction ? bias121Ui.button(symbol,'enter','按计划确认入场') : '') : action(symbol,'entry',`${symbol} 已入场`,opportunity.id,null,'entry' + (status==='signal' ? ' hot' : ''))}<div class="lifecycle">${action(symbol,'end','机会失效',opportunity.id,'invalid','ending')}${action(symbol,'end','放弃机会',opportunity.id,'canceled','ending')}</div></section>` : candidate ? '<p class="opportunity-empty">暂无待入场机会</p>' : '<p class="opportunity-empty">选择 Setup 即登记新机会</p>';
    return `<article class="card capture-card state-${trades.length ? 'position' : status}${collapsed ? ' is-collapsed' : ''}" data-symbol="${symbol}"><header class="card-head"><h2 class="symbol">${symbol}</h2><div class="card-head-actions">${action(symbol,'hide-card','隐藏',null,null,'card-hide')}${candidate ? '' : '<span class="tf">3M</span>'}</div></header>${review}${background}${toggle}${holdings}<section class="new-opportunity"${collapsed ? ' hidden' : ''}><h3 tabindex="-1">新交易机会</h3>${setups}${pending}</section></article>`;
  }
  return Object.freeze({ renderCard, domId });
})();
