import { bias121 } from './bias121.js';
import { applyBias121 } from './bias121-actions.js';
import { bias121Ui } from './bias121-ui.js';
import { reviewModel, mountReview } from './review.js';
import { biasDashboard } from './bias-dashboard.js';
import { loadBiasPreview, withBiasBoard, exportLegacy121, assertCandidateRetention } from './capture-unified.js';
import { renderHistoryArchive, assertArchiveRetention } from './history-archive.js';
import { initExpectationPanel } from './expectation-panel.js';
import { initExitResearchWorkbench } from './exit-research/ui/controller.js';
import { ORDER, BIASES, STRUCTURES_3M, HTF_STRUCTURES_V2, HTF_STRUCTURES_V3, HTF_KEY_LEVELS, DIRECTIONS, SETUP_LABELS, STAGES, copy, effectiveInitialStop } from './model.js';
import { intradayV6 } from './intraday-v6/index.js';
import { captureUi, CARD_DIRECTION_LABELS } from './capture-ui.js';
import { makeEnvelope, exportMarkdown, dateKey, timeText, fullTime, captureRecordProgress, captureMigrationMessage } from './capture-persistence.js';
import { renderBannerVisibility, renderTextBanner } from './banner.js';
import { reportDiagnostic } from './diagnostics.js';
import { externalConflictPolicy } from './conflict.js';
import { COMMODITY_PREFERENCES_KEY, loadCommodityPreferences, preserveScrollPosition, saveCommodityPreferences, setCommodityHidden, setCommodityManagerExpanded, toggleCardCollapsed, visibleCommoditySymbols } from './ui-preferences.js';
import { initRiskDashboard } from './risk-dashboard.js';
import { initRiskManagerView } from './risk-manager-view.js';
import { initAppearance } from './appearance.js';
import { applyRoute, normalizeRoute } from './router.js';
import { UNIFIED_KEY, CHIME_LEGACY_RECOVERY_MESSAGE, commitUnified, continueLegacyChimeRecovery, importSummary, loadUnified, makeUnified, normalizeImport, parseBackupRaw } from './capture-unified.js';
import { clockLabel } from './natural-chime/time.js';
import { createOutputAdapter } from './natural-chime/output.js';
import { CHIME_RUN_KEY, createCoordinator } from './natural-chime/coordinator.js';
import { createScheduler } from './natural-chime/scheduler.js';
import { initChimeView } from './natural-chime/view.js';
import { readChimeExecutionPreference, createChimeModeSwitch, verifyBrowserQuiescent, CHIME_EXECUTION_MODE_KEY } from './natural-chime/release-mode.js';
import { createChimeExecutionBackend, isNativeChimeDevMode } from './natural-chime/execution-backend.js';
import { createNativeHelperBackend } from './natural-chime/native-backend.js';

const cardsEl = document.querySelector('#cards');
const commodityDashboardEl = document.querySelector('#commodity-dashboard');
const hiddenCommoditiesEl = document.querySelector('#hidden-commodities');
const historyBody = document.querySelector('#history-body');
const dialog = document.querySelector('#confirm-dialog');
const dataDialog = document.querySelector('#data-dialog');
const live = document.querySelector('#announcer');
let state = intradayV6.createWorkspace();
let pending = null;
const stopEditors = new Map();
let lastRaw = null;
let saveError = '';
let corruption = false;
let migrationBlockReason = '';
let externalConflict = false;
let storageUnsafe = false;
let legacyChimeRecovery = false;
let recoveryCanonicalRaw = null;
let recoveryLegacyRaw = null;
let restoredNotice = '';
let archiveQuery = '';
let managementSubmissionSequence = 0;
let currentDay = '';
let collapsedCards = new Set(ORDER);
let storage = null;
let commodityPreferences = null;
let unified = null;
let researchWorkbench = null;
let expectationPanel = null;
let dashboardView = null;
let fullRiskView = null;
let appearanceView = null;
let chimeView = null;
let chimeOutput = null;
let chimeCoordinator = null;
let chimeScheduler = null;
let chimeStatusMessage = '';
let chimeExecution = null;
const appLocation = globalThis.location;
const localBiasHost = ['127.0.0.1','localhost','[::1]'].includes(appLocation?.hostname);
const pagesBiasHost = appLocation?.protocol === 'https:' && appLocation.hostname === 'xhb-d.github.io' &&
  appLocation.pathname.startsWith('/intraday-task-cards/');
const candidateMode = document.body?.dataset?.bias121 === 'v121' && (localBiasHost || pagesBiasHost);
const candidateSymbol = symbol => candidateMode && bias121.symbols.includes(symbol);
const homeSymbols = candidateMode ? bias121.symbols : reviewModel.symbols;
const reviewEnabled = document.body?.dataset?.review === 'v01';
let reviewView = null;
const blankReview = reviewModel.initial();
const readReview = () => unified?.sections.review || blankReview;
function reviewRows(includeHidden = false) {
  const hidden=commodityPreferences.hiddenSymbols;
  return homeSymbols.map(symbol=>{
    const held = intradayV6.activeTradesForSymbol(state,symbol).length > 0;
    const settings=readReview().cards[symbol];
    const pending=settings.pending || candidateSymbol(symbol) && bias121.openOrders(unified?.sections.bias121,symbol).length>0;
    return {symbol,...reviewModel.status({...settings,pending},held)};
  }).filter(r=>includeHidden || r.lock || !hidden.includes(r.symbol));
}
function saveReview(review) {
  if (pending || corruption || writeLocked() || !captureDataCurrent()) return false;
  try {
    const candidate = copy(unified);
    candidate.sections.review=review;
    unified=saveUnified(candidate,{},'review_commit');
    lastRaw=JSON.stringify(unified); state.lastSavedAt=unified.savedAt; saveError='';
    renderAll(); return true;
  } catch(error) { saveError=error.code || 'StorageUnavailable'; storageStatus(); return false; }
}

// Preserve the existing clock and its saved settings. Only one timer can own output.
function reviewBlocker() {
  if (nativeChimeDevMode) return '请先在自然周期报时中切回浏览器模式，再启用复核提醒。';
  if (chimeModeChangedExternally || chimeModeSwitch?.getStatus().busy) return '报时方式正在变化，请刷新后检查。';
  try {
    const intent = JSON.parse(storage.getItem(CHIME_RUN_KEY) || 'null');
    if (intent && intent.intent !== 'paused') return '请先暂停自然周期报时，再开启复核提醒。';
  } catch { return '无法确认自然周期报时状态，复核提醒已暂停。'; }
  return '';
}
const reviewOwnsClock = () => Boolean(reviewView && readReview().enabled && !reviewBlocker());

try { storage = globalThis.localStorage; } catch (_) { storage = null; }
const chimeExecutionPreference = candidateMode && localBiasHost ? {mode:'browser'} :
  readChimeExecutionPreference(storage, candidateMode ? '' : appLocation?.search || '');
