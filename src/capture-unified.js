import { bias121 } from './bias121.js';
import { reviewModel } from './review.js';
import { copy } from './model.js';
import { intradayV6 } from './intraday-v6/index.js';
import { makeEnvelope, migrateEnvelope, validateEnvelope, MAX_FILE_BYTES } from './capture-persistence.js';
import { DRAW_DOWN_TYPES } from './risk-manager/account-service.js';
import { migrateState, RISK_MANAGER_SCHEMA_VERSION } from './risk-manager/migration.js';
import { CHIME_LEGACY_KEY, defaultChime, migrateLegacyChime, validateChime } from './natural-chime/model.js';

export const UNIFIED_KEY = 'trading-control-center:v1';
export const PRE_BIAS121_KEY = 'trading-control-center:v1:before-bias121';
export const PRE_REVIEW_KEY = 'trading-control-center:v1:before-review';
export const PRE_IMPORT_KEY = 'trading-control-center:v1:pre-import';
export const PRE_UPGRADE_KEY = 'trading-control-center:v1:pre-upgrade';
export const LEGACY_RISK_KEY = 'trading-risk-manager:v1';
export const LEGACY_APPEARANCE_KEY = 'trading-risk-manager:appearance';
export const CHIME_LEGACY_RECOVERY_MESSAGE = '旧版报时设置无法识别，报时已停用；原始存档与旧键均未修改。请恢复有效统一备份，或明确选择“忽略旧报时设置并使用默认值继续”。';
const blankRisk = () => ({ schemaVersion: RISK_MANAGER_SCHEMA_VERSION, selectedAccountId: null, accounts: [] });
const appearance = value => value === 'light' || value === 'dark' ? value : 'system';

export function makeUnified(intraday = makeEnvelope(intradayV6.createWorkspace()), riskManager = blankRisk(), preferences = {}, chime = defaultChime()) {
  intradayV6.assertV6State(intraday.state); validateRisk(riskManager); validateChime(chime);
  return { app: 'trading-control-center', schemaVersion: 2, savedAt: Date.now(), timezone: 'Asia/Shanghai', revision: 0, sections: { intraday: copy(intraday), riskManager: copy(riskManager), chime: copy(chime) }, preferences: { appearance: appearance(preferences.appearance) } };
}

const fail = (message, path, code = 'RISK_VALIDATION_ERROR') => { throw Object.assign(new Error(message), { path, code }); };
const iso = (value, path) => { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) || Number.isNaN(Date.parse(value))) fail('时间戳无效', path); };
const finite = (value, path) => { if (!(typeof value === 'number' && Number.isFinite(value))) fail('金额无效', path); };
const positive = (value, path) => { finite(value, path); if (value <= 0) fail('金额必须为正数', path); };
const nullablePositive = (value, path) => { if (value !== null) positive(value, path); };
const nonEmptyId = (value, path, label) => { if (typeof value !== 'string' || value.trim() === '') fail(`${label} ID 无效`, path); };
const string = (value, path, label, required = false) => { if (typeof value !== 'string' || (required && value.trim() === '')) fail(`${label}无效`, path); };

