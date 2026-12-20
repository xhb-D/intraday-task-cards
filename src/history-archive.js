import { bias121 } from './bias121.js';
import { intradayV6 } from './intraday-v6/index.js';
import { DIRECTIONS, SETUP_LABELS } from './model.js';
import { fullTime, captureRecordProgress } from './capture-persistence.js';

export function renderHistoryArchive(state, query = '', candidate = null) {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const records = intradayV6.archivedRecords(state, query);
  const decisionText = (title,decision) => {
    if (!decision) return '';
    const plan = decision.plans[decision.scheme === 'both' ? 'conservative' : decision.scheme];
    const name = intradayV6.schemeNames[decision.scheme] || '保守 · 激进一致';
    return `<small>${title}：${name} · ${intradayV6.dashboardBiases[plan.bias]} · ${plan.temporary ? '临时' : ''}${intradayV6.permissions[plan.permission]}</small>`;
  };
  const candidateText = record => {
    const trade=candidate && Object.hasOwn(candidate.trades,record.id) && candidate.trades[record.id];
    if (!trade) return '';
    const row = candidate.cards[record.symbol].find(review=>review.id===trade.review);
    const fillRow = candidate.cards[record.symbol].find(review=>review.id===trade.fill?.review);
    const bjt = at=>new Date(at+28800000).toISOString().slice(0,19).replace('T',' ');
    return `<details class="b121-archive"><summary>V1.2.1 · ${trade.fill?.kind==='actual'?'实际成交补记':'候选记录'}</summary>
      ${row ? `<small>登记：${esc(bias121.biasLabel(row))} · ${esc(bias121.sideLabel(row))} · ${esc(row.basis)}</small>
      <small>${esc(trade.plan.zone)} → ${esc(trade.plan.target)} · 失效 ${esc(trade.plan.invalidation)} · 判断 ${bjt(trade.plan.asOf)}</small>
      ${trade.plan.retryOf ? `<small>重入 ${esc(trade.plan.retryOf)} · ${esc(trade.plan.evidence)}</small>` : `<small>${esc(trade.plan.evidence)}</small>`}` : ''}
      ${trade.fill ? `<small>成交 ${esc(trade.fill.day)} ETH · ${bjt(trade.fill.asOf)} · 录入 ${bjt(trade.fill.recordedAt)} · ${trade.fill.trigger==='confirmed'?'触发已核':'触发待核'}</small>
      ${fillRow ? `<small>当时判断：${esc(bias121.biasLabel(fillRow))} · ${esc(bias121.sideLabel(fillRow))} · ${esc(fillRow.basis)}</small>` : ''}
      <small>${esc(trade.fill.note)}${trade.fill.source && trade.fill.source!==record.id ? ` · 原机会 ${esc(trade.fill.source)}` : ''}</small>` : ''}</details>`;
  };
  return records.map(record => `<tr><td data-label="登记时间 / ID">${esc(fullTime(record.registeredAt))}<small>${esc(record.id)}</small></td><td data-label="品种 / 方向">${esc(record.symbol)} · ${esc(DIRECTIONS[record.direction])}${decisionText('登记',record.dailyBiasAtRegistration)}${decisionText('入场',record.dailyBiasAtEntry)}${candidateText(record)}</td><td data-label="原始 Setup / 人工管理">${esc(SETUP_LABELS[record.type])}${intradayV6.currentManagement(record) ? `<small>人工管理：${esc(intradayV6.currentManagement(record))}</small>` : ''}</td><td data-label="结束事实">${captureRecordProgress(record)}<small>${esc(fullTime(record.endedAt))}</small></td><td data-label="查看"><button type="button" data-expectation-history="${esc(record.id)}">预期与完整历史</button></td></tr>`).join('');
}

// Full backup restores remain explicit replacement, but may not erase an existing
// ended archive or its event prefix. No merge and no second writable trade store.
export function assertArchiveRetention(current, restored) {
  const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ?
    Object.fromEntries(Object.keys(value).sort().map(key => [key,canonical(value[key])])) : value;
  const same = (a,b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
  for (const record of current.records.filter(r => r.endedAt !== null)) {
    const next = restored.records.find(r => r.id === record.id);
    const facts = r => Object.fromEntries(Object.entries(r).filter(([key]) => key !== 'researchCapture'));
    if (!next || !same(facts(record),facts(next)) ||
        !same(record.researchCapture.manualEvents, next.researchCapture.manualEvents.slice(0,record.researchCapture.manualEvents.length))) {
      throw Object.assign(new Error('此备份会移除或改写现有历史档案，已阻止恢复。请先保全两份完整备份，在隔离环境核对；不能用删除历史实现恢复。'), {code:'V6_ARCHIVE_RETENTION_REQUIRED'});
    }
  }
  return true;
}
