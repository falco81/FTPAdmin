import { dictionaries } from './i18n.js';

/* ---------- language, theme, formatting ---------- */
export const root = document.documentElement;
export const remember = (k, v) => { try { localStorage.setItem('ftpadmin.' + k, v); } catch { /* private mode */ } };
export let lang = root.lang === 'cs' ? 'cs' : 'en';

export function t(key, p = {}) {
  let s = dictionaries[lang][key] ?? dictionaries.en[key] ?? key;
  if (typeof s === 'object') s = s[new Intl.PluralRules(lang).select(p.n)] ?? s.other;
  return s.replace(/\{(\w+)\}/g, (_, k) => p[k] ?? '');
}
export const num = (n, d = 0) => new Intl.NumberFormat(lang, { maximumFractionDigits: d }).format(n);
export function bytes(n) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < 4) { n /= 1024; i++; }
  return num(n, n < 10 && i > 0 ? 1 : 0) + '\u00a0' + u[i];
}
export const speed = (kb) => bytes(kb * 1024) + '/s';
export const when = (s) => s ? new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(s * 1000) : '';
export function duration(s) {
  if (s < 60) return num(s) + '\u00a0s';
  if (s < 3600) return num(Math.floor(s / 60)) + '\u00a0min';
  return num(Math.floor(s / 3600)) + '\u00a0h ' + num(Math.floor(s % 3600 / 60)) + '\u00a0min';
}

/* ---------- DOM helper: text only, never HTML strings ---------- */
export const NS = 'http://www.w3.org/2000/svg';
export function h(tag, props = {}, ...kids) {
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
  e.append(...kids.flat(2).filter((x) => x !== null && x !== undefined && x !== false));
  return e;
}
// Live texts re-evaluate in place on language change, so open forms keep their input.
export function live(e, target, f) {
  (e._live ??= []).push([target, f]);
  e.dataset.live = '';
  apply(e, target, f);
}
export function apply(e, target, f) { target === 'text' ? e.textContent = f() : e.setAttribute(target, f()); }
export function relabel() {
  for (const e of document.querySelectorAll('[data-live]')) for (const [a, f] of e._live) apply(e, a, f);
  document.title = t('title');
}
export const PATHS = {
  sun: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10M12 1.5v2.5M12 20v2.5M1.5 12H4M20 12h2.5M4.6 4.6l1.7 1.7M17.7 17.7l1.7 1.7M4.6 19.4l1.7-1.7M17.7 6.3l1.7-1.7',
  moon: 'M20.5 14.2A8.6 8.6 0 0 1 9.8 3.5a8.6 8.6 0 1 0 10.7 10.7z',
  close: 'M5 5l14 14M19 5L5 19', eye: 'M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12zM12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6',
  up: 'M12 19V5M6 11l6-6 6 6', down: 'M12 5v14M6 13l6 6 6-6', plus: 'M12 5v14M5 12h14', check: 'M4.5 12.5l5 5 10-11',
  folder: 'M3 6.5h6.5l2 2.5H21v10.5H3z', terminal: 'M3 4.5h18v15H3zM7 9l3 3-3 3M12.5 15H17', lock: 'M5 11h14v9.5H5zM8 11V7.5a4 4 0 0 1 8 0V11',
  network: 'M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4', share: 'M3 5h18v11H3zM8.5 20.5h7M12 16v4.5', trash: 'M4 6.5h16M9 6.5V4h6v2.5M6 6.5l1 14h10l1-14M10 10.5v6M14 10.5v6',
};
export function icon(name) {
  const s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.classList.add('icon');
  p.setAttribute('d', PATHS[name]); s.append(p);
  return s;
}

// Long paths wrap after a slash instead of mid-word.
export const breakable = (p) => p.split(/(?<=\/)/).flatMap((x) => [x, document.createElement('wbr')]);

