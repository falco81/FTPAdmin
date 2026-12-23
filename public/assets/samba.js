import { addButton, breakable, busy, bytes, call, closeSheet, complain, confirmBox, fact, field, fresh, h, handle, head, num, openSheet, page, passwordField, poll, relabel, rowSwitch, sheetForm, icon, t, table, toast, toggle, undisturbed, when } from './ui.js';

const moment = (iso) => when(iso ? Date.parse(iso) / 1000 : 0);
const plain = (who) => who.replace(/^[@+&]+/, '');
const isGroup = (who) => /^[@+&]/.test(who);
const empty = (key, title) => h('li', { class: 'empty' }, title ? h('h2', { t: () => t(title) }) : null, h('p', { t: () => t(key) }));
const rackOf = (list) => h('div', { class: 'rackframe' }, list);

// Another window or a manual edit changed smb.conf: load the current state instead of overwriting it.
function failed(e, fields, reload) {
  if (e.key === 'smb_changed') { closeSheet(); reload().catch(complain); }
  const box = fields?.[e.field];
  box?.fail && e.key !== 'session_expired' ? box.fail(e.key) : complain(e);
}

/* ---------- shares ---------- */
let shares = { rev: '', shares: [], roots: [], users: [], groups: [] };
export async function viewShares(token) {
  const list = h('ul', { class: 'bays' }), note = h('div');
  page.main.append(head('shares', () => shares.loaded ? t('shareCount', { n: shares.shares.length, on: num(shares.shares.filter((s) => s.enabled).length) }) : '', addButton('addShare', () => editShare(null))), note, rackOf(list));
  const load = async (background = false) => {
    const d = await call('smb_shares', { background });
    if (!fresh(token)) return;
    const same = shares.loaded && background && d.rev === shares.rev;
    shares = { ...d, loaded: true };
    note.replaceChildren(d.included ? h('p', { class: 'banner', t: () => t('includedNote') }) : '');
    if (!same && undisturbed(background)) list.replaceChildren(...d.shares.length ? d.shares.map(shareBay) : [empty('sharesEmptyText', 'sharesEmpty')]);
    relabel();
  };
  viewShares.reload = load;
  await load(); if (fresh(token)) poll(token, 15000, load);
}
function accessText(s) {
  const line = (name, write) => { const l = t(write ? 'levelWrite' : 'levelRead'); return t('levelOf', { name, level: l[0].toLowerCase() + l.slice(1) }); };
  if (s.mode !== 'selected') return line(t(s.mode === 'guest' ? 'accessGuest' : 'accessAll'), s.write);
  return s.grants.map((g) => line(isGroup(g.who) ? t('groupNamed', { name: plain(g.who) }) : g.who, g.write)).join('\n');
}
function shareBay(s) {
  const led = h('i', { class: '' });
  const paint = () => { led.className = 'led ' + (!s.enabled ? '' : s.missing ? 'red' : 'on'); li.classList.toggle('off', !s.enabled); };
  const options = () => [s.visible ? null : t('optHidden'), s.recycle ? t('optRecycle') : null, s.hosts ? t('optHosts', { hosts: s.hosts }) : null, s.other.length ? t('optOther', { n: s.other.length }) : null].filter(Boolean).join(', ') || t('optNone');
  const li = h('li', { class: 'bay' }, led,
    h('div', { class: 'who' }, h('h2', {}, s.name), s.comment ? h('p', { class: 'note' }, s.comment) : null, s.missing ? h('p', { class: 'warn', t: () => t('folderMissing') }) : null),
    h('dl', { class: 'three' }, fact('colFolder', h('span', {}, breakable(s.path || '-'))), fact('colAccess', h('span', { class: 'lines', t: () => accessText(s) })), fact('colOptions', h('span', { t: options }))),
    rowSwitch(s.enabled, () => t('shareSwitch', { name: s.name }), async (on) => {
      try { await call('smb_share_toggle', { name: s.name, enabled: on, rev: shares.rev }); } catch (e) { if (e.key === 'smb_changed') viewShares.reload().catch(complain); throw e; }
      s.enabled = on; paint(); toast(() => t(on ? 'shareOn' : 'shareOff', { name: s.name })); await viewShares.reload(true);
    }),
    handle(s.name, () => editShare(s)));
  paint();
  return li;
}
function accessPicker(s) {
  const id = 'mode' + Math.random().toString(36).slice(2);
  const levels = (value, none, label) => {
    const e = h('select', { ta: { 'aria-label': label } }, [...(none ? [['', 'levelNone']] : []), ['r', 'levelRead'], ['w', 'levelWrite']].map(([v, k]) => h('option', { value: v, t: () => t(k) })));
    e.value = value;
    return e;
  };
  const given = new Map(s.grants.map((g) => [g.who, g.write ? 'w' : 'r']));
  const everyone = [...new Set([...given.keys(), ...shares.groups.map((g) => '@' + g), ...shares.users])].sort((a, b) => isGroup(b) - isGroup(a) || plain(a).localeCompare(plain(b)));
  const rows = everyone.map((who) => ({ who, select: levels(given.get(who) ?? '', true, () => t('levelFor', { name: plain(who) })) }));
  const all = levels(s.write ? 'w' : 'r', false, () => t('colAccess'));
  const people = h('ul', { class: 'grants' }, rows.map((r) => h('li', {}, h('span', { t: () => isGroup(r.who) ? t('groupNamed', { name: plain(r.who) }) : r.who }), r.select)));
  const single = h('div', { class: 'single' }, h('span', { t: () => t('levelLabel') }), all);
  const error = h('p', { class: 'error', role: 'alert' });
  let mode = s.mode;
  const show = () => { people.hidden = mode !== 'selected'; single.hidden = mode === 'selected'; };
  const radio = (value, label, hint) => h('label', { class: 'choice' }, h('input', { type: 'radio', name: id, value, checked: mode === value, onchange: () => { mode = value; error.replaceChildren(); show(); } }), h('span', {}, h('b', { t: () => t(label) }), h('small', { t: () => t(hint) })));
  const box = h('fieldset', {}, h('legend', { t: () => t('accessTitle') }), s.extra ? h('p', { class: 'hint', t: () => t('accessExtra') }) : null,
    radio('selected', 'accessSelected', 'accessSelectedHint'), radio('all', 'accessAll', 'accessAllHint'), radio('guest', 'accessGuest', 'accessGuestHint'), people, single, error);
  show();
  box.value = () => ({ mode, write: all.value === 'w', grants: rows.filter((r) => r.select.value).map((r) => ({ who: r.who, write: r.select.value === 'w' })) });
  box.fail = (key) => { error.replaceChildren(h('span', { t: () => t('e_' + key) })); box.scrollIntoView({ block: 'nearest' }); };
  return box;
}
function editShare(s) {
  const create = !s, root = shares.roots[0] ?? '';
  s ??= { name: '', path: root + '/', comment: '', enabled: true, visible: true, mode: 'selected', write: true, grants: [], hosts: '', createMask: '', dirMask: '', forceUser: '', forceGroup: '', recycle: false, other: [], special: false };
  const f = {
    name: field('name', () => t('fShareName'), { required: true, value: s.name, maxlength: 80, disabled: s.special }, () => t(create ? 'fShareNameHint' : 'fShareRenameHint')),
    path: field('path', () => t('fFolder'), { required: true, value: s.path, maxlength: 255, disabled: s.special }, () => t('fShareFolderHint', { roots: shares.roots.join(', ') })),
    comment: field('comment', () => t('fComment'), { value: s.comment, maxlength: 200 }),
    grants: accessPicker(s),
    hosts: field('hosts', () => t('fHosts'), { value: s.hosts, maxlength: 500 }, () => t('fHostsHint')),
    createMask: field('createMask', () => t('fCreateMask'), { value: s.createMask, maxlength: 4, inputmode: 'numeric', placeholder: '0744' }),
    dirMask: field('dirMask', () => t('fDirMask'), { value: s.dirMask, maxlength: 4, inputmode: 'numeric', placeholder: '0755' }),
    forceUser: field('forceUser', () => t('fForceUser'), { value: s.forceUser, maxlength: 32 }),
    forceGroup: field('forceGroup', () => t('fForceGroup'), { value: s.forceGroup, maxlength: 32 }),
  };
  const enabled = toggle('fShareEnabled', s.enabled), visible = toggle('fVisible', s.visible), recycle = toggle('fRecycle', s.recycle, 'fRecycleHint'), permissions = toggle('fPermissions', false, 'fPermissionsHint');
  let touched = false;
  f.path.input.addEventListener('input', () => { touched = true; });
  if (create) f.name.input.addEventListener('input', () => { if (!touched) f.path.input.value = root + '/' + f.name.input.value.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9._-]+/g, '-'); });
  const more = h('details', { open: Boolean(s.hosts || s.createMask || s.dirMask || s.forceUser || s.forceGroup) }, h('summary', { t: () => t('advanced') }),
    h('div', { class: 'stack' }, f.hosts, h('div', { class: 'pair' }, f.createMask, f.dirMask, f.forceUser, f.forceGroup), h('p', { class: 'hint', t: () => t('forceHint') }),
      s.other.length ? h('div', {}, h('h3', { t: () => t('otherOptions') }), h('p', { class: 'hint', t: () => t('otherHint') }), h('pre', {}, s.other.join('\n'))) : null));
  for (const k of ['hosts', 'createMask', 'dirMask', 'forceUser', 'forceGroup']) { const fail = f[k].fail; f[k].fail = (key) => { more.open = true; fail(key); }; }
  sheetForm({
    title: () => create ? t('newShare') : t('editShare', { name: s.name }), save: create ? 'addShare' : 'save',
    submit: (run) => run(async () => {
      const name = f.name.input.value.trim();
      const data = { rev: shares.rev, create, old: s.name, name, path: f.path.input.value, ...f.grants.value(), enabled: enabled.input.checked, visible: visible.input.checked, recycle: recycle.input.checked, permissions: permissions.input.checked };
      for (const k of ['comment', 'hosts', 'createMask', 'dirMask', 'forceUser', 'forceGroup']) data[k] = f[k].input.value;
      try {
        const d = await call('smb_share_save', data);
        closeSheet(); toast(() => t(d.folderCreated ? 'shareSavedFolder' : 'shareSaved', { name })); await viewShares.reload();
      } catch (e) { failed(e, f, viewShares.reload); }
    }),
    body: [enabled, f.name, f.path, f.comment, f.grants, visible, recycle, create ? null : permissions, more,
      create ? null : confirmBox({ link: 'removeShare', yes: 'removeShare', question: () => t('confirmShare', { name: s.name }), text: () => t('confirmShareText', { path: s.path }), act: async () => {
        try { await call('smb_share_delete', { name: s.name, rev: shares.rev }); } catch (e) { return failed(e, null, viewShares.reload); }
        closeSheet(); toast(() => t('shareRemoved', { name: s.name })); await viewShares.reload();
      } })],
  });
  if (!s.special) f[create ? 'name' : 'comment'].input.focus();
}