const nativeChimeDevMode = chimeExecutionPreference.mode === 'native';
const retireNativeChime = candidateMode && nativeChimeDevMode;
let chimeModeSwitch = null;
let chimeModeChangedExternally = false;
let observedAudioContext = null;
commodityPreferences = loadCommodityPreferences(storage, ORDER);
if (candidateMode) {
  document.body.classList.add('bias121-active');
  document.querySelector('#bias121-banner').hidden=false;
  document.querySelector('#bias121-preview-label').hidden=!localBiasHost;
  document.querySelector('#legacy-compat-export').hidden=false;
}

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const now = () => Date.now();
const announce = text => { live.textContent = text; };
const directionShort = direction => direction === 'long' ? '多' : direction === 'short' ? '空' : '—';
const semanticTone = value => ['bullish', 'long'].includes(value) ? 'bullish' : ['bearish', 'short'].includes(value) ? 'bearish' : 'neutral';
const writeLocked = () => externalConflict || storageUnsafe || legacyChimeRecovery;
function chimeDataCurrent() {
  if (chimeModeChangedExternally || !unified || writeLocked() || corruption || !storage?.getItem || typeof lastRaw !== 'string') return false;
  try { return storage.getItem(UNIFIED_KEY) === lastRaw; } catch { return false; }
}
function saveUnified(candidate, options = {}, phase = 'unified_storage_write') {
  try { if (options.expectedRaw === undefined) options = { ...options, expectedRaw: lastRaw }; return commitUnified(storage, candidate, options); }
  catch (error) {
    if (error.code === 'POST_WRITE_MISMATCH') storageUnsafe = true;
    if (error.code === 'REVISION_CONFLICT') externalConflict = true;
    if (error.code !== 'REVISION_CONFLICT') reportDiagnostic(error, { phase });
    storageStatus();
    throw error;
  }
}

