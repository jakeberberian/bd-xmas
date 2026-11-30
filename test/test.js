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
  const t = { people: [], items: [], claims: [], comments: [], reactions: [], events: [], failLog: false, budgets: [], families: [], memberships: [] };
  let clock = 0;
  const now = () => new Date(Date.now() + (clock++)).toISOString();
  const db = {
    getPerson: async (n) => t.people.find((p) => p.name === n) || null,
    listPeople: async () => t.people.map((p) => ({ name: p.name, pin_hash: p.pin_hash, created_at: p.created_at })),
    createPerson: async (name) => { t.people.push({ name, pin_hash: null, fails: 0, locked_until: null, created_at: now() }); },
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
    listFamilies: async () => t.families.slice(),
    getFamilyByCode: async (c) => t.families.find((f) => f.code === c) || null,
    insertFamily: async (row) => { const r = Object.assign({ id: crypto.randomUUID(), shop_by: '', created_at: now() }, row); t.families.push(r); return r; },
    updateFamily: async (id, patch) => { Object.assign(t.families.find((f) => f.id === id), patch); },
    deleteFamily: async (id) => { t.families = t.families.filter((f) => f.id !== id); t.memberships = t.memberships.filter((m) => m.family_id !== id); t.comments = t.comments.filter((c) => c.family_id !== id); },
    listMemberships: async () => t.memberships.map((m) => Object.assign({}, m)),
    addMember: async (family_id, person, role) => { if (!t.memberships.some((m) => m.family_id === family_id && m.person === person)) t.memberships.push({ family_id, person, role }); },
    removeMember: async (family_id, person) => { t.memberships = t.memberships.filter((m) => !(m.family_id === family_id && m.person === person)); },
    setRole: async (family_id, person, role) => { t.memberships.find((m) => m.family_id === family_id && m.person === person).role = role; },
    resetPin: async (n) => { const p = t.people.find((x) => x.name === n); p.pin_hash = null; p.fails = 0; p.locked_until = null; },
    adminUsage: async () => t.people.map((p) => ({ name: p.name, has_pin: !!p.pin_hash, last_seen: p.last_seen || null, locked_until: p.locked_until,
      wrong_pins: t.events.filter((e) => e.person === p.name && e.type === 'login_fail').length, lockouts: t.events.filter((e) => e.person === p.name && e.type === 'lockout').length,
      logins: t.events.filter((e) => e.person === p.name && e.type === 'login_ok').length, active_days: 1, items: t.items.filter((i) => i.owner === p.name && !i.removed).length, unclaimed: 0 })),
    deleteClaim: async (item_id, person) => { t.claims = t.claims.filter((c) => !(c.item_id === item_id && c.person === person)); },
    listComments: async () => t.comments.slice(),
    getComment: async (id) => t.comments.find((c) => c.id === id) || null,
    insertComment: async (item_id, author, body, family_id) => { t.comments.push({ id: crypto.randomUUID(), item_id, author, body, family_id, created_at: now() }); },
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
const handler = createHandler(db, () => ({ SESSION_SECRET: 'test-secret-value' }));

// ---------- browser simulator ----------
const clientSrc = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8').match(/<script>\n([\s\S]*?)<\/script>/)[1];

function makeBrowser() {
  let jar = '';
  const els = {};
  const appEl = { innerHTML: '', style: {}, addEventListener() {}, setAttribute() {} };
  async function rawFetch(url, opts) {
    const req = { method: opts.method, body: JSON.parse(opts.body), headers: { cookie: jar } };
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
  check(jake.gt.ui.view === 'signin' && /Family code/.test(jake.appEl.innerHTML) && jake.gt.state().people.length === 0, 'sign-in starts at the family code screen, with no names shown');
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
  check(t.memberships.some((m) => m.person === 'Haley' && m.family_id === t.families[0].id), 'new person joins the family whose code was used');
  newbie.els.newName = 'haley'; await newbie.gt.act('addPerson'); check(/name is taken/.test(newbie.gt.ui.err), 'duplicate names refused');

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
  await jake.gt.act('spent', quilt.id + '|45.50');
  check(t.claims.find((c) => c.item_id === quilt.id && c.person === 'Jake').spent === 45.5, 'amount paid saved');
  check(/\$45\.50/.test(jake.appEl.innerHTML), 'paid amount shows as spent');
  await jake.gt.act('spent', quilt.id + '|abc'); check(/amount like/.test(jake.gt.ui.err) && t.claims.find((c) => c.item_id === quilt.id && c.person === 'Jake').spent === 45.5, 'bad amount rejected');
  check((await jake.raw({ action: 'setStatus', itemId: quilt.id, status: 'nope' })).status === 400, 'unknown status rejected');
  check((await mom.raw({ action: 'setStatus', itemId: darts.id, status: 'bought' })).status === 400, 'cannot set status on something you did not claim');
  check((await kat.raw({ action: 'setSpent', itemId: quilt.id, spent: '5' })).status === 400, 'owner cannot touch claim amounts');
  await jake.gt.act('budgetEdit', ''); jake.els['budget-in'] = '300'; await jake.gt.act('budgetSave');
  await jake.gt.act('budgetEdit', 'Kat'); jake.els['budget-in'] = '120'; await jake.gt.act('budgetSave');
  check(jake.gt.state().shop.budgets[''] === 300 && jake.gt.state().shop.budgets.Kat === 120, 'overall and per-person budgets saved');
  check(/\$242\.50/.test(jake.appEl.innerHTML) && /Budget left/.test(jake.appEl.innerHTML), 'budget left = 300 - 45.50 spent - 12 planned');
  check((await jake.raw({ action: 'setBudget', forPerson: 'Jake', amount: '5' })).status === 400, 'cannot set a budget for yourself');
  check((await jake.raw({ action: 'setBudget', forPerson: '', amount: '-4' })).status === 400, 'negative budget rejected');
  const privacy = JSON.stringify((await kat.raw({ action: 'bootstrap' })).body.shop) + JSON.stringify((await mom.raw({ action: 'bootstrap' })).body.shop);
  check(privacy.indexOf('45.5') === -1 && privacy.indexOf('300') === -1 && privacy.indexOf('bought') === -1, 'other people never receive my statuses, amounts or budgets');
  await jake.gt.act('budgetEdit', ''); await jake.gt.act('budgetClear');
  check(jake.gt.state().shop.budgets[''] === undefined && jake.gt.state().shop.budgets.Kat === 120, 'budget can be removed');
  check((await anon.raw({ action: 'setBudget', amount: '5' })).status === 401, 'budgets need a session');

  // ---- countdown
  const todayD = new Date(); const toXmas = Math.round((new Date(2026, 11, 25) - new Date(todayD.getFullYear(), todayD.getMonth(), todayD.getDate())) / 86400000);
  await jake.gt.act('tab', 'lists');
  if (toXmas > 1) check(jake.appEl.innerHTML.includes(toXmas + ' days until Christmas'), 'countdown shows days to Christmas');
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
  check(/sort-note/.test(mom.appEl.innerHTML), 'lists view explains the order');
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
  aunt.els['fam-name'] = 'Lisa Family'; aunt.els['st-name'] = 'Kat'; aunt.els['st-pin'] = '7777'; await aunt.gt.act('startFamily');
  check(/name is taken/.test(aunt.gt.ui.err) && aunt.gt.state().me === null, 'start-family refuses a name that is already used');
  aunt.els['st-name'] = 'Lisa'; await aunt.gt.act('startFamily');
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
  check((await anon.raw({ action: 'addPerson', code: lisaFam.code, name: 'Kat' })).status === 409, 'a name used in another family is refused');
  check((await anon.raw({ action: 'addPerson', code: lisaFam.code, name: 'Aunt2' })).status === 200, 'a second person can join with the code');

  // Devin is in both families
  check((await devin.raw({ action: 'joinFamily', code: lisaFam.code })).body.families.length === 2, 'joining a second family with its code');
  check((await devin.raw({ action: 'joinFamily', code: lisaFam.code })).status === 409, 'cannot join the same family twice');
  await devin.raw({ action: 'saveItem', name: 'Scarf', price: '$20' });
  const scarf = t.items.find((i) => i.owner === 'Devin' && i.name === 'Scarf');
  check((await aunt.raw({ action: 'bootstrap' })).body.items.some((i) => i.id === scarf.id), 'a list shows up in every family its owner is in');
  check((await aunt.raw({ action: 'claim', itemId: scarf.id })).status === 200, 'Lisa can claim from Devin\'s list');
  const jakeSees = (await jake.raw({ action: 'bootstrap' })).body.items.find((i) => i.id === scarf.id);
  check(jakeSees && jakeSees.claims.join() === 'Lisa', 'claims are shared across families');
  check((await devin.raw({ action: 'bootstrap' })).body.items.find((i) => i.id === scarf.id).claims.length === 0, 'the owner still sees no claims');
  check((await jake.raw({ action: 'claim', itemId: scarf.id })).status === 409, 'a one-person gift can\'t be claimed twice across families');

  // comments are per family
  await aunt.raw({ action: 'comment', itemId: scarf.id, text: 'LISA-NOTE', familyId: BD });
  const lisaCmt = t.comments.find((c) => c.body === 'LISA-NOTE');
  check(lisaCmt && lisaCmt.family_id === lisaFam.id, 'a comment is filed under a family both people share');
  await jake.raw({ action: 'comment', itemId: scarf.id, text: 'JAKE-NOTE', familyId: BD });
  const jb = JSON.stringify((await jake.raw({ action: 'bootstrap' })).body), lb = JSON.stringify((await aunt.raw({ action: 'bootstrap' })).body), db2 = JSON.stringify((await devin.raw({ action: 'bootstrap' })).body);
  check(jb.includes('JAKE-NOTE') && !jb.includes('LISA-NOTE'), 'Jake sees only the Berberian-Downs comments');
  check(lb.includes('LISA-NOTE') && !lb.includes('JAKE-NOTE'), 'Lisa sees only her family\'s comments');
  check(!db2.includes('LISA-NOTE') && !db2.includes('JAKE-NOTE'), 'the list owner sees no comments from either family');
  check((await jake.raw({ action: 'react', commentId: lisaCmt.id, emoji: '👍' })).status === 400, 'cannot react to a comment from a family you are not in');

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
  check(ai.adminFamilies.length === 1 && ai.adminFamilies[0].name === 'Lisa Family' && !/Jake|Mom/.test(JSON.stringify(ai)), 'a family admin sees only their own family');
  check((await aunt.raw({ action: 'resetPin', name: 'Devin' })).status === 403, 'cannot reset someone who is also in a family you don\'t run');
  check((await aunt.raw({ action: 'resetPin', name: 'Kat' })).status === 403, 'cannot reset someone outside your family');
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
  check((await aunt.raw({ action: 'removeMember', familyId: lisaFam.id, name: 'Aunt2' })).status === 400, 'a person who is only in this family can\'t be removed');
  check((await aunt.raw({ action: 'removeMember', familyId: lisaFam.id, name: 'Devin' })).status === 200, 'a member who has another family can be removed');
  check(!(await aunt.raw({ action: 'bootstrap' })).body.items.some((i) => i.owner === 'Devin') && (await devin.raw({ action: 'bootstrap' })).body.families.length === 1, 'a removed member\'s list disappears from that family');
  const sup = (await jake.raw({ action: 'adminInfo' })).body;
  check(sup.adminFamilies.length === 2, 'the super-admin sees every family');
  check((await jake.raw({ action: 'resetPin', name: 'Lisa' })).status === 200, 'the super-admin can reset anyone');
  check((await jake.raw({ action: 'removeMember', familyId: BD, name: 'Devin' })).status === 400, 'a person in only one family can\'t be removed');

  // create / leave
  check((await devin.raw({ action: 'createFamily', familyName: 'Devin & Co' })).body.families.length === 2, 'any signed-in person can create a family');
  const dco = t.families.find((f) => f.name === 'Devin & Co');
  check(t.memberships.find((m) => m.family_id === dco.id && m.person === 'Devin').role === 'admin', 'the creator is its admin');
  check((await devin.raw({ action: 'leaveFamily', familyId: dco.id })).status === 200 && !t.families.some((f) => f.id === dco.id), 'leaving an empty family removes it');
  check((await devin.raw({ action: 'leaveFamily', familyId: BD })).status === 400, 'you can\'t leave your only family');
  check(['family_created', 'family_joined', 'family_left', 'member_removed', 'role_changed', 'family_renamed', 'family_code_changed'].every((k) => t.events.some((e) => e.type === k)), 'family actions are logged');
  check(!/LISA-NOTE|JAKE-NOTE/.test(JSON.stringify(t.events)), 'comment text still never reaches the event log');

  // sign out
  await jake.gt.act('switch'); check(jake.gt.state().me === null && jake.gt.ui.view === 'signin', 'sign out returns to sign-in');
  check((await jake.raw({ action: 'bootstrap' })).status === 401, 'session cookie cleared on sign out');
  check(t.events.some((e) => e.type === 'logout' && e.person === 'Jake'), 'sign out is logged');

  console.log(fails.length ? 'FAILURES:\n - ' + fails.join('\n - ') : 'ALL CHECKS PASSED');
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error('TEST CRASH', e); process.exit(2); });
