import { bytes, call, complain, errorText, field, h, head, hooks, icon, lang, page, randomPassword, relabel, state, t, toast, when } from './ui.js';

/* ---------- backups: the root helper does the work, this page shows it and asks for it ---------- */
const KINDS = { folder: ['folder', null], sftp: ['terminal', 'SFTP'], scp: ['terminal', 'SCP'], ftps: ['lock', 'FTPS'], ftp: ['network', 'FTP'], smb: ['share', 'SMB'] };
const kindName = (k) => KINDS[k][1] ?? t('bk_folder');
const kindIcon = (k) => h('span', { class: 'kind-icon', 'aria-hidden': 'true' }, icon(KINDS[k][0]));
const bk = (action, more) => call('backup_' + action, more);
const runOk = (r) => !r.error && !r.targets.some((x) => x.error);
const who = (by) => by === 'schedule' ? t('bk_plan') : by;
let data = null, token = 0, timer = null, waiting = null, following = 0; // the number of the work whose end is awaited, -1 for the next one

const here = () => token === page.token && Boolean(state.admin);
/** A handler that shows a failure and keeps its button off while it works. */
const act = (work) => async (ev) => {
  const button = ev?.currentTarget?.tagName === 'BUTTON' ? ev.currentTarget : null;
  if (button) button.disabled = true;
  try { await work(ev); } catch (e) { complain(e); } finally { if (button) button.disabled = false; }
};
const STYLES = { '': 'quiet', go: 'primary', bad: 'danger', small: 'quiet small', 'small go': 'primary small' };
const button = (label, onclick, style = '', more = {}) => h('button', { type: 'button', class: STYLES[style], onclick, ...more }, label);
const iconButton = (name, label, title, onclick, more = {}) => h('button', { type: 'button', class: 'iconbtn', title, 'aria-label': label, onclick, ...more }, icon(name));
const bkDo = (action, more) => act(async () => { await bk(action, more); await load(); });
const say = (key) => toast(() => t(key));

export async function viewBackups(now) {
  token = now;
  page.main.append(head('backups', () => t('bk_about')), h('div', { class: 'wide', id: 'backups' }));
  data = null;
  await load();
}
hooks.language = () => { if (data && here() && document.getElementById('backups')) draw(); };

export function badge(problem) {
  const link = document.querySelector('nav.main a[data-section=backups]');
  if (!link) return;
  link.classList.toggle('problem', problem);
  problem ? link.setAttribute('aria-description', t('bk_problem')) : link.removeAttribute('aria-description');
}
/** Marks the menu when the last backup or check failed. */
export const lookForProblem = () => { if (state.admin && !document.hidden) call('backup_job', { background: true }).then((d) => badge(d.problem)).catch(() => {}); };

async function load() {
  const d = await bk('status');
  badge(d.problem);
  if (!here()) return;
  data = d;
  draw();
  const j = data.job;
  if (j.running) following = j.id; else if (following && (following === -1 || following === j.id)) { following = 0; return ended(j); }
  watch();
}
/** Draws the page again and keeps the focus where it was. */
function draw() {
  const box = document.getElementById('backups');
  if (!box) return;
  const mark = box.contains(document.activeElement) && document.activeElement.dataset.focus;
  box.replaceChildren(...[hero(), planPanel(), places(), trials(), sent()].filter(Boolean));
  if (mark) box.querySelector(`[data-focus="${CSS.escape(mark)}"]`)?.focus({ preventScroll: true });
  relabel();
}
/** Follows a running work and draws only its progress, so that nobody is disturbed while typing. */
function watch() {
  clearTimeout(timer);
  if (!data?.job.running) return;
  timer = setTimeout(async () => {
    if (!here()) return;
    const kind = data.job.kind;
    try {
      const { job } = await call('backup_job', { background: true });
      if (!here()) return;
      data.job = job;
      document.getElementById('backup-job')?.replaceChildren(progress(job));
      if (!job.running) { if (following === job.id) { following = 0; await ended(job); } return; }
    } catch (e) {
      if (!state.admin) { if (kind === 'restore') say('bk_restored_login'); return; } // a restore signs everybody out at its end
    }
    watch();
  }, 1000);
}
async function ended(j) {
  const w = waiting; waiting = null;
  if (j.ok) { const key = { run: 'bk_run_good', check: 'bk_check_good', restore: 'bk_restored' }[j.kind]; if (key) say(key); } else toast(() => errorText(j), true);
  try { await load(); } catch (e) { complain(e); }
  w?.(j);
}
/** Starts a work and waits for its end. */
async function job(action, more) {
  await bk(action, more);
  const end = new Promise((r) => { waiting = r; });
  following = -1;
  await load();
  return end;
}
function progress(j) {
  const part = j.whole ? Math.max(6, (j.done - .5) / j.whole * 100) : 6, bar = h('i');
  bar.style.width = part + '%';
  return h('div', { class: 'working' }, h('p', { role: 'status' }, h('b', {}, j.step ? t('bks_' + j.step, { 0: j.what }) : t('bk_working')), j.whole ? h('span', {}, t('bk_step', { 0: j.done, 1: j.whole })) : null), h('div', { class: 'gauge busybar' }, bar));
}

