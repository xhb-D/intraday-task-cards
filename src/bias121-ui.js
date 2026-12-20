import { bias121 } from './bias121.js';

export const bias121Ui = (() => {
  const b = bias121;
  const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const bjt = at => new Date(at+8*3600000).toISOString();
  const time = at => bjt(at).slice(11,16);
  const realTime = at => bjt(at).slice(0,19).replace('T',' ');
  const direction = side => side==='long' ? '多' : '空';
  const button = (symbol,verb,label,value='',cls='') => `<button type="button" class="${cls}" data-action="b121-${verb}" data-symbol="${symbol}" data-value="${esc(value)}">${esc(label)}</button>`;
  const options = (choices,selected) => Object.entries(choices).map(([key,value])=>
    `<option value="${esc(key)}"${key===selected?' selected':''}>${esc(value)}</option>`).join('');
  const note = (label,value) => value ? `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>` : '';
  const refText = ref => ref ? `${ref.priorDay} · ${ref.contract} · ${ref.low} 至 ${ref.high} · POC ${ref.poc}` : '';
  function planLock(row,trades,pending) {
    return b.gate(row) || (trades.some(record=>record.direction!==row.side) ? '先处理相反持仓' : pending ? '已有待入场机会' : '');
  }
  function panel(symbol,{rows,row,trades,pending}) {
    const lock=planLock(row,trades,pending);
    const chip = (value,label,tone,extra='') => `<button type="button" class="db-chip" data-action="b121-review"
      data-symbol="${symbol}" data-scheme="both" data-tone="${tone}" aria-label="${label}">${esc(value)}${extra?'<small>'+esc(extra)+'</small>':''}</button>`;
    const pauses=row?.pauses.map(pause=>`<li><b>${b.periods[pause.period]} · ${esc(pause.reason)}</b>
      <span>${esc(pause.until)}</span> ${button(symbol,'release','解除这项',pause.id,'link')}</li>`).join('') ?? '';
    return `<div class="db-board b121-board" aria-label="${symbol} V1.2.1 判断">
      <div class="db-states">
        <section class="db-field"><strong>30M 偏见</strong>${chip(b.biasLabel(row),row?'更新判断':'填写首判',row?.bias ?? 'unset',row?'':'填写首判')}</section>
        <section class="db-field"><strong>观察方向</strong>${chip(b.sideLabel(row),'调整观察方向',row?.pauses.length?'paused':row?.side==='none'||!row?'unset':row.side+'_only',
          lock==='暂不选边'?'':lock || (row?.position==='expired'?'本次已过': ''))}</section>
      </div>
      ${row ? `<dl class="db-state-notes">${note('依据',row.basis)}${note('下次看',row.next)}</dl>
        ${pauses?`<ul class="b121-pauses">${pauses}</ul>`:''}
        <div class="b121-links">${button(symbol,'unchanged','复核无变化','','link')}${button(symbol,'pause','加暂停','','link')}${reviewHistory(symbol,rows)}</div>` : ''}
    </div>`;
  }

  function reviewHistory(symbol,rows) {
    return `<details class="db-notes b121-details"><summary>复核记录</summary>
      ${button(symbol,'new-day','新交易日','','link')}
      <ol class="b121-log">${[...rows].reverse().map(review=>`<li><b>${esc(review.day)} · ${time(review.asOf)} · ${esc(b.biasLabel(review))} / ${esc(b.sideLabel(review))}</b>
      <small>录入 ${realTime(review.recordedAt)} · ${({unchanged:'复核无变化',pause:'添加暂停',release:'解除暂停',review:b.transitions[review.rule]})[review.event]}</small>
      <dl>${note('依据',review.basis)}${note('变化／纠错',review.note)}${note('原依据失效',review.invalidated)}${note('新证据',review.gained)}
      ${note('昨日主区',refText(review.reference))}${note('画区依据',review.reference?.source)}${note('今日 VP',review.today)}${note('两日合并 VP',review.merged)}
      ${note('证据时点',review.proof.map(key=>b.checks[key]+' '+realTime(review.proofAt[key])).join('；'))}${note('下次看',review.next)}
      ${note('暂停',review.pauses.map(item=>b.periods[item.period]+' '+item.reason+' → '+item.until).join('；'))}</dl></li>`).join('')}</ol></details>`;
  }

  function positionTools(symbol,{orders,ordersHistory}) {
    const active=orders.map(order=>`<li><b>${direction(order.side)} · ${esc(order.note)}</b>
      ${button(symbol,'fill-order','已成交',order.id,'link')}${button(symbol,'cancel-order','已撤单',order.id,'link')}</li>`).join('');
    const archived=ordersHistory.length ? `<details class="db-notes"><summary>已处理挂单 · ${ordersHistory.length} 笔</summary>
      <ol class="b121-log">${[...ordersHistory].reverse().map(order=>`<li><b>${direction(order.side)} · ${esc(order.note)}</b>
      <small>${esc(order.day)} ETH · ${realTime(order.asOf)} · ${order.closed.kind==='filled'?'已成交':'已撤单'}　${esc(order.closed.note)}</small></li>`).join('')}</ol></details>` : '';
    return `<div class="b121-links">${button(symbol,'fill','补记实际成交','','link')}
      <details class="db-notes b121-details"${active?' open':''}><summary>挂单明细${active?' · '+orders.length+' 笔':''}</summary>
      ${button(symbol,'order','记挂单','','link')}${active?`<ul class="b121-pauses">${active}</ul>`:''}${archived}</details></div>`;
  }

  const field = (name,label,value='',type='text',extra='')=>`<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`;
  const select = (name,label,choices,value)=>`<label>${label}<select name="${name}">${options(choices,value)}</select></label>`;
  const textArea = (name,label,value='',placeholder='')=>`<label>${label}<textarea name="${name}" maxlength="480" rows="2" placeholder="${esc(placeholder)}">${esc(value)}</textarea></label>`;
  const dateField = (name,label,at)=>field(name,label,bjt(at).slice(0,19),'datetime-local','required step="1"');
  const parseTime = value=>Date.parse(value && value + '+08:00');
  const read = (form,key)=>String(form.elements.namedItem(key)?.value ?? '').trim();
  function dialog(symbol,title,content,submit,prepare,buttonLabel='保存') {
    const node=document.createElement('dialog');
    node.className='dialog b121-dialog';
    node.setAttribute('aria-labelledby','b121-dialog-title');
    node.innerHTML=`<form><h2 id="b121-dialog-title">${symbol} · ${title}</h2>${content}
      <p class="b121-error" role="alert"></p><div class="b121-row-actions"><button type="button" data-b121-close>取消</button><button type="submit" class="b121-primary">${esc(buttonLabel)}</button></div></form>`;
    document.body.append(node);
    const form=node.querySelector('form');
    form.querySelector('[data-b121-close]').onclick=()=>node.close();
    form.onsubmit=event=>{
      event.preventDefault();
      try { submit(form); node.close(); }
      catch (error) { node.querySelector('.b121-error').textContent=error.message; }
    };
    node.onclose=()=>node.remove();
    prepare?.(form);
    node.showModal();
  }
  function edit(symbol,row,newDay,commit) {
    const previous=newDay ? null : row;
    const bias=previous?.quality==='ready' ? previous.bias : 'unknown';
    const options={...b.biases,unknown:'待核'};
    dialog(symbol,newDay?'新交易日':'30M 偏见',
      `${newDay ? field('day','交易日','','date','required') : ''}
      <fieldset class="b121-bias-options"><legend class="sr-only">30M 偏见</legend>
        ${Object.entries(options).map(([value,label])=>`<label class="db-chip" data-tone="${value==='unknown'?'unset':value}">
          <input type="radio" name="bias" value="${value}"${value===bias?' checked':''}> ${label}</label>`).join('')}
      </fieldset>
      ${select('side','观察方向',b.sides,previous?.bias==='neutral'?previous.side:'none')}
      ${field('basis','判断依据（选填）','','text','maxlength="480"')}`,
      form=>commit('manual-bias',{bias:read(form,'bias'),side:read(form,'side'),basis:read(form,'basis'),tradeDay:read(form,'day')}),
      form=>{
        const side=form.elements.namedItem('side');
        const sync=()=>{
          side.disabled=read(form,'bias')!=='neutral';
          side.closest('label').hidden=side.disabled;
        };
        form.addEventListener('change',sync);
        sync();
      });
  }

  function open(symbol,verb,value,view,commit) {
    const {row,pending,orders,trades,tradeMeta,metadata}=view, at=Date.now();
    if (verb==='review' || verb==='new-day') return edit(symbol,row,verb==='new-day',commit);
    if (verb==='unchanged') {
      // During replay retain the evidence cutoff until the trader advances it explicitly.
      return commit('unchanged',{asOf:row && bjt(row.asOf).slice(0,10)!==bjt(at).slice(0,10) ? row.asOf : Math.floor(at/1000)*1000});
    }
    if (verb==='pause') return dialog(symbol,'增加一项暂停',select('period','按什么周期或原因复核？',b.periods,'5M')+
      textArea('reason','暂停原因')+textArea('until','看到什么才解除？')+dateField('asOf','判断时点 · 北京时间',row?.asOf ?? at),
      form=>commit('pause',{period:read(form,'period'),reason:read(form,'reason'),until:read(form,'until'),asOf:parseTime(read(form,'asOf'))}));
    if (verb==='release') {
      const pause=row?.pauses.find(item=>item.id===value);
      if (!pause) return;
      return dialog(symbol,'解除一项暂停',`<p>${esc(b.periods[pause.period]+' · '+pause.reason)}</p><p>解除条件　${esc(pause.until)}</p>`+
        textArea('note','解除证据')+dateField('asOf','判断时点 · 北京时间',row.asOf),
        form=>commit('release',{id:value,note:read(form,'note'),asOf:parseTime(read(form,'asOf'))}));
    }
    if (verb==='plan') {
      const lock=planLock(row,trades,pending);
      if (lock) throw new Error(lock);
      const type=value;
      if (!Object.hasOwn(b.setupNames,type)) return;
      const defaultKind=type==='bof'?'failure':'pullback';
      return dialog(symbol,'登记 '+type.toUpperCase(),
        field('zone','位置','','text','required maxlength="480"')+
        `<div class="b121-form-grid">${field('target','最近目标','','text','required maxlength="480"')}${field('invalidation','失效位','','text','required maxlength="480"')}</div>
        <details class="b121-details" data-plan-context${row.position==='expired'?' open':''}><summary>延续、同区重试或回放</summary>
          ${select('kind','机会类型',b.contexts,defaultKind)}
          ${textArea('evidence','新增依据')}${dateField('asOf','判断时点 · 北京时间',row.asOf)}</details>`,
        form=>commit('plan',{type,kind:read(form,'kind'),zone:read(form,'zone'),target:read(form,'target'),
          invalidation:read(form,'invalidation'),space:'enough',evidence:read(form,'evidence'),asOf:parseTime(read(form,'asOf'))}),
        form=>form.elements.zone.addEventListener('change',()=>{
          const zone=read(form,'zone').toLocaleLowerCase();
          if (Object.values(metadata).some(trade=>trade.symbol===symbol && trade.plan?.zone.toLocaleLowerCase()===zone))
            form.querySelector('[data-plan-context]').open=true;
        }),
        '确认空间并登记');
    }
    if (verb==='order') return dialog(symbol,'登记已有入场挂单',
      select('side','委托方向',{long:'多',short:'空'},pending?.direction ?? row?.side)+
      select('link','关联机会',{'':'外部挂单，无看板机会',...(pending?{[pending.id]:b.setupNames[pending.type]||pending.type}:{})},pending?.id ?? '')+
      textArea('note','委托、价位和当时依据','', '提前挂单可注明 5M 推动、弱回调、位置和 1M 执行依据')+
      `<div class="b121-form-grid">${field('day','委托所属 ETH 交易日',row?.day,'date','required')}${dateField('asOf','首版委托时点 · 北京时间',at)}</div>`,
      form=>commit('order',{side:read(form,'side'),link:read(form,'link'),note:read(form,'note'),day:read(form,'day'),asOf:parseTime(read(form,'asOf'))}));
    if (verb==='cancel-order') return dialog(symbol,'登记已撤单',textArea('note','核对外部订单后填写撤单原因'),
      form=>commit('cancel-order',{order:value,note:read(form,'note')}));
    const planned=verb==='enter';
    const chosen=verb==='fill-order' ? orders.find(order=>order.id===value) : null;
    const source=planned || chosen && chosen.trade===pending?.id ? pending : null;
    if (planned && (!pending || !tradeMeta?.plan)) return;
    if (planned && (b.gate(row) || row.side !== source.direction)) throw new Error('当前暂停或方向不符，已成交请用「补记实际成交」。');
    return dialog(symbol,planned?'按计划确认已入场':'补记实际成交',
      `<p>${planned?'先核对当时的许可、触发和实际成交。':'登记已发生事实。已有持仓和挂单继续独立管理。'}</p>`+
      (planned ? `<p>${direction(source.direction)} · ${esc(b.setupNames[source.type])}</p>` :
        `<div class="b121-form-grid">${select('side','成交方向',{long:'多',short:'空'},chosen?.side ?? row?.side)}
        ${select('type','原始 Setup',b.setupNames,source?.type || 'spb')}</div>`+
        select('source','关联机会',{'':'独立成交',...(pending?{[pending.id]:b.setupNames[pending.type]||pending.type}:{})},source?.id ?? ''))+
      select('order','对应入场挂单',{'':'无（或原旧版标记）',...Object.fromEntries(orders.map(order=>[order.id,direction(order.side)+' · '+order.note]))},chosen?.id ?? '')+
      select('trigger','入场触发',{unknown:'待核（缺当时 Delta 或价量依据）',confirmed:'当时证据已核'},'unknown')+
      textArea('note',planned?'实际成交与触发依据':'成交情况、依据或偏离原因')+
      `<div class="b121-form-grid">${field('day','成交所属 ETH 交易日',chosen?.day ?? row?.day,'date','required')}${dateField('asOf','实际成交时点 · 北京时间',at)}</div>`,
      form=>commit(planned?'fill-plan':'fill-actual',{day:read(form,'day'),side:planned?source.direction:read(form,'side'),type:planned?source.type:read(form,'type'),
        source:planned?source.id:read(form,'source'),order:read(form,'order'),trigger:read(form,'trigger'),note:read(form,'note'),asOf:parseTime(read(form,'asOf'))}));
  }
  return {panel,positionTools,open,planLock,button};
})();