function validateSnapshot(snapshot, path) {
  if (!snapshot || typeof snapshot !== 'object' || ![1, 2].includes(snapshot.version)) fail('风险快照无效', path);
  ['lowR', 'midR', 'highR', 'baseUpgradeThreshold', 'baseR'].forEach(key => positive(snapshot[key], `${path}.${key}`));
  if (!(snapshot.lowR <= snapshot.midR && snapshot.midR <= snapshot.highR)) fail('风险快照档位顺序无效', `${path}.lowR`);
  if (snapshot.baseR !== snapshot.lowR && snapshot.baseR !== snapshot.midR) fail('风险快照 Base R 无效', `${path}.baseR`);
  if (snapshot.version === 1) {
    positive(snapshot.sessionRiskBaseCapital, `${path}.sessionRiskBaseCapital`);
    if (snapshot.baseUpgradeCushion !== null) fail('V1 快照升级缓冲应为 null', `${path}.baseUpgradeCushion`);
  } else {
    positive(snapshot.sessionRiskReferenceBalance, `${path}.sessionRiskReferenceBalance`);
    positive(snapshot.sessionHardLossAmount, `${path}.sessionHardLossAmount`);
    positive(snapshot.baseUpgradeCushion, `${path}.baseUpgradeCushion`);
  }
}
export function validateRisk(state) {
  if (!state || state.schemaVersion !== RISK_MANAGER_SCHEMA_VERSION || !Array.isArray(state.accounts)) fail('风险管理器版本或账户数据无效', 'sections.riskManager');
  if (state.selectedAccountId !== null && typeof state.selectedAccountId !== 'string') fail('选中账户 ID 无效', 'sections.riskManager.selectedAccountId');
  const ids = new Set(); const sessionIds = new Set(); const eventIds = new Set();
  state.accounts.forEach((account, accountIndex) => {
    const base = `sections.riskManager.accounts[${accountIndex}]`;
    if (!account || typeof account !== 'object') fail('账户无效', base);
    nonEmptyId(account.id, `${base}.id`, '账户'); if (ids.has(account.id)) fail('账户 ID 重复或无效', `${base}.id`);
    ids.add(account.id); const session = account.currentSession;
    string(account.name, `${base}.name`, '账户名称', true); string(account.propFirm, `${base}.propFirm`, 'Prop Firm'); string(account.accountType, `${base}.accountType`, '账户类型');
    positive(account.nominalAccountSize, `${base}.nominalAccountSize`); positive(account.riskReferenceBalance, `${base}.riskReferenceBalance`); nullablePositive(account.hardLossAmount, `${base}.hardLossAmount`);
    if (!DRAW_DOWN_TYPES.includes(account.drawdownType)) fail('回撤类型无效', `${base}.drawdownType`);
    nullablePositive(account.defaultHardLossFloor, `${base}.defaultHardLossFloor`);
    if (account.drawdownType === 'NONE' && account.defaultHardLossFloor !== null) fail('无回撤限制账户的默认 Floor 必须为 null', `${base}.defaultHardLossFloor`);
    if (!session || typeof session !== 'object') fail('当前时段无效', `${base}.currentSession`);
    nonEmptyId(session.id, `${base}.currentSession.id`, '当前时段'); if (sessionIds.has(session.id)) fail('当前时段 ID 重复或无效', `${base}.currentSession.id`);
    sessionIds.add(session.id);
    iso(session.startedAt, `${base}.currentSession.startedAt`);
    ['previousEodBalance', 'sessionStartBalance'].forEach(key => positive(session[key], `${base}.currentSession.${key}`));
    nullablePositive(session.hardLossFloor, `${base}.currentSession.hardLossFloor`);
    if (account.drawdownType === 'NONE' && session.hardLossFloor !== null) fail('无回撤限制账户的当前 Floor 必须为 null', `${base}.currentSession.hardLossFloor`);
    validateSnapshot(session.riskSnapshot, `${base}.currentSession.riskSnapshot`);
    if (!Array.isArray(session.balanceEvents)) fail('余额事件必须为数组', `${base}.currentSession.balanceEvents`);
    if (account.previousSession !== null && account.previousSession !== undefined) {
      const previous = account.previousSession;
      if (!previous || typeof previous !== 'object') fail('历史时段无效', `${base}.previousSession`);
      nonEmptyId(previous.id, `${base}.previousSession.id`, '历史时段'); if (sessionIds.has(previous.id)) fail('历史时段 ID 重复或无效', `${base}.previousSession.id`);
      sessionIds.add(previous.id); iso(previous.endedAt, `sections.riskManager.accounts[${accountIndex}].previousSession.endedAt`);
      ['endBalance', 'peakRealizedBalance'].forEach(key => positive(previous[key], `sections.riskManager.accounts[${accountIndex}].previousSession.${key}`));
      finite(previous.peakRealizedProfit, `${base}.previousSession.peakRealizedProfit`);
    }
    let balance = session.sessionStartBalance;
    session.balanceEvents.forEach((event, eventIndex) => {
      const eventPath = `${base}.currentSession.balanceEvents[${eventIndex}]`;
      if (!event || typeof event !== 'object') fail('余额事件无效', eventPath);
      nonEmptyId(event.id, `${eventPath}.id`, '余额事件'); if (eventIds.has(event.id)) fail('余额事件 ID 重复或无效', `${eventPath}.id`); eventIds.add(event.id); iso(event.timestamp, `${eventPath}.timestamp`);
      ['previousBalance', 'newBalance'].forEach(key => positive(event[key], `${eventPath}.${key}`)); finite(event.delta, `${eventPath}.delta`);
      if (Math.abs(event.previousBalance - balance) > 1e-9) fail('余额事件链断裂', `${eventPath}.previousBalance`);
      if (Math.abs(event.delta - (event.newBalance - event.previousBalance)) > 1e-9) fail('余额事件 delta 无效', `${eventPath}.delta`); balance = event.newBalance;
    });
  });
  if (state.selectedAccountId !== null && !ids.has(state.selectedAccountId)) fail('选中账户不存在', 'sections.riskManager.selectedAccountId');
  return true;
}

