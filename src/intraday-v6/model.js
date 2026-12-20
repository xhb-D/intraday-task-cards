import {
  ORDER, BIASES, STRUCTURES_3M, HTF_STRUCTURES_V2, HTF_STRUCTURES_V3, HTF_KEY_LEVELS, DIRECTIONS, CREATABLE_SETUPS,
  recordInitialStop as v5RecordInitialStop, correctInitialStop as v5CorrectInitialStop,
  recordBofToPb as v5RecordBofToPb, revertBofToPb as v5RevertBofToPb
} from '../model.js';
import { normalizeExpectationContent, entryExpectation, expectationPayload, HOLDING_EXPECTATION_STATES, MANAGEMENT_SWITCH_EVENT } from './expectations.js';
import { effectiveBofToPbEvent } from '../model.js';
import { activeOpportunityForSymbol, activeTradesForSymbol, effectiveDirectionForSymbol, assertSymbol } from './queries.js';
import { assertV6State, SCHEMA_VERSION, safeTime, own, fail, singleRecordV5View } from './validation.js';
export { assertV6State, SCHEMA_VERSION } from './validation.js';
export { effectiveInitialStop, effectiveBofToPbEvent, derivedManagementState, researchSetupClass } from '../model.js';

import { validateDecision } from './daily-bias.js';
// Current HTF choices extend the existing explicit-context gate; V3 inputs retain compatibility.
export const isSetupAllowed = (direction, structure3m, type) =>
  own(CREATABLE_SETUPS, type) && ['long', 'short'].includes(direction) && (own(HTF_KEY_LEVELS, structure3m) || own(HTF_STRUCTURES_V3, structure3m));

export function createWorkspace(time = Date.now()) {
  if (!safeTime(time)) fail('V6_TIME_INVALID', 'time');
  return { schemaVersion: SCHEMA_VERSION, sequence: 0, revision: 0, lastSavedAt: null,
    cards: Object.fromEntries(ORDER.map(symbol => [symbol, { symbol, bias: 'neutral', structure3m: 'unjudged', needsStructureReview: false, direction: 'none', idleSince: time }])),
    records: [], migrationAudit: [] };
}

function assertWritable(value) {
  if (!value || typeof value !== 'object') return;
  if (!Object.isExtensible(value)) fail('V6_STATE_NOT_WRITABLE', 'state');
  for (const key of Reflect.ownKeys(value)) {
    if (!Object.getOwnPropertyDescriptor(value, key).writable) fail('V6_STATE_NOT_WRITABLE', 'state');
    assertWritable(value[key]);
  }
}

// Internal synchronous changes are deterministic, have no clock/storage callbacks,
// and are replayed only after validating their entire candidate and writable graph.
// This preserves the existing state/record identities without rollback mutations.
function transact(state, change) {
  assertV6State(state);
  const candidate = structuredClone(state), preview = change(candidate);
  if (!preview.changed) return preview;
  candidate.revision += 1; assertV6State(candidate); assertWritable(state);
  const result = change(state); state.revision += 1;
  return result;
}

function cardFor(state, symbol) { assertSymbol(symbol); return state.cards[symbol]; }
function recordFor(state, id) {
  const record = state.records.find(r => r.id === id);
  if (!record) fail('V6_RECORD_NOT_FOUND', 'opportunityId');
  return record;
}
function requirePending(record) {
  if (record.enteredAt !== null || record.endedAt !== null) fail('V6_PENDING_REQUIRED', 'opportunityId');
}
function requireTrade(record) {
  if (record.enteredAt === null || record.endedAt !== null) fail('V6_ACTIVE_TRADE_REQUIRED', 'opportunityId');
}
function preflightTime(record, time) {
  if (!safeTime(time) || time < record.stages.at(-1).start || record.researchCapture.manualEvents.some(event => event.recordedAt > time)) fail('V6_TIME_INVALID', 'time');
}
function closeRecord(state, record, reason, time, exitCapture = null) {
  record.stages.at(-1).end = time; record.endedAt = time; record.reason = reason; record.exitCapture = exitCapture;
  if (!activeTradesForSymbol(state, record.symbol).length && !activeOpportunityForSymbol(state, record.symbol)) state.cards[record.symbol].idleSince = time;
}