/* ---------- users and groups ---------- */
let people = { users: [], groups: [], spare: [] };
export async function viewPeople(token) {
  const users = h('ul', { class: 'bays' }), groups = h('div');
  page.main.append(head('people', () => people.loaded ? t('peopleCount', { n: people.users.length, on: num(people.users.filter((u) => u.enabled).length) }) : '', addButton('addUser', () => editUser(null))), h('section', {}, rackOf(users)),
    h('section', {}, h('div', { class: 'subhead' }, h('h2', { t: () => t('groupsTitle') }), h('button', { type: 'button', class: 'quiet', onclick: addGroup }, icon('plus'), h('span', { t: () => t('addGroup') }))), groups));
  const load = async (background = false) => {
    const d = await call('smb_people', { background });
    if (!fresh(token)) return;
    people = { ...d, loaded: true };
    if (undisturbed(background)) {
      users.replaceChildren(...d.users.length ? d.users.map(userBay) : [empty('usersEmptyText', 'usersEmpty')]);
      groups.replaceChildren(d.groups.length ? table(['thGroup', 'thMembers', 'thShares', 'thNothing'], d.groups.map(groupRow)) : h('p', { class: 'empty', t: () => t('groupsEmpty') }));
    }
    relabel();
  };
  viewPeople.reload = load;
  await load(); if (fresh(token)) poll(token, 15000, load);
}
function userBay(u) {
  const led = h('i', {});
  const paint = () => { led.className = 'led ' + (!u.enabled ? '' : u.online ? 'on live' : 'on'); li.classList.toggle('off', !u.enabled); };
  const li = h('li', { class: 'bay' }, led,
    h('div', { class: 'who' }, h('h2', {}, u.name), u.online ? h('p', { class: 'now', t: () => t('online') }) : null, u.locked ? h('p', { class: 'note', t: () => t('systemUser') }) : null),
    h('dl', { class: 'two' }, fact('colGroups', h('span', { t: () => u.groups.join(', ') || t('noGroups') })), fact('colPassword', h('span', { t: () => u.changed ? t('changedAt', { at: when(u.changed) }) : t('never') }))),
    u.locked ? null : rowSwitch(u.enabled, () => t('userSwitch', { name: u.name }), async (on) => {
      await call('smb_user_toggle', { name: u.name, enabled: on }); u.enabled = on; if (!on) u.online = false;
      paint(); toast(() => t(on ? 'userOn' : 'userOff', { name: u.name }));
    }),
    u.locked ? null : handle(u.name, () => editUser(u)));
  paint();
  return li;
}
function groupRow(g) {
  const cell = h('td', { class: 'n' });
  const idle = () => cell.replaceChildren(g.own && !g.shares.length ? h('button', { type: 'button', class: 'dangerlink', t: () => t('removeGroup'), onclick: ask }) : '');
  const ask = () => {
    const yes = h('button', { type: 'button', class: 'danger', t: () => t('removeGroupYes', { name: g.name }), onclick: () => busy(yes, async () => {
      try { await call('smb_group_delete', { name: g.name }); toast(() => t('groupRemoved', { name: g.name })); await viewPeople.reload(); } catch (e) { idle(); complain(e); }
    }) });
    cell.replaceChildren(h('span', { class: 'row end' }, yes, h('button', { type: 'button', class: 'quiet', t: () => t('cancel'), onclick: idle }))); yes.focus();
  };
  idle();
  return h('tr', {}, h('td', {}, h('b', {}, g.name)), h('td', { t: () => g.members.join(', ') || t('nobody') }), h('td', { t: () => g.shares.join(', ') || t('noShares') }), cell);
}
function editUser(u) {
  const create = !u;
  u ??= { name: '', enabled: true, groups: [] };
  const f = {
    name: create ? field('name', () => t('fUserName'), { required: true, maxlength: 31, autocapitalize: 'none', list: 'spare-users' }, () => t('fUserNameHint')) : null,
    password: passwordField(create),
  };
  const enabled = toggle('fUserEnabled', u.enabled);
  const boxes = people.groups.map((g) => h('label', { class: 'check' }, h('input', { type: 'checkbox', value: g.name, checked: u.groups.includes(g.name) }), h('span', {}, h('b', {}, g.name), h('small', { t: () => g.shares.length ? t('groupOpens', { shares: g.shares.join(', ') }) : t('noShares') }))));
  sheetForm({
    title: () => create ? t('newUser') : t('editUser', { name: u.name }), save: create ? 'addUser' : 'save',
    submit: (run) => run(async () => {
      const name = create ? f.name.input.value.trim() : u.name;
      try {
        await call('smb_user_save', { create, name, password: f.password.input.value, enabled: enabled.input.checked, groups: boxes.map((b) => b.querySelector('input')).filter((i) => i.checked).map((i) => i.value) });
        closeSheet(); toast(() => t(create ? 'userAdded' : 'userSaved', { name })); await viewPeople.reload();
      } catch (e) { failed(e, f, viewPeople.reload); }
    }),
    body: [enabled, f.name, create ? h('datalist', { id: 'spare-users' }, people.spare.map((n) => h('option', { value: n }))) : null, f.password,
      h('fieldset', {}, h('legend', { t: () => t('colGroups') }), h('p', { class: 'hint', t: () => t(create ? 'groupsHint' : 'groupsHintEdit') }), h('div', { class: 'checks' }, boxes.length ? boxes : h('p', { t: () => t('groupsEmpty') }))),
      create ? null : confirmBox({ link: 'removeUser', yes: 'removeUser', question: () => t('confirmUser', { name: u.name }), text: () => t('confirmUserText'), act: async () => {
        await call('smb_user_delete', { name: u.name }); closeSheet(); toast(() => t('userRemoved', { name: u.name })); await viewPeople.reload();
      } })],
  });
  (create ? f.name : f.password).input.focus();
}
function addGroup() {
  const f = { name: field('name', () => t('fGroupName'), { required: true, maxlength: 31, autocapitalize: 'none' }, () => t('fGroupNameHint')) };
  sheetForm({ title: () => t('newGroup'), save: 'addGroup', body: [f.name], submit: (run) => run(async () => {
    const name = f.name.input.value.trim();
    try { await call('smb_group_create', { name }); closeSheet(); toast(() => t('groupAdded', { name })); await viewPeople.reload(); } catch (e) { failed(e, f, viewPeople.reload); }
  }) });
  f.name.input.focus();
}