function exactKeys(value, expected, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== expected.length || Object.keys(value).some(key => !expected.includes(key))) throw Object.assign(new Error('统一存档字段缺失或包含未知字段'), { path });
}

function validateEnvelopeHeader(value, version) {
  exactKeys(value, ['app', 'schemaVersion', 'savedAt', 'timezone', 'revision', 'sections', 'preferences'], 'envelope');
  if (!value || value.app !== 'trading-control-center' || value.schemaVersion !== version || !value.sections) throw Object.assign(new Error('不是受支持的统一备份'), { path: 'envelope' });
  if (!Number.isSafeInteger(value.revision) || value.revision < 0) throw Object.assign(new Error('revision 无效'), { path: 'revision' });
  if (!(typeof value.savedAt === 'number' && Number.isFinite(value.savedAt)) || typeof value.timezone !== 'string') throw Object.assign(new Error('统一存档时间或时区无效'), { path: 'envelope' });
}

function validatePreferences(preferences) {
  exactKeys(preferences, ['appearance'], 'preferences');
  if (!['system', 'light', 'dark'].includes(preferences.appearance)) throw Object.assign(new Error('外观偏好无效'), { path: 'preferences.appearance' });
}

function validateUnifiedV1(value, migratedAt) {
  validateEnvelopeHeader(value, 1);
  exactKeys(value.sections, ['intraday', 'riskManager'], 'sections');
  exactKeys(value.sections.intraday, ['app', 'schemaVersion', 'savedAt', 'state', 'timezone'], 'sections.intraday');
  validateRisk(value.sections.riskManager); validatePreferences(value.preferences);
  const intraday = migrateEnvelope(value.sections.intraday, migratedAt);
  return intraday;
}

export function withBiasBoard(value, demo = false) {
  if (value.schemaVersion === 3) {
    const dailyBias = intradayV6.upgradeBiasBoard(value.sections.dailyBias);
    return dailyBias === value.sections.dailyBias ? value : {...value,sections:{...value.sections,dailyBias}};
  }
  validateUnified(value);
  return {...value,schemaVersion:3,sections:{...value.sections,dailyBias:intradayV6.createBiasBoard(value.sections.intraday.state.cards,demo)}};
}
export function validateUnified(value, candidate = false) {
  if (value?.schemaVersion === 3) {
    validateEnvelopeHeader(value,3);
    const extra = ['review','bias121'].filter(key=>Object.hasOwn(value.sections,key));
    exactKeys(value.sections,['intraday','riskManager','chime','dailyBias',...extra],'sections');
    if (extra.includes('bias121')) bias121.validate(value.sections.bias121,value.sections.intraday.state.records);
    if (extra.includes('review')) reviewModel.validate(value.sections.review);
    intradayV6.validateBiasBoard(value.sections.dailyBias);
    const {dailyBias,review,bias121: candidate,...sections} = value.sections;
    return validateUnified({...value,schemaVersion:2,sections},Boolean(candidate));
  }
  validateEnvelopeHeader(value, 2);
  exactKeys(value.sections, ['intraday', 'riskManager', 'chime'], 'sections');
  exactKeys(value.sections.intraday, ['app', 'schemaVersion', 'savedAt', 'state', 'timezone'], 'sections.intraday');
  validateEnvelope(value.sections.intraday); intradayV6.assertV6State(value.sections.intraday?.state); validateRisk(value.sections.riskManager); validateChime(value.sections.chime); validatePreferences(value.preferences);
  if (!candidate && value.sections.intraday.state.records.some(record=>record.candidate121))
    fail('缺少候选成交事实记录','sections.bias121','BIAS121_INVALID');
  return true;
}