export function changeBias(state, symbol, bias) {
  return transact(state, next => {
    if (!own(BIASES, bias)) fail('V6_BIAS_INVALID', 'bias');
    const card = cardFor(next, symbol); if (card.bias === bias) return { changed: false, reason: 'same' };
    card.bias = bias; return { changed: true };
  });
}
export function changeStructure(state, symbol, structure3m) {
  return transact(state, next => {
    if (!own(STRUCTURES_3M, structure3m) && !own(HTF_STRUCTURES_V2, structure3m) && !own(HTF_STRUCTURES_V3, structure3m) && !own(HTF_KEY_LEVELS, structure3m)) fail('V6_STRUCTURE_INVALID', 'structure3m');
    const card = cardFor(next, symbol); if (card.structure3m === structure3m) return { changed: false, reason: 'same' };
    card.structure3m = structure3m; return { changed: true };
  });
}
export function changeDirection(state, symbol, direction, time = Date.now(), confirmed = false) {
  return transact(state, next => {
    if (!own(DIRECTIONS, direction)) fail('V6_DIRECTION_INVALID', 'direction');
    const card = cardFor(next, symbol);
    if (activeTradesForSymbol(next, symbol).length) return { changed: false, reason: 'holding' };
    if (activeOpportunityForSymbol(next, symbol)) return { changed: false, reason: 'pending' };
    if (card.direction === direction) return { changed: false, reason: 'same' };
    if (!safeTime(time)) fail('V6_TIME_INVALID', 'time');
    card.direction = direction; return { changed: true };
  });
}

export function chooseSetup(state, symbol, type, time = Date.now(), decision = null) {
  return transact(state, next => {
    if (!own(CREATABLE_SETUPS, type)) fail('V6_SETUP_INVALID', 'type');
    if (!safeTime(time)) fail('V6_TIME_INVALID', 'time');
    const card = cardFor(next, symbol);
    if (decision) {
      validateDecision(decision);
      const locked = activeOpportunityForSymbol(next,symbol) || activeTradesForSymbol(next,symbol)[0];
      if (locked && locked.direction !== decision.direction) return {changed:false,reason:'locked'};
    }
    const direction = decision?.direction ?? effectiveDirectionForSymbol(next, symbol);
    if (!decision && !isSetupAllowed(direction, card.structure3m, type)) return { changed: false, reason: 'context' };
    const pending = activeOpportunityForSymbol(next, symbol);
    if (pending?.type === type) return { changed: false, reason: 'same' };
    if (pending) { preflightTime(pending, time); closeRecord(next, pending, 'canceled', time); }
    const opportunity = newOpportunity(next,symbol,type,direction,time,card.bias,card.structure3m);
    if (decision) {
      card.direction = direction;
      opportunity.dailyBiasAtRegistration = structuredClone(decision);
      opportunity.biasAtRegistration = decision.plans[decision.scheme === 'both' ? 'conservative' : decision.scheme].bias;
      opportunity.structure3mAtRegistration = 'unjudged';
    }
    return { changed: true, opportunity };
  });
}

function newOpportunity(state,symbol,type,direction,time,bias,structure) {
  let id;
  do { state.sequence += 1; id = `op-${state.sequence}-${time.toString(36)}`; }
  while (state.records.some(record => record.id === id));
  const opportunity = { id, symbol, direction, type, zone: null, createdAt: time, registeredAt: time,
    biasAtRegistration: bias, structure3mAtRegistration: structure, invalidReason: null, migrationReason: null,
    enteredAt: null, endedAt: null, reason: null, attention: 'wait', stageSince: time,
    stages: [{ state: 'wait', start: time, end: null }], researchCapture: { eventSequence: 0, manualEvents: [] }, exitCapture: null };
  state.records.push(opportunity);
  return opportunity;
}

export function registerCandidateOpportunity(state,symbol,type,direction,bias,time) {
  return transact(state,next=>{
    assertSymbol(symbol);
    if (!own(CREATABLE_SETUPS,type) || !['long','short'].includes(direction) ||
        !own(BIASES,bias) || !safeTime(time)) fail('V6_CANDIDATE_INPUT_INVALID','opportunity');
    if (activeOpportunityForSymbol(next,symbol) || activeTradesForSymbol(next,symbol).some(r=>r.direction!==direction))
      return {changed:false,reason:'locked'};
    const opportunity = newOpportunity(next,symbol,type,direction,time,bias,'unjudged');
    opportunity.candidate121 = true;
    next.cards[symbol].direction = direction;
    return {changed:true,opportunity};
  });
}

export function recordActualFill121(state,symbol,type,direction,time,sourceId=null) {
  return transact(state,next=>{
    assertSymbol(symbol);
    if (!own(CREATABLE_SETUPS,type) || !['long','short'].includes(direction) || !safeTime(time))
      fail('V6_ACTUAL_FILL_INVALID','opportunity');
    const source=sourceId===null ? null : recordFor(next,sourceId);
    if (source) {
      requirePending(source);
      preflightTime(source,time);
      if (source.symbol!==symbol || source.direction!==direction) fail('V6_ACTUAL_FILL_INVALID','opportunity');
    }
    // A legacy opportunity retains its original decision without fabricating an entry decision.
    const opportunity=source?.candidate121 && source.type===type ? source :
      newOpportunity(next,symbol,type,direction,time,'neutral','unjudged');
    if (source && source!==opportunity) closeRecord(next,source,'canceled',time);
    opportunity.candidate121 = true;
    opportunity.actualFill121 = true;
    openPosition(opportunity,time);
    return {changed:true,opportunity};
  });
}