function storageStatus() {
  const label = document.querySelector('#save-status');
  const banner = document.querySelector('#storage-banner');
  const message = document.querySelector('#storage-message');
  const retry = document.querySelector('#storage-retry');
  const startFresh = document.querySelector('#start-fresh');
  const importJson = document.querySelector('#import-json');
  const importFile = document.querySelector('#import-file');
  const confirm = document.querySelector('#dialog-confirm');
  const policy = externalConflictPolicy(writeLocked());
  const safeReadOnly = policy.cardsInert || corruption;
  expectationPanel?.sync();
  document.querySelector('#restore-note').textContent = restoredNotice;
  document.querySelector('#restore-note').hidden = !restoredNotice;
  document.querySelector('#export-raw').hidden = !corruption && !legacyChimeRecovery;
  document.querySelector('#export-chime-raw').hidden = !legacyChimeRecovery;
  document.querySelector('#export-json').disabled = legacyChimeRecovery || corruption;
  document.querySelector('#export-risk-json').disabled = corruption;
  document.querySelector('#export-today').disabled = corruption;
  document.querySelector('#export-all').disabled = corruption;
  importJson.disabled = policy.disableDangerousDataActions;
  importFile.disabled = policy.disableDangerousDataActions;
  startFresh.disabled = policy.disableDangerousDataActions;
  confirm.disabled = policy.disableDangerousDataActions && pending?.kind !== 'ignore-legacy-chime';
  document.querySelector('#appearance-select').disabled = policy.disableDangerousDataActions;
  historyBody.inert = policy.historyInert || corruption;
  document.querySelector('#risk-dashboard-host').inert = safeReadOnly;
  document.querySelector('#chime-summary-host').inert = safeReadOnly;
  document.querySelector('#chime-settings-host').inert = safeReadOnly;
  document.querySelector('#risk-manager-host').inert = safeReadOnly;
  if (corruption) {
    document.querySelector('#ignore-legacy-chime').hidden = true;
    label.textContent = '旧版数据需检查 · 未覆盖'; message.textContent = `旧版交易数据需要人工检查，系统没有自动修改原数据。${migrationBlockReason}。请导出原始数据后检查。`; renderBannerVisibility(banner, message.textContent); retry.hidden = true; startFresh.hidden = true; cardsEl.inert = false; return;
  }
  if (legacyChimeRecovery) {
    label.textContent = '旧版报时设置需确认 · 当前页面只读'; message.textContent = CHIME_LEGACY_RECOVERY_MESSAGE; renderBannerVisibility(banner, message.textContent); retry.hidden = true; startFresh.hidden = true; document.querySelector('#ignore-legacy-chime').hidden = false; cardsEl.inert = true; return;
  }
  document.querySelector('#ignore-legacy-chime').hidden = true;
  if (externalConflict) {
    label.textContent = '检测到外部修改 · 当前页面只读'; message.textContent = policy.message; renderBannerVisibility(banner, message.textContent); retry.hidden = true; startFresh.hidden = true; cardsEl.inert = policy.cardsInert; return;
  }
  if (storageUnsafe) {
    label.textContent = '存档回读不一致 · 当前页面只读'; message.textContent = '统一存档写入后无法确认内容一致。为避免继续覆盖，编辑与导入已停止；请先导出 JSON 备份后刷新。'; renderBannerVisibility(banner, message.textContent); retry.hidden = true; startFresh.hidden = true; cardsEl.inert = true; return;
  }
  startFresh.hidden = true;
  cardsEl.inert = false;
  if (saveError) { label.textContent = '尚未保存 · 请勿刷新'; message.textContent = saveError === 'Conflict' ? '其他页面修改了存档；本页请先导出 JSON，再刷新读取最新状态。' : '当前浏览器的本地文件模式无法可靠保存。页面仍可使用，当前内容保留在内存；请导出 JSON 备份，或用 localhost 模式获得更稳定持久化。'; renderBannerVisibility(banner, message.textContent); retry.hidden = false; return; }
  label.textContent = state.lastSavedAt ? `已本地保存 ${timeText(state.lastSavedAt)}` : '本地保存就绪'; message.textContent = ''; renderBannerVisibility(banner, message.textContent); retry.hidden = true;
}
function persist() {
  if (corruption) return false;
  const policy = externalConflictPolicy(writeLocked());
  if (unified) {
    if (!policy.allowPersist) { saveError = 'Conflict'; storageStatus(); return false; }
    try {
      const candidate = copy(unified); candidate.sections.intraday = makeEnvelope(state, now());
      const saved = saveUnified(candidate);
      unified = saved; state = copy(saved.sections.intraday.state); state.lastSavedAt = saved.savedAt; lastRaw = JSON.stringify(saved); saveError = ''; storageStatus(); dashboardView?.render(); fullRiskView?.render(); return true;
    } catch (error) { if (lastRaw && unified) state = copy(unified.sections.intraday.state); saveError = error.code || 'StorageUnavailable'; storageStatus(); return false; }
  }
  saveError = 'StorageUnavailable'; storageStatus(); return false;
}
const localBiasDemo = !candidateMode && localBiasHost;
function load() {
  try {
    const boot = loadBiasPreview(storage,localBiasDemo);
    if (boot.source === 'recovery-required') { corruption = true; migrationBlockReason = captureMigrationMessage(boot.error); saveError = 'RecoveryRequired'; lastRaw = boot.raw || ''; return; }
    unified = boot.state;
    state = copy(unified.sections.intraday.state); state.lastSavedAt = unified.sections.intraday.savedAt; restoredNotice = boot.notice || '';
    if (boot.source === 'chime-recovery') { legacyChimeRecovery = true; recoveryCanonicalRaw = boot.raw; recoveryLegacyRaw = boot.legacyRaw; lastRaw = boot.raw; }
    if (boot.source === 'canonical-migrated') restoredNotice = '已安全升级统一存档；日内数据已迁移为 V6，原有历史和交易事实按对应迁移规则保留。';
    if (boot.source === 'legacy' || boot.source === 'legacy-risk' || boot.source === 'blank') {
      try { unified = saveUnified(unified, { expectedRaw: null }, 'unified_first_write'); state.lastSavedAt = unified.savedAt; }
      catch (error) { reportDiagnostic(error, { phase: 'unified_first_write' }); saveError = 'StorageUnavailable'; }
    }
    if (!legacyChimeRecovery) lastRaw = boot.raw ?? JSON.stringify(unified); if (boot.source === 'storage-unavailable') saveError = 'StorageUnavailable'; return;
  } catch (error) { reportDiagnostic(error, { phase: 'unified_startup' }); corruption = true; return; }
}
function mutate(message, symbol, opportunityId = null) {
  intradayV6.assertV6State(state); const saved = persist(); renderAll();
  const focusTarget = opportunityId ? document.getElementById(captureUi.domId(opportunityId))?.querySelector('.state-title') : null;
  const fallback = collapsedCards.has(symbol) ? '.card-toggle' : '.new-opportunity h3';
  (focusTarget || document.querySelector(`article[data-symbol="${symbol}"] ${fallback}`))?.focus({ preventScroll: true });
  announce(saved ? message : '本次操作未保存；任务状态保持原值，请检查保存提示。');
}
function captureDataCurrent() {
  if (!storage?.getItem) return false;
  try { if (storage.getItem(UNIFIED_KEY) === lastRaw) return true; }
  catch { storageUnsafe = true; storageStatus(); return false; }
  externalConflict = true; storageStatus(); announce('存档已被其他页面修改；请刷新后重新确认'); return false;
}
function submitInitialStop(form) {
  if (pending || corruption || writeLocked() || !captureDataCurrent()) return;
  const id = form.dataset.stopForm, opportunity = state.records.find(record => record.id === id);
  if (!opportunity || opportunity.enteredAt === null || opportunity.endedAt !== null) return;
  const input = form.querySelector('[data-stop-input]'), price = input.value.trim() === '' ? NaN : Number(input.value);
  if (!Number.isFinite(price) || price <= 0) {
    stopEditors.set(id, { draft: input.value, error: '请输入大于 0 的有限数字' }); renderAll();
    document.getElementById(`stop-${captureUi.domId(id)}`)?.focus({ preventScroll: true }); return;
  }
  const result = effectiveInitialStop(opportunity) === null ? intradayV6.recordInitialStop(state, id, price, now()) : intradayV6.correctInitialStop(state, id, price, now());
  stopEditors.delete(id);
  if (result.changed) mutate(`${opportunity.symbol} Initial Stop 已记录`, opportunity.symbol, id); else renderAll();
}
function candidateCard(symbol) {
  if (!candidateSymbol(symbol)) return null;
  const board=unified?.sections.bias121, rows=board?.cards[symbol] ?? [];
  const pending=intradayV6.activeOpportunityForSymbol(state,symbol);
  return {rows,row:rows.at(-1),orders:bias121.openOrders(board,symbol),ordersHistory:board?.orders.filter(order=>order.symbol===symbol && order.closed) ?? [],pending,
    trades:intradayV6.activeTradesForSymbol(state,symbol),
    tradeMeta:pending && board?.trades[pending.id],
    metadata:board?.trades ?? {}};
}
function renderCard(symbol) {
  const candidate=candidateCard(symbol);
  return captureUi.renderCard(state, symbol, { collapsed: collapsedCards.has(symbol), stopEditors,
    review:reviewView?.card(symbol), candidate,
    plans:unified?.sections.dailyBias?.cards[symbol] ?? intradayV6.createBiasBoard(state.cards).cards[symbol] });
}
function renderCommodityDashboard() {
  const hiddenSymbols = commodityPreferences.hiddenSymbols.filter(s=>!reviewEnabled || !reviewRows(true).find(r=>r.symbol===s).lock);
  const expanded = hiddenSymbols.length > 0 && commodityPreferences.managerExpanded;
  const managerLabel = expanded ? '收起隐藏商品列表' : '展开隐藏商品列表';
  const hiddenRows = expanded ? `<div class="commodity-dashboard-list">${hiddenSymbols.map(symbol => `<div class="commodity-dashboard-row"><strong>${symbol}</strong><span>已隐藏，暂停复核提醒</span><button type="button" data-action="restore-card" data-symbol="${symbol}">恢复显示</button></div>`).join('')}</div>` : '';
  commodityDashboardEl.innerHTML = `<div class="commodity-dashboard-summary"><h2 id="commodity-dashboard-title">商品看板</h2><div class="commodity-dashboard-actions"><span>已隐藏商品 ${hiddenSymbols.length}${reviewEnabled && hiddenSymbols.length ? ' · '+hiddenSymbols.join(' / ') : ''}</span>${hiddenSymbols.length ? `<button type="button" data-action="toggle-commodity-manager" aria-expanded="${expanded}" aria-controls="hidden-commodities" aria-label="${managerLabel}">${expanded ? '收起' : '展开'}</button>` : ''}</div></div>`;
  hiddenCommoditiesEl.hidden = !expanded;
  hiddenCommoditiesEl.innerHTML = expanded ? `<h3 id="hidden-commodities-title">已隐藏的商品（${hiddenSymbols.length}）</h3>${hiddenRows}` : '';
}
function renderHistory() {
  const records = intradayV6.archivedRecords(state,archiveQuery); currentDay = dateKey(now());
  document.querySelector('#history-count').textContent = `${records.length} 条 · 已结束档案`;
  document.querySelector('#history-empty').hidden = Boolean(records.length); document.querySelector('#history-table').hidden = !records.length;
  historyBody.innerHTML = renderHistoryArchive(state,archiveQuery,unified?.sections.bias121);
}
function renderChime() {
  const chime = unified?.sections?.chime; if (!chime || !chimeView) return;
  const enabledSlots = chime.slots.filter(slot => slot.enabled).length;
  const eligibleSlots = chime.slots.filter(slot => slot.enabled && !slot.paused).length;
  const exclusive = reviewOwnsClock();
  if (reviewEnabled) {
    document.querySelector('#home-top-region').hidden = exclusive;
    document.querySelector('#review-exclusive').hidden = !exclusive;
    document.querySelector('#review-host').inert = writeLocked() || corruption;
  }
  chimeView.render(chime, { ...(chimeExecution?.getStatus() || chimeCoordinator?.getStatus() || {}), modeSwitch: chimeModeSwitch?.getStatus(), preferenceInvalid: chimeExecutionPreference.invalid, enabledSlots, eligibleSlots }, { locked: exclusive || writeLocked() || corruption || chimeModeChangedExternally || chimeModeSwitch?.getStatus().busy, clockText: clockLabel(now()), messageText: chimeStatusMessage });
}
function persistChime(next, changedSlotId = null) {
  if (!unified || writeLocked() || corruption) return false;
  try {
    const candidate = copy(unified); candidate.sections.chime = copy(next);
    unified = saveUnified(candidate, {}, 'chime_settings_commit');
    state.lastSavedAt = unified.savedAt; lastRaw = JSON.stringify(unified); saveError = ''; chimeStatusMessage = '';
    chimeCoordinator?.settingsChanged(); chimeScheduler?.update(changedSlotId); if (nativeChimeDevMode && !retireNativeChime) void chimeExecution?.settingsSaved(); storageStatus(); renderChime(); return true;
  } catch (error) { saveError = error.code || 'StorageUnavailable'; storageStatus(); renderChime(); return false; }
}
function renderAll() { return preserveScrollPosition(() => { try { const visibleSymbols = reviewEnabled ? reviewRows().map(r=>r.symbol) : visibleCommoditySymbols(ORDER, commodityPreferences); renderCommodityDashboard(); cardsEl.className = `cards cards--count-${visibleSymbols.length}`; cardsEl.innerHTML = corruption ? '<section class="migration-blocked"><h2>旧版交易数据需要人工检查</h2><p>系统没有自动修改原数据。</p><button type="button" id="blocked-export-raw">导出原始数据</button></section>' : visibleSymbols.map(renderCard).join(''); if (corruption) { cardsEl.inert = false; document.querySelector('#blocked-export-raw')?.addEventListener('click', () => download(lastRaw || '', `原始数据_${dateKey(now())}.json`, 'application/json')); } renderHistory(); storageStatus(); renderChime(); reviewView?.refresh(); expectationPanel?.sync(); if (globalThis.location?.hash === '#/exit-research') researchWorkbench?.refresh(); } catch (error) { if (!error.code) error.code = 'RENDER_STATE_ERROR'; throw error; } }); }
function openConfirmation(action, title, message, confirm, warning = '') {
  if (pending) return;
  pending = { ...action, revision: state.revision, storageRaw: lastRaw }; document.querySelector('#dialog-title').textContent = title; document.querySelector('#dialog-message').textContent = message; document.querySelector('#dialog-confirm').textContent = confirm; document.querySelector('#dialog-confirm').disabled = writeLocked() && action.kind !== 'ignore-legacy-chime';
  const reasons = document.querySelector('#exit-reasons'); reasons.hidden = action.kind !== 'trade-exit'; if (action.kind === 'trade-exit') document.querySelector('#exit-unknown').checked = true;
  dialog.classList.toggle('flatten-dialog', action.kind === 'flatten');
  const warningEl = document.querySelector('#dialog-warning'); warningEl.textContent = warning; warningEl.hidden = !warning; dialog.showModal(); document.querySelector('#dialog-cancel').focus();
}
function finishConfirmation(confirmed) {
  const action = pending; if (action?.kind === 'trade-exit') action.exitKind = document.querySelector('input[name="exit-kind"]:checked')?.value || 'UNKNOWN'; pending = null; dialog.close();
  if (!action) return;
  if (!confirmed) { announce('已取消；任务、计时和机会记录保持不变'); return; }
  if (action.kind === 'ignore-legacy-chime') {
    if (!legacyChimeRecovery) return;
    try {
      const result = continueLegacyChimeRecovery(storage, { expectedRaw: recoveryCanonicalRaw, expectedLegacyRaw: recoveryLegacyRaw, preview:true });
      unified = result.state; state = copy(unified.sections.intraday.state); state.lastSavedAt = unified.savedAt; lastRaw = JSON.stringify(unified);
      legacyChimeRecovery = false; recoveryCanonicalRaw = null; recoveryLegacyRaw = null; saveError = ''; restoredNotice = '已按明确确认忽略无法识别的旧报时设置；原旧键保持不变，当前使用默认报时设置。';
      appearanceView?.render(unified.preferences.appearance); dashboardView?.render(); fullRiskView?.render(); chimeCoordinator?.settingsChanged(); chimeScheduler?.update(); if (nativeChimeDevMode && !retireNativeChime) void chimeExecution?.settingsSaved(); renderAll(); announce('旧报时设置已忽略；统一存档已安全升级，原始旧键保持不变');
    } catch (error) { reportDiagnostic(error, { phase: 'chime_legacy_recovery' }); saveError = error.code || 'StorageUnavailable'; storageStatus(); announce('旧报时设置未忽略；原始数据保持不变，请重新检查存档'); }
    return;
  }
  if (writeLocked()) { announce('检测到存档冲突或回读不一致；当前页面已锁定，本次确认未应用'); return; }
  if (action.kind !== 'restore' && storage?.getItem && storage.getItem(UNIFIED_KEY) !== action.storageRaw) { externalConflict = true; storageStatus(); announce('存档已被其他页面修改；请刷新后重新确认'); return; }
  if (action.revision !== state.revision) { reportDiagnostic(Object.assign(new Error('确认操作版本已过期'), { code: 'REVISION_CONFLICT' }), { phase: 'confirmation', relevantSymbol: action.symbol || null }); announce('任务已变化，本次确认未应用'); return; }
  if (action.kind === 'restore') { try { if (writeLocked()) return; assertArchiveRetention(state,action.unified.sections.intraday.state); assertCandidateRetention(unified,action.unified); const saved = saveUnified(action.unified, { preImport: true, expectedRaw: action.storageRaw }, 'unified_import_commit'); unified = saved; state = copy(saved.sections.intraday.state); state.lastSavedAt = saved.savedAt; lastRaw = JSON.stringify(saved); corruption = false; saveError = ''; chimeCoordinator?.settingsChanged(); chimeScheduler?.update(); if (nativeChimeDevMode && !retireNativeChime) void chimeExecution?.settingsSaved(); appearanceView?.render(unified.preferences.appearance); restoredNotice = `已恢复${action.importKind === 'unified' ? '完整备份' : '风险管理器备份'}。${action.migrated ? '其中日内数据已迁移为 V6。' : ''}仍须对照交易平台核对当前任务与持仓。`; dashboardView?.render(); fullRiskView?.render(); renderAll(); announce('备份已恢复；旧记录未合并，不发送任何订单'); } catch (error) { saveError = error.code || 'StorageUnavailable'; storageStatus(); announce('导入前快照或统一存档写入失败；当前内存未改变'); } return; }
  if (action.kind === 'fresh') { try { const fresh = makeEnvelope(intradayV6.createWorkspace(now()), now()); const candidate = withBiasBoard(makeUnified(fresh)); assertArchiveRetention(state,candidate.sections.intraday.state); assertCandidateRetention(unified,candidate); const saved = saveUnified(candidate); unified = saved; state = copy(saved.sections.intraday.state); state.lastSavedAt = saved.savedAt; lastRaw = JSON.stringify(saved); corruption = false; saveError = ''; chimeCoordinator?.settingsChanged(); chimeScheduler?.update(); if (nativeChimeDevMode && !retireNativeChime) void chimeExecution?.settingsSaved(); restoredNotice = '已明确开始空白工作区；原异常存档已保留在原始导出中。'; dashboardView?.render(); fullRiskView?.render(); renderAll(); announce('已开始空白工作区；请按实际交易状态重新建立任务'); } catch (error) { saveError = error.code || 'StorageUnavailable'; storageStatus(); } return; }
  if (action.kind === 'reset-bias-demo') {
    if (!localBiasDemo) return;
    const candidate = copy(unified);
    candidate.sections.dailyBias = intradayV6.createBiasBoard(intradayV6.createWorkspace().cards,true);
    unified = saveUnified(candidate); lastRaw = JSON.stringify(unified); saveError = '';
    renderAll(); announce('三张卡的演示方案已恢复'); return;
  }
  if (!state.cards[action.symbol]) return;
  if (action.kind === 'entry') { if (intradayV6.markEntered(state, action.opportunityId, now(), true, action.decision).changed) mutate(`${action.symbol} 已确认入场`, action.symbol, action.opportunityId); }
  if (action.kind === 'trade-exit') { if (intradayV6.markTradeExited(state, action.opportunityId, action.exitKind, now(), true).changed) mutate(`${action.symbol} 该笔已退出；保留方向`, action.symbol, action.opportunityId); }
  if (action.kind === 'flatten') {
    const ids = intradayV6.activeTradesForSymbol(state, action.symbol).map(record => record.id);
    if (JSON.stringify(ids) !== JSON.stringify(action.targetIds)) { announce('持仓集合已变化，请重新确认'); return; }
    if (intradayV6.markAllTradesExited(state, action.symbol, now(), true).changed) mutate(`${action.symbol} 已确认全部平仓；保留方向，新机会保持不变`, action.symbol);
  }
}
function savePlanUpdates(symbol,originalRaw,updates,message = `${symbol} 已保存`) {
  if (writeLocked() || corruption || originalRaw !== lastRaw || !captureDataCurrent()) { announce('存档已变化，请关闭后重新编辑。'); return false; }
  const candidate = copy(unified);
  const updatedAt = now();
  for (const [scheme,changes] of Object.entries(updates)) {
    const plan = candidate.sections.dailyBias.cards[symbol][scheme];
    // A legacy permission that is already unavailable must not reactivate after a bias edit.
    if (!intradayV6.isPermissionAvailable(plan.bias, plan.permission)) plan.permission = 'unset';
    Object.assign(plan, changes, {updatedAt});
    if (!intradayV6.isPermissionAvailable(plan.bias, plan.permission)) plan.permission = 'unset';
  }
  try {
    unified = saveUnified(candidate);
    lastRaw = JSON.stringify(unified); saveError = ''; renderAll(); announce(message); return true;
  } catch (error) { saveError = error.code || 'StorageUnavailable'; storageStatus(); return false; }
}
function commitCandidate(symbol,action,fields,expectedRaw) {
  if (pending || corruption || writeLocked() || lastRaw!==expectedRaw || !captureDataCurrent())
    throw new Error('存档已变化，请关掉表单并重新核对。');
  const draft=copy(unified);
  const savedAt=now();
  const id=applyBias121(draft,symbol,action,fields,savedAt);
  if (draft.sections.intraday.state.revision!==state.revision)
    draft.sections.intraday=makeEnvelope(draft.sections.intraday.state,savedAt);
  unified=saveUnified(draft,{},'bias121_commit');
  state=copy(unified.sections.intraday.state);
  state.lastSavedAt=unified.savedAt;
  lastRaw=JSON.stringify(unified); saveError='';
  renderAll(); announce(symbol+' 已保存');
  if (id && action.startsWith('fill')) {
    collapsedCards.delete(symbol); renderAll();
    document.getElementById(captureUi.domId(id))?.querySelector('.state-title')?.focus({preventScroll:true});
  }
}

