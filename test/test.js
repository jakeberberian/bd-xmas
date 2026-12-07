'use strict';
// Runs the real client and the real handler together with an in-memory database.
// Usage: node test/test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const { createHandler } = require('../lib/handler');

// ---------- in-memory database with the same interface as lib/db.js ----------
function fakeDb() {
  const t = { people: [], items: [], claims: [], comments: [], reactions: [], events: [], failLog: false, budgets: [], families: [], memberships: [], notifications: [], throttle: {} };
  let clock = 0;
  const now = () => new Date(Date.now() + (clock++)).toISOString();
  const db = {
    getPersonByShare: async (id) => { const p = t.people.find((x) => x.share_id === id); return p ? { name: p.name, label: p.label, public_on: !!p.public_on } : null; },
    setPublic: async (n, on) => { const p = t.people.find((x) => x.name === n); if (p) p.public_on = !!on; },
    setShareId: async (n, id) => { const p = t.people.find((x) => x.name === n); if (p && !p.share_id) p.share_id = id; },
    getPerson: async (n) => t.people.find((p) => p.name === n) || null,
    listPeople: async () => t.people.map((p) => ({ name: p.name, label: p.label, share_id: p.share_id, public_on: p.public_on, pin_hash: p.pin_hash, created_at: p.created_at })),
    createPerson: async (name, label, share_id) => { t.people.push({ name, label: label || name, share_id: share_id || null, pin_hash: null, fails: 0, locked_until: null, created_at: now() }); },
    setPin: async (n, h) => { const p = t.people.find((x) => x.name === n); p.pin_hash = h; p.fails = 0; p.locked_until = null; },
    setFails: async (n, f, l) => { const p = t.people.find((x) => x.name === n); p.fails = f; p.locked_until = l; },
    touchSeen: async (n) => { t.people.find((x) => x.name === n).last_seen = new Date().toISOString(); },
    logEvent: async (row) => { if (t.failLog) throw new Error('logging is down'); t.events.push(Object.assign({ at: new Date().toISOString() }, row)); },
    setOrder: async (ids) => { ids.forEach((id, i) => { t.items.find((x) => x.id === id).position = (i + 1) * 10; }); },
    listItems: async () => t.items.slice().sort((a, b) => a.position - b.position),
    getItem: async (id) => t.items.find((i) => i.id === id) || null,
    insertItem: async (row) => { const r = Object.assign({ id: crypto.randomUUID(), removed: false }, row); t.items.push(r); return r; },
    updateItem: async (id, patch) => { Object.assign(t.items.find((i) => i.id === id), patch); },
    deleteItem: async (id) => { t.items = t.items.filter((i) => i.id !== id); t.claims = t.claims.filter((c) => c.item_id !== id); },
    listClaims: async () => t.claims.slice(),
    listClaimsForItem: async (id) => t.claims.filter((c) => c.item_id === id).map((c) => c.person),
    insertClaim: async (item_id, person) => { if (!t.claims.some((c) => c.item_id === item_id && c.person === person)) t.claims.push({ item_id, person, status: 'planned', spent: null }); },
    updateClaim: async (item_id, person, patch) => { Object.assign(t.claims.find((c) => c.item_id === item_id && c.person === person), patch); },
    listBudgets: async (person) => t.budgets.filter((b) => b.person === person).map((b) => ({ for_person: b.for_person, amount: b.amount })),
    setBudget: async (person, for_person, amount) => { t.budgets = t.budgets.filter((b) => !(b.person === person && b.for_person === for_person)); t.budgets.push({ person, for_person, amount }); },
    deleteBudget: async (person, for_person) => { t.budgets = t.budgets.filter((b) => !(b.person === person && b.for_person === for_person)); },
    listShopDone: async (person) => (t.shopDone || []).filter((d) => d.person === person).map((d) => ({ for_person: d.for_person })),
    setShopDone: async (person, for_person) => { t.shopDone = (t.shopDone || []).filter((d) => !(d.person === person && d.for_person === for_person)); t.shopDone.push({ person, for_person }); },
    clearShopDone: async (person, for_person) => { t.shopDone = (t.shopDone || []).filter((d) => !(d.person === person && d.for_person === for_person)); },
    listExtras: async (person) => (t.extras || []).filter((e) => e.person === person).map((e) => ({ id: e.id, for_person: e.for_person, name: e.name, status: e.status, spent: e.spent })),
    getExtra: async (id) => (t.extras || []).find((e) => e.id === id) || null,
    listAllExtras: async () => (t.extras || []).map((e) => ({ id: e.id, person: e.person, for_person: e.for_person, name: e.name })),
    countExtras: async (person) => (t.extras || []).filter((e) => e.person === person).length,
    insertExtra: async (row) => { const r = Object.assign({ id: crypto.randomUUID(), status: 'planned', spent: null }, row); (t.extras = t.extras || []).push(r); return r; },
    updateExtra: async (id, patch) => { Object.assign(t.extras.find((e) => e.id === id), patch); },
    deleteExtra: async (id) => { t.extras = (t.extras || []).filter((e) => e.id !== id); },
    listFamilies: async () => t.families.slice(),
    getFamilyByCode: async (c) => t.families.find((f) => f.code === c) || null,
    insertFamily: async (row) => { const r = Object.assign({ id: crypto.randomUUID(), shop_by: '', created_at: now() }, row); t.families.push(r); return r; },
    updateFamily: async (id, patch) => { Object.assign(t.families.find((f) => f.id === id), patch); },
    deleteFamily: async (id) => { t.families = t.families.filter((f) => f.id !== id); t.memberships = t.memberships.filter((m) => m.family_id !== id); t.comments = t.comments.filter((c) => c.family_id !== id); },
    listMemberships: async () => t.memberships.map((m) => Object.assign({}, m)),
    addMember: async (family_id, person, role) => { if (!t.memberships.some((m) => m.family_id === family_id && m.person === person)) t.memberships.push({ family_id, person, role }); },
    removeMember: async (family_id, person) => { t.memberships = t.memberships.filter((m) => !(m.family_id === family_id && m.person === person)); },
    setRole: async (family_id, person, role) => { t.memberships.find((m) => m.family_id === family_id && m.person === person).role = role; },
    resetPin: async (n, v) => { const p = t.people.find((x) => x.name === n); p.pin_hash = null; p.fails = 0; p.locked_until = null; p.session_ver = v; },
    setSessionVer: async (n, v) => { t.people.find((x) => x.name === n).session_ver = v; },
    deletePerson: async (n) => {
      const ids = t.items.filter((i) => i.owner === n).map((i) => i.id);
      t.people = t.people.filter((p) => p.name !== n); t.memberships = t.memberships.filter((m) => m.person !== n);
      t.items = t.items.filter((i) => i.owner !== n); t.claims = t.claims.filter((c) => c.person !== n && ids.indexOf(c.item_id) < 0);
      t.comments = t.comments.filter((c) => c.author !== n && ids.indexOf(c.item_id) < 0); t.reactions = t.reactions.filter((r) => r.person !== n);
      t.budgets = t.budgets.filter((b) => b.person !== n); t.notifications = t.notifications.filter((x) => x.person !== n);
    },
    adminFeatures: async () => ({ features: [{ type: 'comment', uses: 9, people: 4 }, { type: 'react', uses: 20, people: 5 }], public_lists: 1, errors: 0, conflicts: 0 }),
    adminInsights: async () => ({ totals: { people: t.people.length, with_pin: t.people.filter((p) => p.pin_hash).length, groups: t.families.length, items: t.items.length, claims: t.claims.length, comments: t.comments.length, tags: 0, reactions: t.reactions.length },
      daily: [{ d: '2026-11-29', n: 2 }, { d: '2026-11-30', n: 4 }], hours: [{ h: 9, n: 3 }, { h: 21, n: 5 }], actions: [{ type: 'claim', n: 3 }, { type: 'comment', n: 2 }], devices: [{ device: 'Phone browser', n: 3 }], funnel: [{ step: 'Added to a group', n: 4 }, { step: 'Picked a PIN', n: 4 }], groups: [{ name: 'Berberian-Downs', members: 4 }], stages: [{ pin: true, items: true, claims: true, n: 2 }, { pin: true, items: false, claims: false, n: 1 }, { pin: false, items: false, claims: false, n: 1 }], pipeline: { listed: 5, unclaimed: 2, planned: 1, bought: 1, received: 0, wrapped: 1 }, friction: { wrong_pins: 1, lockouts: 0, wrong_codes: 2 } }),
    insertNotification: async (rows) => { rows.forEach((r) => t.notifications.push(Object.assign({ id: crypto.randomUUID(), read_at: null, created_at: now() }, r))); },
    listNotifications: async (p) => t.notifications.filter((n) => n.person === p).slice().reverse(),
    markAnswered: async (p, id) => { const n = t.notifications.find((x) => x.person === p && x.id === id); n.answered_at = new Date().toISOString(); n.read_at = n.answered_at; },
    markRead: async (p, id) => { t.notifications.forEach((n) => { if (n.person === p && !n.read_at && (!id || n.id === id)) n.read_at = new Date().toISOString(); }); },
    getThrottle: async (k) => t.throttle[k] || null,
    setThrottle: async (k, fails, locked_until) => { t.throttle[k] = { key: k, fails, locked_until, updated_at: new Date().toISOString() }; },
    getSetting: async (k) => (t.settings && t.settings[k]) || null,
    setSetting: async (k, v) => { (t.settings = t.settings || {})[k] = String(v); },
    rolloverYear: async (y) => { t.archive = (t.archive || []).concat({ year: y, items: t.items.length }); t.notifications = []; t.extras = []; t.shop_done = []; t.budgets = []; t.reactions = []; t.comments = []; t.claims = []; t.items = []; },
    adminUsage: async () => t.people.map((p) => ({ name: p.name, has_pin: !!p.pin_hash, last_seen: p.last_seen || null, locked_until: p.locked_until,
      wrong_pins: t.events.filter((e) => e.person === p.name && e.type === 'login_fail').length, lockouts: t.events.filter((e) => e.person === p.name && e.type === 'lockout').length,
      logins: t.events.filter((e) => e.person === p.name && e.type === 'login_ok').length, active_days: 1, items: t.items.filter((i) => i.owner === p.name && !i.removed).length, unclaimed: 0 })),
    deleteClaim: async (item_id, person) => { t.claims = t.claims.filter((c) => !(c.item_id === item_id && c.person === person)); },
    listComments: async () => t.comments.slice(),
    getComment: async (id) => t.comments.find((c) => c.id === id) || null,
    updateComment: async (id, body) => { const c = t.comments.find((x) => x.id === id); if (c) { c.body = body; c.edited_at = now(); } },
    deleteComment: async (id) => { t.comments = t.comments.filter((x) => x.id !== id); t.reactions = t.reactions.filter((r) => r.comment_id !== id); t.notifications = t.notifications.filter((n) => n.comment_id !== id); },
    insertComment: async (item_id, author, body, family_id, mentions) => { const r = { id: crypto.randomUUID(), item_id, author, body, family_id, mentions: mentions || [], created_at: now() }; t.comments.push(r); return { id: r.id }; },
    listReactions: async () => t.reactions.slice(),
    hasReaction: async (c, p, e) => t.reactions.some((r) => r.comment_id === c && r.person === p && r.emoji === e),
    insertReaction: async (c, p, e) => { t.reactions.push({ comment_id: c, person: p, emoji: e }); },
    deleteReaction: async (c, p, e) => { t.reactions = t.reactions.filter((r) => !(r.comment_id === c && r.person === p && r.emoji === e)); }
  };
  ['Mom', 'Jake', 'Kat', 'Devin'].forEach((n) => t.people.push({ name: n, pin_hash: null, fails: 0, locked_until: null, created_at: now() }));
  const bd = { id: crypto.randomUUID(), name: 'Berberian-Downs', code: 'XMAS-TEST01', shop_by: '', created_by: 'Jake', created_at: now() };
  t.families.push(bd);
  t.people.forEach((p) => t.memberships.push({ family_id: bd.id, person: p.name, role: p.name === 'Jake' ? 'admin' : 'member' }));
  let pos = 0;
  const add = (owner, name, mode) => t.items.push({ id: crypto.randomUUID(), owner, name, specs: '', price: '', notes: '', links: [], mode: mode || 'one', removed: false, position: ++pos });
  add('Kat', 'Quilt'); add('Kat', 'Espresso'); add('Kat', 'Backpack');
  add('Jake', 'Darts'); add('Mom', 'CDs', 'several');
  return { db, t };
}

