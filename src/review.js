export const reviewModel = (() => {
  const symbols = ['CL','ES','GC'];
  const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj,k));
  function initial() {
    const cards = Object.fromEntries(symbols.map(s => [s,{focus:false,pending:false,reason:'',condition:'',level:''}]));
    return {version:1,enabled:false,sound:true,cards};
  }
  function validate(r) {
    if (!(exact(r,['version','enabled','sound','cards']) && r.version === 1 &&
        typeof r.enabled === 'boolean' && typeof r.sound === 'boolean' && exact(r.cards,symbols) &&
        Object.values(r.cards).every(c => exact(c,['focus','pending','reason','condition','level']) &&
          typeof c.focus === 'boolean' && typeof c.pending === 'boolean' &&
          ['reason','condition','level'].every(k => typeof c[k] === 'string' && c[k].length <= (k === 'level' ? 48 : 120)))))
      throw new Error('复核设置格式无效');
    return r;
  }
  function status(card, held) {
    const lock = [held && '有持仓',card.pending && '入场挂单待成交'].filter(Boolean).join('、');
    return {lock,period:lock || card.focus ? 5 : 30};
  }
  return {symbols,initial,validate,status};
})();

export function mountAttention({ read, save, current, cards, rows, escape }) {
  const $ = selector => document.querySelector(selector);
  const warning = $('#rv-warning');
  function warn(text) {
    warning.textContent = text;
    warning.parentElement.hidden = !text;
  }
  warning.nextElementSibling.onclick = () => warn('');
  function card(symbol) {
    const c = read().cards[symbol];
    const {period,lock} = rows(true).find(r=>r.symbol===symbol);
    const focus = period === 5;
    const note = focus ? c.reason : c.condition;
    return `<section class="rv-card" aria-label="${symbol} 关注设置" data-period="${period}">
      <div class="rv-line"><div role="group" class="rv-seg" aria-label="${symbol} 关注状态">
      <button type="button" data-rv="high" aria-pressed="${focus}">重点关注</button>
      <button type="button" data-rv="low" aria-pressed="${!focus}" ${lock?'disabled':''}>低关注</button></div></div>
      <button class="rv-edit" type="button" data-rv="edit"><span>${focus?'关注原因':'转重点条件'}</span><strong>${escape([c.level,note].filter(Boolean).join(' · ') || '填写关键价位或条件')}</strong><span>编辑</span></button>
      <div class="rv-lock"><label><input type="checkbox" data-rv-pending ${c.pending?'checked':''}> 有待成交入场挂单</label>
      <span>${lock ? escape(lock)+' · 锁定重点' : '人工登记'}</span></div></section>`;
  }
  function change(fn) {
    const next=structuredClone(read());
    fn(next);
    if (!save(reviewModel.validate(next))) { warn('本次修改未保存，请检查上方存档提示并重新核对。'); return false; }
    return true;
  }
  const editor=$('#rv-dialog'), form=editor.querySelector('form');
  cards.addEventListener('click',e=>{
    const b=e.target.closest('button[data-rv]');
    if (!b || b.disabled || !current()) return;
    const symbol=b.closest('article').dataset.symbol, c=read().cards[symbol];
    if (b.dataset.rv==='edit') {
      form.dataset.symbol=symbol;
      $('#rv-edit-title').textContent=symbol+' · 关键价位与关注条件';
      for (const k of ['level','reason','condition']) form.elements[k].value=c[k];
      editor.showModal();
    } else {
      const focus=b.dataset.rv==='high';
      if (!focus && rows(true).find(r=>r.symbol===symbol).lock) return;
      if (c.focus!==focus) change(p=>{p.cards[symbol].focus=focus;});
    }
  });
  cards.addEventListener('change',e=>{
    if (!e.target.matches('[data-rv-pending]')) return;
    const symbol=e.target.closest('article').dataset.symbol;
    if (!change(p=>{p.cards[symbol].pending=e.target.checked;})) e.target.checked=read().cards[symbol].pending;
  });
  form.onsubmit=e=>{
    e.preventDefault();
    if (change(p=>{ for(const k of ['level','reason','condition']) p.cards[form.dataset.symbol][k]=form.elements[k].value.trim(); })) editor.close();
    else $('#rv-form-error').hidden=false;
  };
  editor.onclose=()=>{ $('#rv-form-error').hidden=true; };
  $('#rv-cancel').onclick=()=>editor.close();
  return { card };
}