function handleAction(button) {
  const { action, symbol, value, opportunityId } = button.dataset; if (!ORDER.includes(symbol)) return;
  if (action.startsWith('expectation-')) {
    expectationPanel?.open(opportunityId, action === 'expectation-update' ? 'update' : action === 'expectation-history' ? 'history' : 'entry', button); return;
  }
  if (action === 'hide-card') {
    if (reviewEnabled && reviewRows(true).find(r=>r.symbol===symbol).lock) return;
    commodityPreferences = setCommodityManagerExpanded(setCommodityHidden(commodityPreferences, symbol, true, ORDER), true, ORDER); saveCommodityPreferences(storage, commodityPreferences, ORDER); renderAll();
    commodityDashboardEl.querySelector('[data-action="toggle-commodity-manager"]')?.focus({ preventScroll: true }); announce(`${symbol} 已隐藏；状态与记录保持不变`); return;
  }
  if (pending || corruption || writeLocked() || button.disabled) return;
  if (action === 'toggle-collapse') {
    collapsedCards = toggleCardCollapsed(collapsedCards, symbol);
    renderAll();
    document.querySelector(`article[data-symbol="${symbol}"] .card-toggle`)?.focus({ preventScroll: true });
    return;
  }
  if (!captureDataCurrent()) return;
  const record = state.records.find(record => record.id === opportunityId && record.symbol === symbol);
  if (action.startsWith('b121-') && candidateSymbol(symbol)) {
    const verb=action.slice(5), expectedRaw=lastRaw;
    try { bias121Ui.open(symbol,verb,value,candidateCard(symbol),(kind,fields)=>commitCandidate(symbol,kind,fields,expectedRaw)); }
    catch (error) { announce(error.message); }
    return;
  }
  if (candidateSymbol(symbol) && ['setup','entry','plan-edit','clear-plan'].includes(action)) return;
  if (['stop-edit','stop-cancel','bof-to-pb','bof-revert','management-switch','entry','stage','end','trade-exit'].includes(action) && !record) return;
  if (action === 'stop-edit') { stopEditors.set(record.id, { draft: effectiveInitialStop(record) === null ? '' : String(effectiveInitialStop(record)), error: '' }); renderAll(); document.getElementById(`stop-${captureUi.domId(record.id)}`)?.focus({ preventScroll:true }); return; }
  if (action === 'stop-cancel') { stopEditors.delete(record.id); renderAll(); return; }
  if (action === 'management-switch') {
    const submissionId = globalThis.crypto?.randomUUID?.() || `management-${now()}-${++managementSubmissionSequence}`;
    if (intradayV6.switchBofManagement(state,record.id,value,submissionId,now()).changed) mutate(`${symbol} 该笔人工管理：${value}；原始 BOF 不变`,symbol,record.id); return;
  }
  if (action === 'bof-to-pb') { if (intradayV6.recordBofToPb(state,record.id,now()).changed) mutate(`${symbol} 该笔当前管理：PB`,symbol,record.id); return; }
  if (action === 'bof-revert') { if (intradayV6.revertBofToPb(state,record.id,now()).changed) mutate(`${symbol} 该笔当前管理：BOF`,symbol,record.id); return; }
  const pair = unified.sections.dailyBias.cards[symbol];
  const originalRaw = lastRaw;
  const editable = () => !writeLocked() && !corruption && originalRaw === lastRaw && captureDataCurrent();
  if (action === 'clear-plan') {
    const updates = biasDashboard.clearPlanUpdates(pair);
    if (savePlanUpdates(symbol, originalRaw, updates, `${symbol} 看板已清空`)) {
      cardsEl.querySelector(`article[data-symbol="${symbol}"] [data-field="bias"]`)?.focus({ preventScroll: true });
    }
    return;
  }
  if (action === 'plan-edit') {
    biasDashboard.edit(symbol,pair,button.dataset.field,button.dataset.scheme,updates => savePlanUpdates(symbol,originalRaw,updates));
    return;
  }
  if (action === 'setup' || action === 'entry') {
    const locked = intradayV6.activeOpportunityForSymbol(state,symbol) || intradayV6.activeTradesForSymbol(state,symbol)[0];
    biasDashboard.selectDecision(pair,locked?.direction,item => {
      if (!editable()) return;
      const decision = intradayV6.decisionSnapshot(pair,item.scheme,item.direction);
      if (action === 'setup') {
        if (intradayV6.chooseSetup(state,symbol,value,now(),decision).changed) mutate(symbol + ' 新机会已登记',symbol);
      } else if (record.enteredAt === null && record.endedAt === null) {
        openConfirmation({kind:'entry',symbol,opportunityId:record.id,decision},'确认 ' + symbol + ' 已实际入场？',
          SETUP_LABELS[record.type] + ' · ' + DIRECTIONS[record.direction] + ' · ' + (intradayV6.schemeNames[item.scheme] || '保守 · 激进一致'),'确认已入场');
      }
    }, symbol + ' · ' + (action === 'entry' ? '入场依据' : '本次机会'));
    return;
  }
  if (action === 'stage') { if (intradayV6.setOpportunityStage(state,record.id,value,now()).changed) mutate(`${symbol} 新机会已切换到${STAGES[value]}`,symbol,record.id); return; }
  if (action === 'trade-exit') { if (record.enteredAt !== null && record.endedAt === null) openConfirmation({ kind:'trade-exit',symbol,opportunityId:record.id },'确认这笔交易已经实际结束？',`${symbol} · ${SETUP_LABELS[record.type]}。只结束这一笔；HTML 时间仅为人工确认时间。`,'确认该笔已退出'); return; }
  if (action === 'flatten') { const targetIds = intradayV6.activeTradesForSymbol(state,symbol).map(r=>r.id); if (targetIds.length) openConfirmation({ kind:'flatten',symbol,targetIds },`确认当前 ${symbol} 的全部持仓交易都已经实际结束？`,`将结束 ${targetIds.length} 笔持仓；尚未入场的新机会保持不变。`,'确认全部已平仓','请核对真实交易平台，避免误关其他独立交易。'); return; }
  if (action === 'end') { if (intradayV6.endOpportunity(state,record.id,value,now()).changed) mutate(`${symbol} 新机会已结束`,symbol,record.id); }
}