/* ---------- server ---------- */
export const hooks = { signedOut() {}, language() {} };
export const state = { csrf: '', admin: null, base: '', samba: false, accounts: [], online: [], storage: null, query: '' };
export class ServerError extends Error { constructor(key, field, detail) { super(key); this.key = key; this.field = field; this.detail = detail; } }
export async function call(action, data = {}) {
  let res, out;
  try {
    res = await fetch('api.php', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': state.csrf }, body: JSON.stringify({ ...data, action }) });
    out = await res.json();
  } catch { throw new ServerError('network'); }
  if (res.ok) return out;
  if (out.error === 'session_expired' && action !== 'session') {
    const was = state.admin;
    await openSession().catch(() => {});
    if (was || action === 'login') { closeSheet(true); hooks.signedOut(was ? 'session_expired' : 'bad_request'); }
  }
  throw new ServerError(out.error ?? 'server_error', out.field, out.detail);
}
export async function openSession() {
  const s = await call('session');
  state.csrf = s.csrf; state.admin = s.admin; state.base = s.base ?? ''; state.samba = Boolean(s.samba);
}
export function toast(f, bad = false) {
  const e = h('div', { class: 'toast' + (bad ? ' bad' : ''), t: f });
  const box = document.getElementById('toasts');
  box.replaceChildren(e);
  if (box.showPopover) { if (box.matches(':popover-open')) box.hidePopover(); box.showPopover(); } // above an open sheet
  setTimeout(() => e.remove(), bad ? 8000 : 4500);
}
/** A failure with its detail, which may be a message of another program. */
export function errorText({ error, key = error ?? 'server_error', detail }) {
  if (key === 'bak_field') return t('e_bak_field', { 0: t('bf_' + detail) });
  return [t('e_' + key), detail].filter(Boolean).join(' ');
}
export const complain = (e) => { if (e.key !== 'session_expired') toast(() => errorText({ error: e.key, detail: e.detail }), true); if (!(e instanceof ServerError)) console.error(e); };

/* ---------- shared controls ---------- */
export const app = document.getElementById('app');
export function langSwitch() {
  const b = (code, label) => h('button', { type: 'button', lang: code, 'aria-pressed': String(lang === code), 'data-lang': code, onclick: () => setLang(code) }, label);
  return h('div', { class: 'lang', role: 'group', ta: { 'aria-label': () => t('language') } }, b('en', 'English'), b('cs', 'Čeština'));
}
export function setLang(code) {
  if (lang === code) return;
  lang = code; root.lang = code; remember('lang', code);
  relabel(); hooks.language();
  for (const b of document.querySelectorAll('[data-lang]')) b.setAttribute('aria-pressed', String(b.dataset.lang === code));
}
export function themeButton() {
  const label = () => t(root.dataset.theme === 'dark' ? 'themeToLight' : 'themeToDark');
  return h('button', { type: 'button', class: 'iconbtn theme', ta: { 'aria-label': label, title: label }, onclick: () => {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    remember('theme', root.dataset.theme); relabel();
  } }, icon('sun'), icon('moon'));
}
export let fieldId = 0;
export function field(name, label, props = {}, hint = null) {
  const id = 'f' + ++fieldId;
  const { options, ...rest } = props;
  const input = h(options ? 'select' : 'input', { id, name, type: options ? null : 'text', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': id + 'h ' + id + 'e', ...rest }, options?.map(([v, text]) => h('option', { value: v, t: text })));
  if (options) input.value = props.value;
  const error = h('p', { class: 'error', id: id + 'e', role: 'alert' });
  const box = h('div', { class: 'field' }, h('label', { for: id, t: label }), h('div', { class: 'inputrow' }, input, props.type === 'password' ? revealButton(input) : null), hint ? h('p', { class: 'hint', id: id + 'h', t: hint }) : null, error);
  box.input = input;
  box.fail = (key) => { error.replaceChildren(h('span', { t: () => t('e_' + key) })); input.setAttribute('aria-invalid', 'true'); input.focus(); };
  input.addEventListener('input', () => { error.replaceChildren(); input.removeAttribute('aria-invalid'); });
  return box;
}
export function revealButton(input) {
  const label = () => t(input.type === 'text' ? 'hide' : 'show');
  return h('button', { type: 'button', class: 'iconbtn', ta: { 'aria-label': label, title: label }, onclick: () => {
    input.type = input.type === 'password' ? 'text' : 'password'; relabel();
  } }, icon('eye'));
}
export async function busy(button, work) {
  button.disabled = true;
  try { return await work(); } finally { button.disabled = false; }
}

/* ---------- page and polling ---------- */
export const page = { main: null, token: 0, timer: null };
export const stopPolling = () => { clearInterval(page.timer); page.timer = null; };
export const fresh = (token) => token === page.token && state.admin;
export function poll(token, ms, load) {
  page.timer = setInterval(() => { if (!document.hidden && !document.querySelector('dialog[open]')) load(true).catch((e) => { if (fresh(token) && e.key !== 'network') complain(e); }); }, ms);
}
// A background refresh must not take the focus away from somebody using the list.
export const undisturbed = (background) => !background || !page.main.contains(document.activeElement) || document.activeElement === page.main;

/* ---------- shared pieces ---------- */
export function table(heads, rows) {
  return h('div', { class: 'scroll', tabindex: '0' }, h('table', {}, h('thead', {}, h('tr', {}, heads.map((k) => h('th', { scope: 'col', class: ['thSize', 'thNothing'].includes(k) ? 'n' : null, t: () => t(k) })))), h('tbody', {}, rows)));
}
export function head(title, sub, ...actions) {
  return h('div', { class: 'head' }, h('div', {}, h('h1', { t: () => t(title) }), sub ? h('p', { class: 'count', t: sub }) : null), actions.length ? h('div', { class: 'actions' }, actions) : null);
}
export function gauge(percent, label) {
  const fill = h('i');
  fill.style.width = percent + '%';
  return h('div', { class: 'gauge' + (percent >= 90 ? ' full' : ''), role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent, ta: { 'aria-label': label } }, fill);
}
export const addButton = (label, act) => h('button', { type: 'button', class: 'primary', onclick: act }, icon('plus'), h('span', { t: () => t(label) }));
export const fact = (label, ...v) => h('div', {}, h('dt', { t: () => t(label) }), h('dd', {}, v));
export function toggle(label, checked, hint = null) {
  const input = h('input', { type: 'checkbox', role: 'switch', checked });
  const box = h('label', { class: 'switch line' }, input, h('span'), h('em', { t: () => t(label) }));
  const wrap = hint ? h('div', {}, box, h('p', { class: 'hint', t: () => t(hint) })) : box;
  wrap.input = input;
  return wrap;
}
export function rowSwitch(checked, label, change) {
  const input = h('input', { type: 'checkbox', role: 'switch', checked, ta: { 'aria-label': label }, onchange: async () => {
    const on = input.checked; input.disabled = true;
    try { await change(on); } catch (e) { input.checked = !on; complain(e); }
    input.disabled = false; relabel();
  } });
  return h('label', { class: 'switch' }, input, h('span'));
}
export const handle = (name, act) => h('button', { type: 'button', class: 'handle', 'data-edit': name, ta: { 'aria-label': () => t('editNamed', { name }) }, onclick: act }, h('span', { t: () => t('edit') }));

/* ---------- side sheet ---------- */
export let sheet = null;
export function openSheet(...content) {
  closeSheet(true);
  const back = document.activeElement;
  sheet = h('dialog', { class: 'sheet', oncancel: (e) => { e.preventDefault(); closeSheet(); } }, ...content);
  sheet._back = back?.dataset?.edit;
  document.body.append(sheet); sheet.showModal();
}
export function closeSheet(now = false) {
  if (!sheet) return;
  const s = sheet; sheet = null;
  const done = () => { s.close(); s.remove(); if (s._back) document.querySelector(`[data-edit="${CSS.escape(s._back)}"]`)?.focus(); };
  if (now || matchMedia('(prefers-reduced-motion: reduce)').matches) return done();
  s.classList.add('closing'); setTimeout(done, 160);
}
export function randomPassword() {
  const abc = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789-_';
  let out = '';
  while (out.length < 20) for (const b of crypto.getRandomValues(new Uint8Array(32))) if (b < 232 && out.length < 20) out += abc[b % 58];
  return out;
}
export function sheetForm({ title, body, save, submit }) {
  const go = h('button', { class: 'primary', t: () => t(save) });
  const form = h('form', { novalidate: true, onsubmit: (ev) => { ev.preventDefault(); submit((work) => busy(go, work)); } },
    h('header', {}, h('h2', { t: title }), h('button', { type: 'button', class: 'iconbtn', ta: { 'aria-label': () => t('close') }, onclick: () => closeSheet() }, icon('close'))),
    h('div', { class: 'body' }, body),
    h('footer', {}, h('button', { type: 'button', class: 'quiet', t: () => t('cancel'), onclick: () => closeSheet() }), go));
  openSheet(form); relabel();
}
export function passwordField(create, hintNew = 'fPasswordHint') {
  const box = field('password', () => t(create ? 'fPassword' : 'fNewPassword'), { type: 'password', autocomplete: 'new-password', required: create, maxlength: 127 }, () => t(create ? hintNew : 'fPasswordKeep'));
  const pw = box.input;
  box.append(h('div', { class: 'pwrow' },
    h('button', { type: 'button', class: 'quiet', t: () => t('generate'), onclick: () => { pw.value = randomPassword(); pw.type = 'text'; pw.dispatchEvent(new Event('input')); relabel(); } }),
    h('button', { type: 'button', class: 'quiet', t: () => t('copy'), onclick: async () => { if (!pw.value) return pw.focus(); try { await navigator.clipboard.writeText(pw.value); toast(() => t('copied')); } catch { pw.type = 'text'; pw.select(); } } })));
  return box;
}
// Two-step removal: the link turns into a question in place.
export function confirmBox({ link, question, text, yes: yesLabel, act }) {
  const box = h('div', { class: 'remove' });
  const ask = () => box.replaceChildren(h('button', { type: 'button', class: 'dangerlink', t: () => t(link), onclick: () => {
    const yes = h('button', { type: 'button', class: 'danger', t: () => t(yesLabel), onclick: () => busy(yes, async () => { try { await act(); } catch (e) { complain(e); } }) });
    const no = h('button', { type: 'button', class: 'quiet', t: () => t('cancel'), onclick: () => { ask(); box.firstChild.focus(); } });
    box.replaceChildren(h('h3', { t: question }), h('p', { t: text }), h('div', { class: 'row' }, yes, no));
    no.focus(); box.scrollIntoView({ block: 'nearest' });
  } }));
  ask();
  return box;
}
