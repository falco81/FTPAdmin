import { busy, call, closeSheet, complain, field, fresh, h, head, icon, openSheet, page, relabel, t, toast, when } from './ui.js';

/* ---------- live updates: the server verifies signatures, this page only asks ---------- */
export async function viewUpdate(token) {
  const d = await call('update_status');
  if (!fresh(token)) return;
  const result = h('div'), last = d.last;
  const check = h('button', { type: 'button', class: 'primary', t: () => t('updCheck'), onclick: () => busy(check, async () => {
    result.replaceChildren();
    try { const { versions } = await call('update_check'); if (fresh(token)) { offer(versions); relabel(); } } catch (e) { complain(e); }
  }) });
  const offer = (versions) => {
    if (!versions.length) return result.replaceChildren(h('p', { class: 'banner', role: 'status', t: () => t('updNone') }));
    result.replaceChildren(h('h2', { class: 'releases-title', role: 'status', t: () => t('updAvailable', { n: versions.length }) }), h('ul', { class: 'releases' }, versions.map((v, i) => release(v, i === 0))));
  };
  const release = (v, newest) => {
    const act = h('div', { class: 'row' });
    const idle = () => act.replaceChildren(h('button', { type: 'button', class: newest ? 'primary' : 'quiet', t: () => t('updInstall', { v: v.version }), onclick: ask }));
    const ask = () => {
      const yes = h('button', { type: 'button', class: 'primary', t: () => t('updInstall', { v: v.version }), onclick: () => busy(yes, async () => {
        no.disabled = true;
        try { const run = await call('update_install', { version: v.version }); if (fresh(token)) watch(token, run); } catch (e) { complain(e); no.disabled = false; }
      }) });
      const no = h('button', { type: 'button', class: 'quiet', t: () => t('cancel'), onclick: () => { idle(); act.firstChild.focus(); } });
      act.replaceChildren(h('p', {}, h('b', { t: () => t('updQuestion', { from: d.version, to: v.version }) }), ' ', h('span', { t: () => t('updQuestionText') })), yes, no);
      yes.focus();
    };
    idle();
    return h('li', {}, h('h3', {}, v.version, ' ', h('small', { t: () => new Intl.DateTimeFormat(document.documentElement.lang, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(v.date)) })), h('ul', { class: 'notes', lang: 'en' }, v.notes.map((n) => h('li', {}, n))), act);
  };
  const names = { done: 'updDone', failed: 'updFailed', interrupted: 'updInterrupted' };
  const showLog = () => openSheet(h('div', { class: 'viewer' }, h('header', {}, h('h2', { t: () => t('updLog') }), h('button', { type: 'button', class: 'iconbtn', ta: { 'aria-label': () => t('close') }, onclick: () => closeSheet() }, icon('close'))), h('div', { class: 'body' }, h('pre', { tabindex: '0' }, last.log))));

  const url = field('url', () => t('updUrl'), { type: 'url', value: d.url === d.defaultUrl ? '' : d.url, placeholder: d.defaultUrl, maxlength: 300 }, () => t('updUrlHint'));
  const save = h('button', { class: 'primary', t: () => t('save') });
  const reset = h('button', { type: 'button', class: 'quiet', t: () => t('updUrlDefault'), onclick: () => { url.input.value = ''; store(reset); } });
  const store = (button) => busy(button, async () => {
    try {
      const out = await call('update_source', { url: url.input.value });
      url.input.value = out.url === d.defaultUrl ? '' : out.url;
      if (out.changed) result.replaceChildren(); // the offer came from another address
      toast(() => t('updUrlSaved'));
    } catch (e) { e.field === 'url' ? url.fail(e.key) : complain(e); }
  });

  page.main.append(head('update'),
    h('section', { class: 'service' }, h('i', { class: 'led on' }), h('div', {}, h('h2', { t: () => t('updInstalled', { v: d.version }) }), h('p', { t: () => t('updLead') }),
      names[last.state] ? h('p', { class: last.state === 'done' ? null : 'warn', t: () => t(names[last.state], { ...last, at: when(last.at) }) }) : null,
      last.log ? h('button', { type: 'button', class: 'dangerlink', t: () => t('updLog'), onclick: showLog }) : null), h('div', { class: 'row' }, check)),
    h('section', {}, result),
    h('section', { class: 'source' }, h('h2', { t: () => t('updSource') }), h('form', { novalidate: true, onsubmit: (ev) => { ev.preventDefault(); store(save); } }, url, h('div', { class: 'row' }, save, reset))));
  if (last.state === 'running') watch(token, last);
}

// PHP-FPM reloads during the update, so single failed answers are expected here.
function watch(token, run) {
  page.main.replaceChildren(head('update'), h('section', { class: 'service', role: 'status' }, h('i', { class: 'led amber live' }), h('div', {}, h('h2', { t: () => t('updRunning', run) }), h('p', { t: () => t('updRunningText') }))));
  relabel();
  const tick = async () => {
    if (!fresh(token)) return;
    try {
      const { last } = await call('update_status', { background: true });
      if (last.state !== 'running') return location.reload(); // loads the new page, scripts included
    } catch (e) { if (e.key === 'session_expired') return; }
    setTimeout(tick, 2000);
  };
  setTimeout(tick, 2000);
}
