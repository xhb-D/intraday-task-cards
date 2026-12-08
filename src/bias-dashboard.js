import { intradayV6 } from './intraday-v6/index.js';

export const biasDashboard = (() => {
  const {dashboardBiases,schemeNames,permissions,samePermission,executionChoices,isPermissionAvailable} = intradayV6;
  const escape = value => String(value).replace(/[&<>"']/g,c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const titles = {bias:'日内偏见',permission:'当前交易权限',notes:'整理旧记录'};
  const currentValue = (plan,key) => key === 'permission' && !isPermissionAvailable(plan.bias,plan.permission) ? 'unset' : plan[key];
  function label(plan,key) {
    if (key === 'bias') return dashboardBiases[plan.bias];
    if (currentValue(plan,key) !== plan.permission) return '待重新设置';
    return (plan.temporary ? '暂时' : '') + permissions[plan.permission];
  }
  const noteTitles = {biasReason:'偏见依据',pauseNote:'暂停原因和恢复条件',revokeCondition:'临时权限撤销条件'};
  const clearedPlanFields = {
    bias: 'unset', permission: 'unset', temporary: false,
    biasReason: '', pauseReason: '', resumeCondition: '', revokeCondition: '', basis: '', reviewCondition: ''
  };
  function clearPlanUpdates(pair) {
    const updates = {};
    for (const scheme of Object.keys(schemeNames)) {
      const changes = Object.entries(clearedPlanFields).filter(([field, value]) => pair[scheme][field] !== value);
      if (changes.length) updates[scheme] = Object.fromEntries(changes);
    }
    return updates;
  }
  function noteFields(plan,key) {
    if (key === 'bias') return plan.bias === 'unset' ? [] : ['biasReason'];
    if (plan.permission === 'paused') return ['pauseNote'];
    return plan.temporary ? ['revokeCondition'] : [];
  }
  function noteValue(plan,prop) {
    if (prop === 'pauseNote') return [plan.pauseReason,plan.resumeCondition].filter(Boolean).join('\n');
    return plan[prop] || '';
  }
  function noteText(pair,key,scheme) {
    const plan = pair[scheme === 'both' ? 'conservative' : scheme];
    const rows = [];
    for (const prop of noteFields(plan,key)) {
      const split = scheme === 'both' && noteValue(pair.conservative,prop) !== noteValue(pair.aggressive,prop);
      for (const id of split ? Object.keys(schemeNames) : [scheme]) {
        const value = noteValue(pair[id] || plan,prop);
        if (value?.trim()) rows.push(`<dt>${split ? schemeNames[id]+' · ' : ''}${noteTitles[prop]}</dt><dd>${escape(value)}</dd>`);
      }
    }
    return rows.length ? `<dl class="db-state-notes">${rows.join('')}</dl>` : '';
  }
  function chip(symbol,pair,key,scheme) {
    const plan = pair[scheme === 'both' ? 'conservative' : scheme];
    const caption = schemeNames[scheme] || '保守 · 激进一致';
    const status = label(plan,key);
    return `<button class="db-chip" type="button" data-action="plan-edit" data-symbol="${symbol}" data-field="${key}" data-scheme="${scheme}" data-tone="${currentValue(plan,key)}" aria-label="${symbol} ${titles[key]} ${caption} ${status}"><span>${status}</span>${scheme === 'both' ? '<small>保守 · 激进一致</small>' : ''}</button>` + noteText(pair,key,scheme);
  }
  function columns(symbol,pair,keys) {
    const panels = Object.entries(schemeNames).map(([scheme,name]) => {
      const states = keys.map(key => `<div class="db-field">${keys.length > 1 ? '<strong>'+titles[key]+'</strong>' : ''}${chip(symbol,pair,key,scheme)}</div>`).join('');
      return `<section class="db-column" data-plan="${scheme}"><b>${name}方案</b>${states}</section>`;
    });
    return `<div class="db-columns">${panels.join('')}</div>`;
  }
  function states(symbol,pair) {
    const merged = {bias:pair.conservative.bias === pair.aggressive.bias,permission:label(pair.conservative,'permission') === label(pair.aggressive,'permission')};
    const keys = ['bias','permission'];
    if (!merged.bias && !merged.permission) return columns(symbol,pair,keys);
    return keys.map(key => `<section class="db-field"><strong>${titles[key]}</strong>${merged[key] ? chip(symbol,pair,key,'both') : columns(symbol,pair,[key])}</section>`).join('');
  }
  function card(symbol,pair) {
    const fields = [['basis','当前依据'],['reviewCondition','复核条件']];
    const matching = fields.every(([key]) => pair.conservative[key] === pair.aggressive[key]);
    const groups = matching ? [['conservative','保守 · 激进一致']] : Object.entries(schemeNames);
    const notes = groups.map(([scheme,name]) => {
      const rows = fields.filter(([key]) => pair[scheme][key].trim()).map(([key,title]) =>
        `<dt>${title}</dt><dd>${escape(pair[scheme][key])}</dd>`
      ).join('');
      return rows ? `<section class="db-inline-plan" data-plan="${matching ? 'both' : scheme}"><b>${name}</b><dl>${rows}</dl></section>` : '';
    }).join('');
    const canClear = Object.keys(clearPlanUpdates(pair)).length > 0;
    const clearButton = `<button class="db-clear-board" type="button" data-action="clear-plan" data-symbol="${symbol}" aria-label="清空 ${symbol} 看板"${canClear ? '' : ' disabled'}>清空看板</button>`;
    return `<div class="db-board"><div class="db-states">${states(symbol,pair)}</div>${notes ? `<section class="db-inline-notes"><header><strong>旧记录 · 待归类</strong><button type="button" data-action="plan-edit" data-field="notes" data-scheme="both" data-symbol="${symbol}" aria-label="${symbol} 编辑依据与复核">整理</button></header>${notes}</section>` : ''}${clearButton}</div>`;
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
        const pauseNote = form.elements.namedItem('pauseNote');
        if (pauseNote) {
          delete changes.pauseNote;
          if (pauseNote.value !== pauseNote.defaultValue.replace(/\r\n?/g,'\n')) {
            changes.pauseReason = pauseNote.value;
            changes.resumeCondition = '';
          }
        }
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
      function addNote(prop,title) {
        const row = document.createElement('label'), area = document.createElement('textarea');
        area.name = prop; area.defaultValue = noteValue(plan,prop); area.rows = 2;
        row.append(title,area); group.append(row);
        return row;
      }
      if (key === 'notes') {
        for (const prop of [...noteFields(plan,'bias'),...noteFields(plan,'permission')]) addNote(prop,noteTitles[prop]);
        if (plan.basis) addNote('basis','旧记录 · 当前依据');
        if (plan.reviewCondition) addNote('reviewCondition','旧记录 · 复核条件');
      } else {
        const options = key === 'bias' ? dashboardBiases : permissions;
        for (const [value,title] of Object.entries(options)) {
          if (key === 'permission' && !isPermissionAvailable(plan.bias,value)) continue;
          const row = document.createElement('label'), radio = document.createElement('input');
          radio.type = 'radio'; radio.name = key; radio.value = value; radio.checked = currentValue(plan,key) === value;
          row.append(radio,title); group.append(row);
        }
        if (key === 'bias') {
          const reason = addNote('biasReason',noteTitles.biasReason);
          const sync = () => { reason.hidden = form.elements.bias.value === 'unset'; };
          group.addEventListener('change',sync); sync();
        }
        if (key === 'permission') {
          const row = document.createElement('label'), temp = document.createElement('input');
          temp.name = 'temporary'; temp.type = 'checkbox'; temp.checked = plan.temporary;
          row.append(temp,'暂时'); group.append(row);
          const pause = addNote('pauseNote',noteTitles.pauseNote);
          const revoke = addNote('revokeCondition',noteTitles.revokeCondition);
          const sync = () => {
            temp.disabled = !['long_only','short_only'].includes(form.elements.permission.value);
            if (temp.disabled) temp.checked = false;
            row.hidden = temp.disabled;
            const paused = form.elements.permission.value === 'paused';
            pause.hidden = !paused;
            revoke.hidden = !temp.checked;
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
  return {card,clearPlanUpdates,edit,selectDecision};
})();