/* ---------- small helpers ---------- */
const clickLink = (props) => { const a = h('a', props); document.body.append(a); a.click(); a.remove(); };
function save(name, text) {
  const url = URL.createObjectURL(new Blob([text]));
  clickLink({ href: url, download: name });
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
const download = (j) => { if (j.ok && j.token) clickLink({ href: 'api.php?file=' + j.token, download: j.file }); };
const pick = (accept, use) => { const i = h('input', { type: 'file', accept, onchange: () => { if (i.files[0]) act(() => use(i.files[0]))(); } }); i.click(); };
async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast(() => t('copied')); } catch { toast(() => t('bk_copy_failed'), true); }
}
const copyable = (value) => h('div', { class: 'copyable' }, h('code', {}, value), button(t('copy'), () => copy(value), 'small'));
/** A password with the button that shows it. */
const secret = (name, label, props = {}) => field(name, () => t(label), { type: 'password', autocomplete: 'off', maxlength: 200, ...props });

/** A dialog in the middle with its own contents. build(close, draw) gives [title, body, foot]. */
function panel(build) {
  const d = h('dialog', { class: 'editor' });
  const close = () => d.close();
  const redraw = () => {
    const top = d.children[1]?.scrollTop ?? 0, mark = d.contains(document.activeElement) && document.activeElement.dataset.focus;
    const [title, body, foot] = build(close, redraw);
    d.setAttribute('aria-label', title);
    d.replaceChildren(h('header', {}, h('h2', {}, title), iconButton('close', t('close'), t('close'), close)), h('div', { class: 'body' }, body), ...(foot ? [h('footer', {}, foot)] : []));
    d.children[1].scrollTop = top;
    if (mark) d.querySelector(`[data-focus="${CSS.escape(mark)}"]`)?.focus({ preventScroll: true });
    relabel();
  };
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  redraw(); d.showModal();
  return { dialog: d, draw: redraw, close };
}
/** A question. Gives the values of its fields, null when it was closed. check returns a text when they are wrong. */
function ask({ title, help, ok, bad, wide, fields, check }) {
  return new Promise((done) => {
    let result = null;
    const error = h('p', { class: 'error', role: 'alert' });
    const d = h('dialog', { class: 'editor ask' + (wide ? '' : ' slim'), 'aria-label': title, onclose: () => { d.remove(); done(result); } },
      h('form', { onsubmit: (ev) => {
        ev.preventDefault();
        const v = Object.fromEntries(new FormData(ev.target)), wrong = check?.(v);
        if (wrong) { error.textContent = wrong; return; }
        result = v; d.close();
      } }, h('header', {}, h('h2', {}, title)), h('div', { class: 'body' }, help ? h('p', { class: 'lead' }, help) : null, fields, error),
      h('footer', {}, h('button', { type: 'button', class: 'quiet', onclick: () => d.close() }, t('cancel')), h('button', { class: bad ? 'danger' : 'primary' }, ok))));
    document.body.append(d); relabel(); d.showModal();
    d.querySelector('.body input, .body textarea')?.focus();
  });
}

