import { bias121 } from './bias121.js';
import { intradayV6 } from './intraday-v6/index.js';

export function applyBias121(unified, symbol, action, fields, at) {
  const {require121:require} = bias121;
  require(bias121.symbols.includes(symbol), '此品种不使用候选流程。');
  const board = unified.sections.bias121 ??= bias121.create();
  board.cards[symbol] ??= [];
  const capture = unified.sections.intraday.state;
  const row = bias121.latest(board,symbol);
  const pending = intradayV6.activeOpportunityForSymbol(capture,symbol);
  const existing = pending && Object.hasOwn(board.trades,pending.id) ? board.trades[pending.id] : null;
  if (action === 'manual-bias') { bias121.recordManualBias(board,symbol,fields,at); return; }
  if (action === 'review') { bias121.append(board,symbol,fields,at); return; }
  if (['unchanged','pause','release'].includes(action)) { bias121.quick(board,symbol,action,fields,at); return; }
  if (action === 'plan') {
    const {type,...input} = fields;
    const plan = bias121.makePlan(board,symbol,input,at);
    const registered = intradayV6.registerCandidateOpportunity(capture,symbol,type,row.side,row.bias,at);
    require(registered.changed, '已有待入场机会或相反持仓，请先处理后再登记。');
    board.trades[registered.opportunity.id] = {symbol,review:row.id,plan,fill:null};
    return registered.opportunity.id;
  }
  if (action === 'order') {
    const linked = fields.link && pending;
    require(!fields.link || linked && pending.id===fields.link && pending.direction===fields.side, '关联机会已变化，请重新选择。');
    const id = 'order-' + (board.orders.length+1);
    board.orders.push({id,symbol,side:fields.side,trade:linked ? pending.id : null,
      note:fields.note,day:fields.day || row?.day,asOf:fields.asOf,recordedAt:at,closed:null});
    return;
  }

  const order = fields.order ? bias121.openOrders(board,symbol).find(item=>item.id===fields.order) : null;
  require(!fields.order || order, '挂单状态已变化，请重新核对。');
  if (action === 'cancel-order') {
    require(order && fields.note, '请核对已撤单，并填写原因。');
    order.closed={kind:'canceled',at,trade:null,note:fields.note};
    return;
  }
  const linked = fields.source ? pending : null;
  require(!fields.source || linked?.id===fields.source && linked.direction===fields.side, '关联机会或方向已变化，请重新核对。');
  require(!order || order.side===fields.side && fields.asOf>=order.asOf && (!order.trade || order.trade===linked?.id ||
    capture.records.some(record=>record.id===order.trade && record.endedAt!==null)), '成交需符合原挂单方向、时间与机会归属。');
  const day=fields.day || order?.day || row?.day;
  require(day, '请选择实际成交所属的完整 ETH 交易日。');
  const asOfReview = board.cards[symbol].findLast(item=>item.day===day && item.asOf<=fields.asOf);
  let id;
  if (action==='fill-plan') {
    require(existing?.plan && linked && linked.type===fields.type && row===asOfReview && !bias121.gate(row) &&
      row.side===linked.direction && fields.trigger==='confirmed' &&
      !intradayV6.activeTradesForSymbol(capture,symbol).some(record=>record.direction!==linked.direction),
      '当前许可或触发不满足原计划。已发生的成交请走「补记实际成交」。');
    require(intradayV6.markEntered(capture,linked.id,at,true).changed, '当前机会无法确认入场。');
    id = linked.id;
  } else {
    require(action==='fill-actual', '无法识别仓单操作。');
    id = intradayV6.recordActualFill121(capture,symbol,fields.type,fields.side,at,linked?.id ?? null).opportunity.id;
  }
  const trade = Object.hasOwn(board.trades,id) ? board.trades[id] : {symbol,review:null,plan:null,fill:null};
  trade.fill={kind:action==='fill-plan'?'plan':'actual',review:asOfReview?.id ?? null,day,asOf:fields.asOf,recordedAt:at,
    trigger:fields.trigger,note:fields.note,source:linked?.id ?? order?.trade ?? null};
  board.trades[id]=trade;
  if (order) order.closed={kind:'filled',at,trade:id,note:fields.note};
  return id;
}