function openPosition(record,time) {
  record.stages.at(-1).end = time; record.enteredAt = time; record.stageSince = time;
  record.stages.push({ state: 'position', start: time, end: null });
}

export function setOpportunityStage(state, id, stage, time = Date.now()) {
  return transact(state, next => {
    if (!['wait', 'signal'].includes(stage)) fail('V6_STAGE_INVALID', 'stage');
    const record = recordFor(next, id); requirePending(record); preflightTime(record, time);
    if (record.attention === stage) return { changed: false };
    record.stages.at(-1).end = time; record.attention = stage; record.stageSince = time;
    record.stages.push({ state: stage, start: time, end: null }); return { changed: true };
  });
}

export function markEntered(state, id, time = Date.now(), confirmed = false, decision = null) {
  return transact(state, next => {
    const record = recordFor(next, id); requirePending(record); preflightTime(record, time);
    if (confirmed !== true) return { changed: false, needsConfirmation: true };
    if (record.dailyBiasAtRegistration && !decision) return {changed:false,reason:'permission'};
    if (decision) {
      validateDecision(decision);
      if (decision.direction !== record.direction) return {changed:false,reason:'direction'};
      record.dailyBiasAtEntry = structuredClone(decision);
    }
    openPosition(record,time);
    return { changed: true };
  });
}

export function endOpportunity(state, id, reason, time = Date.now()) {
  return transact(state, next => {
    if (!['invalid', 'canceled'].includes(reason)) fail('V6_END_REASON_INVALID', 'reason');
    const record = recordFor(next, id); requirePending(record); preflightTime(record, time);
    closeRecord(next, record, reason, time); return { changed: true };
  });
}

export function markTradeExited(state, id, exitKind, time = Date.now(), confirmed = false) {
  return transact(state, next => {
    if (!['STOP_EXIT', 'OTHER_EXIT', 'UNKNOWN'].includes(exitKind)) fail('V6_EXIT_KIND_INVALID', 'exitKind');
    const record = recordFor(next, id); requireTrade(record); preflightTime(record, time);
    if (confirmed !== true) return { changed: false, needsConfirmation: true };
    closeRecord(next, record, 'closed', time, { kind: exitKind, groupId: null }); return { changed: true };
  });
}

export function markAllTradesExited(state, symbol, time = Date.now(), confirmed = false) {
  assertV6State(state); assertSymbol(symbol);
  const targetIds = activeTradesForSymbol(state, symbol).map(record => record.id);
  return transact(state, next => {
    if (!safeTime(time)) fail('V6_TIME_INVALID', 'time');
    if (!targetIds.length) return { changed: false };
    const targets = targetIds.map(id => recordFor(next, id));
    for (const record of targets) { requireTrade(record); preflightTime(record, time); }
    if (confirmed !== true) return { changed: false, needsConfirmation: true };
    const used = new Set(next.records.map(record => record.exitCapture?.groupId).filter(Boolean));
    const base = `flatten-${next.revision + 1}`; let groupId = base, suffix = 0;
    while (used.has(groupId)) groupId = `${base}-${++suffix}`;
    for (const record of targets) closeRecord(next, record, 'closed', time, { kind: 'MANUAL_FLATTEN', groupId });
    return { changed: true, targetIds: [...targetIds], groupId };
  });
}

export function deleteRecord(state, id) {
  return transact(state, next => {
    const index = next.records.findIndex(record => record.id === id);
    if (index < 0) return { changed: false };
    if (next.records[index].endedAt === null) fail('V6_ACTIVE_RECORD_DELETE_FORBIDDEN', 'opportunityId');
    fail('V6_RECORD_DELETE_FORBIDDEN', 'opportunityId');
  });
}

function capture(state, id, writer, args) {
  return transact(state, next => {
    const record = recordFor(next, id); requireTrade(record);
    const view = singleRecordV5View(record);
    let result;
    try { result = writer(view, record.symbol, ...args); }
    catch (cause) { throw Object.assign(new Error(cause.message, { cause }), { code: 'V6_CAPTURE_INVALID', path: `records.${id}.researchCapture` }); }
    if (result.changed) {
      const event = structuredClone(result.event);
      const sequence = record.researchCapture.eventSequence + 1;
      event.id = `${record.id}:manual-${sequence}`;
      if (event.type === 'BOF_TO_PB_REVERTED') event.payload.revertedEventId = effectiveBofToPbEvent(record).id;
      record.researchCapture.manualEvents.push(event); record.researchCapture.eventSequence = sequence;
      result.event = structuredClone(event);
    }
    return result;
  });
}
export function recordInitialStop(state, id, stopPrice, time = Date.now(), effectiveAt = time) {
  return capture(state, id, v5RecordInitialStop, [stopPrice, time, effectiveAt]);
}
export function correctInitialStop(state, id, stopPrice, time = Date.now()) {
  return capture(state, id, v5CorrectInitialStop, [stopPrice, time]);
}
export function recordBofToPb(state, id, time = Date.now()) {
  if (Object.hasOwn(CREATABLE_SETUPS, state.records.find(r => r.id === id)?.type)) fail('V6_RESEARCH_CLASS_PENDING', 'type');
  return capture(state, id, v5RecordBofToPb, [time]);
}
export function revertBofToPb(state, id, time = Date.now()) {
  return capture(state, id, v5RevertBofToPb, [time]);
}