function handleCommodityDashboardAction(button) {
  const { action, symbol } = button.dataset;
  if (action === 'toggle-commodity-manager') {
    commodityPreferences = setCommodityManagerExpanded(commodityPreferences, !commodityPreferences.managerExpanded, ORDER); saveCommodityPreferences(storage, commodityPreferences, ORDER); renderAll();
    commodityDashboardEl.querySelector('[data-action="toggle-commodity-manager"]')?.focus({ preventScroll: true }); announce(`隐藏商品列表已${commodityPreferences.managerExpanded ? '展开' : '收起'}`); return;
  }
  if (action === 'restore-card' && ORDER.includes(symbol)) {
    commodityPreferences = setCommodityHidden(commodityPreferences, symbol, false, ORDER); saveCommodityPreferences(storage, commodityPreferences, ORDER); renderAll();
    document.querySelector(`article[data-symbol="${symbol}"] .card-hide`)?.focus({ preventScroll: true }); announce(`${symbol} 已恢复显示；状态与记录保持不变`);
  }
}
function download(text, filename, type) { const url = URL.createObjectURL(new Blob([text], { type })); const link = document.createElement('a'); link.href = url; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); }

function readChimeForOutput() {
  const chime=unified?.sections?.chime;
  return candidateMode && chime ? {...chime,notifyEnabled:false} : chime;
}