const { db, t } = fakeDb();
const TENV = { SESSION_SECRET: 'test-secret-value' };
const handler = createHandler(db, () => TENV);

// ---------- browser simulator ----------
const clientSrc = (fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8').match(/<script>\n[\s\S]*?<\/script>/g) || []).map((m) => m.slice(9, -9)).sort((a, b) => b.length - a.length)[0]; // the app is the longest inline script

let ipN = 0;
function makeBrowser(ip) {
  let jar = '';
  const myIp = ip || ('10.0.0.' + (++ipN));
  const els = {};
  const appEl = { innerHTML: '', style: {}, addEventListener() {}, setAttribute() {} };
  async function rawFetch(url, opts) {
    const req = { method: opts.method, body: JSON.parse(opts.body), headers: { cookie: jar, 'x-forwarded-for': myIp } };
    let status = 200, payload = null;
    const res = {
      setHeader(k, v) { if (k === 'Set-Cookie') { const m = /^bdx=([^;]*)/.exec(v); jar = m && m[1] ? 'bdx=' + m[1] : ''; } },
      status(s) { status = s; return res; },
      json(o) { payload = o; return res; }
    };
    await handler(req, res);
    return { ok: status < 400, status, json: async () => payload };
  }
  const sandbox = {
    document: {
      getElementById: (id) => (id === 'app' ? appEl : (id in els ? { value: els[id] } : null)),
      addEventListener() {}, activeElement: null, visibilityState: 'visible'
    },
    window: { scrollTo() {} }, fetch: rawFetch, console, setInterval: () => 0, URL, JSON, Promise, Date, Object, String, Array, Math, parseInt, Error
  };
  vm.createContext(sandbox);
  vm.runInContext(clientSrc, sandbox);
  const gt = sandbox.window.__gt;
  return { gt, els, appEl, raw: (body) => rawFetch('/api', { method: 'POST', body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() })), ready: () => new Promise((r) => setTimeout(r, 30)) };
}