// All new manual writes share the canonical per-record event sequence and transaction.
function appendDecision(state, id, type, content, submissionId, recordedAt) {
  return transact(state, next => {
    const record = recordFor(next, id);
    const prior = record.researchCapture.manualEvents.find(e => e.payload?.submissionId === submissionId);
    if (prior) {
      const priorContent = type === 'HOLDING_EXPECTATION_UPDATED' ? { status: prior.payload.status, reason: prior.payload.reason } :
        type === MANAGEMENT_SWITCH_EVENT ? { from:prior.payload.from, to:prior.payload.to } : prior.payload.content;
      if (prior.type !== type || JSON.stringify(priorContent) !== JSON.stringify(content)) fail('V6_SUBMISSION_CONFLICT', 'submissionId');
      return { changed: false, reason: 'duplicate', event: structuredClone(prior) };
    }
    if (!safeTime(recordedAt) || recordedAt < record.registeredAt || recordedAt < (record.researchCapture.manualEvents.at(-1)?.recordedAt ?? 0)) fail('V6_TIME_INVALID', 'time');
    const payload = { ...expectationPayload(record, submissionId, recordedAt) };
    if (type === MANAGEMENT_SWITCH_EVENT) {
      requireTrade(record);
      if (record.type !== 'bof' || !['SPB','CPB'].includes(content.to) || record.researchCapture.manualEvents.some(e => e.type === MANAGEMENT_SWITCH_EVENT)) fail('V6_MANAGEMENT_SWITCH_FORBIDDEN', 'opportunityId');
      Object.assign(payload, content);
    } else if (type === 'HOLDING_EXPECTATION_UPDATED') {
      requireTrade(record);
      if (!Object.hasOwn(HOLDING_EXPECTATION_STATES, content.status) || typeof content.reason !== 'string') fail('V6_EXPECTATION_INVALID', 'status');
      Object.assign(payload, content);
    } else {
      const priorExpectation = entryExpectation(record);
      if (type === 'ENTRY_EXPECTATION_RECORDED' && priorExpectation) fail('V6_EXPECTATION_ALREADY_RECORDED', 'opportunityId');
      if (type === 'ENTRY_EXPECTATION_CORRECTED') {
        if (!priorExpectation) fail('V6_EXPECTATION_REQUIRED', 'opportunityId');
        Object.assign(payload, { originalEventId: priorExpectation.original.id, previousEventId: priorExpectation.current.id,
          originalRecordedAt: priorExpectation.original.recordedAt, originalContent: structuredClone(priorExpectation.original.payload.content),
          previousContent: structuredClone(priorExpectation.current.payload.content) });
      }
      payload.content = content;
    }
    const sequence = record.researchCapture.eventSequence + 1;
    const event = { id: `${record.id}:manual-${sequence}`, type, recordedAt, effectiveAt: recordedAt, source: 'manual_intraday', payload };
    record.researchCapture.manualEvents.push(event); record.researchCapture.eventSequence = sequence;
    return { changed: true, event: structuredClone(event) };
  });
}
export function recordEntryExpectation(state, id, content, submissionId, recordedAt = Date.now()) {
  return appendDecision(state, id, 'ENTRY_EXPECTATION_RECORDED', normalizeExpectationContent(content), submissionId, recordedAt);
}
export function correctEntryExpectation(state, id, content, submissionId, recordedAt = Date.now()) {
  return appendDecision(state, id, 'ENTRY_EXPECTATION_CORRECTED', normalizeExpectationContent(content), submissionId, recordedAt);
}
export function updateHoldingExpectation(state, id, status, reason, submissionId, recordedAt = Date.now()) {
  return appendDecision(state, id, 'HOLDING_EXPECTATION_UPDATED', { status, reason: typeof reason === 'string' ? reason.trim() : reason }, submissionId, recordedAt);
}
export function switchBofManagement(state, id, to, submissionId, recordedAt = Date.now()) {
  return appendDecision(state, id, MANAGEMENT_SWITCH_EVENT, { from:'BOF',to }, submissionId, recordedAt);
}
