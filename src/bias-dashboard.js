import { intradayV6 } from './intraday-v6/index.js';

export const biasDashboard = (() => {
  const {dashboardBiases,schemeNames,permissions,samePermission,executionChoices} = intradayV6;
  const escape = value => String(value).replace(/[&<>"']/g,c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const titles = {bias:'日内偏见',permission:'当前交易权限',notes:'依据与复核'};
  const label = (plan,key) => key === 'bias' ? dashboardBiases[plan.bias] : plan.permission === 'range_edges' ? '待重新设置' : (plan.temporary ? '暂时' : '') + permissions[plan.permission];
  function chip(symbol,pair,key,scheme) {
    const plan = pair[scheme === 'both' ? 'conservative' : scheme];
    const caption = schemeNames[scheme] || '保守 · 激进一致';
    const status = label(plan,key);
    return `<button class="db-chip" type="button" data-action="plan-edit" data-symbol="${symbol}" data-field="${key}" data-scheme="${scheme}" data-tone="${plan[key]}" aria-label="${symbol} ${titles[key]} ${caption} ${status}"><span>${status}</span>${scheme === 'both' ? '<small>保守 · 激进一致</small>' : ''}</button>`;
  }
  function columns(symbol,pair,keys) {
    const panels = Object.entries(schemeNames).map(([scheme,name]) => {
      const states = keys.map(key => `<div class="db-field">${keys.length > 1 ? '<strong>'+titles[key]+'</strong>' : ''}${chip(symbol,pair,key,scheme)}</div>`).join('');
      return `<section class="db-column" data-plan="${scheme}"><b>${name}方案</b>${states}</section>`;
    });
    return `<div class="db-columns">${panels.join('')}</div>`;
  }
  function states(symbol,pair) {
    const merged = {bias:pair.conservative.bias === pair.aggressive.bias,permission:samePermission(pair)};
    const keys = ['bias','permission'];
    if (!merged.bias && !merged.permission) return columns(symbol,pair,keys);
    return keys.map(key => `<section class="db-field"><strong>${titles[key]}</strong>${merged[key] ? chip(symbol,pair,key,'both') : columns(symbol,pair,[key])}</section>`).join('');
  }
  function card(symbol,pair) {
    const notes = Object.entries(schemeNames).map(([scheme,name]) => {
      const plan = pair[scheme];
      return `<section class="db-note-plan" data-plan="${scheme}"><header><b>${name}方案</b><button type="button" data-note-edit="${scheme}" aria-label="编辑${name}记录">编辑</button></header><dl><dt>当前依据</dt><dd>${escape(plan.basis || '—')}</dd><dt>复核条件</dt><dd>${escape(plan.reviewCondition || '—')}</dd></dl></section>`;
    }).join('');
    return `<div class="db-board"><div class="db-states">${states(symbol,pair)}</div><button type="button" class="db-note-trigger" data-symbol="${symbol}" aria-haspopup="dialog" aria-expanded="false">依据与复核</button><template>${notes}</template></div>`;
  }
  function edit(symbol,pair,key,selected,save) {
    const dialog = document.querySelector('#bias-dialog');
    dialog.querySelector('h2').textContent = symbol + ' · ' + titles[key];
    const body = dialog.querySelector('.db-body');
    body.replaceChildren();
    const forms = [];
    const footer = dialog.querySelector('.dialog-actions');
    footer.querySelector('button').textContent = '完成';
    footer.onsubmit = event => {
      event.preventDefault();
      const updates = {};
      for (const [scheme,form] of forms) {
        const changes = Object.fromEntries(new FormData(form));
        if (key === 'permission') changes.temporary = form.elements.temporary.checked;
        if (Object.entries(changes).some(([key,value]) => pair[scheme][key] !== value)) updates[scheme] = changes;
      }
      if (!Object.keys(updates).length || save(updates)) dialog.close();
    };
    for (const [scheme,name] of Object.entries(schemeNames)) {
      if (selected !== 'both' && selected !== scheme) continue;
      const plan = pair[scheme], form = document.createElement('form');
      form.innerHTML = `<fieldset><legend>${name}方案</legend></fieldset>`;
      const group = form.querySelector('fieldset');
      if (key === 'notes') {
        for (const [prop,title] of [['basis','当前依据'],['reviewCondition','复核条件']]) {
          const row = document.createElement('label'), area = document.createElement('textarea');
          area.name = prop; area.value = plan[prop]; area.rows = 2;
          row.append(title,area); group.append(row);
        }
      } else {
        const options = key === 'bias' ? dashboardBiases : permissions;
        for (const [value,title] of Object.entries(options)) {
          if (value === 'range_edges') continue;
          const row = document.createElement('label'), radio = document.createElement('input');
          radio.type = 'radio'; radio.name = key; radio.value = value; radio.checked = (plan[key] === 'range_edges' ? 'unset' : plan[key]) === value;
          row.append(radio,title); group.append(row);
        }
        if (key === 'permission') {
          const row = document.createElement('label'), temp = document.createElement('input');
          temp.name = 'temporary'; temp.type = 'checkbox'; temp.checked = plan.temporary;
          row.append(temp,'暂时'); group.append(row);
          const review = document.createElement('label'), area = document.createElement('textarea');
          area.name = 'reviewCondition'; area.value = plan.reviewCondition; area.rows = 2;
          const prompt = document.createTextNode('');
          review.append(prompt,area); group.append(review);
          const sync = () => {
            temp.disabled = !['long_only','short_only'].includes(form.elements.permission.value);
            if (temp.disabled) temp.checked = false;
            row.hidden = temp.disabled;
            const paused = form.elements.permission.value === 'paused';
            review.hidden = !paused && !temp.checked;
            prompt.textContent = paused ? '什么条件下可以恢复？' : '什么条件下撤销临时权限？';
          };
          group.addEventListener('change',sync); sync();
        }
      }
      form.onsubmit = event => { event.preventDefault(); footer.requestSubmit(); };
      forms.push([scheme,form]);
      body.append(form);
    }
    dialog.showModal();
  }
  function selectDecision(pair,lock,choose,heading) {
    const choices = executionChoices(pair,lock);
    const consensus = samePermission(pair) && pair.aggressive.bias === pair.conservative.bias;
    if (consensus && choices.length === 1) return choose(choices[0]);
    const dialog = document.querySelector('#bias-dialog');
    const footer = dialog.querySelector('.dialog-actions');
    footer.onsubmit = null;
    footer.querySelector('button').textContent = '关闭';
    dialog.querySelector('h2').textContent = heading;
    const body = dialog.querySelector('.db-body');
    body.replaceChildren();
    for (const item of choices) {
      const plan = pair[item.scheme === 'both' ? 'conservative' : item.scheme];
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = (schemeNames[item.scheme] || '保守 · 激进一致') + ' · ' + label(plan,'permission') + ' · ' + (item.direction === 'long' ? '做多' : '做空');
      button.onclick = () => {dialog.close(); choose(item);};
      body.append(button);
    }
    if (!choices.length) body.textContent = '当前权限未放行此方向。';
    dialog.showModal();
  }
  return {card,edit,selectDecision};
})();