/* ---------- connections ---------- */
export async function viewConnections(token) {
  const now = h('ul', { class: 'live' }), files = h('div');
  page.main.append(head('connections'), h('section', {}, h('h2', { t: () => t('nowTitle') }), now), h('section', {}, h('h2', { t: () => t('filesTitle') }), files));
  let last = '';
  const load = async (background = false) => {
    const d = await call('smb_connections', { background });
    if (!fresh(token) || !undisturbed(background)) return;
    const sig = JSON.stringify([d.sessions, d.files]);
    if (sig === last) return;
    last = sig;
    now.replaceChildren(...d.sessions.length ? d.sessions.map((s) => {
      const cut = h('button', { type: 'button', class: 'quiet', t: () => t('disconnect'), ta: { 'aria-label': () => t('disconnectNamed', { name: s.user, host: s.host }) }, onclick: () => busy(cut, async () => {
        try { await call('smb_disconnect', { pid: s.pid }); toast(() => t('disconnected', { name: s.user })); } catch (e) { complain(e); }
        cut.blur(); await load().catch(complain);
      }) });
      return h('li', {}, h('i', { class: 'led on live' }), h('strong', {}, s.user), h('span', { class: 'what', t: () => s.shares.length ? t('inShares', { shares: s.shares.join(', ') }) : t('noOpenShare') }),
        h('span', { class: 'sub', t: () => [s.host, s.dialect.replace(/^SMB(\d)_(\d)(\d)$/, 'SMB $1.$2.$3').replace(/_/g, ' '), t(s.encrypted ? 'isEncrypted' : 'notEncrypted'), s.since ? t('sinceAt', { at: moment(s.since) }) : null].filter(Boolean).join(', ') }), cut);
    }) : [h('li', { class: 'empty', t: () => t('nowEmpty') })]);
    files.replaceChildren(d.files.length ? table(['thFile', 'thShare', 'thUser', 'thMode', 'thSince'], d.files.map((f) => h('tr', {}, h('td', { class: 'path' }, breakable(f.file)), h('td', {}, f.share), h('td', {}, f.user), h('td', { class: 'nowrap', t: () => t(f.write ? 'levelWrite' : 'levelRead') }), h('td', { class: 'nowrap', t: () => moment(f.since) })))) : h('p', { class: 'empty', t: () => t('filesEmpty') }));
  };
  await load(); if (fresh(token)) poll(token, 5000, load);
}

