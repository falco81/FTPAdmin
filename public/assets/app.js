import { dictionaries } from './i18n.js';

/* ---------- language, theme, formatting ---------- */
const root = document.documentElement;
const remember = (k, v) => { try { localStorage.setItem('ftpadmin.' + k, v); } catch { /* private mode */ } };
let lang = root.lang === 'cs' ? 'cs' : 'en';

function t(key, p = {}) {
  let s = dictionaries[lang][key] ?? dictionaries.en[key] ?? key;
  if (typeof s === 'object') s = s[new Intl.PluralRules(lang).select(p.n)] ?? s.other;
  return s.replace(/\{(\w+)\}/g, (_, k) => p[k] ?? '');
}
const num = (n, d = 0) => new Intl.NumberFormat(lang, { maximumFractionDigits: d }).format(n);
function bytes(n) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < 4) { n /= 1024; i++; }
  return num(n, n < 10 && i > 0 ? 1 : 0) + '\u00a0' + u[i];
}
const speed = (kb) => bytes(kb * 1024) + '/s';
const when = (s) => s ? new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(s * 1000) : '';
function duration(s) {
  if (s < 60) return num(s) + '\u00a0s';
  if (s < 3600) return num(Math.floor(s / 60)) + '\u00a0min';
  return num(Math.floor(s / 3600)) + '\u00a0h ' + num(Math.floor(s % 3600 / 60)) + '\u00a0min';
}

/* ---------- DOM helper: text only, never HTML strings ---------- */
const NS = 'http://www.w3.org/2000/svg';
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 't') live(e, 'text', v);
    else if (k === 'ta') for (const [a, f] of Object.entries(v)) live(e, a, f);
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'value' || k === 'checked' || k === 'disabled') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return e;
}
// Live texts re-evaluate in place on language change, so open forms keep their input.
function live(e, target, f) {
  (e._live ??= []).push([target, f]);
  e.dataset.live = '';
  apply(e, target, f);
}
function apply(e, target, f) { target === 'text' ? e.textContent = f() : e.setAttribute(target, f()); }
function relabel() {
  for (const e of document.querySelectorAll('[data-live]')) for (const [a, f] of e._live) apply(e, a, f);
  document.title = t('title');
}
const PATHS = {
  sun: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10M12 1.5v2.5M12 20v2.5M1.5 12H4M20 12h2.5M4.6 4.6l1.7 1.7M17.7 17.7l1.7 1.7M4.6 19.4l1.7-1.7M17.7 6.3l1.7-1.7',
  moon: 'M20.5 14.2A8.6 8.6 0 0 1 9.8 3.5a8.6 8.6 0 1 0 10.7 10.7z',
  close: 'M5 5l14 14M19 5L5 19', eye: 'M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12zM12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6',
  up: 'M12 19V5M6 11l6-6 6 6', down: 'M12 5v14M6 13l6 6 6-6', plus: 'M12 5v14M5 12h14',
};
function icon(name) {
  const s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.classList.add('icon');
  p.setAttribute('d', PATHS[name]); s.append(p);
  return s;
}

// Long paths wrap after a slash instead of mid-word.
const breakable = (p) => p.split(/(?<=\/)/).flatMap((x) => [x, document.createElement('wbr')]);

