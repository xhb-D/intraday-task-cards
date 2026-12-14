import { nextBoundary, clockLabel } from './natural-chime/time.js';
import { CHIME_LOCK_NAME } from './natural-chime/coordinator.js';
import { createOutputAdapter } from './natural-chime/output.js';

export const reviewModel = (() => {
  const symbols = ['CL','ES','GC'];
  const minute = 60000;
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
  function next(rows, now) {
    return rows.length ? nextBoundary(Math.min(...rows.map(r=>r.period)),now) : null;
  }
  function due(rows, at) {
    const names = rows.filter(r => at % (r.period*minute) === 0).map(r=>r.symbol);
    if (!names.length) return null;
    const full = at % (30*minute) === 0;
    return {at,full,names,text:names.join('、') + (full ? '  ·  30M 完整复核正式偏见及权限' : '  ·  5M 复核动能与当前任务')};
  }
  // A delayed callback consumes at most one boundary. A skipped interval is never replayed.
  function advance(rows, target, now) {
    const stale = target !== null && now - target > 3000;
    // After sleep, only an on-time current close is eligible. Never replay the backlog.
    const at = stale ? now - now % (5*minute) : target;
    return {stale,event:at !== null && now >= at && now-at <= 3000 ? due(rows,at) : null,next:next(rows,now)};
  }
  // Keep the boundary stamp inside the same exclusive lock as audio dispatch, even on tab handover.
  async function once({locks,storage,at,allowed,play}) {
    if (!locks?.request) throw new Error('浏览器无法协调多页声音，已保留页面提示');
    const key = 'trading-control-center:review:last-chime:v1';
    return locks.request(CHIME_LOCK_NAME,{mode:'exclusive',ifAvailable:true},async lock=>{
      if (!lock || !allowed()) return false;
      const previous = storage.getItem(key);
      if (Number(previous) >= at) return false;
      storage.setItem(key,String(at));
      if (storage.getItem(key) !== String(at)) return false;
      // Keep the reservation on ambiguous errors, release it on a confirmed non-play.
      if (allowed() && await play() !== false) return true;
      if (storage.getItem(key) === String(at)) {
        if (previous === null) storage.removeItem(key);
        else storage.setItem(key,previous);
      }
      return false;
    });
  }
  return {symbols,initial,validate,status,next,due,advance,once};
})();

