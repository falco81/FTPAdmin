import { addButton, app, breakable, busy, bytes, call, closeSheet, complain, confirmBox, duration, fact, field, fresh, gauge, h, handle, head, hooks, icon, langSwitch, live, num, openSession, page, passwordField, poll, relabel, rowSwitch, sheetForm, speed, state, stopPolling, t, table, themeButton, toast, toggle, undisturbed, when } from './ui.js';
import { viewShares, viewPeople, viewConnections, viewServer } from './samba.js';
import { viewUpdate } from './update.js';
import { lookForProblem, viewBackups } from './backups.js';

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
        Object.assign(state, { csrf: s.csrf, admin: s.admin, base: s.base, samba: s.samba });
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
const views = { accounts: viewAccounts, activity: viewActivity, shares: viewShares, people: viewPeople, connections: viewConnections, server: viewServer, backups: viewBackups, history: viewHistory, settings: viewSettings, update: viewUpdate };
const sections = [['ftp', ['accounts', 'activity']], ['samba', ['shares', 'people', 'connections', 'server']], ['backups', ['backups']], ['history', ['history']], ['settings', ['settings', 'update']]];
let tabs;
function showApp() {
  page.main = h('main', { id: 'main', tabindex: '-1' });
  tabs = h('nav', { class: 'tabs', ta: { 'aria-label': () => t('sectionPages') } });
  app.className = 'shell';
  app.replaceChildren(
    h('header', { class: 'top' },
      h('a', { class: 'brand', href: '#accounts' }, h('span', { class: 'mark', 'aria-hidden': 'true' }, h('b'), h('b'), h('b')), h('span', { t: () => t('title') })),
      h('nav', { class: 'main', ta: { 'aria-label': () => t('mainMenu') } }, sections.filter(([s]) => s !== 'samba' || state.samba).map(([s, pages]) => h('a', { href: '#' + pages[0], 'data-section': s, t: () => t(s) }))),
      h('div', { class: 'tools' }, langSwitch(), themeButton(), h('button', { type: 'button', class: 'quiet', t: () => t('signOut'), onclick: async () => {
        try { state.csrf = (await call('logout')).csrf; showLogin(); } catch (e) { complain(e); }
      } }))),
    tabs, page.main);
  route(); lookForProblem();
}
function route() {
  if (!state.admin) return;
  let v = location.hash.slice(1);
  let section = sections.find(([s, pages]) => pages.includes(v) && (s !== 'samba' || state.samba));
  if (!section) { v = 'accounts'; section = sections[0]; }
  const mark = (a, on) => on ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  for (const a of document.querySelectorAll('nav.main a')) mark(a, a.dataset.section === section[0]);
  tabs.hidden = section[1].length < 2;
  tabs.replaceChildren(...section[1].map((p) => { const a = h('a', { href: '#' + p, t: () => t(p === 'settings' ? 'password' : p) }); mark(a, p === v); return a; }));
  tabs.querySelector('[aria-current]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  stopPolling(); page.token++;
  page.main.replaceChildren(); views[v](page.token).catch(complain);
}
addEventListener('hashchange', route);

/* ---------- accounts ---------- */
let listBox;
async function viewAccounts(token) {
  const store = h('section', { class: 'store' });
  listBox = h('ul', { class: 'bays' });
  const count = () => state.loaded ? t('count', { n: state.accounts.length, on: num(state.accounts.filter((a) => a.enabled).length) }) : '';
  const find = h('input', { type: 'search', value: state.query, ta: { placeholder: () => t('search'), 'aria-label': () => t('search') }, oninput: () => { state.query = find.value; drawAccounts(); } });
  page.main.append(head('accounts', count, find, addButton('addAccount', () => editAccount(null))), store, h('div', { class: 'rackframe' }, listBox));
  const load = async (background = false) => {
    const d = await call('accounts', { background });
    if (!fresh(token)) return;
    Object.assign(state, { accounts: d.accounts, online: d.online, storage: d.storage, loaded: true });
    drawStorage(store); if (undisturbed(background)) drawAccounts();
    relabel();
  };
  viewAccounts.reload = load;
  await load(); if (fresh(token)) poll(token, 10000, load);
}
function drawStorage(box) {
  const s = state.storage;
  if (!s) return box.replaceChildren();
  const used = s.total - s.free, pct = Math.round(used / s.total * 100);
  const bar = gauge(pct, () => t('storage', { used: bytes(used), total: bytes(s.total) }));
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
  const quota = () => [a.quotaMb ? bytes(a.quotaMb * 1048576) : null, a.quotaFiles ? t('files', { n: a.quotaFiles }).replace(String(a.quotaFiles), num(a.quotaFiles)) : null].filter(Boolean).join(', ') || t('noLimit');
  const rate = () => [a.up ? t('upShort', { v: speed(a.up) }) : null, a.down ? t('downShort', { v: speed(a.down) }) : null].filter(Boolean).join(', ') || t('noLimit');
  const sw = rowSwitch(a.enabled, () => t('enabledSwitch', { name: a.name }), async (on) => {
    await call('account_toggle', { name: a.name, enabled: on }); a.enabled = on;
    toast(() => t(on ? 'turnedOn' : 'turnedOff', { name: a.name })); li.classList.toggle('off', !on); led.className = ledClass();
  });
  const ledClass = () => 'led ' + (!a.enabled ? '' : !a.passwordOk ? 'red' : online ? 'on live' : 'on');
  const led = h('i', { class: ledClass() });
  const li = h('li', { class: 'bay' + (a.enabled ? '' : ' off') }, led,
    h('div', { class: 'who' }, h('h2', {}, a.name), online ? h('p', { class: 'now', t: () => t('online') }) : null, a.note ? h('p', { class: 'note' }, a.note) : null, a.passwordOk ? null : h('p', { class: 'warn', t: () => t('needsPassword') })),
    h('dl', {}, fact('colFolder', h('span', {}, breakable(a.dir))), fact('colQuota', h('span', { t: quota })), fact('colSpeed', h('span', { t: rate })), fact('colFrom', h('span', { t: () => a.ip === '*' ? t('anywhere') : a.ip }))),
    sw, handle(a.name, () => editAccount(a)));
  return li;
}

function editAccount(a) {
  const create = !a;
  a ??= { name: '', enabled: true, dir: state.base + '/', up: 0, down: 0, note: '', ip: '*', quotaMb: 0, quotaFiles: 0 };
  const int = (name, label, v) => field(name, () => t(label), { type: 'number', min: 0, step: 1, inputmode: 'numeric', value: v, required: true });
  const f = {
    name: create ? field('name', () => t('fName'), { required: true, maxlength: 32, autocapitalize: 'none' }, () => t('fNameHint')) : null,
    password: passwordField(create),
    dir: field('dir', () => t('fFolder'), { required: true, value: a.dir, maxlength: 255 }, () => t('fFolderHint', { base: state.base })),
    note: field('note', () => t('fNote'), { value: a.note, maxlength: 200 }),
    ip: field('ip', () => t('fIp'), { value: a.ip, required: true, maxlength: 45 }, () => t('fIpHint')),
    quotaMb: int('quotaMb', 'fQuota', a.quotaMb), quotaFiles: int('quotaFiles', 'fFiles', a.quotaFiles), up: int('up', 'fUp', a.up), down: int('down', 'fDown', a.down),
  };
  let nameTouched = false;
  f.dir.input.addEventListener('input', () => { nameTouched = true; });
  f.name?.input.addEventListener('input', () => { if (!nameTouched) f.dir.input.value = state.base + '/' + f.name.input.value; });
  const enabled = toggle('fEnabled', a.enabled);
  const submit = (busySave) => {
    const data = { create, name: create ? f.name.input.value.trim() : a.name, password: f.password.input.value, enabled: enabled.input.checked, dir: f.dir.input.value, note: f.note.input.value, ip: f.ip.input.value };
    for (const k of ['quotaMb', 'quotaFiles', 'up', 'down']) {
      const v = f[k].input.value.trim();
      if (!/^\d{1,10}$/.test(v)) return f[k].fail('number_invalid');
      data[k] = Number(v);
    }
    busySave(async () => {
      try {
        await call('account_save', data);
        closeSheet(); toast(() => t(create ? 'savedNew' : 'saved', { name: data.name }));
        await viewAccounts.reload();
      } catch (e) { const box = f[e.field]; box && e.key !== 'session_expired' ? box.fail(e.key) : complain(e); }
    });
  };
  sheetForm({
    title: () => create ? t('newAccount') : t('editAccount', { name: a.name }), save: create ? 'create' : 'save', submit,
    body: [enabled, f.name, f.password, f.dir, f.note, f.ip,
      h('fieldset', {}, h('legend', { t: () => t('limits') }), h('p', { class: 'hint', t: () => t('zeroHint') }), h('div', { class: 'pair' }, f.quotaMb, f.quotaFiles, f.up, f.down)),
      create ? null : confirmBox({ link: 'remove', yes: 'confirmDeleteYes', question: () => t('confirmDelete', { name: a.name }), text: () => t('confirmDeleteText', { dir: a.dir }), act: async () => {
        await call('account_delete', { name: a.name }); closeSheet(); toast(() => t('deleted', { name: a.name })); await viewAccounts.reload();
      } })],
  });
  (create ? f.name.input : f.password.input).focus();
}

/* ---------- activity ---------- */
async function viewActivity(token) {
  const now = h('ul', { class: 'live' }), recent = h('div');
  page.main.append(h('div', { class: 'head' }, h('h1', { t: () => t('activity') })), h('section', {}, h('h2', { t: () => t('nowTitle') }), now), h('section', {}, h('h2', { t: () => t('recentTitle') }), recent));
  let last = '';
  const load = async (background = false) => {
    const d = await call('activity', { background });
    if (!fresh(token)) return;
    now.replaceChildren(...(d.sessions === null ? [h('li', { class: 'empty', t: () => t('unavailable') })] : d.sessions.length ? d.sessions.map((s) => h('li', {},
      h('i', { class: 'led on live' }), h('strong', {}, s.account),
      h('span', { class: 'what', t: () => t({ UL: 'stUL', DL: 'stDL', IDLE: 'stIDLE' }[s.state] ?? 'stOther', { file: s.file }) }),
      h('span', { class: 'sub', t: () => [s.host, t('since', { t: duration(s.seconds) }), s.speed ? speed(s.speed) : null, s.done ? bytes(s.done) : null].filter(Boolean).join(', ') }),
      s.percent !== null ? gauge(s.percent, () => t('stUL', { file: s.file })) : null)) : [h('li', { class: 'empty', t: () => t('nowEmpty') })]));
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
  page.main.append(h('div', { class: 'head' }, h('div', {}, h('h1', { t: () => t('history') }), h('p', { class: 'count', t: () => t('historyLead') }))));
  const d = await call('audit');
  if (!fresh(token)) return;
  const text = (x) => t('a_' + x.action, { t: x.target, fields: (x.detail.fields ?? []).map((f) => t('f_' + f)).join(', ') });
  page.main.append(h('section', {}, d.entries.length ? table(['thWhen', 'thWhat', 'thAdmin', 'thFrom'], d.entries.map((x) => h('tr', { class: /failed|blocked/.test(x.action) ? 'alert' : null }, h('td', { class: 'nowrap', t: () => when(x.at) }), h('td', { t: () => text(x) }), h('td', {}, x.admin), h('td', {}, x.ip)))) : h('p', { class: 'empty', t: () => t('historyEmpty') })));
}

/* ---------- settings ---------- */
async function viewSettings() {
  const pass = (name, label, hint, ac = 'new-password') => field(name, () => t(label), { type: 'password', autocomplete: ac, required: true, maxlength: 72 }, hint ? () => t(hint) : null);
  const f = { current: pass('current', 'pwCurrent', null, 'current-password'), new: pass('new', 'pwNew', 'pwNewHint'), again: pass('again', 'pwAgain') };
  const save = h('button', { class: 'primary', t: () => t('pwSave') });
  page.main.append(h('div', { class: 'head' }, h('h1', { t: () => t('settings') })), h('section', { class: 'narrow' }, h('h2', { t: () => t('pwTitle') }), h('p', { class: 'lead', t: () => t('pwLead', { name: state.admin }) }),
    h('form', { onsubmit: (ev) => { ev.preventDefault();
      if (f.new.input.value !== f.again.input.value) return f.again.fail('mismatch');
      busy(save, async () => {
        try { await call('password', { current: f.current.input.value, new: f.new.input.value }); ev.target.reset(); toast(() => t('pwSaved')); }
        catch (e) { f[e.field] ? f[e.field].fail(e.key) : complain(e); }
      });
    } }, h('input', { type: 'text', autocomplete: 'username', value: state.admin, hidden: true, 'aria-hidden': 'true' }), f.current, f.new, f.again, save)));
}

/* ---------- start ---------- */
hooks.signedOut = showLogin;
setInterval(lookForProblem, 300000);
relabel();
openSession().then(() => state.admin ? showApp() : showLogin()).catch((e) => showLogin(e.key ?? 'server_error'));
