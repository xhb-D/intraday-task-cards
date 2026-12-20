import { ORDER, SETUP_LABELS } from '../model.js';

export function assertSymbol(symbol) {
  if (!ORDER.includes(symbol)) throw Object.assign(new Error('未知品种'), { code: 'V6_SYMBOL_INVALID', path: 'symbol' });
}

export function activeOpportunityForSymbol(state, symbol) {
  assertSymbol(symbol);
  const pending = state.records.filter(r => r.symbol === symbol && r.enteredAt === null && r.endedAt === null);
  if (pending.length > 1) throw Object.assign(new Error('同品种存在多个未入场机会'), { code: 'V6_PENDING_CONFLICT', path: 'records' });
  return pending[0] ?? null;
}

const compareId = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export function activeTradesForSymbol(state, symbol) {
  assertSymbol(symbol);
  return state.records.filter(r => r.symbol === symbol && r.enteredAt !== null && r.endedAt === null)
    .sort((a, b) => a.enteredAt - b.enteredAt || a.registeredAt - b.registeredAt || compareId(a.id, b.id));
}

export function effectiveDirectionForSymbol(state, symbol) {
  const trades = activeTradesForSymbol(state, symbol), pending = activeOpportunityForSymbol(state, symbol);
  const planned = trades.filter(record=>!record.actualFill121);
  const directions = new Set(planned.map(r => r.direction));
  if (directions.size > 1 || planned.length && pending && pending.direction !== planned[0].direction) {
    throw Object.assign(new Error('活动记录交易方向冲突'), { code: 'V6_DIRECTION_CONFLICT', path: 'records' });
  }
  const heldDirections = new Set(trades.map(record=>record.direction));
  if (heldDirections.size > 1) return 'none';
  return trades[0]?.direction ?? pending?.direction ?? state.cards[symbol].direction;
}

export function recordLifecycleState(record) {
  return record.endedAt !== null ? 'ended' : record.enteredAt !== null ? 'position' : record.attention;
}

export function archivedRecords(state, query = '') {
  const needle = String(query).trim().toLocaleLowerCase();
  return state.records.filter(record => record.endedAt !== null && (!needle ||
    [record.id,record.symbol,record.type,SETUP_LABELS[record.type],record.direction,record.reason,JSON.stringify(record.researchCapture.manualEvents)].join(' ').toLocaleLowerCase().includes(needle)))
    .sort((a,b) => b.endedAt - a.endedAt || b.registeredAt - a.registeredAt || compareId(a.id,b.id));
}