export function migrateUnified(value, { migratedAt = Date.now() } = {}) {
  if (value?.schemaVersion === 3) {
    validateUnified(value); return {state:copy(value),migrated:false,audits:[]};
  }
  if (value?.schemaVersion === 2) {
    // Validate every domain before the existing guarded migration transaction can write.
    validateEnvelopeHeader(value, 2);
    exactKeys(value.sections, ['intraday', 'riskManager', 'chime'], 'sections');
    exactKeys(value.sections.intraday, ['app', 'schemaVersion', 'savedAt', 'state', 'timezone'], 'sections.intraday');
    validateRisk(value.sections.riskManager); validateChime(value.sections.chime); validatePreferences(value.preferences);
    const migration = migrateEnvelope(value.sections.intraday, migratedAt);
    const next = copy(value); next.sections.intraday = copy(migration.envelope);
    validateUnified(next);
    return { state: next, migrated: migration.migrated, migration, audits: migration.audits };
  }
  if (value?.schemaVersion !== 1) throw Object.assign(new Error('不是受支持的统一备份'), { path: 'envelope' });
  const migration = validateUnifiedV1(value, migratedAt);
  const next = makeUnifiedV1Upgrade(value, migration, defaultChime({ status: 'unified-v1-import-default', sourceVersion: null }));
  return { state: next, migrated: true, migration, migratedAt: migration.migratedAt || null, audits: migration.audits || [] };
}

function makeUnifiedV1Upgrade(value, intradayMigration, chime) {
  const next = copy(value);
  next.schemaVersion = 2;
  next.sections.intraday = copy(intradayMigration.envelope);
  next.sections.chime = copy(chime);
  validateUnified(next);
  return next;
}

function commitLocalV1Upgrade(storage, priorRaw, state) {
  if (storage.getItem(UNIFIED_KEY) !== priorRaw) throw Object.assign(new Error('统一存档在迁移期间已被其他页面修改'), { code: 'REVISION_CONFLICT' });
  try {
    storage.setItem(PRE_UPGRADE_KEY, priorRaw);
    if (storage.getItem(PRE_UPGRADE_KEY) !== priorRaw) throw new Error('pre-upgrade snapshot mismatch');
  } catch (cause) {
    throw Object.assign(new Error('统一存档升级前快照写入或回读失败'), { code: 'PRE_UPGRADE_SNAPSHOT_FAILED', cause });
  }
  if (storage.getItem(UNIFIED_KEY) !== priorRaw) throw Object.assign(new Error('统一存档在快照后已被其他页面修改'), { code: 'REVISION_CONFLICT' });

  const next = copy(state);
  next.revision += 1;
  const nextRaw = JSON.stringify(next);
  try {
    storage.setItem(UNIFIED_KEY, nextRaw);
    const storedRaw = storage.getItem(UNIFIED_KEY);
    if (storedRaw !== nextRaw) throw new Error('canonical read-back mismatch');
    validateUnified(JSON.parse(storedRaw));
    return next;
  } catch (cause) {
    let rolledBack = false;
    try {
      const currentRaw = storage.getItem(UNIFIED_KEY);
      if (currentRaw === priorRaw) rolledBack = true;
      else if (currentRaw === nextRaw) {
        storage.setItem(UNIFIED_KEY, priorRaw);
        rolledBack = storage.getItem(UNIFIED_KEY) === priorRaw;
      }
    } catch { rolledBack = false; }
    throw Object.assign(new Error(rolledBack ? '统一存档升级失败，原始存档已恢复' : '统一存档升级失败且无法确认回滚；已进入恢复保护'), {
      code: rolledBack ? 'CANONICAL_UPGRADE_FAILED' : 'UPGRADE_ROLLBACK_FAILED', cause, rolledBack
    });
  }
}