/* ---------- server ---------- */
export async function viewServer(token) {
  const d = await call('smb_server');
  if (!fresh(token)) return;
  const reload = async () => { if (!fresh(token)) return; page.main.replaceChildren(); await viewServer(token); relabel(); };
  const s = d.settings, up = d.units.smb;
  const service = (what, cls) => { const b = h('button', { type: 'button', class: cls, t: () => t('svc_' + what), onclick: () => busy(b, async () => { try { await call('smb_service', { do: what }); toast(() => t('svcDone_' + what)); } catch (e) { complain(e); } await reload().catch(complain); }) }); return b; };
  const buttons = h('div', { class: 'row' });
  const normal = () => buttons.replaceChildren(...up ? [service('restart', 'quiet'), h('button', { type: 'button', class: 'dangerlink', t: () => t('svc_stop'), onclick: () => { const stop = service('stop', 'danger'); buttons.replaceChildren(h('p', { t: () => t('stopQuestion') }), stop, h('button', { type: 'button', class: 'quiet', t: () => t('cancel'), onclick: normal })); stop.focus(); } })] : [service('start', 'primary')]);
  normal();
  const select = (name, label, options, hint) => {
    const list = options.map(([v, k]) => [v, () => t(k)]);
    if (!options.some(([v]) => v === s[name])) list.unshift([s[name], () => s[name]]);
    return field(name, () => t(label), { value: s[name], options: list }, hint ? () => t(hint) : null);
  };
  const f = {
    netbios: field('netbios', () => t('fNetbios'), { value: s.netbios, maxlength: 15, placeholder: d.hostname }, () => t('fNetbiosHint')),
    workgroup: field('workgroup', () => t('fWorkgroup'), { value: s.workgroup, maxlength: 15, required: true }),
    description: field('description', () => t('fDescription'), { value: s.description, maxlength: 80 }, () => t('fDescriptionHint')),
    minProtocol: select('minProtocol', 'fMinProtocol', [['NT1', 'pNT1'], ['SMB2_02', 'pSMB2_02'], ['SMB2_10', 'pSMB2_10'], ['SMB3_00', 'pSMB3_00'], ['SMB3_11', 'pSMB3_11']], 'fMinProtocolHint'),
    ntlm: select('ntlm', 'fNtlm', [['ntlmv2-only', 'nV2'], ['ntlmv1-permitted', 'nV1']], 'fNtlmHint'),
    encrypt: select('encrypt', 'fEncrypt', [['default', 'encDefault'], ['desired', 'encDesired'], ['required', 'encRequired'], ['off', 'encOff']], 'fEncryptHint'),
    signing: select('signing', 'fSigning', [['default', 'sigDefault'], ['mandatory', 'sigMandatory']]),
    guest: select('guest', 'fGuest', [['never', 'gNever'], ['bad user', 'gBad']], 'fGuestHint'),
    hosts: field('hosts', () => t('fHosts'), { value: s.hosts, maxlength: 500 }, () => t('fHostsHint')),
    deadtime: field('deadtime', () => t('fDeadtime'), { value: s.deadtime, type: 'number', min: 0 }, () => t('fDeadtimeHint')),
    logLevel: select('logLevel', 'fLogLevel', [['0', 'log0'], ['1', 'log1'], ['2', 'log2'], ['3', 'log3']]),
  };
  const save = h('button', { class: 'primary', t: () => t('save') });
  const block = (title, ...kids) => h('fieldset', { class: 'stack' }, h('legend', { t: () => t(title) }), h('div', { class: 'duo' }, kids));
  const form = h('form', { class: 'wide', novalidate: true, onsubmit: (ev) => { ev.preventDefault(); busy(save, async () => {
    try {
      const out = await call('smb_settings_save', { rev: d.rev, ...Object.fromEntries(Object.entries(f).map(([k, x]) => [k, x.input.value])) });
      toast(() => t(!out.changed.length ? 'nothingChanged' : out.restart ? 'settingsRestart' : 'settingsSaved')); if (out.changed.length) await reload();
    } catch (e) { failed(e, f, reload); }
  }); } }, block('idTitle', f.netbios, f.workgroup, f.description), block('secTitle', f.minProtocol, f.ntlm, f.encrypt, f.signing, f.guest, f.hosts), block('opTitle', f.deadtime, f.logLevel), h('div', {}, save));
  const viewer = (title, text, extra) => openSheet(h('div', { class: 'viewer' }, h('header', {}, h('h2', { t: title }), h('button', { type: 'button', class: 'iconbtn', ta: { 'aria-label': () => t('close') }, onclick: () => closeSheet() }, icon('close'))), h('div', { class: 'body' }, text), extra ? h('footer', {}, extra) : null));
  const code = (text) => h('pre', { tabindex: '0' }, text);
  const showDiff = async (b) => {
    try {
      const { diff } = await call('smb_backup_diff', { id: b.id });
      const go = h('button', { type: 'button', class: 'primary', t: () => t('restore'), onclick: () => busy(go, async () => {
        try { await call('smb_backup_restore', { id: b.id, rev: d.rev }); closeSheet(); toast(() => t('restored')); await reload(); } catch (e) { failed(e, null, reload); }
      }) });
      const lines = diff.split('\n').map((l) => h('span', { class: l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : null }, l + '\n'));
      viewer(() => t('backupFrom', { at: when(b.at) }), diff ? [h('p', { class: 'hint', t: () => t('diffHint') }), h('pre', { tabindex: '0' }, lines)] : h('p', { t: () => t('diffNone') }), diff ? [h('button', { type: 'button', class: 'quiet', t: () => t('cancel'), onclick: () => closeSheet() }), go] : null);
    } catch (e) { complain(e); }
  };
  page.main.append(head('server', () => t('sambaVersion', { v: d.version }), h('button', { type: 'button', class: 'quiet', t: () => t('showConfig'), onclick: () => viewer(() => 'smb.conf', code(d.config)) }), h('button', { type: 'button', class: 'quiet', t: () => t('showLog'), onclick: async () => { try { const { log } = await call('smb_log'); viewer(() => t('logTitle'), log ? code(log) : h('p', { t: () => t('logEmpty') })); } catch (e) { complain(e); } } })),
    h('section', { class: 'service' }, h('i', { class: 'led ' + (up ? 'on' : 'red') }), h('div', {}, h('h2', { t: () => t(up ? 'svcUp' : 'svcDown') }), h('p', { t: () => t(!up ? 'svcDownText' : d.units.nmb ? 'svcNmbUp' : 'svcNmbDown') })), buttons),
    h('section', {}, form),
    h('section', {}, h('h2', { t: () => t('backupsTitle') }), h('p', { class: 'lead', t: () => t('backupsLead') }), d.backups.length ? table(['thWhen', 'thSize', 'thNothing'], d.backups.map((b) => h('tr', {}, h('td', {}, h('span', { t: () => when(b.at) }), b.id === 'original' ? h('b', { t: () => ' ' + t('backupOriginal') }) : null), h('td', { class: 'n nowrap', t: () => bytes(b.size) }), h('td', { class: 'n' }, h('button', { type: 'button', class: 'quiet', t: () => t('compare'), onclick: () => showDiff(b) }))))) : h('p', { class: 'empty', t: () => t('backupsEmpty') })));
}
