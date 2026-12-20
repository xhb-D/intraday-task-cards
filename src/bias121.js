// V1.2.1 is an isolated, manual candidate. V6 retains the trade lifecycle and IDs.
export const bias121 = (() => {
  const symbols = ['CL', 'GC', 'ES'];
  const priorSymbols = ['CL', 'ES'];
  const biases = { bullish: '偏多', neutral: '无偏见', bearish: '偏空' };
  const sides = { long: '等低多', short: '等高空', none: '暂不选边' };
  const transitions = { manual: '人工判断', carry: '沿用昨日收尾优势', balance: '盘前均衡', hold: '保留上次判断', full: '30M 推动、整体越界与外侧接受', back: '重返昨日主区并重新接受', inside: '区内原优势消失', restore: '同日恢复原方向', failed: '提前恢复失败', unknown: '资料待核' };
  const periods = { '5M': '5M', '30M': '30M', auction: '关键位拍卖', data: '资料', risk: '风控／无人管理' };
  const setupNames = { spb: 'SPB · 顺势回调', cpb: 'CPB · 充分回调', bof: 'BOF · 突破失败' };
  const positions = { wait: '等位置', signal: '等接管', expired: '放弃本次', review: '复核位置与触发' };
  const contexts = { pullback: '顺势回调', return: '边缘回归', trend: '改做延续', failure: '突破失败' };
  const checks = {
    push: '已收 30M 有效推动', beyond: '整体越过昨日主区边界', accept: '边界外新增成交并接受',
    reenter: '重返区内并重新接受', reject: '反弹未拿回昨日 POC', balance: '主区另一侧持续成交并重新均衡',
    close: '已收 30M 顺向强推并收在边界外', follow: '继续拓展，或回测守住后再推',
    failed: '退回旧区且再攻拿不回边界'
  };
  const permittedSide = { bullish: 'long', bearish: 'short' };
  const token = (value, options) => typeof value === 'string' && Object.hasOwn(options, value);
  const shape = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
  const string = (value, required = false) => typeof value === 'string' && value === value.trim() &&
    value.length <= 480 && (!required || value.length > 0);
  const time = value => Number.isSafeInteger(value) && value > 0 && value < 8e15;
  const day = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  function require121(ok, message) {
    if (!ok) throw Object.assign(new Error(message), { code: 'BIAS121_INVALID' });
  }
  const create = () => ({ version: 1, cards: Object.fromEntries(symbols.map(symbol=>[symbol,[]])), trades: {}, orders: [] });
  const latest = (board, symbol) => board?.cards[symbol]?.at(-1) ?? null;
  const sideLabel = row => row?.bias === 'bullish' ? '只找多' : row?.bias === 'bearish' ? '只找空' : sides[row?.side ?? 'none'];
  const biasLabel = row => row?.bias ? biases[row.bias] : '待核';
  const openOrders = (board, symbol) => (board?.orders ?? []).filter(order => order.symbol === symbol && !order.closed);
  const activePauses = row => row?.pauses ?? [];
  function gate(row) {
    if (!row || row.quality !== 'ready') return '资料待核';
    if (row.pauses.length) return '暂停新仓';
    if (row.side === 'none') return '暂不选边';
    return '';
  }
  function validateReference(ref, tradeDay) {
    require121(shape(ref, ['priorDay','contract','method','low','high','poc','source']) &&
      day(ref.priorDay) && ref.priorDay < tradeDay && string(ref.contract,true) && string(ref.source,true) &&
      ['main','last'].includes(ref.method) && [ref.low,ref.high,ref.poc].every(Number.isFinite) &&
      ref.low < ref.high && (ref.method === 'last' || ref.poc >= ref.low && ref.poc <= ref.high),
      '请核对上一完整 ETH、同一合约、主区上下沿、POC 和画区依据。');
  }
  function evidenceFor(row, expected) {
    require121(expected.every(key => row.proof.includes(key)) && string(row.basis,true), '请逐项核对当时可见的证据，并写下依据。');
  }
  function validateReview(rows, row) {
    const before = rows.at(-1);
    require121(shape(row,['id','day','asOf','recordedAt','event','bias','side','quality','rule','proof','proofAt','reference','today','merged','position','basis','invalidated','gained','next','pauses','note']) &&
      row.id === 'r' + (rows.length+1) && day(row.day) && time(row.asOf) && time(row.recordedAt) && row.asOf <= row.recordedAt &&
      ['review','unchanged','pause','release'].includes(row.event) && (row.bias === null || token(row.bias,biases)) &&
      token(row.side,sides) && ['ready','unknown'].includes(row.quality) && token(row.rule,transitions) && token(row.position,positions) &&
      ['today','merged','basis','invalidated','gained','next','note'].every(key => string(row[key])) &&
      Array.isArray(row.proof) && new Set(row.proof).size === row.proof.length && row.proof.every(key => token(key,checks)) && shape(row.proofAt,row.proof) &&
      Object.values(row.proofAt).every(at=>time(at) && at<=row.asOf) &&
      Array.isArray(row.pauses) && new Set(row.pauses.map(item=>item.id)).size === row.pauses.length,
      '复核记录格式不正确。');
    require121(!before || row.day >= before.day && row.asOf >= before.asOf && row.recordedAt >= before.recordedAt,
      '交易日和判断时点须按顺序记录。以完整 ETH 归属为准。');
    require121((row.bias === null ? row.side === 'none' && row.quality === 'unknown' : row.bias === 'neutral' || row.side === permittedSide[row.bias]),
      '观察方向与偏见冲突。');
    if (row.reference !== null) validateReference(row.reference, row.day);
    for (const pause of row.pauses) {
      require121(shape(pause,['id','period','reason','until']) && string(pause.id,true) && token(pause.period,periods) &&
        string(pause.reason,true) && string(pause.until,true), '每项暂停须有周期、原因和解除条件。');
    }

    if (row.event !== 'review') {
      require121(before && Object.keys(row).filter(key=>!['id','asOf','recordedAt','event','pauses','note'].includes(key))
        .every(key=>same(row[key],before[key])), '快速操作不能改变上一条判断。');
      if (row.event === 'pause') require121(row.pauses.length === before.pauses.length+1 &&
        same(row.pauses.slice(0,-1),before.pauses) && row.pauses.at(-1).id === row.id, '暂停只能逐项添加。');
      if (row.event === 'release') require121(row.note && row.pauses.length === before.pauses.length-1 &&
        same(before.pauses.filter(item=>row.pauses.some(pause=>pause.id===item.id)),row.pauses), '逐项解除暂停并记录已出现的反证。');
      if (row.event === 'unchanged') require121(same(row.pauses,before.pauses) && row.note === '', '复核无变化必须保留全部暂停。');
      return;
    }

    const newDay = !before || row.day !== before.day;
    require121(same(row.pauses,before?.pauses ?? []), '用单项暂停操作更改新仓限制。');
    if (row.rule === 'manual') {
      require121(row.proof.length===0, '人工判断不附加未经确认的证据。');
      if (row.quality==='unknown')
        require121(row.bias===(newDay?null:before.bias) && row.side===(newDay?'none':before.side), '待核时保留原观察方向。');
      return;
    }
    if (row.quality === 'ready') require121(row.reference && row.bias && row.basis && row.next, '请填写主区、判断依据和下次复核。');
    if (!newDay && before.reference && !same(row.reference,before.reference)) {
      require121(row.reference && row.note, '修正昨日主区时请记录原边界为何有误。');
    }
    if (row.quality === 'unknown') {
      require121(row.rule === 'unknown' && row.bias === (newDay ? null : before.bias) &&
        row.side === (newDay ? 'none' : before.side) && row.basis && row.next,
        '待核保留同日上一可靠方向，并记录缺什么、下次核对什么。');
      return;
    }

    const former = newDay ? null : before.bias;
    const sideChanged = !newDay && row.side !== before.side;
    const biasChanged = former && former !== row.bias;
    if (biasChanged || sideChanged && before.side !== 'none') require121(row.invalidated, '请说明上次依据哪里失效。');
    if ((biasChanged || sideChanged) && row.side !== 'none') require121(row.gained, '请说明现方向攻下并守住了哪里。');
    if (row.rule === 'hold') require121(!newDay && former === row.bias, '保留判断不能改写偏见。');
    else if (row.rule === 'carry') require121(newDay && permittedSide[row.bias] && row.basis, '沿用昨日优势只适用于盘前首判。');
    else if (row.rule === 'balance') require121((newDay || former === null) && row.bias === 'neutral' && row.side === 'none', '首判均衡从不选边开始。');
    else if (row.rule === 'full') {
      require121(permittedSide[row.bias] && former !== row.bias, '完整定向或反转须建立新的单向偏见。');
      evidenceFor(row,['push','beyond','accept']);
      require121(row.proofAt.accept>=row.proofAt.beyond, '外侧新增接受的可知时间不能早于整体越界。');
    } else if (['back','inside','failed'].includes(row.rule)) {
      require121(permittedSide[former] && row.bias === 'neutral', '撤回中性需要同日已有单向偏见。');
      if (row.rule === 'back') evidenceFor(row,['push','reenter']);
      if (row.rule === 'inside') evidenceFor(row,['push','reject','balance']);
      if (row.rule === 'failed') {
        require121(rows.findLast(item=>item.day===row.day && item.event==='review' && !['hold','unknown'].includes(item.rule))?.rule === 'restore',
          '只有提前恢复后才能登记该恢复失败。');
        evidenceFor(row,['failed']);
      }
    } else if (row.rule === 'restore') {
      const prior = rows.findLast(item=>item.day===row.day && permittedSide[item.bias]);
      require121(former === 'neutral' && prior?.bias === row.bias, '提前恢复仅可恢复同日最近一次撤回中性的原方向。');
      evidenceFor(row,['close','follow']);
      require121(row.proofAt.follow>=row.proofAt.close, '突破跟进的时点不能早于已收 30M。');
    } else require121(false, '请按当前偏见选择对应的复核依据。');
  }

  function append(board,symbol,fields,recordedAt = Date.now()) {
    const rows = board.cards[symbol], before = rows.at(-1);
    const row = { ...fields, id: 'r' + (rows.length+1), recordedAt, pauses: before?.pauses ?? [] };
    validateReview(rows,row);
    rows.push(structuredClone(row));
    return row;
  }
  function recordManualBias(board,symbol,{bias,side,basis,tradeDay},recordedAt) {
    require121(bias==='unknown' || token(bias,biases), '请选择 30M 偏见。');
    const previous=latest(board,symbol);
    const currentDay=tradeDay || previous?.day || new Date(recordedAt+28800000).toISOString().slice(0,10);
    if (tradeDay && previous) require121(tradeDay>previous.day, '请选择之后的交易日。');
    const sameDay=previous?.day===currentDay ? previous : null;
    const unknown=bias==='unknown';
    return append(board,symbol,{
      day:currentDay,asOf:Math.floor(recordedAt/1000)*1000,event:'review',
      bias:unknown ? sameDay?.bias ?? null : bias,
      side:unknown ? sameDay?.side ?? 'none' : permittedSide[bias] ?? side,
      quality:unknown ? 'unknown' : 'ready',rule:'manual',proof:[],proofAt:{},
      reference:null,today:'',merged:'',position:sameDay?.position ?? 'wait',
      basis,invalidated:'',gained:'',next:'',note:''
    },recordedAt);
  }

  function quick(board,symbol,event,data,recordedAt = Date.now()) {
    const rows = board.cards[symbol], before = rows.at(-1);
    require121(before, '请先填写盘前首判。');
    const row = { ...before, event, id:'r'+(rows.length+1), asOf: data.asOf ?? recordedAt, recordedAt, note:'' };
    if (event === 'pause') row.pauses = [...before.pauses, {id:row.id,period:data.period,reason:data.reason,until:data.until}];
    if (event === 'release') {
      row.pauses = before.pauses.filter(item=>item.id !== data.id);
      row.note = data.note;
    }
    validateReview(rows,row);
    rows.push(structuredClone(row));
    return row;
  }

  function validatePlan(plan) {
    require121(shape(plan, ['kind','zone','target','invalidation','space','evidence','retryOf','recordedAt','asOf']) &&
      token(plan.kind,contexts) && [plan.zone,plan.target,plan.invalidation].every(value=>string(value,true)) &&
      plan.space === 'enough' && string(plan.evidence,plan.kind === 'trend' || plan.retryOf !== null) &&
      (plan.retryOf === null || string(plan.retryOf,true)) && time(plan.asOf) && time(plan.recordedAt) && plan.asOf <= plan.recordedAt,
      '请说明位置、最近合理目标和失效位，确认剩余空间。延续或同区再试须写独立新依据。');
  }
  function makePlan(board,symbol,fields,recordedAt = Date.now()) {
    const row = latest(board,symbol);
    require121(!gate(row), gate(row) || '');
    const prior = Object.entries(board.trades).findLast(([,trade])=>trade.symbol===symbol &&
      trade.review && trade.plan?.zone.toLocaleLowerCase()===fields.zone.toLocaleLowerCase());
    const plan = {...fields, recordedAt, retryOf:prior?.[0] ?? null};
    validatePlan(plan);
    require121(plan.asOf >= row.asOf, '机会判断不能早于引用的复核。');
    if (row.position === 'expired') require121(plan.evidence, '原机会已过期。请为新机会提供独立证据。');
    if (prior) require121(plan.evidence !== prior[1].plan.evidence, '同区再试需要上次以后出现的新证据。');
    return plan;
  }
  function validateFill(fill, trade, record) {
    require121(shape(fill,['kind','review','day','asOf','recordedAt','trigger','note','source']) && day(fill.day) &&
      ['plan','actual'].includes(fill.kind) && ['confirmed','unknown'].includes(fill.trigger) &&
      time(fill.asOf) && time(fill.recordedAt) && fill.asOf <= fill.recordedAt &&
      string(fill.note,true) && (fill.source === null || string(fill.source,true)) &&
      record.enteredAt === fill.recordedAt && (!trade.plan || fill.asOf >= trade.plan.asOf),
      '成交时点、触发依据或关联记录无效。');
  }
  function validate(board, records) {
    require121(shape(board,['version','cards','trades','orders']) && board.version === 1 &&
      (shape(board.cards,symbols) || shape(board.cards,priorSymbols)) && board.trades && typeof board.trades==='object' && !Array.isArray(board.trades) &&
      Array.isArray(board.orders), 'V1.2.1 存档格式无效。');
    for (const rows of Object.values(board.cards)) {
      const prefix = [];
      require121(Array.isArray(rows), '复核记录列表无效。');
      for (const row of rows) { validateReview(prefix,row); prefix.push(row); }
    }
    const lookup=new Map(records.map(record=>[record.id,record]));
    const getRow=(symbol,id)=>board.cards[symbol]?.find(row=>row.id===id);
    for (const [id,trade] of Object.entries(board.trades)) {
      const record=lookup.get(id);
      require121(shape(trade,['symbol','review','plan','fill']) && Object.hasOwn(board.cards,trade.symbol) && record?.symbol===trade.symbol && record.candidate121===true,
        '候选机会缺少对应的 V6 记录。');
      if (trade.plan !== null) {
        const row=getRow(trade.symbol,trade.review);
        validatePlan(trade.plan);
        require121(row && !gate(row) && row.side===record.direction && row.asOf<=trade.plan.asOf &&
          trade.plan.recordedAt===record.registeredAt && (!trade.plan.retryOf ||
            trade.plan.retryOf!==id && board.trades[trade.plan.retryOf]?.symbol===trade.symbol), '机会快照或重入关联无效。');
      } else require121(trade.review===null && trade.fill?.kind==='actual', '缺少机会或真实成交依据。');
      require121(Boolean(trade.fill)===(record.enteredAt!==null), '缺少成交事实或成交记录。');
      if (trade.fill) {
        validateFill(trade.fill,trade,record);
        const row=trade.fill.review===null ? null : getRow(trade.symbol,trade.fill.review);
        require121(trade.fill.review===null || row && row.day===trade.fill.day && row.asOf<=trade.fill.asOf, '成交判断引用了当时尚未知的复核。');
        require121(trade.fill.kind!=='plan' || trade.plan && row && !gate(row) && row.side===record.direction &&
          trade.fill.trigger==='confirmed', '按计划入场需要当时许可和已核触发。');
        if (trade.fill.source) require121(lookup.get(trade.fill.source)?.symbol===trade.symbol, '成交关联机会无效。');
      }
    }
    for (const record of records.filter(item=>item.candidate121))
      require121(Object.hasOwn(board.trades,record.id) &&
        Boolean(record.actualFill121)===(board.trades[record.id].fill?.kind==='actual'), '候选交易缺少关联的机会或补记事实。');
    const ids=new Set();
    for (const order of board.orders) {
      require121(shape(order,['id','symbol','side','trade','note','day','asOf','recordedAt','closed']) && day(order.day) && string(order.id,true) &&
        !ids.has(order.id) && Object.hasOwn(board.cards,order.symbol) && ['long','short'].includes(order.side) &&
        string(order.note,true) && time(order.asOf) && time(order.recordedAt) && order.asOf<=order.recordedAt &&
        (order.trade===null || lookup.get(order.trade)?.symbol===order.symbol && lookup.get(order.trade)?.direction===order.side),
        '挂单记录或关联机会无效。');
      ids.add(order.id);
      if (order.closed!==null) require121(shape(order.closed,['kind','at','trade','note']) && time(order.closed.at) &&
        order.closed.at>=order.recordedAt && string(order.closed.note) &&
        (order.closed.kind==='canceled' && order.closed.trade===null || order.closed.kind==='filled' &&
          lookup.get(order.closed.trade)?.symbol===order.symbol && lookup.get(order.closed.trade)?.direction===order.side &&
          lookup.get(order.closed.trade)?.enteredAt===order.closed.at), '挂单结束记录无效。');
    }
    return board;
  }
  return {symbols,biases,sides,positions,transitions,setupNames,checks,contexts,periods,create,latest,biasLabel,sideLabel,
    openOrders,activePauses,gate,append,recordManualBias,quick,makePlan,validate,require121};
})();