function migrateLocalUnifiedV1(storage, priorRaw, value, legacyRaw, migratedAt, preview) {
  const intradayMigration = validateUnifiedV1(value, migratedAt);
  let chime;
  try {
    chime = legacyRaw === null ? defaultChime() : migrateLegacyChime(JSON.parse(legacyRaw));
  } catch (error) {
    const display = makeUnifiedV1Upgrade(value, intradayMigration, defaultChime({ status: 'recovery-default', sourceVersion: null }));
    return { state: display, source: 'chime-recovery', error, raw: priorRaw, legacyRaw, migration: intradayMigration };
  }
  const candidate = makeUnifiedV1Upgrade(value, intradayMigration, chime);
  const state = commitLocalV1Upgrade(storage, priorRaw, preview ? withBiasBoard(candidate) : candidate);
  return { state, source: 'canonical-migrated', migration: intradayMigration, raw: JSON.stringify(state), legacyRaw };
}

export function continueLegacyChimeRecovery(storage, { expectedRaw, expectedLegacyRaw, preview = false } = {}) {
  if (!storage?.getItem || !storage?.setItem) throw Object.assign(new Error('本地存储不可用'), { code: 'STORAGE_UNAVAILABLE' });
  const priorRaw = storage.getItem(UNIFIED_KEY);
  if (priorRaw !== expectedRaw) throw Object.assign(new Error('确认忽略期间统一存档已被修改'), { code: 'REVISION_CONFLICT' });
  const legacyRaw = storage.getItem(CHIME_LEGACY_KEY);
  if (legacyRaw !== expectedLegacyRaw) throw Object.assign(new Error('确认忽略期间旧报时设置已被修改'), { code: 'REVISION_CONFLICT' });
  let value;
  try { value = JSON.parse(priorRaw); } catch (cause) { throw Object.assign(new Error('统一存档已无法解析'), { code: 'RECOVERY_SOURCE_CHANGED', cause }); }
  const intradayMigration = validateUnifiedV1(value, Date.now());
  const candidate = makeUnifiedV1Upgrade(value, intradayMigration, defaultChime({ status: 'recovery-default', sourceVersion: null }));
  const state = commitLocalV1Upgrade(storage, priorRaw, preview ? withBiasBoard(candidate) : candidate);
  return { state, migration: intradayMigration, raw: JSON.stringify(state), legacyRaw };
}

export function classifyBackup(value) {
  if (value?.app === 'intraday-task-cards' && !!value.state) throw new Error('不支持旧版独立日内状态卡备份；请使用当前统一交易控制中心 JSON。');
  const matches = [value?.app === 'trading-control-center' && !!value.sections, value?.app === undefined && Number.isInteger(value?.schemaVersion) && Array.isArray(value?.accounts) && Object.hasOwn(value, 'selectedAccountId')].filter(Boolean).length;
  if (matches !== 1) throw new Error(matches ? '备份格式歧义' : '无法识别备份格式');
  return value.app === 'trading-control-center' ? 'unified' : 'risk';
}

export function parseBackupRaw(raw) {
  if (typeof raw !== 'string') throw Object.assign(new Error('备份内容必须是文本'), { code: 'JSON_PARSE_ERROR', path: 'raw' });
  if (new TextEncoder().encode(raw).byteLength > MAX_FILE_BYTES) throw Object.assign(new Error('文件超过 8 MB 限制'), { code: 'FILE_TOO_LARGE', path: 'raw' });
  try { return JSON.parse(raw); } catch (cause) { throw Object.assign(new Error('备份 JSON 无法解析'), { code: 'JSON_PARSE_ERROR', path: 'raw', cause }); }
}

export function normalizeImport(value, current) {
  const kind = classifyBackup(value); let next;
  let migration = { migrated: false, audits: [] };
  if (kind === 'unified') { migration = migrateUnified(value); next = copy(migration.state); }
  else { const risk = migrateState(value); validateRisk(risk); next = copy(current); next.sections.riskManager = risk; }
  next.preferences = { appearance: appearance(next.preferences?.appearance) }; validateUnified(next); return { kind, state: next, migration, summary: importSummary(kind, next, migration) };
}

export function importSummary(kind, state, migration = { migrated: false }) {
  const cards = Object.keys(state.sections.intraday.state.cards || {}).length;
  const records = state.sections.intraday.state.records?.length || 0;
  const accounts = state.sections.riskManager.accounts?.length || 0;
  const migrated = kind === 'unified' && migration.migrated ? `；旧版数据：V${migration.migration?.fromVersion ?? 5}；将升级为：V6` : '';
  return kind === 'unified' ? `将替换关注和复核设置、状态卡（${cards} 张、${records} 条记录）、风险管理器（${accounts} 个账户）及外观偏好${migrated}。` : `将只替换风险管理器（${accounts} 个账户）；状态卡和外观保持不变。`;
}