/* ---------- the page ---------- */
function hero() {
  const b = data, j = b.job, last = b.runs[0], tried = b.trials[0], on = b.targets.filter((x) => x.enabled).length, busy = j.running;
  const ready = b.hasPassword && on > 0;
  const [led, title] = !b.hasPassword ? ['amber', 'bk_need_password'] : !on ? ['amber', 'bk_need_place'] : !last ? ['amber', 'bk_never'] : runOk(last) ? ['on', 'bk_good'] : ['red', last.error ? 'bk_bad' : 'bk_partly'];
  const fact = (label, value, tone) => h('div', {}, h('dt', {}, t(label)), h('dd', { class: tone ?? null }, value));
  const restored = j.kind === 'restore' && !busy && (j.error || j.notes?.length);
  return h('section', { class: 'panel hero' },
    h('div', { class: 'herohead' }, h('i', { class: 'led ' + led }), h('h2', {}, t(title))),
    last?.error && ready ? h('p', { class: 'bad' }, errorText(last)) : null,
    h('dl', {},
      fact('bk_last', last ? when(last.time) + (last.size ? ', ' + bytes(last.size) : '') : t('bk_not_yet')),
      fact('bk_next', b.next ? when(b.next) : t('bk_no_plan'), b.settings.plan.every === 'off' ? 'warn' : null),
      fact('bk_locked', t(b.hasPassword ? 'bk_locked_yes' : 'bk_locked_no'), b.hasPassword ? 'good' : 'bad'),
      fact('bk_places', t('bk_places_on', { 0: on, 1: b.targets.length })),
      fact('bk_tried', tried ? t(tried.ok ? 'bk_ok' : 'bk_not_ok') + ', ' + when(tried.time) : t('bk_not_yet'), tried ? (tried.ok ? 'good' : 'bad') : null)),
    restored ? h('div', { class: 'remark' + (j.error ? ' bad' : '') }, h('b', {}, t(j.error ? 'bk_restore_failed' : 'bk_notes')), j.error ? h('p', {}, errorText(j)) : h('ul', { lang: 'en' }, j.notes.map((n) => h('li', {}, n)))) : null,
    h('div', { id: 'backup-job' }, busy ? progress(j) : null),
    h('div', { class: 'row' },
      button(t('bk_now'), act(() => job('run')), 'go', { disabled: busy || !ready, 'data-focus': 'now' }),
      button(t('bk_try_newest'), act(() => job('check')), '', { disabled: busy || !ready, 'data-focus': 'try' }),
      button(t('bk_here'), act(async () => download(await job('make'))), '', { disabled: busy || !b.hasPassword, 'data-focus': 'here' }),
      button(t('bk_from_file'), fromFile, '', { disabled: busy, 'data-focus': 'file' }),
      button(t('bk_guide'), act(guide), '', { 'data-focus': 'guide' })));
}

/** When, how many and the password. Every change is saved at once. */
function planPanel() {
  const b = data, s = b.settings, p = s.plan;
  const change = (values) => act(async () => { try { await bk('settings', { settings: { ...s, ...values } }); say('bk_saved'); } finally { await load(); } })();
  const plan = (values) => change({ plan: { ...p, ...values } });
  const choose = (id, label, value, options, set, hint) => { const f = field(id, () => t(label), { options, value: String(value), 'data-focus': 'p-' + id }, hint ? () => t(hint) : null); f.input.addEventListener('change', () => set(f.input.value)); return f; };
  const number = (id, label, value, min, max, set, hint) => { const f = field(id, () => t(label), { type: 'number', min, max, required: true, value, 'data-focus': 'p-' + id }, () => t(hint)); f.input.addEventListener('change', () => { if (f.input.reportValidity()) set(Number(f.input.value)); }); return f; };
  const weekday = (d) => new Intl.DateTimeFormat(lang, { weekday: 'long', timeZone: 'UTC' }).format(Date.UTC(2023, 0, 1 + d));
  let time = null;
  if (p.every !== 'off') {
    time = field('time', () => t('bk_time'), { type: 'time', required: true, value: p.time, 'data-focus': 'p-time' }, () => t('bk_zone', { 0: b.now, 1: b.zone }));
    time.input.addEventListener('change', () => { if (time.input.value) plan({ time: time.input.value.slice(0, 5) }); });
  }
  return h('section', { class: 'panel' }, h('h2', {}, t('bk_when')), h('div', { class: 'duo' },
    choose('every', 'bk_every', p.every, [['off', () => t('bk_off')], ['day', () => t('bk_day')], ['week', () => t('bk_week')]], (v) => plan({ every: v }), 'bk_every_help'),
    p.every === 'week' ? choose('day', 'bk_weekday', p.day, [1, 2, 3, 4, 5, 6, 0].map((d) => [String(d), () => weekday(d)]), (v) => plan({ day: Number(v) })) : null,
    time,
    number('keep', 'bk_keep', s.keep, 1, 1000, (v) => change({ keep: v }), 'bk_keep_help'),
    number('days', 'bk_days', s.keepDays, 0, 3650, (v) => change({ keepDays: v }), 'bk_days_help'),
    choose('verify', 'bk_verify', s.verify, [['off', () => t('bk_off')], ['after', () => t('bk_verify_after')], ['week', () => t('bk_verify_week')]], (v) => change({ verify: v }), 'bk_verify_help'),
    h('div', { class: 'field' }, h('b', {}, t('bk_files')), h('div', {}, onOff(s.files, t('bk_files'), (v) => change({ files: v }), 'p-files')), h('p', { class: 'hint' }, t('bk_files_help', { 0: b.roots.join(', ') || '–' }))),
    h('div', { class: 'field' }, h('b', {}, t('bk_password')), h('div', { class: 'inline' }, h('span', { class: b.hasPassword ? 'good' : 'bad' }, t(b.hasPassword ? 'bk_password_set' : 'bk_password_none')), button(t(b.hasPassword ? 'bk_change' : 'bk_set'), act(setPassword), b.hasPassword ? 'small' : 'small go', { 'data-focus': 'p-pw' })), h('p', { class: 'hint' }, t('bk_password_help')))));
}
const onOff = (on, label, set, focus) => h('label', { class: 'switch' }, h('input', { type: 'checkbox', role: 'switch', checked: on, 'aria-label': label, 'data-focus': focus, onchange: (e) => set(e.target.checked) }), h('span'));
async function setPassword() {
  const first = secret('password', 'password', { minlength: 10, required: true, autocomplete: 'new-password' }), again = secret('again', 'bk_again', { required: true, autocomplete: 'new-password' });
  const strong = act(async () => {
    const p = randomPassword();
    for (const f of [first, again]) { f.input.value = p; f.input.type = 'text'; }
    relabel(); await copy(p);
  });
  const v = await ask({ title: t('bk_password'), help: t('bk_password_ask'), ok: t('save'), check: (x) => x.password === x.again ? null : t('e_mismatch'), fields: [first, again, h('div', {}, button(t('bk_strong'), strong))] });
  if (!v) return;
  await bk('password', { password: v.password });
  say('bk_password_saved'); await load();
}