function attachAudioStateListener() {
  const context = chimeOutput?.context;
  if (!context || observedAudioContext === context) return;
  const update = () => chimeCoordinator?.setAudioUnlocked(chimeOutput.audioUnlocked);
  if (context.addEventListener) context.addEventListener('statechange', update);
  else context.onstatechange = update;
  observedAudioContext = context;
}
async function resumeActiveClock(event) {
  if (document.hidden || event.isTrusted === false) return;
  if (event.target?.closest?.('[data-chime-action], #rv-on, #rv-test, #rv-sound')) return;
  if (reviewOwnsClock()) { reviewView.resume(); return; }
  if (!chimeOutput || chimeOutput.audioUnlocked || chimeCoordinator.getStatus().runIntent !== 'running' || !chimeDataCurrent()) return;
  const result = await chimeOutput.unlock();
  attachAudioStateListener();
  if (chimeCoordinator.getStatus().runIntent !== 'running' || reviewOwnsClock() || !chimeDataCurrent()) return;
  chimeStatusMessage = result.ok ? '' : result.reason;
  chimeCoordinator.setAudioUnlocked(chimeOutput.audioUnlocked);
}
window.addEventListener('click', resumeActiveClock, true);

async function startChime() {
  if (writeLocked() || corruption || !unified) return;
  const unlocked = await chimeOutput.unlock();
  attachAudioStateListener();
  chimeCoordinator.setAudioUnlocked(unlocked.ok && chimeOutput.audioUnlocked);
  if (!unlocked.ok) { chimeStatusMessage = unlocked.reason; renderChime(); announce(unlocked.reason); return; }
  const permission = await chimeOutput.requestNotificationPermission(readChimeForOutput());
  if (reviewOwnsClock() || !chimeDataCurrent()) return;
  const result = await chimeCoordinator.start();
  chimeStatusMessage = result.ok ? (permission.message || '') : result.message;
  if (result.ok) announce(permission.message || '自然周期报时已启动'); else announce(result.message);
  renderChime();
}
function pauseChime() {
  chimeOutput?.stop();
  const result = chimeCoordinator?.pause();
  chimeStatusMessage = result?.ok ? '' : result?.message || '无法安全暂停报时。';
  announce(chimeStatusMessage || '自然周期报时已暂停'); renderChime(); return result;
}
async function previewChime() {
  if (writeLocked() || corruption || !unified) return;
  const unlocked = await chimeOutput.unlock();
  attachAudioStateListener();
  chimeCoordinator.setAudioUnlocked(unlocked.ok && chimeOutput.audioUnlocked);
  if (!unlocked.ok) { chimeStatusMessage = unlocked.reason; renderChime(); return; }
  const result = await chimeCoordinator.runPreview(() => chimeOutput.preview(readChimeForOutput(), () => chimeCoordinator.canOutput()));
  chimeStatusMessage = result?.message || [result?.sound?.reason, result?.speech?.message].filter(Boolean).join(' ');
  if (chimeStatusMessage) announce(chimeStatusMessage);
  renderChime();
}