export function mountReview({storage,read,save,current,blocker,host,cards,rows,escape}) {
  const model = reviewModel;
  const audio = createOutputAdapter();
  const time = t => clockLabel(t,undefined,false);
  let target = null, previous = Date.now(), timeout, active = false, hiddenAt = null, pageActive = true;
  const $ = selector => document.querySelector(selector);
  host.innerHTML = `<section class="rv-bar" aria-label="复核提醒设置">
    <div class="rv-line"><div class="rv-title"><strong>复核提醒</strong>
    <button type="button" id="rv-on" role="switch" aria-label="全局复核提醒" aria-checked="false">关闭</button>
    <span id="rv-state"></span></div>
    <div class="rv-tools"><span>北京时间 <time id="rv-clock"></time></span>
    <button type="button" id="rv-sound" aria-pressed="true">声音开</button>
    <button type="button" id="rv-test">试听</button></div></div>
    <div class="rv-foot">开启后取代自然周期报时，休市时请关闭。持仓和挂单均为人工登记，未连接券商或实时行情。</div>
    <div id="rv-audio" role="status" hidden></div></section>`;
  const message = $('#rv-message'), problem = $('#rv-warning');
  const show = (el,value) => { el.textContent = value; el.parentElement.hidden = !value; };
  const warn = value => show(problem,value);
  const soundStatus = value => { $('#rv-audio').textContent=value; $('#rv-audio').hidden=!value; };
  for (const el of [message,problem]) el.nextElementSibling.onclick = () => show(el,'');
  function card(symbol) {
    const c = read().cards[symbol];
    const {period,lock} = rows(true).find(r=>r.symbol===symbol);
    const focus = period === 5;
    const note = focus ? c.reason : c.condition;
    return `<section class="rv-card" aria-label="${symbol} 关注设置" data-period="${period}">
      <div class="rv-line"><div role="group" class="rv-seg" aria-label="${symbol} 关注状态">
      <button type="button" data-rv="high" aria-pressed="${focus}">重点关注</button>
      <button type="button" data-rv="low" aria-pressed="${!focus}" ${lock?'disabled':''}>低关注</button></div>
      <div class="rv-next"><b>${period}M</b> 下次复核 <time data-rv-time="${period}">${time(nextBoundary(period))}</time></div></div>
      <button class="rv-edit" type="button" data-rv="edit"><span>${focus?'关注原因':'转重点条件'}</span><strong>${escape([c.level,note].filter(Boolean).join(' · ') || '填写关键价位或条件')}</strong><span>编辑</span></button>
      <div class="rv-lock"><label><input type="checkbox" data-rv-pending ${c.pending?'checked':''}> 有待成交入场挂单</label>
      <span>${lock ? escape(lock)+' · 锁定重点' : '人工登记'}</span></div></section>`;
  }
  function paint(now) {
    const p = read(), list = rows();
    const on = p.enabled;
    $('#rv-clock').textContent = clockLabel(now);
    for (const el of cards.querySelectorAll('[data-rv-time]')) el.textContent=time(nextBoundary(Number(el.dataset.rvTime),now));
    $('#rv-on').setAttribute('aria-checked',String(on));
    $('#rv-on').textContent=on?'开启':'关闭';
    $('#rv-sound').setAttribute('aria-pressed',String(p.sound));
    $('#rv-sound').textContent=!p.sound?'静音':on && !audio.audioUnlocked?'切至静音':'声音开';
    $('#rv-test').textContent=on && p.sound && !audio.audioUnlocked ? '启用声音并试听' : '试听';
    const first = model.next(list,now);
    const blocked = on && (!current() ? '本页已停报，请核对存档并刷新。' : blocker());
    $('#rv-state').textContent = blocked ? blocked : !on?'仅显示时间，复核提醒未开启':!list.length?'无可见品种':time(first)+' · '+model.due(list,first).names.join('、')+
      (on && p.sound && !audio.audioUnlocked?' · 声音待启用，请点击页面':'');
  }
  async function unlock(test=false) {
    const result = await audio.unlock();
    if (!result.ok) { soundStatus(result.reason); return; }
    soundStatus('');
    if (test) {
      const sample = await audio.preview({voiceEnabled:false});
      soundStatus(sample.sound.ok?'试听完成，定时声音设置未改变。':sample.sound.reason);
    }
    paint(Date.now());
  }
  async function deliver(event) {
    show(message,time(event.at)+'  '+event.text);
    if (!read().sound) return;
    if (!audio.audioUnlocked && audio.context && audio.context.state !== 'closed') await unlock();
    if (!audio.audioUnlocked) { soundStatus('本次仅显示提示，请点击「启用声音并试听」。'); return; }
    const allowed = () => pageActive && current() && !blocker() && read().enabled && read().sound && audio.audioUnlocked &&
      Date.now() >= event.at && Date.now()-event.at <= 3000;
    try {
      await model.once({locks:navigator.locks,storage,at:event.at,allowed,play:async()=>{
        const output = await audio.announce('main',event.at,0,{voiceEnabled:false,notifyEnabled:false},clockLabel,allowed);
        if (!output.sound.ok) soundStatus(output.sound.reason);
        else soundStatus('');
        return output.sound.ok;
      }});
    } catch (err) { soundStatus('声音未能确认，请人工复核。'+err.message); }
  }
  function tick() {
    clearTimeout(timeout);
    const now = Date.now(), p=read(), list=rows();
    if (now < previous || (active && now-previous > 15000)) {
      if (active) warn('系统时钟变化或页面曾中断，可能漏报。请人工复核，已重新对时。');
      if (now < previous) target=null;
    }
    previous=now;
    active = p.enabled && list.length>0 && current() && !blocker();
    if (active) {
      const step = model.advance(list,target,now);
      target=step.next;
      if (step.stale) {
        show(message,'');
        warn('复核提醒延迟超过 3 秒，已跳过过期报时。请人工核对 '+list.map(r=>r.symbol).join('、')+' 的偏见及权限。');
      }
      if (step.event) void deliver(step.event);
    } else {
      target=null; show(message,'');
    }
    paint(now);
    timeout=setTimeout(tick,Math.max(1,Math.min(1000-now%1000,target===null?1000:target-now)));
  }
  function refresh() {
    if (!read().enabled || !read().sound || !current() || blocker()) {
      if (audio.context && active) audio.stop();
      soundStatus('');
    }
    tick();
  }
  function change(fn) {
    const next=structuredClone(read());
    fn(next);
    if (!save(model.validate(next))) { warn('本次修改未保存，请检查上方存档提示并重新核对。'); return false; }
    return true;
  }
  $('#rv-on').onclick=()=>{
    if (!read().enabled && blocker()) { warn(blocker()); return; }
    warn('');
    if (change(p=>{p.enabled=!p.enabled;}) && read().enabled && read().sound) void unlock();
  };
  $('#rv-sound').onclick=()=>{
    if (change(p=>{p.sound=!p.sound;}) && read().sound) void unlock();
  };
  $('#rv-test').onclick=()=>{ if (blocker()) warn(blocker()); else void unlock(true); };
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
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden) hiddenAt=Date.now();
    else {
      if (hiddenAt!==null && read().enabled) warn('已从后台返回，浏览器可能限制报时。请检查最近的复核时点。');
      hiddenAt=null;
    }
    tick();
  });
  window.addEventListener('pageshow',e=>{pageActive=true;if(e.persisted && read().enabled) warn('页面已恢复，请核对最近的复核时点。');tick();});
  window.addEventListener('pagehide',()=>{pageActive=false;clearTimeout(timeout);if(audio.context) audio.stop();});
  function resume() {
    if (read().enabled && read().sound && !audio.audioUnlocked && current() && !blocker()) void unlock();
  }
  window.addEventListener('focus',()=>{ if (audio.context) resume(); });
  return {card,refresh,resume};
}