function trials() {
  const list = data.trials;
  if (!list.length) return null;
  return h('section', {}, h('div', { class: 'subhead' }, h('h2', {}, t('bk_trials')), button(t('bk_clear'), bkDo('forget', { name: 'trials' }), 'small', { 'data-focus': 'clear-t' })),
    h('div', { class: 'panel trials' }, list.map((x) => h('details', { open: !x.ok && x === list[0] },
      h('summary', {}, h('b', { class: x.ok ? 'good' : 'bad' }, t(x.ok ? 'bk_ok' : 'bk_not_ok')), h('span', { class: 'mono' }, x.file || '–'), h('span', { class: 'soft' }, [x.target, when(x.time), who(x.by)].filter(Boolean).join(', '))),
      h('ul', {}, x.checks.map((c) => h('li', { class: c.ok ? null : 'bad' }, icon(c.ok ? 'check' : 'close'), h('span', {}, t('bkc_' + c.what), c.detail ? h('span', { class: 'soft' }, ' ' + (c.ok ? c.detail : checkDetail(c.detail))) : null))))))));
}
function checkDetail(text) {
  const [, code, detail] = /^(\w+):?\s*([^]*)$/.exec(text) ?? [];
  return code && t('e_' + code) !== 'e_' + code ? errorText({ error: code, detail }) : text;
}

function sent() {
  const runs = data.runs;
  return h('section', {}, h('div', { class: 'subhead' }, h('h2', {}, t('bk_sent')), runs.length ? button(t('bk_clear'), bkDo('forget', { name: 'runs' }), 'small', { 'data-focus': 'clear-r' }) : null),
    !runs.length ? h('p', { class: 'empty' }, t('bk_nothing_yet')) : h('div', { class: 'scroll runs', tabindex: '0' }, h('table', {},
      h('thead', {}, h('tr', {}, ['thWhen', 'thFile', 'thSize', 'bk_reached', 'thAdmin'].map((k) => h('th', { scope: 'col', class: k === 'thSize' ? 'n' : null }, t(k))), h('th', { scope: 'col', 'aria-label': t('bk_remove') }))),
      h('tbody', {}, runs.map((r) => h('tr', {}, h('td', { class: 'nowrap' }, when(r.time)),
        h('td', {}, r.file ? h('span', { class: 'mono' }, r.file) : null, r.skipped?.length ? h('p', { class: 'hint warn', title: r.skipped.join('\n') }, t('bk_skipped', { 0: r.skipped.slice(0, 3).join(', ') })) : null, r.error ? h('p', { class: 'bad' }, errorText(r)) : null),
        h('td', { class: 'n nowrap' }, r.size ? bytes(r.size) : '–'),
        h('td', {}, h('div', { class: 'tags' }, r.targets.map((x) => h('span', { class: 'tag ' + (x.error ? 'bad' : 'good') }, icon(x.error ? 'close' : 'check'), x.name))), r.targets.filter((x) => x.error || x.old).map((x) => h('p', { class: 'hint ' + (x.error ? 'bad' : 'warn') }, `${x.name}: ${x.error ? errorText(x) : t('bk_old_stay', { 0: x.old })}`))),
        h('td', {}, who(r.by)), h('td', { class: 'n' }, iconButton('close', t('bk_remove'), t('bk_remove'), bkDo('forget', { name: 'runs', entry: r.id }), { 'data-focus': 'r' + r.id }))))))));
}