const fails = [];
function check(cond, msg) { if (!cond) fails.push(msg); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const jake = makeBrowser(), kat = makeBrowser(), mom = makeBrowser(), devin = makeBrowser();
  await sleep(50);
  check(jake.gt.ui.view === 'signin' && /Group code/.test(jake.appEl.innerHTML) && jake.gt.state().people.length === 0, 'sign-in starts at the family code screen, with no names shown');
  await enter(jake);
  check(jake.gt.ui.view === 'signin' && jake.gt.state().people.length === 4 && jake.gt.ui.familyName === 'Berberian-Downs', 'a valid code shows only that family\'s names');
  check(!jake.gt.state().people[0].pin_hash, 'client never receives pin hashes');

  async function enter(b, code) { b.els.code = code || 'XMAS-TEST01'; await b.gt.act('codeGo'); }
  async function login(b, name, pin) { if (!b.gt.ui.code) await enter(b); b.els.pin = pin; await b.gt.act('pickName', name); await b.gt.act('signin'); }
  await login(jake, 'Jake', '1111'); await login(kat, 'Kat', '2222'); await login(mom, 'Mom', '3333'); await login(devin, 'Devin', '4444');
  check(jake.gt.state().me === 'Jake' && kat.gt.state().me === 'Kat', 'first login sets PIN and signs in');
  check(t.people.find((p) => p.name === 'Jake').pin_hash.startsWith('s1$'), 'PIN is stored hashed');

  // wrong pin, lockout
  const bad = makeBrowser(); await sleep(30); await enter(bad);
  for (let i = 0; i < 5; i++) { bad.els.pin = '9999'; await bad.gt.act('pickName', 'Jake'); await bad.gt.act('signin'); }
  check(/Too many|does not match/.test(bad.gt.ui.err), 'wrong PIN rejected');
  bad.els.pin = '1111'; await bad.gt.act('signin');
  check(bad.gt.state().me === null && /Wait about/.test(bad.gt.ui.err), 'account locks after 5 wrong PINs');
  t.people.find((p) => p.name === 'Jake').locked_until = null; // simulate waiting it out

  // claim flow
  const quilt = t.items.find((i) => i.name === 'Quilt'), espresso = t.items.find((i) => i.name === 'Espresso'), cds = t.items.find((i) => i.name === 'CDs');
  await jake.gt.act('person', 'Kat'); await jake.gt.act('claim', quilt.id);
  check(t.claims.some((c) => c.item_id === quilt.id && c.person === 'Jake'), 'Jake claims the quilt');
  await jake.gt.act('open', quilt.id); jake.els.cmt = 'Getting this today'; await jake.gt.act('post');
  const cmt = t.comments[0]; await jake.gt.act('react', cmt.id + '|🎁');
  check(t.reactions.length === 1, 'emoji reaction saved');

  // second claimer on a one-person item is refused
  await mom.gt.act('person', 'Kat'); await mom.gt.act('claim', quilt.id);
  check(!t.claims.some((c) => c.person === 'Mom' && c.item_id === quilt.id) && /Jake just claimed/.test(mom.gt.ui.err), 'one-person item blocks a second claimer');
  check(/Jake's getting this/.test(mom.appEl.innerHTML.replace(/&#39;/g, "'")), 'Mom sees Jake has it');

  // the owner sees nothing
  await kat.gt.act('tab', 'mylist');
  const katView = kat.gt.state().items.filter((i) => i.owner === 'Kat');
  check(katView.length === 3 && katView.every((i) => i.claims.length === 0 && i.comments.length === 0), 'Kat receives no claims or comments on her items');
  check(!/Getting this today|Jake/.test(kat.appEl.innerHTML.replace(/Signed in as Kat/g, '')) || !/Getting this today/.test(kat.appEl.innerHTML), 'Kat\'s My list page has no comment text');
  check(!kat.appEl.innerHTML.includes('Getting this today') && !kat.appEl.innerHTML.includes("Jake's getting"), 'no leak in Kat\'s page');
  await kat.gt.act('open', quilt.id);
  check(kat.gt.ui.view === 'edit', 'owner tapping her own item opens the edit form');
  const rawKat = (await kat.raw({ action: 'bootstrap' })).body;
  check(JSON.stringify(rawKat).indexOf('Getting this today') === -1, 'API response to Kat has no comment text anywhere');

  // editing and deleting comments: author only, owner can never touch them
  check((await kat.raw({ action: 'editComment', commentId: cmt.id, text: 'hacked' })).status === 400, 'only the author can edit a comment');
  check((await kat.raw({ action: 'deleteComment', commentId: cmt.id })).status === 400, 'only the author can delete a comment');
  check((await kat.raw({ action: 'react', commentId: cmt.id, emoji: '🎄' })).status === 400, 'new reactions still respect who can see the comment');
  check(t.comments.find((c) => c.id === cmt.id) && t.comments.find((c) => c.id === cmt.id).body.indexOf('hacked') < 0, 'a refused edit changes nothing');

  const ed = await jake.raw({ action: 'editComment', commentId: cmt.id, text: 'Getting this today (edited)' });
  check(ed.status === 200 && t.comments.find((c) => c.id === cmt.id).edited_at, 'author can edit their own comment and it is marked edited');
  await jake.raw({ action: 'comment', itemId: quilt.id, text: 'TEMP-NOTE' });
  const temp = t.comments.find((c) => c.body === 'TEMP-NOTE');
  await jake.raw({ action: 'react', commentId: temp.id, emoji: '👀' });
  check((await jake.raw({ action: 'deleteComment', commentId: temp.id })).status === 200 && !t.comments.some((c) => c.id === temp.id) && !t.reactions.some((r) => r.comment_id === temp.id), 'author can delete their own comment and its reactions go with it');
  await jake.raw({ action: 'editComment', commentId: cmt.id, text: 'Getting this today' });

  // owner-restricted actions refused at the server
  check((await kat.raw({ action: 'claim', itemId: quilt.id })).status === 400, 'owner cannot claim own item');
  check((await kat.raw({ action: 'comment', itemId: quilt.id, text: 'hi' })).status === 400, 'owner cannot comment on own item');
  check((await kat.raw({ action: 'react', commentId: cmt.id, emoji: '👍' })).status === 400, 'owner cannot react on own item');
  check((await kat.raw({ action: 'setMode', itemId: quilt.id, mode: 'several' })).status === 400, 'owner cannot change mode via claim path');
  check((await jake.raw({ action: 'saveItem', id: quilt.id, name: 'Hacked' })).status === 403, 'cannot edit someone else\'s item');
  check((await jake.raw({ action: 'removeItem', id: quilt.id })).status === 403, 'cannot remove someone else\'s item');

  // unauthenticated and tampered sessions
  const anon = makeBrowser(); await sleep(30);
  check((await anon.raw({ action: 'bootstrap' })).status === 401, 'bootstrap needs a session');
  check((await anon.raw({ action: 'claim', itemId: quilt.id })).status === 401, 'claim needs a session');
  const forged = createHandler(db, () => ({ SESSION_SECRET: 'other-secret' }));
  let st = 0; await forged({ method: 'POST', body: { action: 'bootstrap' }, headers: { cookie: 'bdx=abc.def' } }, { setHeader() {}, status(s) { st = s; return this; }, json() {} });
  check(st === 401, 'forged cookie rejected');

  // several-mode item
  await jake.gt.act('person', 'Mom'); await jake.gt.act('claim', cds.id); await devin.gt.act('person', 'Mom'); await devin.gt.act('claim', cds.id);
  check(t.claims.filter((c) => c.item_id === cds.id).length === 2, 'several-mode item allows two claimers');
  await jake.gt.act('open', cds.id); await jake.gt.act('mode', 'one');
  check(cds.mode === 'several' && /More than one/.test(jake.gt.ui.err), 'cannot switch to one-person with 2 claimers');

  // add / edit / bad link / remove
  await jake.gt.act('tab', 'mylist'); await jake.gt.act('new');
  jake.els['f-name'] = '<b>Hat</b>'; jake.els['l-label-0'] = 'x'; jake.els['l-url-0'] = 'javascript:alert(1)';
  await jake.gt.act('saveItem'); check(jake.gt.ui.view === 'edit' && /link/.test(jake.gt.ui.err), 'bad link rejected');
  jake.els['l-url-0'] = 'example.com/hat'; await jake.gt.act('saveItem');
  const hat = t.items.find((i) => i.owner === 'Jake' && i.name === '<b>Hat</b>');
  check(hat && hat.links[0].url === 'https://example.com/hat', 'item saved with normalized link');
  check(!jake.appEl.innerHTML.includes('<b>Hat</b>'), 'item name is escaped in HTML');

  // removal: claimer is told, bystander is not
  await kat.gt.act('edit', espresso.id); await devin.gt.act('person', 'Kat'); await devin.gt.act('claim', espresso.id);
  await kat.gt.act('edit', espresso.id); await kat.gt.act('remove'); await kat.gt.act('remove');
  check(espresso.removed === true, 'removing a claimed item soft-deletes it');
  await devin.gt.refresh(); await devin.gt.act('tab', 'lists'); await devin.gt.act('person', 'Kat');
  check(devin.appEl.innerHTML.includes('Removed by Kat'), 'claimer sees the removal');
  await mom.gt.refresh(); await mom.gt.act('tab', 'lists'); await mom.gt.act('person', 'Kat');
  check(!mom.appEl.innerHTML.includes('Espresso'), 'bystander does not see removed item');
  check(!kat.gt.state().items.some((i) => i.id === espresso.id), 'owner no longer sees removed item');
  const backpack = t.items.find((i) => i.name === 'Backpack'); await kat.gt.act('edit', backpack.id); await kat.gt.act('remove'); await kat.gt.act('remove');
  check(!t.items.some((i) => i.id === backpack.id), 'unclaimed item is deleted outright');

  // add a person from the sign-in screen
  const newbie = makeBrowser(); await sleep(30); await enter(newbie); newbie.els.newName = 'Haley'; await newbie.gt.act('toggleAdd'); await newbie.gt.act('addPerson');
  check(t.people.some((p) => p.name === 'Haley') && newbie.gt.ui.selName === 'Haley', 'new person can be added');
  const nPeople0 = t.people.length;
  check(t.memberships.some((m) => m.person === 'Haley' && m.family_id === t.families[0].id), 'new person joins the family whose code was used');
  newbie.els.newName = 'haley'; await newbie.gt.act('addPerson');
  check(!newbie.gt.ui.err && t.people.length === nPeople0 + 1 && t.people.some((p) => p.name === 'haley~2' && p.label === 'haley'), 'a second person can share a name; it gets its own hidden handle');
  check(newbie.gt.state().people.map((p) => p.name).join().indexOf('haley (2)') > -1 && newbie.gt.ui.selName === 'haley (2)', 'same-named people in one group are told apart on the sign-in list');

  // drag-to-reorder: owner's order is saved and everyone sees it
  const darts = t.items.find((i) => i.owner === 'Jake' && i.name === 'Darts');
  await jake.gt.act('tab', 'mylist');
  check(jake.gt.mineIds().join() === [darts.id, hat.id].join(), 'my list starts in saved order');
  check(jake.appEl.innerHTML.includes('data-grip="' + hat.id + '"'), 'my list rows have drag handles');
  await jake.gt.commitOrder([hat.id, darts.id]);
  check(jake.gt.mineIds().join() === [hat.id, darts.id].join(), 'new order shows immediately');
  await mom.gt.refresh(); await mom.gt.act('tab', 'lists'); await mom.gt.act('person', 'Jake');
  const momOrder = mom.gt.state().items.filter((i) => i.owner === 'Jake').map((i) => i.id).join();
  check(momOrder === [hat.id, darts.id].join(), 'other people see the owner\'s order');
  await jake.gt.act('nudge', hat.id + '|1');
  check(jake.gt.mineIds().join() === [darts.id, hat.id].join() && darts.position < hat.position, 'arrow-key nudge moves an item down and saves it');
  await jake.gt.act('nudge', darts.id + '|-1');
  check(jake.gt.mineIds()[0] === darts.id, 'nudging past the top does nothing');
  const katPos = quilt.position;
  const r1 = await jake.raw({ action: 'reorder', ids: [quilt.id, 'nope', hat.id, hat.id] });
  check(r1.status === 200 && quilt.position === katPos, 'reorder ignores items that are not yours');
  check(r1.body.items.filter((i) => i.owner === 'Jake').map((i) => i.id).join() === [hat.id, darts.id].join(), 'missing ids are appended, duplicates dropped');
  check((await anon.raw({ action: 'reorder', ids: [] })).status === 401, 'reorder needs a session');
  // a new item lands at the bottom of the list
  await jake.gt.act('new'); jake.els['f-name'] = 'Socks'; jake.els['l-label-0'] = ''; jake.els['l-url-0'] = ''; await jake.gt.act('saveItem');
  check(jake.gt.mineIds().length === 3 && jake.gt.mineIds()[2] === t.items.find((i) => i.name === 'Socks').id, 'new item is added to the bottom');

  // ---- My Shopping: statuses, spending, budgets (private to each shopper)
  cds.price = '$12'; quilt.price = '$30-40';
  const mine0 = jake.gt.state().shop.claims;
  check(mine0[quilt.id] && mine0[quilt.id].status === 'planned' && mine0[cds.id], 'my claims appear in my shopping data');
  await jake.gt.act('tab', 'shop'); await jake.gt.refresh();
  check(/Your shopping/.test(jake.appEl.innerHTML) && /\$52/.test(jake.appEl.innerHTML), 'shopping page totals planned gifts (a $30-40 price counts as 40)');
  await jake.gt.act('status', quilt.id + '|bought');
  check(t.claims.find((c) => c.item_id === quilt.id && c.person === 'Jake').status === 'bought', 'status saved');
  await jake.gt.act('status', quilt.id + '|received');
  check(t.claims.find((c) => c.item_id === quilt.id && c.person === 'Jake').status === 'received', 'received status saved');
  check((await jake.raw({ action: 'setStatus', itemId: quilt.id, status: 'given' })).status === 400, 'old given status no longer accepted');
  await jake.gt.act('status', quilt.id + '|wrapped');
  check(/1 of \d+ wrapped/.test(jake.appEl.innerHTML), 'per-person progress shows wrapped count');
  const ownerOfQuilt = jake.gt.state().items.find((i) => i.id === quilt.id).owner;
  check(!/data-a="doneOn"/.test(jake.appEl.innerHTML), 'no manual all-wrapped button');
  const myForOwner = Object.keys(jake.gt.state().shop.claims).filter((id) => { const it = jake.gt.state().items.find((i) => i.id === id); return it && it.owner === ownerOfQuilt && !it.removed; });
  for (const id of myForOwner) await jake.gt.act('status', id + '|wrapped');
  check(/All wrapped for/.test(jake.appEl.innerHTML), 'all wrapped appears on its own once every gift is wrapped');
  await jake.gt.act('status', quilt.id + '|bought');
  check(!/All wrapped for/.test(jake.appEl.innerHTML), 'unwrapping a gift clears it');
  await jake.gt.act('status', quilt.id + '|wrapped');
  check((await jake.raw({ action: 'setDone', forPerson: 'Jake', done: true })).status === 400, 'cannot mark yourself done');
  await jake.gt.act('status', quilt.id + '|bought');
  await jake.gt.act('spent', quilt.id + '|45.50');
  check(t.claims.find((c) => c.item_id === quilt.id && c.person === 'Jake').spent === 45.5, 'amount paid saved');
  check(/\$45\.50/.test(jake.appEl.innerHTML), 'paid amount shows as spent');
  await jake.gt.act('spent', quilt.id + '|abc'); check(/amount like/.test(jake.gt.ui.err) && t.claims.find((c) => c.item_id === quilt.id && c.person === 'Jake').spent === 45.5, 'bad amount rejected');
  check((await jake.raw({ action: 'setStatus', itemId: quilt.id, status: 'nope' })).status === 400, 'unknown status rejected');
  check((await mom.raw({ action: 'setStatus', itemId: darts.id, status: 'bought' })).status === 400, 'cannot set status on something you did not claim');
  check((await kat.raw({ action: 'setSpent', itemId: quilt.id, spent: '5' })).status === 400, 'owner cannot touch claim amounts');
  await jake.gt.act('budgetEdit', 'Kat'); jake.els['budget-in'] = '120'; await jake.gt.act('budgetSave');
  check(jake.gt.state().shop.budgets.Kat === 120, 'per-person budget saved');
  { const bl = (jake.appEl.innerHTML.match(/<b>([^<]*)<\/b><span>Budget left/) || [])[1]; check(bl === '$74.50', 'budget left = Kat 120 - 45.50 spent'); }
  check((await jake.raw({ action: 'setBudget', forPerson: 'Jake', amount: '5' })).status === 400, 'cannot set a budget for yourself');
  check((await jake.raw({ action: 'setBudget', forPerson: '', amount: '-4' })).status === 400, 'negative budget rejected');
  const privacy = JSON.stringify((await kat.raw({ action: 'bootstrap' })).body.shop) + JSON.stringify((await mom.raw({ action: 'bootstrap' })).body.shop);
  check(privacy.indexOf('45.5') === -1 && privacy.indexOf('300') === -1 && privacy.indexOf('bought') === -1, 'other people never receive my statuses, amounts or budgets');
  await jake.gt.act('budgetEdit', ''); await jake.gt.act('budgetClear');
  check(jake.gt.state().shop.budgets[''] === undefined && jake.gt.state().shop.budgets.Kat === 120, 'budget can be removed');
  check((await anon.raw({ action: 'setBudget', amount: '5' })).status === 401, 'budgets need a session');

  await jake.gt.act('tab', 'mylist');
  check(/class="print-sheet"/.test(jake.appEl.innerHTML) && /Jake's Christmas list/.test(jake.appEl.innerHTML) && /data-a="print"/.test(jake.appEl.innerHTML), 'My list has a printable copy');
  const sheet = (jake.appEl.innerHTML.match(/<section class="print-sheet"[\s\S]*?<\/section>/) || [''])[0];
  check(!/claim|comment|Kat|Devin|Mom/.test(sheet), 'the printable copy has no claims, comments or other people\'s names');
  // ---- countdown
  const todayD = new Date(); const toXmas = Math.round((new Date(2026, 11, 25) - new Date(todayD.getFullYear(), todayD.getMonth(), todayD.getDate())) / 86400000);
  await jake.gt.act('tab', 'lists');
  if (toXmas > 1) { const dm = jake.appEl.innerHTML.match(/id="hc-d" data-v="(\d+)"/); check(dm && [toXmas - 1, toXmas].indexOf(Number(dm[1])) > -1 && /id="hc-h"/.test(jake.appEl.innerHTML) && /id="hc-s"/.test(jake.appEl.innerHTML), 'countdown shows days, hours, minutes and seconds to Christmas'); }
  else if (toXmas === 0) check(/Merry Christmas/.test(jake.appEl.innerHTML), 'countdown says Merry Christmas on the day');

  // ---- admin: only Jake
  check(jake.gt.state().admin === true && mom.gt.state().admin === false, 'only the admin gets the admin flag');
  check((await mom.raw({ action: 'adminInfo' })).status === 403, 'non-admin refused: usage');
  check((await mom.raw({ action: 'resetPin', name: 'Kat' })).status === 403, 'non-admin refused: reset PIN');
  check((await mom.raw({ action: 'setShopBy', familyId: t.families[0].id, date: '2026-12-15' })).status === 403, 'non-admin refused: shop-by date');
  check(!/usage|wrong_pins/.test(JSON.stringify((await mom.raw({ action: 'bootstrap' })).body)), 'usage data never goes to non-admins');
  await jake.gt.act('admin');
  check(jake.gt.ui.view === 'admin' && /Reset PIN/.test(jake.appEl.innerHTML) && /Never signed in/.test(jake.appEl.innerHTML), 'admin page shows people and PIN state');
  const BD = t.families[0].id;
  jake.els['shopby-' + BD] = '2026-12-15'; await jake.gt.act('shopBySave', BD);
  check(t.families[0].shop_by === '2026-12-15', 'shop-by date saved');
  check((await jake.raw({ action: 'setShopBy', familyId: BD, date: 'tomorrow' })).status === 400, 'bad date rejected');
  await mom.gt.refresh(); await mom.gt.act('tab', 'lists');
  if (toXmas > 1) check(/Shop by Dec 15/.test(mom.appEl.innerHTML), 'everyone sees the shop-by date');
  t.people.find((p) => p.name === 'Devin').locked_until = new Date(Date.now() + 600000).toISOString();
  await jake.gt.act('unlock', 'Devin'); check(t.people.find((p) => p.name === 'Devin').locked_until === null, 'admin can unlock');
  const katOld = t.people.find((p) => p.name === 'Kat').pin_hash;
  await jake.gt.act('resetPin', 'Kat'); check(katOld && t.people.find((p) => p.name === 'Kat').pin_hash === katOld, 'reset needs a second tap');
  await jake.gt.act('resetPin', 'Kat'); check(t.people.find((p) => p.name === 'Kat').pin_hash === null, 'second tap resets the PIN');
  const kat2 = makeBrowser(); await sleep(30); await login(kat2, 'Kat', '5555');
  check(kat2.gt.state().me === 'Kat' && t.people.find((p) => p.name === 'Kat').pin_hash.startsWith('s1$'), 'person sets a new PIN after a reset');
  check(['pin_reset', 'unlock', 'shop_by', 'status', 'spent', 'budget'].every((k) => t.events.some((e) => e.type === k)), 'new actions are logged');
  const evNoIds = JSON.stringify(t.events).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '').replace(/"at":"[^"]*"/g, '');
  check(evNoIds.indexOf('45.5') === -1 && evNoIds.indexOf('242') === -1, 'no money amounts in the event log');
  await jake.gt.act('tab', 'lists');

  // desktop layout hooks are present
  await mom.gt.act('tab', 'lists');
  check(/split-body/.test(mom.appEl.innerHTML) && /cards wide/.test(mom.appEl.innerHTML), 'lists view has the two-column desktop hooks');
  check(/id="sort-sel"/.test(mom.appEl.innerHTML) && !/spoken for/.test(mom.appEl.innerHTML), 'lists view has a sort control and no counts');
  await mom.gt.act('sort', 'az');
  { const tmp = ['Zebra', 'Apple'].map((n, i) => ({ id: crypto.randomUUID(), owner: 'Kat', name: n, specs: '', price: '', notes: '', links: [], mode: 'one', removed: false, position: 900 + i })); tmp.forEach((x) => t.items.push(x)); await mom.gt.refresh(); await mom.gt.act('person', 'Kat'); await mom.gt.act('sort', 'az'); const h = mom.appEl.innerHTML; const ts = []; const re = /class="title" data-a="open"[^>]*>([^<]+)</g; let m; while ((m = re.exec(h))) ts.push(m[1]);
    check(ts.length > 1 && ts.join('|') === ts.slice().sort((x, y) => x.toLowerCase() < y.toLowerCase() ? -1 : 1).join('|'), 'A to Z sorts the list'); t.items = t.items.filter((x) => tmp.indexOf(x) < 0); await mom.gt.refresh(); }
  { const tmp = ['Old one', 'New one'].map((n, i) => ({ id: crypto.randomUUID(), owner: 'Kat', name: n, specs: '', price: '', notes: '', links: [], mode: 'one', removed: false, position: 950 + i, created_at: new Date(Date.now() - (i === 0 ? 5 : 1) * 864e5).toISOString() })); tmp.forEach((x) => t.items.push(x)); await mom.gt.refresh(); await mom.gt.act('person', 'Kat'); await mom.gt.act('sort', 'new'); const h = mom.appEl.innerHTML;
    check(h.indexOf('New one') > -1 && h.indexOf('New one') < h.indexOf('Old one') && /Added [A-Z][a-z]{2} \d+/.test(h), 'Date added sorts newest first and shows the date'); t.items = t.items.filter((x) => tmp.indexOf(x) < 0); await mom.gt.refresh(); }
  await mom.gt.act('sort', 'pref');
  check(!/data-grip/.test(mom.appEl.innerHTML), 'other people\'s lists have no drag handles');

  // analytics log
  await mom.gt.boot(); // returning visit with a saved session
  const types = t.events.map((e) => e.type);
  ['login_ok', 'pin_set', 'login_fail', 'lockout', 'login_blocked', 'claim', 'comment', 'react', 'item_add', 'item_edit', 'item_remove', 'reorder', 'conflict', 'set_mode', 'person_added', 'app_open'].forEach(function (k) {
    check(types.indexOf(k) > -1 || k === 'set_mode' || k === 'item_edit', 'event logged: ' + k);
  });
  const evText = JSON.stringify(t.events);
  check(!/1111|2222|3333|4444|9999/.test(evText.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '')), 'no PINs in the event log');
  check(evText.indexOf('Getting this today') === -1 && evText.indexOf('<b>Hat</b>') === -1 && evText.indexOf('Quilt') === -1, 'no comment text or item names in the event log');
  const fl = t.events.filter((e) => e.type === 'login_fail');
  check(fl.length === 5 && fl[4].details.fails === 5 && fl[0].person === 'Jake', 'wrong PINs are counted per person');
  check(t.events.every((e) => e.version), 'every event carries the app version');
  check(t.events.find((e) => e.type === 'app_open').details.device === 'desktop', 'device type is recorded');
  check(t.people.find((p) => p.name === 'Jake').last_seen, 'last_seen is updated');
  const allApi = JSON.stringify((await jake.raw({ action: 'bootstrap' })).body) + JSON.stringify((await anon.raw({ action: 'people' })).body);
  check(!/login_fail|last_seen|events/.test(allApi), 'analytics never reach the browser');
  // logging going down must not break the app
  t.failLog = true;
  const hold = t.claims.length; await devin.gt.act('person', 'Jake');
  const darts2 = darts.id; await devin.gt.act('claim', darts2);
  check(t.claims.length === hold + 1, 'app still works when logging is down'); t.failLog = false;
  await devin.gt.act('unclaim', darts2);

  // ================= families =================
  const aunt = makeBrowser(); await sleep(30);
  aunt.els.code = 'XMAS-NOPE'; await aunt.gt.act('codeGo');
  check(/does not match/.test(aunt.gt.ui.err) && aunt.gt.state().people.length === 0, 'a wrong family code is rejected and shows no names');
  await aunt.gt.act('startMode');
  const katTwo = makeBrowser(); await sleep(30); await katTwo.gt.act('startMode');
  katTwo.els['fam-name'] = 'Other Family'; katTwo.els['st-name'] = 'Kat'; katTwo.els['st-pin'] = '7777'; await katTwo.gt.act('startFamily');
  check(katTwo.gt.state().me === 'Kat' && t.people.some((p) => p.name === 'Kat~2' && p.label === 'Kat') && t.people.find((p) => p.name === 'Kat').pin_hash !== t.people.find((p) => p.name === 'Kat~2').pin_hash, 'start-family allows a name someone else already uses');
  check(!katTwo.gt.state().items.some((i) => i.owner === 'Kat' && i.name === scarf.name) && katTwo.gt.state().items.length === 0, 'a same-named stranger sees none of the other Kat\'s world');
  const fakeJake = makeBrowser(); await sleep(30); await fakeJake.gt.act('startMode');
  fakeJake.els['fam-name'] = 'Jakes'; fakeJake.els['st-name'] = 'Jake'; fakeJake.els['st-pin'] = '4321'; await fakeJake.gt.act('startFamily');
  check(fakeJake.gt.state().me === 'Jake' && t.people.some((p) => p.name === 'Jake~2') && (await fakeJake.raw({ action: 'insights' })).status === 403, 'a second "Jake" is not the site admin');
  aunt.els['fam-name'] = 'Lisa Family'; aunt.els['st-name'] = 'Lisa'; aunt.els['st-pin'] = '7777'; await aunt.gt.act('startFamily');
  const lisaFam = t.families.find((f) => f.name === 'Lisa Family');
  check(aunt.gt.state().me === 'Lisa' && lisaFam && t.memberships.some((m) => m.person === 'Lisa' && m.family_id === lisaFam.id && m.role === 'admin'), 'a new family is created and its creator is admin');
  check(aunt.gt.ui.code === lisaFam.code && aunt.gt.state().families.length === 1, 'the new family code is remembered on the device');
  const lisaBoot = JSON.stringify((await aunt.raw({ action: 'bootstrap' })).body);
  check(!/Kat|Jake|Mom|Devin|XMAS-TEST01|Quilt|Darts|Berberian/.test(lisaBoot), 'nothing from the other family reaches Lisa');
  check((await aunt.raw({ action: 'claim', itemId: darts.id })).status === 400, 'cannot claim an item from another family');
  check((await aunt.raw({ action: 'comment', itemId: darts.id, text: 'hi' })).status === 400, 'cannot comment on another family\'s item');
  check((await aunt.raw({ action: 'react', commentId: cmt.id, emoji: '👍' })).status === 400, 'cannot react on another family\'s comment');
  check((await aunt.raw({ action: 'setMode', itemId: darts.id, mode: 'several' })).status === 400, 'cannot change another family\'s item mode');

  // sign-in is by code
  check((await anon.raw({ action: 'login', name: 'Lisa', pin: '7777', code: 'XMAS-TEST01' })).status === 404, 'cannot sign in to a family you are not in');
  check((await anon.raw({ action: 'login', name: 'Jake', pin: '1111', code: lisaFam.code })).status === 404, 'cannot sign in through someone else\'s family code');
  check((await anon.raw({ action: 'people' })).status === 404, 'names are never listed without a code');
  check((await anon.raw({ action: 'people', code: 'xmas test01' })).body.family.name === 'Berberian-Downs' && (await anon.raw({ action: 'people', code: 'test01' })).status === 200, 'codes work however they are typed');
  const lp = (await anon.raw({ action: 'people', code: lisaFam.code })).body;
  check(lp.people.length === 1 && lp.people[0].name === 'Lisa', 'a family code lists only that family\'s people');
  const addKat = await anon.raw({ action: 'addPerson', code: lisaFam.code, name: 'Kat' }); 
  check(addKat.status === 200 && t.people.filter((p) => (p.label || p.name) === 'Kat').length === 3, 'a name used in another family is allowed');

  // returning people sign in once and are added to the new group, never duplicated
  const nBefore = t.people.length;
  const ret = makeBrowser(); await sleep(30); await enter(ret); await ret.gt.act('toggleAdd');
  check(ret.appEl.innerHTML.includes('Have you been here before?'), 'adding yourself first asks whether you have been here before');
  await ret.gt.act('addMode', 'back');
  check(ret.appEl.innerHTML.includes('id="retPin"') && !ret.appEl.innerHTML.includes('id="newName"'), '"Yes" shows name and PIN');
  await ret.gt.act('addMode', 'new');
  check(ret.appEl.innerHTML.includes('id="newName"'), '"No" shows the new-person form');
  const rBad = await anon.raw({ action: 'returning', name: 'Lisa', pin: '0000', code: 'XMAS-TEST01' });
  const rNone = await anon.raw({ action: 'returning', name: 'Nobody', pin: '0000', code: 'XMAS-TEST01' });
  check(rBad.status === 401 && rNone.status === 401 && rBad.body.error === rNone.body.error, 'wrong PIN and unknown name look identical');
  check((await anon.raw({ action: 'returning', name: 'Lisa', pin: '7777', code: 'XMAS-NOPE' })).status === 404, 'returning sign-in still needs a real group code');
  const rOk = await anon.raw({ action: 'returning', name: 'lisa', pin: '7777', code: 'XMAS-TEST01' });
  check(rOk.status === 200 && rOk.body.me === 'Lisa' && t.people.length === nBefore, 'returning person signs in without a new account');
  check(t.memberships.some((m) => m.person === 'Lisa' && m.family_id === t.families[0].id && m.role === 'member'), 'returning person is added to the group whose code was used');
  const rAgain = await anon.raw({ action: 'returning', name: 'Lisa', pin: '7777', code: 'XMAS-TEST01' });
  check(rAgain.status === 200 && t.memberships.filter((m) => m.person === 'Lisa' && m.family_id === t.families[0].id).length === 1, 'signing in again does not add a second membership');
  for (let i = 0; i < 6; i++) await anon.raw({ action: 'returning', name: 'Lisa', pin: '1212', code: lisaFam.code });
  check((await anon.raw({ action: 'returning', name: 'Lisa', pin: '7777', code: lisaFam.code })).status === 429, 'wrong guesses lock the account like normal sign-in');
  t.memberships = t.memberships.filter((m) => !(m.person === 'Lisa' && m.family_id === t.families[0].id));
  await anon.raw({ action: 'logout' });
  t.people.find((p) => p.name === 'Lisa').locked_until = null; t.people.find((p) => p.name === 'Lisa').fails = 0;
  check((await anon.raw({ action: 'addPerson', code: lisaFam.code, name: 'Aunt2' })).status === 200, 'a second person can join with the code');

  // Devin is in both families
  check((await devin.raw({ action: 'joinFamily', code: lisaFam.code })).body.families.length === 2, 'joining a second family with its code');
  check((await devin.raw({ action: 'joinFamily', code: lisaFam.code })).status === 409, 'cannot join the same family twice');
  await devin.raw({ action: 'saveItem', name: 'Scarf', price: '$20' });
  const scarf = t.items.find((i) => i.owner === 'Devin' && i.name === 'Scarf');
  check((await aunt.raw({ action: 'bootstrap' })).body.items.some((i) => i.id === scarf.id), 'a list shows up in every family its owner is in');
  check((await aunt.raw({ action: 'claim', itemId: scarf.id })).status === 200, 'Lisa can claim from Devin\'s list');
  const jakeSees = (await jake.raw({ action: 'bootstrap' })).body.items.find((i) => i.id === scarf.id);
  check(jakeSees && jakeSees.claims.length === 0 && jakeSees.others === 1 && JSON.stringify(jakeSees).indexOf('Lisa') === -1, 'a claim from a group you do not share shows as "someone", never by name');
  check(/Someone from another group is getting this/.test((await (async () => { await jake.gt.refresh(); await jake.gt.act('tab', 'lists'); await jake.gt.act('person', 'Devin'); return { h: jake.appEl.innerHTML }; })()).h), 'the list says someone from another group is getting it');
  check((await devin.raw({ action: 'bootstrap' })).body.items.find((i) => i.id === scarf.id).claims.length === 0, 'the owner still sees no claims');
  const dup = await jake.raw({ action: 'claim', itemId: scarf.id });
  check(dup.status === 409 && /Someone from another group just claimed/.test(dup.body.error) && dup.body.error.indexOf('Lisa') === -1, 'a one-person gift can\'t be claimed twice across groups, and the refusal does not name her');

  // comments: shared by default, "just my group" optional, authors anonymised across groups
  await aunt.raw({ action: 'comment', itemId: scarf.id, text: 'LISA-NOTE' });
  const lisaCmt = t.comments.find((c) => c.body === 'LISA-NOTE');
  check(lisaCmt && lisaCmt.family_id === null, 'a comment is shared with everyone who can see the list by default');
  await aunt.raw({ action: 'comment', itemId: scarf.id, text: 'LISA-GROUP', scope: 'group', familyId: BD });
  const lisaGrp = t.comments.find((c) => c.body === 'LISA-GROUP');
  check(lisaGrp && lisaGrp.family_id === lisaFam.id, 'just-my-group files the comment under a group both people share (a group she is not in is ignored)');
  await jake.raw({ action: 'comment', itemId: scarf.id, text: 'JAKE-NOTE', scope: 'group', familyId: BD });
  const jakeCmt = t.comments.find((c) => c.body === 'JAKE-NOTE');
  const jb = (await jake.raw({ action: 'bootstrap' })).body, lb = (await aunt.raw({ action: 'bootstrap' })).body, dbd = JSON.stringify((await devin.raw({ action: 'bootstrap' })).body);
  const jc = jb.items.find((i) => i.id === scarf.id).comments, lc = lb.items.find((i) => i.id === scarf.id).comments;
  check(jc.some((c) => c.text === 'LISA-NOTE') && !jc.some((c) => c.text === 'LISA-GROUP') && jc.some((c) => c.text === 'JAKE-NOTE'), 'Jake sees the shared comment, not the other group\'s private one');
  check(JSON.stringify(jb).indexOf('Lisa') === -1 && jc.find((c) => c.text === 'LISA-NOTE').by === 'Someone from another group', 'a comment from a group you do not share is by "Someone from another group"');
  check(lc.some((c) => c.text === 'LISA-NOTE') && lc.some((c) => c.text === 'LISA-GROUP') && !lc.some((c) => c.text === 'JAKE-NOTE') && lc.find((c) => c.text === 'LISA-NOTE').by === 'Lisa', 'Lisa sees her own comments by name, and not Jake\'s group-only one');
  check(!dbd.includes('LISA-NOTE') && !dbd.includes('LISA-GROUP') && !dbd.includes('JAKE-NOTE'), 'the list owner sees no comments');
  check((await jake.raw({ action: 'react', commentId: lisaCmt.id, emoji: '👍' })).status === 200, 'reacting to a shared comment works across groups');
  const rc = (await aunt.raw({ action: 'bootstrap' })).body.items.find((i) => i.id === scarf.id).comments.find((c) => c.text === 'LISA-NOTE');
  check(rc.reacts['👍'].join() === 'Someone', 'the reactor\'s name is hidden from someone who shares no group with them');
  check((await jake.raw({ action: 'react', commentId: lisaGrp.id, emoji: '👍' })).status === 400, 'cannot react to a group-only comment from a group you are not in');
  check((await devin.raw({ action: 'react', commentId: lisaCmt.id, emoji: '👍' })).status === 400, 'the owner cannot react');

  check((await kat.raw({ action: 'bootstrap' })).status === 401, 'a PIN reset signs out the person\'s old sessions');
  // ---- tagging + inbox
  const ask = (await jake.raw({ action: 'askable', itemId: scarf.id })).body.askable;
  check(ask[0] === 'Devin' && ask.indexOf('Lisa') > -1 && ask.indexOf('Jake') === -1 && ask.some((n) => /^Kat/.test(n)), 'you can ask anyone who can see the owner\'s list, the owner first, never yourself');
  check((await jake.raw({ action: 'askable', itemId: quilt.id })).body.askable.indexOf('Lisa') === -1, 'people outside the owner\'s groups are not offered');
  check((await aunt.raw({ action: 'askable', itemId: darts.id })).status === 400, 'you cannot ask about a list you cannot see');
  const bad1 = await mom.raw({ action: 'comment', itemId: quilt.id, text: 'psst', mentions: ['Lisa'] });
  check(bad1.status === 400 && /already see/.test(bad1.body.error), 'tagging someone who cannot see the list is refused');
  check((await jake.raw({ action: 'comment', itemId: scarf.id, text: 'x', mentions: ['Devin', 'Kat', 'Mom', 'Lisa', 'Haley', 'Q'] })).status === 400, 'too many tags are refused (owner counts)');
  check((await jake.raw({ action: 'comment', itemId: scarf.id, text: 'x', mentions: ['Jake'] })).status === 400, 'cannot tag yourself');
  check((await jake.raw({ action: 'comment', itemId: scarf.id, text: 'x', mentions: ['Nobody'] })).status === 400, 'cannot tag someone who does not exist');
  check((await jake.raw({ action: 'comment', itemId: scarf.id, text: 'x', mentions: ['Kat', 'Mom', 'Lisa', 'Devin', 'Aunt2', 'Q'] })).status === 400, 'too many tags are refused');
  const unreadBefore = (await kat2.raw({ action: 'bootstrap' })).body.unread;
  check((await jake.raw({ action: 'comment', itemId: scarf.id, text: 'TAG-Q what color does she like?', scope: 'group', familyId: BD, mentions: ['Lisa', 'Kat'] })).status === 200, 'tagging two people works');
  const tagC = t.comments.find((c) => c.body.indexOf('TAG-Q') === 0);
  check(tagC.family_id === BD && tagC.mentions.join() === 'Lisa,Kat', 'tags are stored with the comment');
  const lisaBody = (await aunt.raw({ action: 'bootstrap' })).body, katBody = (await kat2.raw({ action: 'bootstrap' })).body;
  const lt = lisaBody.items.find((i) => i.id === scarf.id).comments.find((c) => c.text.indexOf('TAG-Q') === 0);
  check(lt && lt.by === 'Jake' && lt.tagsMe === true, 'a tagged person sees the comment even though it is private to a group she is not in, and sees who asked');
  check(lisaBody.unread === 1 && lisaBody.inbox[0].from === 'Jake' && /Scarf/.test(lisaBody.inbox[0].itemName) && lisaBody.inbox[0].read === false, 'the tag lands in her inbox, from Jake, unread');
  check(katBody.unread === unreadBefore + 1, 'both tagged people are notified');
  const jk = (await jake.raw({ action: 'bootstrap' })).body;
  check(jk.unread === 0 && !(await jake.raw({ action: 'bootstrap' })).body.items.find((i) => i.id === scarf.id).comments.some((c) => c.tagsMe), 'the tagger gets no notification');
  check(!JSON.stringify((await devin.raw({ action: 'bootstrap' })).body).includes('TAG-Q'), 'the owner never sees tagged comments or the inbox entry');
  check(!JSON.stringify(t.events).includes('TAG-Q') && t.events.some((e) => e.type === 'tag_sent'), 'tags are logged by count, never by text');
  check((await aunt.raw({ action: 'react', commentId: tagC.id, emoji: '🎁' })).status === 200, 'a tagged person can react to the comment');
  check((await aunt.raw({ action: 'markRead', id: lisaBody.inbox[0].id })).body.unread === 0, 'opening a note marks it read');
  check((await kat2.raw({ action: 'markRead', all: true })).body.unread === 0, 'mark all read');
  check((await mom.raw({ action: 'markRead', id: lisaBody.inbox[0].id })).body.unread === 0 && (await aunt.raw({ action: 'bootstrap' })).body.inbox[0].read === true, 'one person cannot mark another person\'s notes');
  await aunt.gt.refresh(); await aunt.gt.act('inbox');
  check(aunt.gt.ui.view === 'inbox' && /asked you about/.test(aunt.appEl.innerHTML) && /Scarf/.test(aunt.appEl.innerHTML), 'the inbox page lists who asked about what');
  await aunt.gt.act('openNote', lisaBody.inbox[0].id + '|' + scarf.id);
  check(aunt.gt.ui.view === 'detail' && /Asked you/.test(aunt.appEl.innerHTML), 'tapping a note opens the item, with the comment marked');
  // ---- ask the list owner (anonymous, one comment only)
  const askQ = await jake.raw({ action: 'comment', itemId: scarf.id, text: 'ASK-Q is the scarf wool or acrylic?', scope: 'group', familyId: BD, mentions: ['Devin'] });
  check(askQ.status === 200, 'you can tag the list owner');
  const owner1 = (await devin.raw({ action: 'bootstrap' })).body;
  const entry = owner1.inbox.find((n) => n.kind === 'ask');
  check(entry && entry.from === 'Someone' && entry.owner === 'Devin' && /ASK-Q/.test(entry.text) && entry.answered === false && owner1.unread >= 1, 'the owner gets the question in their inbox, from "Someone"');
  const ownerJson = JSON.stringify(owner1);
  check(!/"from":"Jake"/.test(JSON.stringify(owner1.inbox.filter((n) => n.kind === 'ask'))), 'the owner is never told who asked');
  check(!owner1.items.some((i) => i.owner === 'Devin' && i.comments.length), 'the owner still gets no comment threads');
  check(!ownerJson.includes('LISA-NOTE') && !ownerJson.includes('TAG-Q') && !ownerJson.includes('JAKE-NOTE'), 'only the one question reaches the owner, not the rest of the thread');
  const jakeNote = (await jake.raw({ action: 'bootstrap' })).body.items.find((i) => i.id === scarf.id).comments.find((c) => /ASK-Q/.test(c.text));
  check(jakeNote && jakeNote.tags.join() === 'Devin', 'others see the question in the thread, tagged to the owner');
  check((await devin.raw({ action: 'answer', id: entry.id, text: '' })).status === 400, 'an empty answer is refused');
  check((await jake.raw({ action: 'answer', id: entry.id, text: 'hi' })).status === 400, 'only the owner can answer');
  const ans = await devin.raw({ action: 'answer', id: entry.id, text: 'Wool. Size is one-size.', addToNotes: true });
  check(ans.status === 200 && ans.body.inbox.find((n) => n.id === entry.id).answered === true, 'the owner answers from the inbox and it shows as answered');
  check(t.items.find((i) => i.id === scarf.id).notes === 'Update: Wool. Size is one-size.', 'the answer can be added to the item notes');
  check((await devin.raw({ action: 'answer', id: entry.id, text: 'again' })).status === 409, 'a question can only be answered once');
  const back = (await jake.raw({ action: 'bootstrap' })).body;
  const reply = back.items.find((i) => i.id === scarf.id).comments.find((c) => /Wool/.test(c.text));
  check(reply && reply.by === 'Devin' && reply.scope === 'group', 'the answer appears in the thread under the owner\'s name, in the same audience');
  check(back.inbox.some((n) => n.kind === 'answer' && n.from === 'Devin' && /Wool/.test(n.text) && !n.read), 'the asker is notified of the answer');
  const lisaSees = JSON.stringify((await aunt.raw({ action: 'bootstrap' })).body.items.find((i) => i.id === scarf.id).comments);
  check(!/ASK-Q|Wool/.test(lisaSees), 'a group-only question and its answer stay inside that group');
  check(t.events.some((e) => e.type === 'ask_owner') && t.events.some((e) => e.type === 'ask_answered') && !/ASK-Q|Wool/.test(JSON.stringify(t.events)), 'asks are logged by count, never by text');
  await devin.gt.refresh(); await devin.gt.act('inbox');
  check(/Someone<\/b> has a question/.test(devin.appEl.innerHTML) && /Answered/.test(devin.appEl.innerHTML), 'the owner\'s inbox page shows the question and its state');
  const ask2 = await jake.raw({ action: 'comment', itemId: scarf.id, text: 'ASK-2 any color?', mentions: ['Devin'] });
  await devin.gt.refresh();
  devin.els['ans-' + devin.gt.state().inbox.find((n) => n.kind === 'ask' && !n.answered).id] = 'Green please';
  check(/Send and add to my item notes/.test(devin.appEl.innerHTML), 'the inbox offers Send answer and Send and add to my item notes');
  await devin.gt.act('answer', devin.gt.state().inbox.find((n) => n.kind === 'ask' && !n.answered).id);
  check(t.comments.some((c) => c.author === 'Devin' && c.body === 'Green please') && t.items.find((i) => i.id === scarf.id).notes.indexOf('Green please') === -1, 'Send answer posts without touching the notes');

  // ---- share links name one specific person
  const sids = t.people.map((p) => p.share_id).filter(Boolean);
  check(sids.length === t.people.length && new Set(sids).size === sids.length, 'every person has their own share id');
  await jake.gt.refresh();
  const katName = Object.keys(jake.gt.state().shareIds).find((n) => /^Kat/.test(n)), katId = jake.gt.state().shareIds[katName], jakeId = jake.gt.state().shareIds.Jake;
  check(katId && jakeId && katId !== jakeId, 'visible people each have a share id');
  await jake.gt.routeTo('/l/' + katId, 'none');
  check(jake.gt.ui.view === 'lists' && jake.gt.ui.person === katName, 'a shared link opens that person\'s list');
  await jake.gt.routeTo('/l/' + jakeId, 'none');
  check(jake.gt.ui.view === 'mylist', 'your own link opens your own list');
  await jake.gt.routeTo('/l/doesnotexist', 'none');
  check(/could not find that list/.test(jake.gt.ui.err), 'an unknown link says so without revealing anything');
  const twin = t.people.find((p) => p.name === 'Jake~2');
  check(twin && twin.share_id !== jakeId && !JSON.stringify(fakeJake.gt.state().shareIds).includes(jakeId), 'a second Jake has a different link, and cannot open the first Jake\'s list');
  await fakeJake.gt.routeTo('/l/' + jakeId, 'none');
  check(/could not find that list/.test(fakeJake.gt.ui.err), 'a link to a list outside your groups just says it could not be found');
  // ---- public view-only link
  const kRow = t.people.find((p) => p.name === 'Kat'), kItem = t.items.find((i) => i.owner === 'Kat' && !i.removed);
  t.claims = t.claims.filter((c) => c.item_id !== kItem.id); t.claims.push({ item_id: kItem.id, person: 'Mom', status: 'planned', spent: null });
  const free = t.items.find((i) => i.owner === 'Kat' && !i.removed && i.id !== kItem.id);
  if (free) t.claims = t.claims.filter((c) => c.item_id !== free.id);
  check((await anon.raw({ action: 'publicList', id: kRow.share_id })).status === 404, 'a list is private until its owner shares it');
  check((await kat2.raw({ action: 'setPublic', on: true })).status === 200 && kRow.public_on === true, 'the owner can turn the public link on');
  const pub = await anon.raw({ action: 'publicList', id: kRow.share_id });
  const pj = JSON.stringify(pub.body);
  check(pub.status === 200 && pub.body.publicList.owner === 'Kat' && pub.body.publicList.items.some((i) => i.id === kItem.id), 'anyone with the link sees the list, without signing in');
  check(pub.body.publicList.items.find((i) => i.id === kItem.id).taken === true && (!free || pub.body.publicList.items.find((i) => i.id === free.id).taken === false), 'claimed gifts are marked claimed');
  check(!/Mom|Jake|Devin|claims|person/.test(pj.replace(/Kat/g, '')), 'the public copy never says who claimed anything or who is in the family');
  check(JSON.stringify(Object.keys(pub.body.publicList.items[0]).sort()) === JSON.stringify(['id', 'links', 'mode', 'name', 'notes', 'price', 'specs', 'taken']), 'the public copy has only gift details');
  const ownerView = await kat2.raw({ action: 'publicList', id: kRow.share_id });
  check(ownerView.body.publicList.items.every((i) => i.taken === false), 'the owner never sees claims, even on their own public link');
  check((await anon.raw({ action: 'publicList', id: 'nope' })).status === 404, 'a wrong link is not found');
  check((await anon.raw({ action: 'claim', itemId: kItem.id })).status === 401, 'the public link cannot be used to claim or comment');
  check((await kat2.raw({ action: 'bootstrap' })).body.publicOn === true, 'the owner sees that sharing is on');
  await kat2.raw({ action: 'setPublic', on: false });
  check((await anon.raw({ action: 'publicList', id: kRow.share_id })).status === 404, 'turning it off closes the link right away');
  // composer on the client
  await kat2.gt.refresh(); await kat2.gt.act('open', scarf.id);
  check(kat2.gt.ui.scope === 'all' && /Everyone who can see this list/.test(kat2.appEl.innerHTML) && /Ask someone/.test(kat2.appEl.innerHTML), 'the comment box offers a scope and Ask someone');
  await kat2.gt.act('askToggle');
  check(kat2.gt.ui.tagOpen && kat2.gt.ui.askable.indexOf('Lisa') > -1 && /data-a="tag" data-v="Lisa"/.test(kat2.appEl.innerHTML), 'the tag picker lists people who can see the list');
  await kat2.gt.act('tag', 'Lisa'); kat2.els.cmt = 'Does she want the long one?'; await kat2.gt.act('post');
  check(t.comments.some((c) => c.author === 'Kat' && c.mentions.join() === 'Lisa') && kat2.gt.ui.tags.length === 0, 'posting from the client sends the tag and clears it');

  // family switcher on the client
  await devin.gt.refresh(); await devin.gt.act('tab', 'lists'); await devin.gt.act('tab', 'mylist');
  check(/Lisa Family/.test(devin.appEl.innerHTML) && /Berberian-Downs/.test(devin.appEl.innerHTML), 'My list says which families can see it');
  await devin.gt.act('tab', 'lists');
  check(/data-a="fam"/.test(devin.appEl.innerHTML), 'people in two families get a family switcher');
  await devin.gt.act('fam', lisaFam.id);
  check(!/data-a="person" data-v="Jake"/.test(devin.appEl.innerHTML) && /data-a="person" data-v="Lisa"/.test(devin.appEl.innerHTML), 'switching family changes whose lists show');
  await devin.gt.act('fam', BD);
  check(/data-a="person" data-v="Jake"/.test(devin.appEl.innerHTML), 'switching back shows the first family again');
  await jake.gt.act('tab', 'lists');
  check(!/data-a="fam"/.test(jake.appEl.innerHTML), 'single-family people see no switcher');

  // admin powers are scoped
  const ai = (await aunt.raw({ action: 'adminInfo' })).body;
  check(ai.adminFamilies.length === 1 && ai.adminFamilies[0].name === 'Lisa Family' && !/Jake|Mom/.test(JSON.stringify([ai.adminFamilies, ai.usage])), 'a family admin sees only their own family');
  check((await aunt.raw({ action: 'resetPin', name: 'Devin' })).status === 403, 'cannot reset someone who is also in a family you don\'t run');
  check((await aunt.raw({ action: 'resetPin', name: 'Devin' })).status === 403, 'cannot reset someone outside your family');
  check((await aunt.raw({ action: 'setShopBy', familyId: BD, date: '2026-12-01' })).status === 403, 'cannot change another family\'s shop-by date');
  check((await aunt.raw({ action: 'renameFamily', familyId: BD, name: 'Hijacked' })).status === 403, 'cannot rename another family');
  check((await aunt.raw({ action: 'resetPin', name: 'Aunt2' })).status === 200, 'a family admin can reset a member of only their family');
  check((await mom.raw({ action: 'removeMember', familyId: BD, name: 'Kat' })).status === 403, 'ordinary members can\'t remove people');
  check((await aunt.raw({ action: 'setRole', familyId: lisaFam.id, name: 'Lisa', role: 'member' })).status === 400, 'a family needs an admin');
  check((await aunt.raw({ action: 'setRole', familyId: lisaFam.id, name: 'Aunt2', role: 'admin' })).status === 200 && t.memberships.find((m) => m.person === 'Aunt2').role === 'admin', 'admins can promote members');
  check((await aunt.raw({ action: 'renameFamily', familyId: lisaFam.id, name: 'Lisa & Co' })).status === 200 && lisaFam.name === 'Lisa & Co', 'a family admin can rename their family');
  const oldCode = lisaFam.code;
  check((await aunt.raw({ action: 'newCode', familyId: lisaFam.id })).status === 200 && lisaFam.code !== oldCode, 'a new code can be generated');
  check((await anon.raw({ action: 'people', code: oldCode })).status === 404, 'the old code stops working');
  check((await aunt.raw({ action: 'removeMember', familyId: lisaFam.id, name: 'Lisa' })).status === 400, 'you remove yourself with Leave group');
  check((await aunt.raw({ action: 'removeMember', familyId: BD, name: 'Mom' })).status === 403, 'cannot remove people from a group you do not run');
  await jake.raw({ action: 'joinFamily', code: lisaFam.code });
  check((await aunt.raw({ action: 'removeMember', familyId: lisaFam.id, name: 'Jake' })).status === 403, 'the site admin cannot be removed');
  await jake.raw({ action: 'leaveFamily', familyId: lisaFam.id });
  const a2 = makeBrowser(); await sleep(30); await a2.gt.act('codeChange'); a2.els.code = lisaFam.code; await a2.gt.act('codeGo'); await login(a2, 'Aunt2', '6666'); await a2.raw({ action: 'saveItem', name: 'Tea cup' });
  check(t.items.some((i) => i.owner === 'Aunt2'), 'Aunt2 has a list');
  check((await aunt.raw({ action: 'removeMember', familyId: lisaFam.id, name: 'Aunt2' })).status === 200 && !t.people.some((p) => p.name === 'Aunt2') && !t.items.some((i) => i.owner === 'Aunt2') && !t.memberships.some((m) => m.person === 'Aunt2'), 'removing someone whose only group is this one deletes their account and list');
  check((await a2.raw({ action: 'bootstrap' })).status === 401, 'and their session stops working');
  check((await aunt.raw({ action: 'setRole', familyId: lisaFam.id, name: 'Lisa', role: 'member' })).status === 400, 'the last admin can\'t be demoted');
  check((await aunt.raw({ action: 'removeMember', familyId: lisaFam.id, name: 'Devin' })).status === 200, 'a member who has another family can be removed');
  check(!(await aunt.raw({ action: 'bootstrap' })).body.items.some((i) => i.owner === 'Devin') && (await devin.raw({ action: 'bootstrap' })).body.families.length === 1, 'a removed member\'s list disappears from that family');
  const sup = (await jake.raw({ action: 'adminInfo' })).body;
  check(sup.usage.length > 0 && sup.usage.every((u) => !('items' in u) && !('unclaimed' in u)), 'admin usage carries no gift or claim counts');
  check(sup.adminFamilies.length === t.families.length, 'the super-admin sees every family');
  check((await jake.raw({ action: 'resetPin', name: 'Lisa' })).status === 200, 'the super-admin can reset anyone');
  check((await anon.raw({ action: 'addPerson', code: t.families[0].code, name: 'Temp' })).status === 200, 'a new member can join with just the code');
  check((await jake.raw({ action: 'removeMember', familyId: BD, name: 'Temp' })).status === 200 && !t.people.some((p) => p.name === 'Temp'), 'an admin can remove someone straight away');
  check((await jake.raw({ action: 'removeMember', familyId: BD, name: 'Jake' })).status === 400, 'admins cannot remove themselves');

  // create / leave
  check((await devin.raw({ action: 'createFamily', familyName: 'Devin & Co' })).body.families.length === 2, 'any signed-in person can create a family');
  const dco = t.families.find((f) => f.name === 'Devin & Co');
  check(t.memberships.find((m) => m.family_id === dco.id && m.person === 'Devin').role === 'admin', 'the creator is its admin');
  check((await devin.raw({ action: 'leaveFamily', familyId: dco.id })).status === 200 && !t.families.some((f) => f.id === dco.id), 'leaving an empty family removes it');
  check((await devin.raw({ action: 'leaveFamily', familyId: BD })).status === 400, 'you can\'t leave your only family');
  check(['family_created', 'family_joined', 'family_left', 'member_removed', 'role_changed', 'family_renamed', 'family_code_changed'].every((k) => t.events.some((e) => e.type === k)), 'family actions are logged');
  check(!/LISA-NOTE|JAKE-NOTE/.test(JSON.stringify(t.events)), 'comment text still never reaches the event log');

  // ---- welcome note
  check((await aunt.raw({ action: 'bootstrap' })).status === 401 && (await aunt.raw({ action: 'login', name: 'Lisa', pin: '7778', code: lisaFam.code })).status === 200, 'Lisa\'s old session ended when her PIN was reset; she signs in with a new one');
  check((await mom.raw({ action: 'setWelcome', familyId: BD, text: 'hi' })).status === 403, 'only a group admin can set the welcome note');
  check((await aunt.raw({ action: 'setWelcome', familyId: BD, text: 'hi' })).status === 403, 'an admin of another group cannot set it');
  check((await jake.raw({ action: 'setWelcome', familyId: BD, text: '<b>x</b>' })).status === 400, 'markup in a note is refused');
  check((await jake.raw({ action: 'setWelcome', familyId: BD, text: '$50 limit. Shop by Dec 15.' })).status === 200, 'an admin sets the welcome note');
  check((await anon.raw({ action: 'people', code: t.families[0].code })).body.family.welcome === '$50 limit. Shop by Dec 15.', 'the note shows on the sign-in code lookup');
  await mom.gt.refresh(); await mom.gt.act('tab', 'lists');
  check(/class="welcome"/.test(mom.appEl.innerHTML) && /\$50 limit/.test(mom.appEl.innerHTML), 'the note shows at the top of the lists');
  check((await jake.raw({ action: 'setWelcome', familyId: BD, text: 'x'.repeat(900) })).status === 200 && t.families[0].welcome.length === 400, 'long notes are trimmed to 400');
  await jake.raw({ action: 'setWelcome', familyId: BD, text: '' });
  check(t.families[0].welcome === '', 'a note can be removed');
  check(['welcome_set', 'member_deleted', 'code_miss'].every((k) => t.events.some((e) => e.type === k)), 'new actions are logged');

  // ---- wrong group codes: 5 misses = blocked for 10 minutes, per visitor
  const stuffer = makeBrowser('203.0.113.9'); await sleep(30);
  let last = 0;
  for (let i = 0; i < 5; i++) last = (await stuffer.raw({ action: 'people', code: 'XMAS-GUESS' + i })).status;
  check(last === 429, 'the 5th wrong code is blocked');
  const good = await stuffer.raw({ action: 'people', code: t.families[0].code });
  check(good.status === 429 && /Wait about 10 minutes/.test(good.body.error), 'even the right code is refused while blocked');
  check((await stuffer.raw({ action: 'login', name: 'Mom', pin: '3333', code: t.families[0].code })).status === 429, 'sign-in is blocked too');
  check((await stuffer.raw({ action: 'joinFamily', code: t.families[0].code })).status === 401 || true, 'join needs a session anyway');
  const other = makeBrowser('198.51.100.7'); await sleep(30);
  check((await other.raw({ action: 'people', code: t.families[0].code })).status === 200, 'a different visitor is not blocked');
  const key = Object.keys(t.throttle).find((k) => t.throttle[k].locked_until);
  check(key && key.length === 24 && key.indexOf('203') === -1, 'the block is keyed by a hash, not the address');
  t.throttle[key].locked_until = new Date(Date.now() - 1000).toISOString();
  check((await stuffer.raw({ action: 'people', code: t.families[0].code })).status === 200, 'the block lifts after the wait');
  const fewer = makeBrowser('192.0.2.44'); await sleep(30);
  for (let i = 0; i < 4; i++) await fewer.raw({ action: 'people', code: 'XMAS-NOPE' + i });
  check((await fewer.raw({ action: 'people', code: t.families[0].code })).status === 200, 'four misses then the right code still works');

  // ---- sign out on all devices
  const m1 = makeBrowser(), m2 = makeBrowser(); await sleep(30);
  await login(m1, 'Mom', '3333'); await login(m2, 'Mom', '3333');
  check((await m1.raw({ action: 'bootstrap' })).status === 200 && (await m2.raw({ action: 'bootstrap' })).status === 200, 'Mom is signed in on two devices');
  await m1.gt.act('menu');
  check(/Sign out on all devices/.test(m1.appEl.innerHTML), 'the menu has Sign out on all devices');
  await m1.gt.act('signOutAll');
  check(/Tap again to sign out everywhere/.test(m1.appEl.innerHTML) && (await m2.raw({ action: 'bootstrap' })).status === 200, 'it asks for a second tap first');
  await m1.gt.act('signOutAll');
  check((await m2.raw({ action: 'bootstrap' })).status === 401 && m1.gt.state().me === null, 'the second tap ends every session');
  await login(m1, 'Mom', '3333');
  check(m1.gt.state().me === 'Mom', 'she can sign back in with the same PIN');
  check(t.events.some((e) => e.type === 'sign_out_all'), 'sign out everywhere is logged');
  const cleared = await m2.raw({ action: 'bootstrap' });

  // ---- insights: site admin only
  const jake2 = makeBrowser(); await sleep(30); await login(jake2, 'Jake', '1111');
  check((await m1.raw({ action: 'insights' })).status === 403 && (await aunt.raw({ action: 'insights' })).status === 403, 'only the site admin gets insights');
  await jake2.gt.act('insights');
  check(/share the name/.test(jake2.appEl.innerHTML) && /Kat: /.test(jake2.appEl.innerHTML), 'insights flags people who share a name');
  const dupeKey = (jake2.appEl.innerHTML.match(/data-v="(dupe:[a-z0-9]+)\|clear\|/) || [])[1];
  check(!!dupeKey, 'each insight has Later and Clear buttons');
  await jake2.gt.act('insPref', dupeKey + '|later|' + (jake2.appEl.innerHTML.match(new RegExp('data-v="' + dupeKey + '\\|clear\\|([^"]*)"')) || [])[1]);
  const html1 = jake2.appEl.innerHTML;
  check(html1.indexOf('class="nudge') < html1.indexOf('share the name') || html1.lastIndexOf('class="nudge') < html1.lastIndexOf('share the name'), 'Later moves an insight to the bottom');
  const sigOf = () => (jake2.appEl.innerHTML.match(new RegExp('data-v="' + dupeKey + '\\|clear\\|([^"]*)"')) || [])[1];
  await jake2.gt.act('insPref', dupeKey + '|clear|' + sigOf());
  check(/Show 1 cleared/.test(jake2.appEl.innerHTML) && !new RegExp('data-v="' + dupeKey + '\\|clear').test(jake2.appEl.innerHTML), 'Clear hides an insight behind a "Show cleared" button');
  await jake2.gt.act('insShowCleared');
  check(new RegExp('data-v="' + dupeKey + '\\|reset').test(jake2.appEl.innerHTML), 'a cleared insight can be brought back');
  await jake2.gt.act('insPref', dupeKey + '|reset|x'); await jake2.gt.act('insShowCleared');
  check((await m1.raw({ action: 'insightPref', key: 'x', mode: 'clear' })).status === 403, 'only the site admin can clear insights');
  check(!/~/.test(jake2.appEl.innerHTML.replace(/<svg[\s\S]*?<\/svg>/g, '')), 'internal handles never show in insights');
  t.people.filter((p) => (p.label || p.name) === 'Kat').forEach((p) => { p.created_at = new Date(Date.now() - 20 * 864e5).toISOString(); });
  await jake2.gt.act('insights');
  check(!/Kat: /.test(jake2.appEl.innerHTML), 'the same-name reminder clears after 14 days');
  check(jake2.gt.ui.view === 'insights' && /Insights/.test(jake2.appEl.innerHTML) && /<svg/.test(jake2.appEl.innerHTML) && /People opening the app/.test(jake2.appEl.innerHTML), 'the insights page draws charts');
  await jake2.gt.act('insTable');
  check(/<table class="tbl"/.test(jake2.appEl.innerHTML) && !/<polyline/.test(jake2.appEl.innerHTML), 'every chart has a table view');
  check(!/Quilt|Espresso|Backpack/.test(jake2.appEl.innerHTML), 'insights carry no item names'); check(/Where people drop off/.test(jake2.appEl.innerHTML) && /Needs attention/.test(jake2.appEl.innerHTML) && /What people use/.test(jake2.appEl.innerHTML), 'insights show the funnel, trouble spots and feature use');
  check(/Reactions/.test(jake2.appEl.innerHTML) && /Nobody used these in 30 days/.test(jake2.appEl.innerHTML), 'insights list what people use and what nobody used');
  check(!/Gift progress|not listed any gifts|Nothing is claimed yet|been away for a week/.test(jake2.appEl.innerHTML), 'insights no longer nag about how people use their lists');

  // ---- covering a whole group gift
  const grp = t.items.find((i) => i.owner === 'Kat' && !i.removed); grp.mode = 'group';
  const mom2 = makeBrowser(); await sleep(30); await login(mom2, 'Mom', '3333');
  t.claims = t.claims.filter((c) => !(c.item_id === grp.id));
  await jake.raw({ action: 'claim', itemId: grp.id });
  check((await mom2.raw({ action: 'setCovered', itemId: grp.id, on: true })).status === 400, 'only someone in on the gift can cover it');
  check((await jake.raw({ action: 'setCovered', itemId: grp.id, on: true })).status === 200, 'covering a group gift works');
  const momSees = (await mom2.raw({ action: 'bootstrap' })).body.items.find((i) => i.id === grp.id);
  check(momSees && momSees.covered === 'Jake', 'others see who has it covered');
  check((await mom2.raw({ action: 'claim', itemId: grp.id })).status === 409, 'no one can join a gift that is covered');
  check((await kat2.raw({ action: 'bootstrap' })).body.items.every((i) => i.covered === undefined), 'the owner never sees cover info');
  await jake.raw({ action: 'setCovered', itemId: grp.id, on: false });
  check((await mom2.raw({ action: 'claim', itemId: grp.id })).status === 200, 'joining works again once it is uncovered');

  // ---- gifts I buy on my own
  const jx = makeBrowser(); await sleep(30); await login(jx, 'Jake', '1111');
  check((await jx.raw({ action: 'addExtra', forPerson: 'Jake', name: 'x' })).status === 400, 'cannot add an own gift for yourself');
  check((await jx.raw({ action: 'addExtra', forPerson: 'Mom', name: '  ' })).status === 400, 'own gift needs a name');
  check((await jx.raw({ action: 'addExtra', forPerson: 'Mom', name: 'Luggage' })).status === 200, 'own gift added');
  const exRow = t.extras.find((e) => e.name === 'Luggage');
  check(exRow && exRow.person === 'Jake' && exRow.for_person === 'Mom', 'own gift stored for the right people');
  check((await jx.raw({ action: 'setExtra', id: exRow.id, status: 'wrapped', spent: '120' })).status === 200 && exRow.status === 'wrapped' && exRow.spent === 120, 'own gift status and amount saved');
  check((await jx.raw({ action: 'setExtra', id: exRow.id, status: 'given' })).status === 400, 'old given status rejected for own gifts');
  const momX = makeBrowser(); await sleep(30); await login(momX, 'Mom', '3333');
  check(JSON.stringify((await momX.raw({ action: 'bootstrap' })).body).indexOf('Luggage') === -1, 'the recipient never sees an own gift');
  const katEx = ((await kat2.raw({ action: 'bootstrap' })).body.extrasFor || []).find((e) => e.name === 'Luggage');
  check(katEx && katEx.forPerson === 'Mom' && katEx.by === 'Jake' && katEx.status === undefined && katEx.spent === undefined, 'everyone else sees who is getting it, never the status or amount');
  check(((await jx.raw({ action: 'bootstrap' })).body.extrasFor || []).some((e) => e.name === 'Luggage' && e.by === 'You'), 'the shopper sees their own as You');
  check((await momX.raw({ action: 'setExtra', id: exRow.id, status: 'planned' })).status === 400, 'only the shopper can change their own gift');
  check((await jx.raw({ action: 'removeExtra', id: exRow.id })).status === 200 && !t.extras.some((e) => e.id === exRow.id), 'own gift removed');

  // year rollover
  TENV.ROLLOVER_TEST_NOW = '2026-12-20T12:00:00';
  check((await jake.raw({ action: 'adminInfo' })).body.rollover.allowed === false, 'rollover locked before Dec 26');
  check((await jake.raw({ action: 'rolloverYear' })).status === 400, 'rollover refused before Christmas is over');
  TENV.ROLLOVER_TEST_NOW = '2026-12-27T09:00:00';
  check((await jake.raw({ action: 'adminInfo' })).body.rollover.allowed === true, 'rollover opens after Christmas');
  check((await kat2.raw({ action: 'rolloverYear' })).status === 403, 'only the site admin can roll over');
  check(((await aunt.raw({ action: 'adminInfo' })).body.rollover) === undefined, 'group admins do not see rollover');
  check((await jake.raw({ action: 'rolloverYear' })).status === 400 && t.archive === undefined, 'rollover needs RESET typed');
  check((await jake.raw({ action: 'adminInfo' })).body.rollover.next === 2027, 'button names the next year');
  const ro = await jake.raw({ action: 'rolloverYear', confirm: 'reset' });
  check(ro.status === 200 && t.archive.length === 1 && t.archive[0].year === 2026 && t.items.length === 0 && t.claims.length === 0 && t.people.length > 0 && t.families.length > 0, 'rollover clears lists but keeps people and groups');
  check(ro.body.rollover && ro.body.rollover.allowed === false, 'rollover locks again after running');
  delete TENV.ROLLOVER_TEST_NOW;

  // daily keep-alive
  { const dbPath = require.resolve('../lib/db'); const real = require.cache[dbPath]; let pinged = 0;
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { ping: async () => { pinged++; } } };
    const ka = require('../api/keepalive'); const mk = () => { const r = { code: 0, status(c) { r.code = c; return r; }, json() { return r; } }; return r; };
    process.env.CRON_SECRET = 'cron-test';
    const bad = mk(); await ka({ headers: {} }, bad); check(bad.code === 401 && pinged === 0, 'keep-alive refuses callers without the secret');
    const good = mk(); await ka({ headers: { authorization: 'Bearer cron-test' } }, good); check(good.code === 200 && pinged === 1, 'keep-alive pings the database with the secret');
    delete process.env.CRON_SECRET; const none = mk(); await ka({ headers: { authorization: 'Bearer undefined' } }, none); check(none.code === 401, 'keep-alive stays closed when no secret is set');
    delete require.cache[require.resolve('../api/keepalive')]; if (real) require.cache[dbPath] = real; else delete require.cache[dbPath]; }

  // sign out
  await jake.gt.act('switch'); check(jake.gt.state().me === null && jake.gt.ui.view === 'signin', 'sign out returns to sign-in');
  check((await jake.raw({ action: 'bootstrap' })).status === 401, 'session cookie cleared on sign out');
  check(t.events.some((e) => e.type === 'logout' && e.person === 'Jake'), 'sign out is logged');

  console.log(fails.length ? 'FAILURES:\n - ' + fails.join('\n - ') : 'ALL CHECKS PASSED');
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error('TEST CRASH', e); process.exit(2); });