export function loadUnified(storage, { migratedAt = Date.now(), preview = false } = {}) {
  if (!storage?.getItem) return { state: makeUnified(), source: 'storage-unavailable' };
  let raw; try { raw = storage.getItem(UNIFIED_KEY); } catch (error) { return { state: makeUnified(), source: 'storage-unavailable', error }; }
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw);
      if ([2,3].includes(parsed?.schemaVersion)) {
        const result = migrateUnified(parsed, { migratedAt });
        const upgradeNotes = preview && parsed.sections.dailyBias?.version === 1;
        const addBoard = preview && (parsed.schemaVersion !== 3 || upgradeNotes);
        if (!result.migrated && !addBoard) return { state: result.state, source: 'canonical', raw };
        const state = commitLocalV1Upgrade(storage, raw, addBoard ? withBiasBoard(result.state) : result.state);
        if (upgradeNotes) return {state,source:'canonical',raw:JSON.stringify(state)};
        if (addBoard && !result.migrated) return {state,source:'canonical',raw:JSON.stringify(state),notice:'旧偏见已复制至两套方案，权限暂停，待人工复核。'};
        return { state, source: 'canonical-migrated', migration: result.migration, raw: JSON.stringify(state) };
      }
      if (parsed?.schemaVersion === 1) {
        validateUnifiedV1(parsed);
        let legacyRaw;
        try { legacyRaw = storage.getItem(CHIME_LEGACY_KEY); }
        catch (error) { return { state: null, source: 'recovery-required', error, raw }; }
        return migrateLocalUnifiedV1(storage, raw, parsed, legacyRaw, migratedAt, preview);
      }
      throw Object.assign(new Error('不是受支持的统一备份'), { path: 'envelope' });
    }
    catch (error) { return { state: null, source: 'recovery-required', error, raw }; }
  }
  let riskRaw; let preference;
  try { riskRaw = storage.getItem(LEGACY_RISK_KEY); preference = storage.getItem(LEGACY_APPEARANCE_KEY); } catch (error) { return { state: makeUnified(), source: 'storage-unavailable', error }; }
  if (riskRaw === null) return { state: makeUnified(undefined, blankRisk(), { appearance: preference }), source: 'blank' };
  try { const risk = migrateState(JSON.parse(riskRaw)); validateRisk(risk); return { state: makeUnified(makeEnvelope(intradayV6.createWorkspace()), risk, { appearance: preference }), source: 'legacy-risk' }; }
  catch (error) { return { state: null, source: 'recovery-required', error, raw: JSON.stringify({ riskRaw, preference }) }; }
}