/* ---------- places ---------- */
function address(x) {
  if (x.kind === 'folder') return x.path;
  const port = x.port === data.ports[x.kind] ? '' : ':' + x.port;
  if (x.kind === 'smb') return `\\\\${x.host}${port}\\${x.share}${x.path ? '\\' + x.path.replace(/^[/\\]+/, '').replaceAll('/', '\\') : ''}`;
  return `${x.user ? x.user + '@' : ''}${x.host}${port}${x.path ? (x.path.startsWith('/') ? '' : '/') + x.path : ''}`;
}
function placeTags(x) {
  const tag = (label, tone = '') => h('span', { class: 'tag ' + tone }, t(label)), out = [];
  if (x.kind === 'folder') return [tag('bkt_here', 'warn')];
  if (x.hasPassword) out.push(tag('password'));
  if (x.hasKey) out.push(tag('bkt_key'));
  if (x.kind === 'sftp' || x.kind === 'scp') out.push(x.hostKeyPrint ? tag('bkt_host_ok', 'good') : tag('bkt_host_no', 'bad'));
  if (x.kind === 'ftp') out.push(tag('bkt_plain', 'warn'));
  if (x.kind === 'ftps') out.push(tag({ system: 'bkt_tls', ca: 'bkt_tls_ca', pin: 'bkt_tls_pin', none: 'bkt_tls_none' }[x.tlsCheck], x.tlsCheck === 'none' ? 'bad' : 'good'));
  if (x.hasClientKey) out.push(tag('bkt_client'));
  if (x.kind === 'smb') out.push(x.smbEncrypt ? tag('bkt_smb', 'good') : tag('bkt_plain', 'warn'));
  return out;
}
function placeCard(x) {
  const r = x.last;
  return h('li', { class: 'place' + (x.enabled ? '' : ' off') },
    h('div', { class: 'placehead' }, kindIcon(x.kind), h('div', {}, h('h3', {}, x.name), h('p', {}, kindName(x.kind))), onOff(x.enabled, `${t('bk_enabled')}: ${x.name}`, () => bkDo('switch', { id: x.id })(), 's' + x.id)),
    h('p', { class: 'mono soft' }, address(x)), h('div', { class: 'tags' }, placeTags(x)),
    !r ? h('p', { class: 'hint' }, t('bk_nothing_sent')) : r.error ? h('p', { class: 'hint bad' }, `${when(r.time)}: ${errorText(r)}`) : h('p', { class: 'hint good' }, `${when(r.time)}, ${bytes(r.size)}`),
    x.kind === 'smb' && !data.smb ? h('div', { class: 'remark bad' }, errorText({ error: 'bak_tool', detail: 'samba-client' })) : null,
    h('div', { class: 'row' }, button(t('bk_try'), act(() => tryPlace(x)), 'small', { 'data-focus': 't' + x.id }), button(t('edit'), () => editor(x), 'small', { 'data-focus': 'e' + x.id }), button(t('bk_there'), act(() => there(x)), 'small', { 'data-focus': 'l' + x.id, disabled: data.job.running }),
      iconButton('trash', `${t('bk_remove')}: ${x.name}`, t('bk_remove'), act(async () => {
        if (await ask({ title: t('bk_remove_ask', { 0: x.name }), help: t('bk_remove_help'), ok: t('bk_remove'), bad: true })) { await bk('delete', { id: x.id }); await load(); }
      }), { 'data-focus': 'd' + x.id })));
}
function places() {
  const list = data.targets, on = list.filter((x) => x.enabled);
  return h('section', {}, h('div', { class: 'subhead' }, h('h2', {}, t('bk_where')), button(t('bk_add'), addPlace, list.length ? 'small' : 'small go', { 'data-focus': 'add' })),
    list.length ? h('ul', { class: 'places' }, list.map(placeCard)) : h('p', { class: 'empty' }, t('bk_no_places')),
    on.length && on.every((x) => x.kind === 'folder') ? h('div', { class: 'remark' }, t('bk_only_here')) : null);
}
function addPlace() {
  panel((close) => [t('bk_add'), h('div', { class: 'kinds' }, Object.keys(KINDS).map((k) => h('button', { type: 'button', onclick: () => {
    close();
    editor({ kind: k, name: '', enabled: true, path: k === 'folder' ? data.folder : '', host: '', port: data.ports[k] ?? 0, user: '', passive: true, tlsCheck: 'system', smbEncrypt: true });
  } }, kindIcon(k), h('span', {}, h('b', {}, kindName(k)), h('small', {}, t('bkk_' + k))))))]);
}
function triedNote(r) {
  if (r.works) return h('div', { class: 'remark good', role: 'status' }, h('b', {}, t('bk_try_good')), ' ', t('bk_try_good_help'));
  if (r.hostKey) return null;
  return h('div', { class: 'remark bad', role: 'status' }, h('b', {}, t('bk_try_bad')), ' ', errorText(r), r.steps?.length ? h('p', { class: 'hint' }, t('bk_try_steps', { 0: r.steps.map((s) => t('bkx_' + s)).join(', ') })) : null);
}
async function tryPlace(x) {
  say('bk_working');
  const { result } = await bk('try', { id: x.id });
  if (result.works) toast(() => `${x.name}: ${t('bk_try_good')}`); else editor(x, result); // everything needed to put it right is there
}
/** The editor of one place. The keys belong to a saved place, so their buttons save it first. */
function editor(x, tried = null) {
  const f = { ...x, newPassword: null };
  let result = tried;
  const values = () => ({ ...f, port: Number(f.port) || 0, newPassword: f.newPassword || null });
  const take = (v) => { const p = f.newPassword; Object.assign(f, v, { newPassword: p }); };
  const store = async () => { const v = (await bk('save', { id: f.id ?? '', target: values() })).target; f.newPassword = null; take(v); await load(); };
  const test = async () => { result = (await bk('try', { id: f.id ?? '', target: values() })).result; };
  const ed = panel((close, redraw) => {
    const ssh = f.kind === 'sftp' || f.kind === 'scp', ftp = f.kind === 'ftp' || f.kind === 'ftps';
    const text = (key, props = {}, hint = null, label = 'bf_' + key) => { const b = field(key, () => t(label), { value: String(f[key] ?? ''), 'data-focus': 'e-' + key, ...props }, hint ? () => t(hint) : null); b.input.addEventListener('input', () => { f[key] = b.input.value; }); return b; };
    const area = (key, placeholder) => h('label', { class: 'field' }, h('b', {}, t('bf_' + key)), h('textarea', { spellcheck: 'false', placeholder, value: f[key] ?? '', 'data-focus': 'e-' + key, oninput: (e) => { f[key] = e.target.value; } }));
    const check = (key, label) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: Boolean(f[key]), 'data-focus': 'e-' + key, onchange: (e) => { f[key] = e.target.checked; if (key === 'implicit') f.port = f.implicit ? 990 : 21; redraw(); } }), h('span', {}, t(label)));
    const part = (title, ...kids) => h('section', {}, h('h3', {}, t(title)), kids);
    const doIt = (action, before) => act(async () => {
      const extra = before ? await before() : {};
      if (!extra) return;
      await store(); take((await bk(action, { id: f.id, ...(extra === true ? {} : extra) })).target); await load(); redraw();
    });
    const attempt = act(async () => { say('bk_working'); await test(); redraw(); ed.dialog.children[1].scrollTop = 0; });
    const trust = act(async () => { await store(); take((await bk('host_trust', { id: f.id, text: result.hostKey })).target); await test(); await load(); redraw(); });
    const ownText = (title, help, accept) => async () => {
      const box = h('textarea', { name: 'text', required: true, spellcheck: 'false', autocomplete: 'off', 'aria-label': t(title) });
      const read = async (file) => { const raw = new Uint8Array(await file.arrayBuffer()), s = new TextDecoder().decode(raw); box.value = s.includes('-----BEGIN') ? s : btoa(String.fromCharCode(...raw.slice(0, 30000))); };
      const v = await ask({ title: t(title), help: t(help), ok: t('save'), wide: true, fields: [box, h('div', {}, button(t('bk_choose_file'), () => pick(accept, read))), secret('password', 'bk_key_password')] });
      return v && { text: v.text, password: v.password };
    };
    const body = [];
    if (result) body.push(triedNote(result));
    if (result?.hostKey) body.push(h('div', { class: 'remark' }, h('b', {}, t('bk_host_new')), h('p', { class: 'mono' }, result.hostKey), h('p', {}, t('bk_host_help')), h('div', { class: 'row' }, button(t('bk_host_trust'), trust, 'go', { 'data-focus': 'e-trust' }))));
    if (result?.pin && result.cert && !result.works && ['bak_cert', 'bak_pin'].includes(result.error)) body.push(h('div', { class: 'remark' }, h('b', {}, t('bk_cert_seen')), h('p', {}, `${result.cert.subject}, ${t('bk_until', { 0: when(result.cert.until) })}`), h('p', { class: 'mono' }, result.pin), h('p', {}, t('bk_cert_help')),
      h('div', { class: 'row' }, button(t('bk_cert_trust'), act(async () => { f.tlsCheck = 'pin'; f.pin = result.pin; await test(); redraw(); }), 'go', { 'data-focus': 'e-pinit' }))));
    if (result?.error === 'bak_host_key' && f.id) body.push(h('div', { class: 'row' }, button(t('bk_host_forget'), doIt('host_forget'), 'bad', { 'data-focus': 'e-hostf' })));
    body.push(h('section', { class: 'duo' }, text('name', { maxlength: 80, placeholder: kindName(f.kind) }), h('div', { class: 'field' }, h('b', {}, t('bk_enabled')), h('div', {}, onOff(f.enabled, t('bk_enabled'), (v) => { f.enabled = v; }, 'e-on')))));
    if (f.kind === 'folder') body.push(part('bk_place', text('path', { placeholder: data.folder }, 'bk_folder_help'), h('div', { class: 'remark' }, t('bk_folder_warn'))));
    else {
      body.push(part('bk_place', h('div', { class: 'duo' }, text('host', { placeholder: 'backup.example.net', autocapitalize: 'none' }), text('port', { type: 'number', min: 1, max: 65535 }), f.kind === 'smb' ? text('share') : null, text('path', {}, f.kind === 'smb' ? 'bk_path_smb' : 'bk_path_help')),
        ftp ? check('passive', 'bk_passive') : null, f.kind === 'ftps' ? check('implicit', 'bk_implicit') : null, f.kind === 'smb' ? check('smbEncrypt', 'bk_smb_encrypt') : null, f.kind === 'ftp' ? h('div', { class: 'remark' }, t('bk_ftp_warn')) : null));
      const pw = secret('newPassword', 'password', { autocomplete: 'new-password', maxlength: 500, value: f.newPassword ?? '', placeholder: t(f.hasPassword ? 'bk_password_keep' : 'bk_password_none'), 'data-focus': 'e-pw' });
      pw.input.addEventListener('input', () => { f.newPassword = pw.input.value; });
      body.push(part('bk_login', ssh ? h('p', { class: 'soft' }, t('bk_login_ssh')) : null, h('div', { class: 'duo' }, text('user', { autocapitalize: 'none' }), pw, f.kind === 'smb' ? text('domain', {}, 'bk_domain_help') : null)));
    }
    if (ssh) {
      body.push(part('bk_ssh_key', h('p', { class: 'soft' }, t('bk_ssh_key_help')), h('div', { class: 'row' },
        button(t('bk_key_new'), doIt('key_new', async () => !f.hasKey || await ask({ title: t('bk_key_new_ask'), help: t('bk_key_new_help'), ok: t('bk_key_new') }) !== null), f.hasKey ? '' : 'go', { 'data-focus': 'e-knew' }), button(t('bk_key_own'), doIt('key_own', ownText('bk_key_own', 'bk_key_own_help', ''))),
        f.hasKey ? button(t('bk_download'), act(async () => save('FTPAdmin-backup.key', (await bk('key_get', { id: f.id })).text))) : null, f.hasKey ? button(t('bk_forget'), doIt('key_forget'), 'bad') : null),
      f.pub ? [h('p', { class: 'hint' }, t('bk_pub')), copyable(f.pub), h('p', { class: 'hint' }, t('bk_pub_command', { 0: f.user })), copyable(`mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '${f.pub}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`)] : null,
      f.hasKey ? h('details', { open: Boolean(f.sshCert) }, h('summary', {}, t('bk_ssh_cert')), area('sshCert', 'ssh-ed25519-cert-v01@openssh.com AAAA…')) : null));
      body.push(part('bk_host_key', h('p', { class: 'soft' }, t('bk_host_key_help')), f.hostKeyPrint ? [copyable(f.hostKeyPrint), h('div', { class: 'inline' }, h('span', { class: 'good' }, t('bkt_host_ok')), button(t('bk_forget'), doIt('host_forget'), 'bad'))] : h('p', { class: 'warn' }, t('bk_host_none'))));
    }
    if (f.kind === 'ftps') {
      const how = field('tlsCheck', () => t('bk_tls_check'), { options: ['system', 'ca', 'pin', 'none'].map((v) => [v, () => t('bk_tls_' + v)]), value: f.tlsCheck, 'data-focus': 'e-tls' });
      how.input.addEventListener('change', () => { f.tlsCheck = how.input.value; redraw(); });
      body.push(part('bk_tls', how, f.tlsCheck === 'ca' ? area('ca', '-----BEGIN CERTIFICATE-----') : null, f.tlsCheck === 'pin' ? text('pin', {}, 'bk_pin_help') : null, f.tlsCheck === 'none' ? h('div', { class: 'remark bad' }, t('bk_tls_none_warn')) : null));
      body.push(part('bk_client_cert', h('p', { class: 'soft' }, t('bk_client_help')), h('div', { class: 'row' }, button(t('bk_cert_new'), doIt('cert_new')), button(t('bk_cert_own'), doIt('cert_own', ownText('bk_cert_own', 'bk_cert_own_help', '.pem,.crt,.pfx,.p12'))),
        f.hasClientKey ? button(t('bk_download'), () => save('FTPAdmin-backup.crt', f.clientCert)) : null, f.hasClientKey ? button(t('bk_forget'), doIt('cert_forget'), 'bad') : null),
      f.clientCertInfo ? h('p', { class: 'good' }, `${f.clientCertInfo.subject}, ${t('bk_until', { 0: when(f.clientCertInfo.until) })}`) : null));
    }
    return [f.name || kindName(f.kind), body.filter(Boolean), [button(t('close'), close), button(t('bk_try'), attempt, '', { 'data-focus': 'e-try' }), button(t('save'), act(async () => { await store(); say('bk_saved'); close(); }), 'go', { 'data-focus': 'e-save' })]];
  });
}
async function there(x) {
  say('bk_working');
  let list = (await bk('list', { id: x.id })).files;
  panel((close, redraw) => [t('bk_there_at', { 0: x.name }), !list.length ? h('p', { class: 'empty' }, t('bk_none_there')) : h('ul', { class: 'stored' }, list.map((b) => h('li', {},
    h('div', {}, h('p', { class: 'mono' }, b.name), h('p', { class: 'hint' }, `${when(b.time)}, ${bytes(b.size)}`), b.mine ? null : h('span', { class: 'tag warn' }, t('bk_other_server', { 0: b.host }))),
    h('div', { class: 'inline' }, button(t('bk_download'), act(async () => { close(); download(await job('fetch', { id: x.id, name: b.name })); }), 'small'), button(t('bk_try'), act(async () => { close(); await job('check', { id: x.id, name: b.name }); }), 'small'),
      button(t('bk_restore'), act(async () => { close(); const j = await job('fetch', { id: x.id, name: b.name }); if (j.ok) await restore(j.token, b.name); }), 'small'),
      iconButton('trash', `${t('bk_delete')}: ${b.name}`, t('bk_delete'), act(async () => {
        if (await ask({ title: t('bk_delete_ask', { 0: b.name }), help: t('bk_delete_help'), ok: t('bk_delete'), bad: true })) { await bk('remove', { id: x.id, name: b.name }); list = list.filter((o) => o !== b); redraw(); }
      }))))))]);
}