/* ---------- server ---------- */
const state = { csrf: '', admin: null, base: '', accounts: [], online: [], storage: null, query: '' };
class ServerError extends Error { constructor(key, field) { super(key); this.key = key; this.field = field; } }
async function call(action, data = {}) {
  let res, out;
  try {
    res = await fetch('api.php', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': state.csrf }, body: JSON.stringify({ ...data, action }) });
    out = await res.json();
  } catch { throw new ServerError('network'); }
  if (res.ok) return out;
  if (out.error === 'session_expired' && action !== 'session') {
    const was = state.admin;
    await openSession().catch(() => {});
    if (was || action === 'login') { closeSheet(true); showLogin(was ? 'session_expired' : 'bad_request'); }
  }
  throw new ServerError(out.error ?? 'server_error', out.field);
}
async function openSession() {
  const s = await call('session');
  state.csrf = s.csrf; state.admin = s.admin; state.base = s.base ?? '';
}
function toast(f, bad = false) {
  const e = h('div', { class: 'toast' + (bad ? ' bad' : ''), t: f });
  const box = document.getElementById('toasts');
  box.replaceChildren(e);
  if (box.showPopover) { if (box.matches(':popover-open')) box.hidePopover(); box.showPopover(); } // above an open sheet
  setTimeout(() => e.remove(), bad ? 8000 : 4500);
}
const complain = (e) => { if (e.key !== 'session_expired') toast(() => t('e_' + (e.key ?? 'server_error')), true); if (!(e instanceof ServerError)) console.error(e); };

/* ---------- shared controls ---------- */
const app = document.getElementById('app');
function langSwitch() {
  const b = (code, label) => h('button', { type: 'button', lang: code, 'aria-pressed': String(lang === code), 'data-lang': code, onclick: () => setLang(code) }, label);
  return h('div', { class: 'lang', role: 'group', ta: { 'aria-label': () => t('language') } }, b('en', 'English'), b('cs', 'Čeština'));
}
function setLang(code) {
  if (lang === code) return;
  lang = code; root.lang = code; remember('lang', code);
  relabel();
  for (const b of document.querySelectorAll('[data-lang]')) b.setAttribute('aria-pressed', String(b.dataset.lang === code));
}
function themeButton() {
  const label = () => t(root.dataset.theme === 'dark' ? 'themeToLight' : 'themeToDark');
  return h('button', { type: 'button', class: 'iconbtn theme', ta: { 'aria-label': label, title: label }, onclick: () => {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    remember('theme', root.dataset.theme); relabel();
  } }, icon('sun'), icon('moon'));
}
let fieldId = 0;
function field(name, label, props = {}, hint = null) {
  const id = 'f' + ++fieldId;
  const input = h('input', { id, name, type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': id + 'h ' + id + 'e', ...props });
  const error = h('p', { class: 'error', id: id + 'e', role: 'alert' });
  const box = h('div', { class: 'field' }, h('label', { for: id, t: label }), h('div', { class: 'inputrow' }, input, props.type === 'password' ? revealButton(input) : null), hint ? h('p', { class: 'hint', id: id + 'h', t: hint }) : null, error);
  box.input = input;
  box.fail = (key) => { error.replaceChildren(h('span', { t: () => t('e_' + key) })); input.setAttribute('aria-invalid', 'true'); input.focus(); };
  input.addEventListener('input', () => { error.replaceChildren(); input.removeAttribute('aria-invalid'); });
  return box;
}
function revealButton(input) {
  const label = () => t(input.type === 'text' ? 'hide' : 'show');
  return h('button', { type: 'button', class: 'iconbtn', ta: { 'aria-label': label, title: label }, onclick: () => {
    input.type = input.type === 'password' ? 'text' : 'password'; relabel();
  } }, icon('eye'));
}
async function busy(button, work) {
  button.disabled = true;
  try { return await work(); } finally { button.disabled = false; }
}

/* ---------- sign in: the form is the one bay pulled out of the rack ---------- */
function showLogin(message = null) {
  stopPolling(); state.admin = null;
  const name = field('name', () => t('adminName'), { autocomplete: 'username', required: true, autocapitalize: 'none', maxlength: 32 });
  const pass = field('password', () => t('password'), { type: 'password', autocomplete: 'current-password', required: true });
  const notice = h('p', { class: 'notice', role: 'alert' });
  const say = (k) => notice.replaceChildren(h('span', { t: () => t('e_' + k) }));
  if (message) say(message);
  const go = h('button', { class: 'primary', t: () => t('signIn') });
  const led = h('i', { class: 'led amber' });
  const form = h('form', { class: 'pulled', onsubmit: (ev) => {
    ev.preventDefault(); notice.replaceChildren(); led.className = 'led amber';
    busy(go, async () => {
      try {
        const s = await call('login', { name: name.input.value, password: pass.input.value });
        Object.assign(state, { csrf: s.csrf, admin: s.admin, base: s.base });
        led.className = 'led on'; showApp();
      } catch (e) { led.className = 'led red'; pass.input.value = ''; say(e.key ?? 'server_error'); pass.input.focus(); }
    });
  } }, h('div', { class: 'pulledhead' }, led, h('h1', { t: () => t('title') })), h('p', { class: 'lead', t: () => t('signInLead') }), name, pass, notice, go);
  const bay = () => h('div', { class: 'blank', 'aria-hidden': 'true' }, h('i', { class: 'led' }), h('span', { class: 'vents' }));
  app.className = 'login';
  app.replaceChildren(h('header', { class: 'corner' }, langSwitch(), themeButton()), h('main', { class: 'rack' }, bay(), bay(), form, bay(), bay(), bay()));
  relabel(); name.input.focus();
}

/* ---------- application frame ---------- */
const views = { accounts: viewAccounts, activity: viewActivity, history: viewHistory, settings: viewSettings };
let main, timer = null, viewToken = 0;
const stopPolling = () => { clearInterval(timer); timer = null; };
function showApp() {
  main = h('main', { id: 'main', tabindex: '-1' });
  app.className = 'shell';
  app.replaceChildren(
    h('header', { class: 'top' },
      h('a', { class: 'brand', href: '#accounts' }, h('span', { class: 'mark', 'aria-hidden': 'true' }, h('b'), h('b'), h('b')), h('span', { t: () => t('title') })),
      h('nav', {}, Object.keys(views).map((v) => h('a', { href: '#' + v, 'data-view': v, t: () => t(v) }))),
      h('div', { class: 'tools' }, langSwitch(), themeButton(), h('button', { type: 'button', class: 'quiet', t: () => t('signOut'), onclick: async () => {
        try { state.csrf = (await call('logout')).csrf; showLogin(); } catch (e) { complain(e); }
      } }))),
    main);
  route();
}
function route() {
  if (!state.admin) return;
  const v = views[location.hash.slice(1)] ? location.hash.slice(1) : 'accounts';
  for (const a of document.querySelectorAll('nav a')) a.dataset.view === v ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  stopPolling(); viewToken++;
  main.replaceChildren(); views[v](viewToken).catch(complain);
}
addEventListener('hashchange', route);
const fresh = (token) => token === viewToken && state.admin;
function poll(token, ms, load) {
  timer = setInterval(() => { if (!document.hidden && !document.querySelector('dialog[open]')) load(true).catch((e) => { if (fresh(token) && e.key !== 'network') complain(e); }); }, ms);
}

/* ---------- accounts ---------- */
let listBox;
async function viewAccounts(token) {
  const store = h('section', { class: 'store' });
  listBox = h('ul', { class: 'bays' });
  const count = h('p', { class: 'count', t: () => state.loaded ? t('count', { n: state.accounts.length, on: num(state.accounts.filter((a) => a.enabled).length) }) : '' });
  const find = h('input', { type: 'search', value: state.query, ta: { placeholder: () => t('search'), 'aria-label': () => t('search') }, oninput: () => { state.query = find.value; drawAccounts(); } });
  main.append(h('div', { class: 'head' }, h('div', {}, h('h1', { t: () => t('accounts') }), count), h('div', { class: 'actions' }, find, h('button', { type: 'button', class: 'primary', onclick: () => editAccount(null) }, icon('plus'), h('span', { t: () => t('addAccount') })))), store, h('div', { class: 'rackframe' }, listBox));
  const load = async (background = false) => {
    const d = await call('accounts', { background });
    if (!fresh(token)) return;
    Object.assign(state, { accounts: d.accounts, online: d.online, storage: d.storage, loaded: true });
    drawStorage(store); if (!background || !main.contains(document.activeElement) || document.activeElement === main) drawAccounts();
    relabel();
  };
  viewAccounts.reload = load;
  await load(); if (fresh(token)) poll(token, 10000, load);
}
function drawStorage(box) {
  const s = state.storage;
  if (!s) return box.replaceChildren();
  const used = s.total - s.free, pct = Math.round(used / s.total * 100);
  const bar = h('meter', { min: 0, max: 100, high: 90, value: pct, ta: { 'aria-label': () => t('storage', { used: bytes(used), total: bytes(s.total) }) } });
  box.replaceChildren(h('p', {}, h('span', { t: () => t('storage', { used: bytes(used), total: bytes(s.total) }) }), h('span', { t: () => t('storageFree', { free: bytes(s.free) }) })), bar);
}
const matches = (a) => (a.name + ' ' + a.dir + ' ' + a.note).toLowerCase().includes(state.query.trim().toLowerCase());
function drawAccounts() {
  const list = state.accounts.filter(matches);
  if (!state.accounts.length) return listBox.replaceChildren(h('li', { class: 'empty' }, h('h2', { t: () => t('emptyTitle') }), h('p', { t: () => t('emptyText') })));
  if (!list.length) { const q = state.query.trim(); return listBox.replaceChildren(h('li', { class: 'empty' }, h('p', { t: () => t('noMatch', { q }) }))); }
  listBox.replaceChildren(...list.map(bay));
}
function bay(a) {
  const online = state.online.includes(a.name);
  const fact = (label, ...v) => h('div', {}, h('dt', { t: () => t(label) }), h('dd', {}, v));
  const quota = () => [a.quotaMb ? bytes(a.quotaMb * 1048576) : null, a.quotaFiles ? t('files', { n: a.quotaFiles }).replace(String(a.quotaFiles), num(a.quotaFiles)) : null].filter(Boolean).join(', ') || t('noLimit');
  const rate = () => [a.up ? t('upShort', { v: speed(a.up) }) : null, a.down ? t('downShort', { v: speed(a.down) }) : null].filter(Boolean).join(', ') || t('noLimit');
  const sw = h('input', { type: 'checkbox', role: 'switch', checked: a.enabled, ta: { 'aria-label': () => t('enabledSwitch', { name: a.name }) }, onchange: async () => {
    const on = sw.checked; sw.disabled = true;
    try { await call('account_toggle', { name: a.name, enabled: on }); a.enabled = on; toast(() => t(on ? 'turnedOn' : 'turnedOff', { name: a.name })); }
    catch (e) { sw.checked = !on; complain(e); }
    sw.disabled = false; li.classList.toggle('off', !a.enabled); led.className = ledClass(); relabel();
  } });
  const ledClass = () => 'led ' + (!a.enabled ? '' : !a.passwordOk ? 'red' : online ? 'on live' : 'on');
  const led = h('i', { class: ledClass() });
  const li = h('li', { class: 'bay' + (a.enabled ? '' : ' off') }, led,
    h('div', { class: 'who' }, h('h2', {}, a.name), online ? h('p', { class: 'now', t: () => t('online') }) : null, a.note ? h('p', { class: 'note' }, a.note) : null, a.passwordOk ? null : h('p', { class: 'warn', t: () => t('needsPassword') })),
    h('dl', {}, fact('colFolder', h('span', {}, breakable(a.dir))), fact('colQuota', h('span', { t: quota })), fact('colSpeed', h('span', { t: rate })), fact('colFrom', h('span', { t: () => a.ip === '*' ? t('anywhere') : a.ip }))),
    h('label', { class: 'switch' }, sw, h('span')),
    h('button', { type: 'button', class: 'handle', 'data-edit': a.name, ta: { 'aria-label': () => t('editNamed', { name: a.name }) }, onclick: () => editAccount(a) }, h('span', { t: () => t('edit') })));
  return li;
}

/* ---------- side sheet ---------- */
let sheet = null;
function openSheet(...content) {
  closeSheet(true);
  const back = document.activeElement;
  sheet = h('dialog', { class: 'sheet', oncancel: (e) => { e.preventDefault(); closeSheet(); } }, ...content);
  sheet._back = back?.dataset?.edit;
  document.body.append(sheet); sheet.showModal();
}
function closeSheet(now = false) {
  if (!sheet) return;
  const s = sheet; sheet = null;
  const done = () => { s.close(); s.remove(); if (s._back) document.querySelector(`[data-edit="${CSS.escape(s._back)}"]`)?.focus(); };
  if (now || matchMedia('(prefers-reduced-motion: reduce)').matches) return done();
  s.classList.add('closing'); setTimeout(done, 160);
}
function randomPassword() {
  const abc = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789-_';
  let out = '';
  while (out.length < 20) for (const b of crypto.getRandomValues(new Uint8Array(32))) if (b < 232 && out.length < 20) out += abc[b % 58];
  return out;
}
function editAccount(a) {
  const create = !a;
  a ??= { name: '', enabled: true, dir: state.base + '/', up: 0, down: 0, note: '', ip: '*', quotaMb: 0, quotaFiles: 0 };
  const int = (name, label, v) => field(name, () => t(label), { type: 'number', min: 0, step: 1, inputmode: 'numeric', value: v, required: true });
  const f = {
    name: create ? field('name', () => t('fName'), { required: true, maxlength: 32, autocapitalize: 'none' }, () => t('fNameHint')) : null,
    password: field('password', () => t(create ? 'fPassword' : 'fNewPassword'), { type: 'password', autocomplete: 'new-password', required: create, maxlength: 128 }, () => t(create ? 'fPasswordHint' : 'fPasswordKeep')),
    dir: field('dir', () => t('fFolder'), { required: true, value: a.dir, maxlength: 255 }, () => t('fFolderHint', { base: state.base })),
    note: field('note', () => t('fNote'), { value: a.note, maxlength: 200 }),
    ip: field('ip', () => t('fIp'), { value: a.ip, required: true, maxlength: 45 }, () => t('fIpHint')),
    quotaMb: int('quotaMb', 'fQuota', a.quotaMb), quotaFiles: int('quotaFiles', 'fFiles', a.quotaFiles), up: int('up', 'fUp', a.up), down: int('down', 'fDown', a.down),
  };
  let nameTouched = false;
  f.dir.input.addEventListener('input', () => { nameTouched = true; });
  f.name?.input.addEventListener('input', () => { if (!nameTouched) f.dir.input.value = state.base + '/' + f.name.input.value; });
  const pw = f.password.input;
  f.password.append(h('div', { class: 'pwrow' },
    h('button', { type: 'button', class: 'quiet', t: () => t('generate'), onclick: () => { pw.value = randomPassword(); pw.type = 'text'; pw.dispatchEvent(new Event('input')); relabel(); } }),
    h('button', { type: 'button', class: 'quiet', t: () => t('copy'), onclick: async () => { if (!pw.value) return pw.focus(); try { await navigator.clipboard.writeText(pw.value); toast(() => t('copied')); } catch { pw.type = 'text'; pw.select(); } } })));
  const enabled = h('input', { type: 'checkbox', role: 'switch', checked: a.enabled });
  const save = h('button', { class: 'primary', t: () => t(create ? 'create' : 'save') });
  const form = h('form', { novalidate: true, onsubmit: (ev) => {
    ev.preventDefault();
    const data = { create, name: create ? f.name.input.value.trim() : a.name, password: pw.value, enabled: enabled.checked, dir: f.dir.input.value, note: f.note.input.value, ip: f.ip.input.value };
    for (const k of ['quotaMb', 'quotaFiles', 'up', 'down']) {
      const v = f[k].input.value.trim();
      if (!/^\d{1,10}$/.test(v)) return f[k].fail('number_invalid');
      data[k] = Number(v);
    }
    busy(save, async () => {
      try {
        await call('account_save', data);
        closeSheet(); toast(() => t(create ? 'savedNew' : 'saved', { name: data.name }));
        await viewAccounts.reload();
      } catch (e) { const box = f[e.field]; box && e.key !== 'session_expired' ? box.fail(e.key) : complain(e); }
    });
  } },
    h('header', {}, h('h2', { t: () => create ? t('newAccount') : t('editAccount', { name: a.name }) }), h('button', { type: 'button', class: 'iconbtn', ta: { 'aria-label': () => t('close') }, onclick: () => closeSheet() }, icon('close'))),
    h('div', { class: 'body' },
      h('label', { class: 'switch line' }, enabled, h('span'), h('em', { t: () => t('fEnabled') })),
      f.name, f.password, f.dir, f.note, f.ip,
      h('fieldset', {}, h('legend', { t: () => t('limits') }), h('p', { class: 'hint', t: () => t('zeroHint') }), h('div', { class: 'pair' }, f.quotaMb, f.quotaFiles, f.up, f.down)),
      create ? null : removeBox(a)),
    h('footer', {}, h('button', { type: 'button', class: 'quiet', t: () => t('cancel'), onclick: () => closeSheet() }), save));
  openSheet(form); relabel();
  (create ? f.name.input : f.password.input).focus();
}
function removeBox(a) {
  const box = h('div', { class: 'remove' });
  const ask = () => box.replaceChildren(h('button', { type: 'button', class: 'dangerlink', t: () => t('remove'), onclick: () => {
    const yes = h('button', { type: 'button', class: 'danger', t: () => t('confirmDeleteYes'), onclick: () => busy(yes, async () => {
      try { await call('account_delete', { name: a.name }); closeSheet(); toast(() => t('deleted', { name: a.name })); await viewAccounts.reload(); } catch (e) { complain(e); }
    }) });
    const no = h('button', { type: 'button', class: 'quiet', t: () => t('cancel'), onclick: () => { ask(); box.firstChild.focus(); } });
    box.replaceChildren(h('h3', { t: () => t('confirmDelete', { name: a.name }) }), h('p', { t: () => t('confirmDeleteText', { dir: a.dir }) }), h('div', { class: 'row' }, yes, no));
    no.focus(); box.scrollIntoView({ block: 'nearest' });
  } }));
  ask();
  return box;
}

/* ---------- activity ---------- */
function table(heads, rows) {
  return h('div', { class: 'scroll', tabindex: '0' }, h('table', {}, h('thead', {}, h('tr', {}, heads.map((k) => h('th', { scope: 'col', class: k === 'thSize' ? 'n' : null, t: () => t(k) })))), h('tbody', {}, rows)));
}
async function viewActivity(token) {
  const now = h('ul', { class: 'live' }), recent = h('div');
  main.append(h('div', { class: 'head' }, h('h1', { t: () => t('activity') })), h('section', {}, h('h2', { t: () => t('nowTitle') }), now), h('section', {}, h('h2', { t: () => t('recentTitle') }), recent));
  let last = '';
  const load = async (background = false) => {
    const d = await call('activity', { background });
    if (!fresh(token)) return;
    now.replaceChildren(...(d.sessions === null ? [h('li', { class: 'empty', t: () => t('unavailable') })] : d.sessions.length ? d.sessions.map((s) => h('li', {},
      h('i', { class: 'led on live' }), h('strong', {}, s.account),
      h('span', { class: 'what', t: () => t({ UL: 'stUL', DL: 'stDL', IDLE: 'stIDLE' }[s.state] ?? 'stOther', { file: s.file }) }),
      h('span', { class: 'sub', t: () => [s.host, t('since', { t: duration(s.seconds) }), s.speed ? speed(s.speed) : null, s.done ? bytes(s.done) : null].filter(Boolean).join(', ') }),
      s.percent !== null ? h('meter', { min: 0, max: 100, value: s.percent }) : null)) : [h('li', { class: 'empty', t: () => t('nowEmpty') })]));
    const sig = JSON.stringify(d.transfers);
    if (sig === last) return;
    last = sig;
    recent.replaceChildren(d.transfers === null ? h('p', { class: 'empty', t: () => t('unavailable') }) : !d.transfers.length ? h('p', { class: 'empty', t: () => t('recentEmpty') }) :
      table(['thWhen', 'thAccount', 'thWhat', 'thFile', 'thSize', 'thFrom'], d.transfers.map((x) => h('tr', {}, h('td', { class: 'nowrap', t: () => when(x.at) }), h('td', {}, x.account),
        h('td', { class: 'nowrap ' + (x.kind === 'PUT' ? 'put' : 'get') }, x.kind === 'PUT' ? icon('up') : x.kind === 'GET' ? icon('down') : null, h('span', { t: () => ['PUT', 'GET'].includes(x.kind) ? t('k' + x.kind) : x.kind })),
        h('td', { class: 'path' }, breakable(x.file)), h('td', { class: 'n nowrap', t: () => bytes(x.size) }), h('td', {}, x.host)))));
  };
  await load(); if (fresh(token)) poll(token, 5000, load);
}

/* ---------- history ---------- */
async function viewHistory(token) {
  main.append(h('div', { class: 'head' }, h('div', {}, h('h1', { t: () => t('history') }), h('p', { class: 'count', t: () => t('historyLead') }))));
  const d = await call('audit');
  if (!fresh(token)) return;
  const text = (x) => t('a_' + x.action, { t: x.target, fields: (x.detail.fields ?? []).map((f) => t('f_' + f)).join(', ') });
  main.append(h('section', {}, d.entries.length ? table(['thWhen', 'thWhat', 'thAdmin', 'thFrom'], d.entries.map((x) => h('tr', { class: /failed|blocked/.test(x.action) ? 'alert' : null }, h('td', { class: 'nowrap', t: () => when(x.at) }), h('td', { t: () => text(x) }), h('td', {}, x.admin), h('td', {}, x.ip)))) : h('p', { class: 'empty', t: () => t('historyEmpty') })));
}

/* ---------- settings ---------- */
async function viewSettings() {
  const pass = (name, label, hint, ac = 'new-password') => field(name, () => t(label), { type: 'password', autocomplete: ac, required: true, maxlength: 72 }, hint ? () => t(hint) : null);
  const f = { current: pass('current', 'pwCurrent', null, 'current-password'), new: pass('new', 'pwNew', 'pwNewHint'), again: pass('again', 'pwAgain') };
  const save = h('button', { class: 'primary', t: () => t('pwSave') });
  main.append(h('div', { class: 'head' }, h('h1', { t: () => t('settings') })), h('section', { class: 'narrow' }, h('h2', { t: () => t('pwTitle') }), h('p', { class: 'lead', t: () => t('pwLead', { name: state.admin }) }),
    h('form', { onsubmit: (ev) => { ev.preventDefault();
      if (f.new.input.value !== f.again.input.value) return f.again.fail('mismatch');
      busy(save, async () => {
        try { await call('password', { current: f.current.input.value, new: f.new.input.value }); ev.target.reset(); toast(() => t('pwSaved')); }
        catch (e) { f[e.field] ? f[e.field].fail(e.key) : complain(e); }
      });
    } }, h('input', { type: 'text', autocomplete: 'username', value: state.admin, hidden: true, 'aria-hidden': 'true' }), f.current, f.new, f.again, save)));
}

/* ---------- start ---------- */
relabel();
openSession().then(() => state.admin ? showApp() : showLogin()).catch((e) => showLogin(e.key ?? 'server_error'));
