export function attachBiasNotes(cards, getPlan) {
  let panel, symbol, session, pinned, timer;
  const trigger = () => cards.querySelector(`.db-note-trigger[data-symbol="${symbol}"]`);
  function close() {
    clearTimeout(timer);
    if (!panel) return;
    trigger()?.setAttribute('aria-expanded','false');
    panel.remove();
    panel = null;
  }
  function leave() {
    clearTimeout(timer);
    if (!pinned) timer = setTimeout(close,320);
  }
  function position(makeRoom = false) {
    if (!panel) return;
    const button = trigger();
    if (!button || !button.getClientRects().length) return close();
    button.setAttribute('aria-expanded','true');
    const area = button.previousElementSibling.getBoundingClientRect();
    const anchor = button.getBoundingClientRect();
    const view = window.visualViewport;
    const left = view?.offsetLeft || 0, top = view?.offsetTop || 0;
    const width = view?.width || document.documentElement.clientWidth;
    const height = view?.height || window.innerHeight;
    const right = left + width, bottom = top + height, gap = 8;
    const w = Math.min(294,width - gap*2);
    panel.style.width = w+'px';
    const spaceRight = right-area.right-gap*2, spaceLeft = area.left-left-gap*2;
    const side = Math.max(spaceRight,spaceLeft) >= w;
    if (!side && makeRoom) {
      const needed = Math.min(244,height*.45) - (area.top-top-gap*2);
      if (needed > 0 && window.scrollY > 0) {
        window.scrollBy({top:-Math.ceil(needed),behavior:'instant'});
        return position();
      }
    }
    panel.style.maxHeight = Math.max(0,side ? height-gap*2 : Math.min(height-gap*2,area.top-top-gap*2))+'px';
    const h = panel.getBoundingClientRect().height;
    panel.style.left = (side ? (spaceRight >= w ? area.right+gap : area.left-gap-w) : Math.max(left+gap,Math.min(anchor.left,right-gap-w)))+'px';
    panel.style.top = (side ? Math.max(top+gap,Math.min(anchor.top-h/2,bottom-gap-h)) : Math.min(bottom-gap-h,area.top-gap-h))+'px';
  }
  function open(button,lock) {
    clearTimeout(timer);
    if (panel && symbol === button.dataset.symbol) { pinned ||= lock; return; }
    if (panel && pinned && !lock) return;
    close();
    symbol = button.dataset.symbol;
    session = getPlan(symbol);
    pinned = lock;
    panel = document.createElement('section');
    panel.className = 'db-note-popup';
    panel.setAttribute('role','dialog');
    panel.setAttribute('aria-label',symbol+' · 依据与复核');
    panel.innerHTML = '<header><strong></strong><button type="button" aria-label="关闭">×</button></header>';
    panel.querySelector('strong').textContent = symbol+' · 依据与复核';
    panel.querySelector('button').onclick = dismiss;
    panel.append(button.nextElementSibling.content.cloneNode(true));
    panel.addEventListener('pointerenter',()=>clearTimeout(timer));
    panel.addEventListener('pointerleave',leave);
    panel.addEventListener('focusin',()=>{pinned=true; clearTimeout(timer);});
    panel.addEventListener('click',event=>{
      const edit = event.target.closest('[data-note-edit]');
      if (!edit) return;
      pinned = true;
      const scheme = edit.dataset.noteEdit;
      const section = edit.closest('section');
      const form = document.createElement('form');
      form.innerHTML = '<label>当前依据<textarea name="basis" rows="2"></textarea></label><label>复核条件<textarea name="reviewCondition" rows="2"></textarea></label>';
      for (const field of form.elements) field.value = session.pair[scheme][field.name];
      section.querySelector('dl').replaceWith(form);
      edit.hidden = true;
      if (!panel.querySelector('[data-note-save]')) {
        const done = document.createElement('button');
        done.type = 'button'; done.dataset.noteSave = ''; done.textContent = '完成';
        panel.append(done);
        done.onclick = () => {
          const updates = {};
          for (const draft of panel.querySelectorAll('form')) {
            const key = draft.closest('[data-plan]').dataset.plan;
            const values = Object.fromEntries(new FormData(draft));
            if (Object.keys(values).some(k=>values[k] !== session.pair[key][k])) updates[key] = values;
          }
          if (!Object.keys(updates).length || session.save(updates)) dismiss();
          else done.textContent = '保存失败，请检查存档';
        };
      }
      position(true);
      form.elements.basis.focus({preventScroll:true});
    });
    document.body.append(panel);
    position(true);
  }
  function dismiss() {
    close();
    trigger()?.focus({preventScroll:true});
  }
  cards.addEventListener('pointerover',event=>{
    const button = event.target.closest('.db-note-trigger');
    if (button && event.pointerType === 'mouse') {
      clearTimeout(timer);
      timer = setTimeout(()=>{ if (button.isConnected && button.matches(':hover')) open(button,false); },220);
    }
  });
  cards.addEventListener('pointerout',event=>{
    if (event.target.closest('.db-note-trigger')) leave();
  });
  cards.addEventListener('click',event=>{
    const button = event.target.closest('.db-note-trigger');
    if (button) {
      if (panel && symbol !== button.dataset.symbol && panel.querySelector('form')) return;
      open(button,true);
      panel?.querySelector('button')?.focus({preventScroll:true});
    }
  });
  window.addEventListener('pointerdown',event=>{
    if (panel && !panel.contains(event.target) && !event.target.closest('.db-note-trigger') && !panel.querySelector('form')) close();
  });
  window.addEventListener('keydown',event=>{if (panel && event.key === 'Escape') dismiss();});
  const reposition = () => position();
  window.addEventListener('scroll',reposition);
  window.addEventListener('resize',()=>position(true));
  window.visualViewport?.addEventListener('resize',()=>position(true));
  window.visualViewport?.addEventListener('scroll',reposition);
  return {close};
}