export function loadBiasPreview(storage, demo) {
  const boot = loadUnified(storage,{preview:true});
  if (!boot.state || boot.state.schemaVersion === 3) return boot;
  return {...boot,state:withBiasBoard(boot.state,demo && boot.source === 'blank')};
}
export function commitUnified(storage, state, { preImport = false, expectedRaw } = {}) {
  validateUnified(state); const next = copy(state); next.revision += 1; next.savedAt = Date.now(); const raw = JSON.stringify(next);
  if (!storage?.setItem || !storage?.getItem) throw Object.assign(new Error('本地存储不可用'), { code: 'STORAGE_UNAVAILABLE' });
  let prior;
  try { prior = storage.getItem(UNIFIED_KEY); } catch (cause) { throw Object.assign(new Error('读取统一存档失败'), { code: 'STORAGE_READ_FAILED', cause }); }
  if (expectedRaw !== undefined && prior !== expectedRaw) throw Object.assign(new Error('导入确认期间存档已被其他页面修改'), { code: 'REVISION_CONFLICT' });
  if (state.sections.bias121 && prior && !JSON.parse(prior).sections?.bias121 && storage.getItem(PRE_BIAS121_KEY) === null) {
    storage.setItem(PRE_BIAS121_KEY,prior);
    if (storage.getItem(PRE_BIAS121_KEY) !== prior) throw Object.assign(new Error('候选升级前快照回读失败'), {code:'PRE_UPGRADE_SNAPSHOT_FAILED'});
  }
  // Old clients validate an exact list of sections. Preserve the pre-review archive once.
  if (state.sections.review && prior && !JSON.parse(prior).sections?.review && storage.getItem(PRE_REVIEW_KEY) === null) {
    storage.setItem(PRE_REVIEW_KEY,prior);
    if (storage.getItem(PRE_REVIEW_KEY) !== prior) throw Object.assign(new Error('复核功能升级前快照回读失败'), {code:'PRE_UPGRADE_SNAPSHOT_FAILED'});
  }
  if (preImport) {
    try { storage.setItem(PRE_IMPORT_KEY, prior ?? ''); } catch (cause) { throw Object.assign(new Error('导入前快照写入失败'), { code: 'PRE_IMPORT_SNAPSHOT_FAILED', cause }); }
    try { if (storage.getItem(PRE_IMPORT_KEY) !== (prior ?? '')) throw new Error('导入前快照回读失败'); } catch (cause) { throw Object.assign(new Error('导入前快照回读失败'), { code: 'PRE_IMPORT_SNAPSHOT_FAILED', cause }); }
  }
  if (storage.getItem(UNIFIED_KEY) !== prior) throw Object.assign(new Error('写入前存档已被其他页面修改'), { code: 'REVISION_CONFLICT' });
  try {
    storage.setItem(UNIFIED_KEY, raw);
    const stored = storage.getItem(UNIFIED_KEY);
    if (stored !== raw) throw new Error('统一存档写后回读不一致');
    validateUnified(JSON.parse(stored));
    return next;
  } catch (cause) {
    let rolledBack = false;
    try {
      const currentRaw = storage.getItem(UNIFIED_KEY);
      if (currentRaw === prior) rolledBack = true;
      else if (currentRaw === raw) {
        if (prior === null) storage.removeItem(UNIFIED_KEY);
        else storage.setItem(UNIFIED_KEY, prior);
        rolledBack = storage.getItem(UNIFIED_KEY) === prior;
      }
    } catch { rolledBack = false; }
    throw Object.assign(new Error(rolledBack ? '统一存档写入失败；原始存档已恢复' : '统一存档写入失败且无法确认回滚；已停止继续修改'), {
      code: rolledBack ? 'CANONICAL_WRITE_FAILED' : 'POST_WRITE_MISMATCH', cause, rolledBack
    });
  }
}

export function exportLegacy121(unified) {
  validateUnified(unified);
  const next = copy(unified);
  const board = next.sections.bias121;
  delete next.sections.bias121;
  for (const symbol of bias121.symbols) {
    const records = next.sections.intraday.state.records.filter(record=>record.symbol===symbol && record.endedAt===null);
    if (new Set(records.map(record=>record.direction)).size > 1)
      throw new Error('该品种仍有反向仓单，请先核对实际状态。V1.1 无法表示同时存在的双向活动记录。');
    if (bias121.openOrders(board,symbol).length) {
      next.sections.review ??= reviewModel.initial();
      next.sections.review.cards[symbol].pending = true;
    }
  }
  for (const record of next.sections.intraday.state.records) {
    if (record.candidate121 && record.endedAt===null)
      throw new Error('仍有候选下登记的活动机会或持仓。V1.1 无法恢复其判断状态，请先保留完整备份，并在候选页继续管理。');
    delete record.candidate121;
    delete record.actualFill121;
  }
  validateUnified(next);
  return next;
}

export function assertCandidateRetention(before, after) {
  const old = before?.sections.bias121, next = after?.sections.bias121;
  if (!old) return;
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const valid = next && Object.entries(old.cards).every(([symbol,rows])=>same(rows,next.cards[symbol]?.slice(0,rows.length) ?? [])) &&
    old.orders.every((order,index)=> {
      const match=next.orders[index];
      return match && (order.closed ? same(order,match) : same(order,{...match,closed:null}));
    }) && Object.entries(old.trades).every(([id,trade])=>{
      const match=Object.hasOwn(next.trades,id) && next.trades[id];
      return match && (trade.fill ? same(trade,match) : same(trade,{...match,fill:null}));
    });
  if (!valid) throw Object.assign(new Error('此备份会移除或改写候选复核、仓单或成交记录。请在独立预览环境恢复。'),{code:'BIAS121_RETENTION_REQUIRED'});
}