cardsEl.addEventListener('submit', event => { const form = event.target.closest('[data-stop-form]'); if (!form) return; event.preventDefault(); safe(() => submitInitialStop(form), { phase: 'research_capture', relevantSymbol: form.dataset.stopForm }); });
cardsEl.addEventListener('input', event => { const input = event.target.closest('[data-stop-input]'); if (!input) return; const opportunity = state.records.find(record => record.id === input.dataset.stopInput); if (opportunity && !writeLocked() && !corruption) stopEditors.set(opportunity.id, { draft: input.value, error: '' }); });
cardsEl.addEventListener('click', event => { const button = event.target.closest('button[data-action]'); if (button && event.detail <= 1) safe(() => handleAction(button), { phase: 'interaction', relevantSymbol: button.dataset.symbol }); });
[commodityDashboardEl, hiddenCommoditiesEl].forEach(host => host.addEventListener('click', event => { const button = event.target.closest('button[data-action]'); if (button && event.detail <= 1) safe(() => handleCommodityDashboardAction(button), { phase: 'commodity_dashboard_interaction', relevantSymbol: button.dataset.symbol }); }));
historyBody.addEventListener('click', event => { const history = event.target.closest('[data-expectation-history]'); if (history) expectationPanel?.open(history.dataset.expectationHistory, 'history', history); });
document.querySelector('#archive-query').addEventListener('input', event => { archiveQuery = event.target.value; renderHistory(); });
document.querySelector('#dialog-cancel').addEventListener('click', () => finishConfirmation(false)); document.querySelector('#dialog-confirm').addEventListener('click', () => safe(() => finishConfirmation(true), { phase: 'confirmation' })); dialog.addEventListener('cancel', event => { event.preventDefault(); finishConfirmation(false); });
document.querySelector('#data-tools').addEventListener('click', () => { document.querySelector('#data-feedback').textContent = ''; dataDialog.showModal(); }); document.querySelector('#data-close').addEventListener('click', () => dataDialog.close());
document.querySelector('#export-today').addEventListener('click', () => { download(exportMarkdown(state, 'today',now(),unified?.sections.bias121), `日内机会_${dateKey(now())}.md`, 'text/markdown;charset=utf-8'); document.querySelector('#data-feedback').textContent = '已生成 Markdown 下载；当前任务未修改。'; });
document.querySelector('#export-all').addEventListener('click', () => { download(exportMarkdown(state, 'all',now(),unified?.sections.bias121), '日内机会_全部.md', 'text/markdown;charset=utf-8'); document.querySelector('#data-feedback').textContent = '已生成 Markdown 下载；当前任务未修改。'; });
document.querySelector('#bias-preview-label').hidden = !localBiasDemo;
document.querySelector('#reset-bias-demo').hidden = !localBiasDemo;
document.querySelector('#reset-bias-demo').addEventListener('click', () => {
  if (writeLocked() || corruption || !captureDataCurrent()) return;
  dataDialog.close();
  openConfirmation({kind:'reset-bias-demo'},'恢复三张卡的演示方案？','将替换两套偏见、权限、依据及复核文字。当前机会、持仓和历史仍然保留。','恢复演示方案');
});
document.querySelector('#export-json').addEventListener('click', () => { const payload = unified ? copy(unified) : makeEnvelope(state); download(JSON.stringify(payload, null, 2), `交易控制中心_完整备份_${dateKey(now())}.json`, 'application/json;charset=utf-8'); document.querySelector('#data-feedback').textContent = '已生成完整备份下载（状态卡、风险管理器与外观）。'; });
document.querySelector('#legacy-compat-export')?.addEventListener('click', () => {
  const feedback=document.querySelector('#data-feedback');
  try {
    if (!candidateMode || !unified || corruption) return;
    const snapshot=exportLegacy121(unified);
    download(JSON.stringify(snapshot,null,2),'交易控制中心_V1.1_兼容副本.json','application/json');
    feedback.textContent='已生成 V1.1 兼容副本。请同时保留包含候选判断和委托明细的完整 JSON。';
  } catch (error) { feedback.textContent=error.message; }
});
document.querySelector('#export-risk-json').addEventListener('click', () => { download(JSON.stringify(unified?.sections.riskManager || { schemaVersion: 2, selectedAccountId: null, accounts: [] }, null, 2), `Trading_Risk_Manager_备份_${dateKey(now())}.json`, 'application/json;charset=utf-8'); document.querySelector('#data-feedback').textContent = '已生成风险管理器分项 JSON。'; });
document.querySelector('#export-raw').addEventListener('click', () => { download(lastRaw || '', `日内状态卡_原始存档_${dateKey(now())}.json`, 'application/json;charset=utf-8'); document.querySelector('#data-feedback').textContent = '已导出未经解析的原始存档；原数据未修改。'; });
document.querySelector('#export-chime-raw').addEventListener('click', () => { download(recoveryLegacyRaw ?? '', `自然周期报时_原始旧设置_${dateKey(now())}.json`, 'application/json;charset=utf-8'); document.querySelector('#data-feedback').textContent = '已导出未经解析的原始旧报时设置；本地原数据未修改。'; });
document.querySelector('#ignore-legacy-chime').addEventListener('click', () => { if (!legacyChimeRecovery) return; openConfirmation({ kind: 'ignore-legacy-chime' }, '忽略无法识别的旧报时设置？', '将保留旧报时键原始内容，并以默认报时设置升级统一存档。状态卡、风险管理器及外观保持原值；此选择不会删除或改写旧键。', '忽略并使用默认值', '只有确认不再迁移旧报时设置时继续。'); });
document.querySelector('#import-json').addEventListener('click', () => { if (writeLocked()) return; document.querySelector('#import-file').value = ''; document.querySelector('#import-file').click(); });
document.querySelector('#import-file').addEventListener('change', async event => { const file = event.target.files?.[0]; if (!file) return; try { if (writeLocked()) { document.querySelector('#data-feedback').textContent = '检测到存档冲突或回读不一致；请刷新读取最新状态后再恢复备份。'; return; } if (file.size > 8 * 1024 * 1024) throw new Error('文件超过 8 MB 限制'); const raw = await file.text(); const parsed = parseBackupRaw(raw); const preview = normalizeImport(parsed, unified); preview.state = withBiasBoard(preview.state); assertArchiveRetention(state,preview.state.sections.intraday.state); assertCandidateRetention(unified,preview.state); if (writeLocked()) { document.querySelector('#data-feedback').textContent = '检测到其他标签页写入；恢复未应用。'; return; } dataDialog.close(); openConfirmation({ kind: 'restore', unified: preview.state, importKind: preview.kind, migrated: preview.migration?.migrated === true }, '确认导入备份？', `${importSummary(preview.kind, preview.state, preview.migration)}\n\n导入前会先保存当前完整存档快照；导入不会产生订单。`, '确认导入', '请先导出当前完整 JSON 备份。确认前若检测到其他标签页写入，本次导入将取消。'); } catch (error) { document.querySelector('#data-feedback').textContent = `未导入：${['V6_ARCHIVE_RETENTION_REQUIRED','BIAS121_RETENTION_REQUIRED','BIAS121_INVALID'].includes(error.code) ? error.message : captureMigrationMessage(error)}。原数据未改变。`; } finally { event.target.value = ''; } });
document.querySelector('#storage-retry').addEventListener('click', () => { if (!writeLocked()) persist(); });
document.querySelector('#start-fresh').addEventListener('click', () => { if (!writeLocked()) openConfirmation({ kind: 'fresh' }, '开始空白工作区？', '将以空白三卡开始，并在下一次保存时替换当前无法读取的本地存档。请先导出原始存档（如需保留）。', '确认开始空白', '恢复有效 JSON 备份不会覆盖原存档；开始空白工作区会在下次保存时替换它。'); });
window.addEventListener('storage', event => { if (event.key === UNIFIED_KEY && event.newValue !== lastRaw) { externalConflict = true; saveError = 'Conflict'; chimeCoordinator?.invalidate('检测到统一存档外部修改；本页报时已停止。'); storageStatus(); renderChime(); } });
window.addEventListener('focus', () => renderAll()); setInterval(() => { if (currentDay !== dateKey(now())) renderHistory(); }, 15000);
setInterval(renderChime, 1000);
if (!nativeChimeDevMode) globalThis.speechSynthesis?.addEventListener?.('voiceschanged', () => chimeView?.refreshVoices());
function safe(fn, context = { phase: 'runtime' }) { try { fn(); } catch (error) { reportDiagnostic(error, context); const banner = document.querySelector('#error-banner'); const message = '页面数据发生异常，已停止编辑；未主动清空存档。请导出 JSON 备份后排查。'; renderTextBanner(banner, message); cardsEl.inert = true; } }

