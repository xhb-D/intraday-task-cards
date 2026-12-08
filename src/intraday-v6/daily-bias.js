import { ORDER, BIASES } from '../model.js';

export const schemeNames = Object.freeze({ conservative: '保守', aggressive: '激进' });
export const dashboardBiases = Object.freeze({unset:'未设置', ...BIASES});
export const permissions = Object.freeze({ unset:'未设置', long_only: '只找多', short_only: '只找空', range_edges: '低多高空', paused: '暂停' });
const keysMatch = (object, keys) => object && typeof object === 'object' && !Array.isArray(object) && Object.keys(object).length === keys.length && keys.every(key => Object.hasOwn(object,key));
const validTime = time => Number.isSafeInteger(time) && time >= 0;
function check(ok) {
  if (!ok) throw Object.assign(new Error('Daily Bias 数据无效'), {code:'DAILY_BIAS_INVALID',path:'dailyBias'});
}
const noteDefaults = {biasReason:'',pauseReason:'',resumeCondition:'',revokeCondition:''};
export function validPlan(plan,version) {
  const fields = version === 2 ? Object.keys(noteDefaults) : [];
  return keysMatch(plan,['bias','permission','temporary','basis','reviewCondition','updatedAt',...fields]) && fields.every(k=>typeof plan[k] === 'string') &&
    Object.hasOwn(dashboardBiases,plan.bias) && Object.hasOwn(permissions,plan.permission) &&
    typeof plan.temporary === 'boolean' && (!plan.temporary || ['long_only','short_only'].includes(plan.permission)) &&
    typeof plan.basis === 'string' && typeof plan.reviewCondition === 'string' && (plan.updatedAt === null || validTime(plan.updatedAt));
}
export function createBiasBoard(cards, demo = false) {
  const result = {version:2,cards:{}};
  for (const symbol of ORDER) {
    const plans = {};
    for (const scheme of Object.keys(schemeNames)) {
      plans[scheme] = {...noteDefaults,bias:cards[symbol].bias,permission:'paused',temporary:false,basis:'',reviewCondition: demo ? '' : '待人工复核',updatedAt:null};
    }
    result.cards[symbol] = plans;
  }
  if (demo) {
    for (const plan of Object.values(result.cards.GC)) Object.assign(plan,{bias:'bullish',permission:'long_only'});
    result.cards.CL.conservative.bias = 'bearish';
    Object.assign(result.cards.CL.aggressive,{permission:'long_only',temporary:true});
  }
  return result;
}
export function validateBiasBoard(board) {
  check(keysMatch(board,['version','cards']) && [1,2].includes(board.version) && keysMatch(board.cards,ORDER));
  for (const pair of Object.values(board.cards)) check(keysMatch(pair,Object.keys(schemeNames)) && Object.values(pair).every(plan=>validPlan(plan,board.version)));
}
export function upgradeBiasBoard(board) {
  validateBiasBoard(board);
  if (board.version === 2) return board;
  const next = structuredClone(board);
  for (const pair of Object.values(next.cards))
    for (const plan of Object.values(pair)) Object.assign(plan,noteDefaults);
  next.version = 2;
  return next;
}
export function permissionMatches(plan,direction) {
  return ['long','short'].includes(direction) && (plan.permission === 'range_edges' || plan.permission === direction + '_only');
}
export function isPermissionAvailable(bias, permission) {
  return permission !== 'range_edges' || bias === 'neutral';
}
export function samePermission(pair) {
  return pair.aggressive.permission === pair.conservative.permission && pair.aggressive.temporary === pair.conservative.temporary;
}
export function executionChoices(pair,lock = null) {
  return snapshotChoices(pair,lock).filter(({scheme}) => {
    const plan = pair[scheme === 'both' ? 'conservative' : scheme];
    return isPermissionAvailable(plan.bias, plan.permission);
  });
}
function snapshotChoices(pair,lock) {
  const same = samePermission(pair) && pair.conservative.bias === pair.aggressive.bias;
  const choices = [];
  for (const scheme of same ? ['both'] : Object.keys(schemeNames)) {
    const plan = pair[scheme === 'both' ? 'conservative' : scheme];
    for (const direction of ['long','short']) {
      if ((!lock || lock === direction) && permissionMatches(plan,direction)) choices.push({scheme,direction});
    }
  }
  return choices;
}
export function decisionSnapshot(pair,scheme,direction) {
  check(executionChoices(pair).some(item => item.scheme === scheme && item.direction === direction));
  return {version:2,scheme,direction,plans:structuredClone(pair)};
}
export function validateDecision(snapshot) {
  check(keysMatch(snapshot,['version','scheme','direction','plans']) && [1,2].includes(snapshot.version) &&
    keysMatch(snapshot.plans,Object.keys(schemeNames)) && Object.values(snapshot.plans).every(plan=>validPlan(plan,snapshot.version)));
  check(snapshotChoices(snapshot.plans).some(item => item.scheme === snapshot.scheme && item.direction === snapshot.direction));
}