/* ---------- restore ---------- */
function fromFile() {
  pick('.enc', async (file) => {
    const { token: name } = await bk('upload', { size: file.size }), part = 4 * 1048576;
    for (let at = 0; at < file.size; at += part) { // in parts, so that no limit of the web server gets in the way
      toast(() => t('bk_uploading', { 0: Math.floor(at / file.size * 100) }));
      let res;
      for (let i = 0; ; i++) {
        try { res = await fetch(`api.php?part=${name}&offset=${at}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-CSRF-Token': state.csrf }, body: file.slice(at, at + part) }); break; } catch (e) { if (i === 2) throw Object.assign(e, { key: 'network' }); }
      }
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(out.error), { key: out.error ?? 'server_error', detail: out.detail });
    }
    say('bks_open');
    await restore(name, file.name);
  });
}
async function restore(name, file) {
  let password = '', info = null;
  while (!info) {
    try { info = await bk('look', { token: name, password }); } catch (e) {
      if (e.key !== 'bak_wrong_password') throw e;
      const v = await ask({ title: t('bk_password'), help: t(password ? 'e_bak_wrong_password' : 'bk_password_other'), ok: t('bk_open'), fields: secret('password', 'password', { required: true }) });
      if (!v) return;
      password = v.password;
    }
  }
  const fact = (label, value) => h('div', {}, h('dt', {}, t(label)), h('dd', {}, value));
  const facts = h('dl', { class: 'duo' }, fact('bk_made', `${when(info.made)}, ${info.host}`), fact('bk_version', `FTPAdmin ${info.version}`), fact('bk_admins', String(info.admins)), fact('bk_accounts', String(info.accounts)),
    fact('bk_samba', info.samba === null ? t('bk_none') : t('bk_samba_users', { 0: info.samba })), fact('bk_restore_files', info.files === null ? t('bk_none') : `${bytes(info.bytes)}: ${info.roots.join(', ')}`));
  if (!info.signed) return void panel((close) => [t('bk_restore_ask'), [facts, h('div', { class: 'remark' }, h('p', {}, t('e_bak_foreign'))), copyable(`ftpadmin restore ${/^[\w.-]+$/.test(file) ? file : 'FILE'} --yes`)], [button(t('close'), close)]]);
  const line = (key) => h('label', { class: 'check' }, h('input', { type: 'checkbox', name: key, value: '1', checked: true }), h('span', {}, h('b', {}, t('bk_restore_' + key)), h('small', {}, t(`bk_restore_${key}_help`))));
  const v = await ask({ title: t('bk_restore_ask'), ok: t('bk_restore'), bad: true, wide: true, check: (d) => d.app || d.samba || d.files ? null : t('bk_restore_nothing'),
    fields: [facts, h('div', {}, line('app'), info.samba === null ? null : line('samba'), info.files === null ? null : line('files')), h('div', { class: 'remark' }, t('bk_restore_help', { 0: data.before }))] });
  if (v) await job('restore', { token: name, password, app: Boolean(v.app), samba: Boolean(v.samba), files: Boolean(v.files) });
}
async function guide() {
  const g = await bk('guide');
  panel((close) => [t('bk_guide'), h('pre', { lang: 'en', tabindex: '0' }, g.text), [button(t('close'), close), button(t('copy'), () => copy(g.text)), button(t('bk_download'), () => save(g.name, g.text), 'go')]]);
}