load();
chimeExecution = createChimeExecutionBackend({
  nativeMode: nativeChimeDevMode,
  createBrowser: () => {
    chimeOutput = createOutputAdapter();
    let hadChimeLeadership = false;
    chimeCoordinator = createCoordinator({
      isDataCurrent: () => !reviewOwnsClock() && chimeDataCurrent(),
      isAudioUnlocked: () => chimeOutput.audioUnlocked,
      onChange: status => { if (hadChimeLeadership && !status.leader) chimeOutput.stop(); hadChimeLeadership = status.leader; chimeScheduler?.update(); renderChime(); }
    });
    chimeScheduler = createScheduler({ coordinator: chimeCoordinator, output: chimeOutput, getChime: readChimeForOutput, onStatus: message => { chimeStatusMessage = message; renderChime(); } });
    // Consume the mode-switch guard once. A later reload must not pause every running tab.
    if (chimeExecutionPreference.startRequired && !chimeExecutionPreference.invalid && pauseChime()?.ok) {
      try {
        storage.setItem(CHIME_EXECUTION_MODE_KEY, JSON.stringify({ ...chimeExecutionPreference, startRequired:false }));
      } catch { chimeStatusMessage = '无法保存报时方式，刷新后请检查报时状态。'; }
    }
    return { mode: 'browser', getStatus: () => chimeCoordinator.getStatus(), start: startChime, pause: pauseChime, preview: previewChime, stopForSwitch: () => { chimeOutput.stop(); chimeCoordinator.setAudioUnlocked(false); chimeScheduler.stop(); } };
  },
  createNative: () => createNativeHelperBackend({
    getCanonical: () => ({ chime: unified?.sections?.chime, revision: unified?.revision }), isDataCurrent: chimeDataCurrent,
    onChange: () => { chimeView?.refreshVoices(); renderChime(); }
  })
});
chimeModeSwitch = createChimeModeSwitch({
  backend: chimeExecution, storage,
  createNative: () => createNativeHelperBackend({ getCanonical: () => ({ chime: unified?.sections?.chime, revision: unified?.revision }), isDataCurrent: chimeDataCurrent }),
  verifyBrowser: () => verifyBrowserQuiescent({ backend: chimeExecution, storage, locks: globalThis.navigator?.locks }),
  reload: () => { const url = new URL(globalThis.location.href); url.searchParams.delete('nativeChime'); if (url.href === globalThis.location.href) globalThis.location.reload(); else globalThis.location.replace(url.href); },
  onChange: () => renderChime()
});
window.addEventListener('storage', event => {
  if (event.key !== CHIME_EXECUTION_MODE_KEY) return;
  if (event.newValue && chimeExecution.mode === 'browser') {
    const nextMode = readChimeExecutionPreference(storage);
    if (nextMode.mode === 'browser' && !nextMode.startRequired) return;
  }
  if (chimeExecution.mode === 'browser') { chimeOutput?.stop(); chimeCoordinator?.invalidate('本机模式已在另一页面改变；当前页已停止报时。'); chimeScheduler?.stop(); }
  chimeView?.showMessage('本机报时模式已改变；请重载当前页面后操作。');
  // Do not let an old tab subsequently START/preview its stale engine.
  chimeModeChangedExternally = true; renderChime();
});
chimeView = initChimeView({
  summaryHost: document.querySelector('#chime-summary-host'), settingsHost: document.querySelector('#chime-settings-host'),
  onSlotChange: (slotId, next) => persistChime(next, slotId),
  onPreferenceChange: (_key, next) => persistChime(next),
  mode: chimeExecution.mode, browserOnly:candidateMode && !retireNativeChime, retireNative:retireNativeChime,
  onModeChange: next => {
    if (!chimeModeChangedExternally && (!candidateMode || (retireNativeChime && next === 'browser'))) void chimeModeSwitch.switchMode(next);
  },
  getVoices: nativeChimeDevMode ? () => chimeExecution.getVoices() : undefined,
  onStart: () => { if (!retireNativeChime && !chimeModeChangedExternally && !chimeModeSwitch.getStatus().busy) void chimeExecution.start(); },
  onPause: () => { if (!chimeModeChangedExternally && !chimeModeSwitch.getStatus().busy) void chimeExecution.pause(); },
  onPreview: () => { if (!retireNativeChime && !chimeModeChangedExternally && !chimeModeSwitch.getStatus().busy) void chimeExecution.preview(); }
});
if (reviewEnabled) {
  reviewView=mountReview({storage,read:readReview,save:saveReview,current:chimeDataCurrent,blocker:reviewBlocker,
    host:document.querySelector('#review-host'),cards:cardsEl,rows:reviewRows,escape:escapeHtml});
  window.addEventListener('storage',event=>{
    if (event.key === COMMODITY_PREFERENCES_KEY) {
      commodityPreferences=loadCommodityPreferences(storage,ORDER); renderAll();
    }
    if ([UNIFIED_KEY,CHIME_RUN_KEY,CHIME_EXECUTION_MODE_KEY].includes(event.key)) {
      reviewView.refresh(); renderChime();
    }
  });
}
appearanceView = initAppearance(document.querySelector('#appearance-select'), { getItem: () => unified?.preferences?.appearance }, document.documentElement, nextAppearance => {
  if (!unified || writeLocked() || corruption) return false;
  const candidate = copy(unified); candidate.preferences.appearance = nextAppearance;
  try { unified = saveUnified(candidate, {}, 'appearance_update'); lastRaw = JSON.stringify(unified); state.lastSavedAt = unified.savedAt; dashboardView?.render(); fullRiskView?.render(); storageStatus(); return true; } catch (error) { saveError = error.code || 'StorageUnavailable'; storageStatus(); return false; }
});
try { researchWorkbench = initExitResearchWorkbench(document.querySelector('#exit-research-host'), { getIntraday: () => state, storage }); }
catch (error) { const host = document.querySelector('#exit-research-host'); if (host) host.textContent = 'Exit Research 暂不可用；首页状态卡仍可正常使用。'; reportDiagnostic(error, { phase: 'exit_research_init' }); }
function route() { const currentHash = globalThis.location?.hash || ''; const normalized = normalizeRoute(currentHash); if (globalThis.location && currentHash !== normalized) globalThis.location.hash = normalized; else { const result = applyRoute(document, normalized); if (result.route === 'exit-research') researchWorkbench?.refresh(); else researchWorkbench?.hide(); if (result.route === 'history') renderHistory(); expectationPanel?.routeChanged(['home','history'].includes(result.route)); } }
window.addEventListener('hashchange', route); route();
try { dashboardView = initRiskDashboard(document.querySelector('#risk-dashboard-host'), {
  getState: () => unified?.sections.riskManager || { schemaVersion: 2, selectedAccountId: null, accounts: [] },
  isLocked: () => writeLocked(),
  commit: nextRisk => { const candidate = copy(unified); candidate.sections.riskManager = copy(nextRisk); const saved = saveUnified(candidate, {}, 'risk_dashboard_commit'); unified = saved; lastRaw = JSON.stringify(saved); state.lastSavedAt = saved.savedAt; fullRiskView?.render(); storageStatus(); }
}); } catch (error) {
  reportDiagnostic(error, { phase: 'risk_dashboard_init' });
  const riskHost = document.querySelector('#risk-dashboard-host');
  if (riskHost) riskHost.textContent = 'Trading Risk Manager 风险看板暂不可用；GC / CL / ES 状态卡仍可正常使用。';
}
try { fullRiskView = initRiskManagerView(document.querySelector('#risk-manager-host'), {
  getState: () => unified?.sections.riskManager || { schemaVersion: 2, selectedAccountId: null, accounts: [] },
  isLocked: () => writeLocked(),
  navigateHome: () => { globalThis.location.hash = '#/home'; },
  commit: nextRisk => { const candidate = copy(unified); candidate.sections.riskManager = copy(nextRisk); const saved = saveUnified(candidate, {}, 'risk_view_commit'); unified = saved; lastRaw = JSON.stringify(saved); state.lastSavedAt = saved.savedAt; dashboardView?.render(); storageStatus(); }
}); } catch (error) { reportDiagnostic(error, { phase: 'risk_view_init' }); }
expectationPanel = initExpectationPanel({
  host: document.querySelector('#expectation-panel-host'), getRecord: id => state.records.find(r => r.id === id), storage,
  isLocked: () => corruption || writeLocked(),
  save: ({ id, mode, draft, submissionId, expectedEntryEventId }) => {
    if (pending || corruption || writeLocked() || !captureDataCurrent()) return { ok:false, message:'存档冲突或当前操作未完成；草稿仍保留。' };
    const record = state.records.find(r => r.id === id);
    if (!record || (intradayV6.entryExpectation(record)?.current.id || null) !== expectedEntryEventId) return { ok:false, message:'该笔预期已变化，请核对后重新打开。草稿仍保留。' };
    const result = mode === 'update' ? intradayV6.updateHoldingExpectation(state,id,draft.status,draft.reason,submissionId,now()) :
      mode === 'correct' ? intradayV6.correctEntryExpectation(state,id,draft,submissionId,now()) : intradayV6.recordEntryExpectation(state,id,draft,submissionId,now());
    if (!result.changed && result.reason === 'duplicate') return { ok:true };
    const saved = persist(); renderAll();
    if (!saved) return { ok:false, message:'保存失败，草稿仍保留；本次没有显示为已保存。请检查顶部存档提示。' };
    announce('该笔交易的预期记录已保存'); return { ok:true };
  }
});
expectationPanel.routeChanged(['#/home','#/history'].includes(globalThis.location?.hash || '#/home'));
renderAll(); storageStatus(); renderChime();
if (nativeChimeDevMode) {
  void chimeExecution.refresh();
  setInterval(() => { if (document.visibilityState !== 'hidden') void chimeExecution.refresh(); }, 3000);
  window.addEventListener('focus', () => { void chimeExecution.refresh(); });
  window.addEventListener('pageshow', () => { void chimeExecution.refresh(); });
}
