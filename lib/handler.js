'use strict';
// All app rules live here. The database is passed in, so the same code runs
// against Supabase in production and an in-memory fake in tests.
const crypto = require('crypto');
const auth = require('./auth');

const EMOJI = ['👍', '❤️', '😂', '🎁'];
const MODES = ['one', 'several', 'group'];
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_FAILS = 5;
const LOCK_MS = 10 * 60 * 1000;
const MAX_PER_FAMILY = 20;
const MAX_FAMILIES = 40;
const MAX_FAMILIES_PER_PERSON = 5;
const COOKIE = 'bdx';
const APP_VERSION = '2026.11.30';
const STATUSES = ['planned', 'bought', 'wrapped', 'given'];
const SEEN_EVERY_MS = 5 * 60 * 1000;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function fail(http, msg) { const e = new Error(msg); e.http = http; return e; }
function str(v, max) { return String(v == null ? '' : v).trim().slice(0, max); }
function safeUrl(u) {
  u = String(u || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  try {
    const x = new URL(u);
    return (x.protocol === 'http:' || x.protocol === 'https:') && x.href.length <= 2000 ? x.href : '';
  } catch (e) { return ''; }
}
function cookieHeader(value, maxAgeSec) {
  return COOKIE + '=' + value + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + maxAgeSec;
}
function money(v) {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Number(String(v).replace(/[$,\s]/g, ''));
  if (!isFinite(n) || n < 0 || n > 100000) throw fail(400, 'Enter an amount like 45 or 45.50.');
  return Math.round(n * 100) / 100;
}
function cleanDate(v) {
  v = String(v || '').trim();
  if (!v) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(new Date(v + 'T12:00:00Z').getTime())) throw fail(400, 'Pick a valid date.');
  return v;
}
function newCode() {
  const b = crypto.randomBytes(6); let s = '';
  for (let i = 0; i < 6; i++) s += CODE_CHARS[b[i] % CODE_CHARS.length];
  return 'XMAS-' + s;
}
// People type codes in many shapes: "xmas 4k7p2q", "XMAS-4K7P2Q", "4K7P2Q"
function canonCode(v) {
  let c = String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (c.indexOf('XMAS') === 0) c = c.slice(4);
  return c ? 'XMAS-' + c.slice(0, 16) : '';
}
function cleanName(raw) {
  const name = str(raw, 30);
  if (!name) throw fail(400, 'Type a name first.');
  if (/[\u0000-\u001f<>]/.test(name)) throw fail(400, 'That name has characters we can\'t use.');
  return name;
}
function cleanFamilyName(raw) {
  const name = str(raw, 40);
  if (!name) throw fail(400, 'Give the family a name.');
  if (/[\u0000-\u001f<>]/.test(name)) throw fail(400, 'That name has characters we can\'t use.');
  return name;
}

function cleanItem(b) {
  const name = str(b.name, 120);
  if (!name) throw fail(400, 'Give the item a name.');
  const links = [];
  const raw = Array.isArray(b.links) ? b.links.slice(0, 8) : [];
  raw.forEach(function (l) {
    if (!l) return;
    const given = String(l.url || '').trim();
    const u = safeUrl(given);
    if (given && !u) throw fail(400, 'One of the links does not look right. Check the address.');
    if (u) links.push({ label: str(l.label, 60), url: u });
  });
  return {
    name: name, specs: str(b.specs, 600), price: str(b.price, 60), notes: str(b.notes, 800),
    mode: MODES.indexOf(b.mode) > -1 ? b.mode : 'one', links: links
  };
}

function createHandler(db, getEnv) {
  getEnv = getEnv || function () { return process.env; };

  // Product analytics. Best effort: a logging problem must never break the app.
  // Never log PINs, comment text, or item names. Ids and counts only.
  function makeCtx() { return { logs: [], act: '', me: null }; }
  function log(ctx, type, person, details) {
    if (!db.logEvent) return;
    ctx.logs.push(Promise.resolve().then(function () {
      return db.logEvent({ type: type, person: person || null, details: details || {}, version: APP_VERSION });
    }).catch(function (e) { console.error('event log failed:', e && e.message); }));
  }
  function dev(b) {
    const d = b && typeof b.dev === 'object' && b.dev ? b.dev : {};
    return { device: d.mobile ? 'mobile' : 'desktop', installed: !!d.standalone };
  }

  // The super-admin (default Jake) can manage every family. Others only the families they run.
  function isSuper(name) {
    const list = String((getEnv().ADMIN_NAMES || 'Jake')).split(',').map(function (x) { return x.trim().toLowerCase(); });
    return list.indexOf(String(name).toLowerCase()) > -1;
  }

  // Who is in which family, loaded fresh per request.
  async function loadWorld() {
    const r = await Promise.all([db.listFamilies(), db.listMemberships()]);
    const fams = r[0], mems = r[1];
    const famById = {}, byFam = {}, byPerson = {};
    fams.forEach(function (f) { famById[f.id] = f; });
    mems.forEach(function (m) {
      if (!famById[m.family_id]) return;
      (byFam[m.family_id] = byFam[m.family_id] || []).push(m);
      (byPerson[m.person] = byPerson[m.person] || []).push(m);
    });
    const w = { fams: fams, famById: famById, byFam: byFam, byPerson: byPerson };
    w.famsOf = function (n) { return (byPerson[n] || []).map(function (m) { return m.family_id; }); };
    w.shared = function (a, b) { const bb = w.famsOf(b); return w.famsOf(a).filter(function (id) { return bb.indexOf(id) > -1; }); };
    w.canSee = function (me, owner) { return me === owner || w.shared(me, owner).length > 0; };
    w.roleIn = function (fid, n) { const m = (byFam[fid] || []).filter(function (x) { return x.person === n; })[0]; return m ? m.role : null; };
    w.adminFams = function (n) { return w.famsOf(n).filter(function (id) { return w.roleIn(id, n) === 'admin'; }); };
    w.isMember = function (fid, n) { return w.roleIn(fid, n) !== null; };
    return w;
  }
  function needAdmin(w, me, fid) {
    const f = w.famById[str(fid, 60)];
    if (!f) throw fail(404, 'That family was not found.');
    if (!isSuper(me) && w.roleIn(f.id, me) !== 'admin') throw fail(403, 'Only a family admin can do that.');
    return f;
  }
  // A family admin may reset a PIN only for people who belong to no family they don't run.
  function canManagePerson(w, me, target) {
    if (isSuper(me)) return true;
    const theirs = w.famsOf(target), mine = w.adminFams(me);
    return theirs.length > 0 && theirs.every(function (id) { return mine.indexOf(id) > -1; });
  }

  async function familyPublic(code) {
    const c = canonCode(code);
    const f = c ? await db.getFamilyByCode(c) : null;
    if (!f) throw fail(404, 'That family code does not match. Check it and try again.');
    return f;
  }

  async function snapshot(me) {
    const w = await loadWorld();
    const all = await Promise.all([db.listPeople(), db.listItems(), db.listClaims(), db.listComments(), db.listReactions(), db.listBudgets(me)]);
    const people = all[0], items = all[1], claims = all[2], comments = all[3], reactions = all[4], budgetRows = all[5];
    const myFams = w.famsOf(me);
    const visible = {};
    myFams.forEach(function (fid) { (w.byFam[fid] || []).forEach(function (m) { visible[m.person] = 1; }); });
    visible[me] = 1;
    const claimsBy = {}, commentsBy = {}, reactBy = {};
    claims.forEach(function (c) { (claimsBy[c.item_id] = claimsBy[c.item_id] || []).push(c.person); });
    reactions.forEach(function (r) {
      const m = (reactBy[r.comment_id] = reactBy[r.comment_id] || {});
      (m[r.emoji] = m[r.emoji] || []).push(r.person);
    });
    comments.forEach(function (c) {
      // Comments belong to one family and are only sent to its members.
      if (myFams.indexOf(c.family_id) < 0) return;
      (commentsBy[c.item_id] = commentsBy[c.item_id] || []).push({ id: c.id, by: c.author, text: c.body, at: c.created_at, fam: c.family_id, reacts: reactBy[c.id] || {} });
    });
    const out = [];
    items.forEach(function (it) {
      if (!visible[it.owner]) return;
      const base = { id: it.id, owner: it.owner, name: it.name, specs: it.specs, price: it.price, notes: it.notes,
        links: it.links || [], mode: it.mode, removed: false, claims: [], comments: [] };
      // The owner never receives claims or comments for their own items.
      if (it.owner === me) { if (!it.removed) out.push(base); return; }
      const cl = claimsBy[it.id] || [];
      if (it.removed && cl.indexOf(me) < 0) return;
      base.removed = !!it.removed;
      base.claims = cl;
      base.comments = commentsBy[it.id] || [];
      out.push(base);
    });
    // Statuses, amounts spent and budgets belong to the person who set them. Only their own come back.
    const mine = {}, budgets = {};
    claims.forEach(function (c) { if (c.person === me) mine[c.item_id] = { status: c.status || 'planned', spent: c.spent == null ? null : Number(c.spent) }; });
    (budgetRows || []).forEach(function (r) { budgets[r.for_person || ''] = Number(r.amount); });
    const order = people.map(function (p) { return p.name; });
    const families = w.fams.filter(function (f) { return myFams.indexOf(f.id) > -1; }).map(function (f) {
      const names = (w.byFam[f.id] || []).map(function (m) { return m.person; });
      return { id: f.id, name: f.name, code: f.code, role: w.roleIn(f.id, me), shopBy: f.shop_by || '',
        members: order.filter(function (n) { return names.indexOf(n) > -1; }) };
    });
    return { me: me, people: order.filter(function (n) { return visible[n]; }), items: out, families: families,
      shop: { claims: mine, budgets: budgets },
      admin: isSuper(me) || w.adminFams(me).length > 0, superAdmin: isSuper(me) };
  }

  async function adminExtra(me) {
    const w = await loadWorld();
    const manage = isSuper(me) ? w.fams : w.fams.filter(function (f) { return w.roleIn(f.id, me) === 'admin'; });
    const names = {};
    const adminFamilies = manage.map(function (f) {
      const ms = w.byFam[f.id] || [];
      ms.forEach(function (m) { names[m.person] = 1; });
      return { id: f.id, name: f.name, code: f.code, shopBy: f.shop_by || '', members: ms.map(function (m) { return { name: m.person, role: m.role, families: w.famsOf(m.person).length }; }) };
    });
    const usage = (await db.adminUsage()).filter(function (u) { return names[u.name]; });
    return { usage: usage, adminFamilies: adminFamilies };
  }

  async function startSession(name, secret, ctx, b, fam) {
    log(ctx, 'login_ok', name, Object.assign({ fam: fam && fam.id, first: !!b.first, after_fails: b.after || 0 }, dev(b)));
    if (db.touchSeen) ctx.logs.push(db.touchSeen(name).catch(function () {}));
    const token = auth.sign({ n: name, e: Date.now() + SESSION_MS }, secret);
    const body = await snapshot(name);
    if (fam) body.code = fam.code;
    return { cookie: cookieHeader(token, SESSION_MS / 1000), body: body };
  }

  async function login(b, secret, ctx) {
    const name = str(b.name, 30), pin = String(b.pin == null ? '' : b.pin).trim();
    const fam = await familyPublic(b.code);
    const w = await loadWorld();
    const p = await db.getPerson(name);
    if (!p || !w.isMember(fam.id, name)) throw fail(404, 'Pick your name from the list.');
    if (p.locked_until && new Date(p.locked_until).getTime() > Date.now()) {
      const mins = Math.max(1, Math.ceil((new Date(p.locked_until).getTime() - Date.now()) / 60000));
      log(ctx, 'login_blocked', name, dev(b));
      throw fail(429, 'Too many wrong tries. Wait about ' + mins + ' minute' + (mins === 1 ? '' : 's') + ' and try again.');
    }
    if (!/^\d{4}$/.test(pin)) throw fail(400, 'Enter exactly 4 digits.');
    let first = false;
    if (!p.pin_hash) {
      await db.setPin(name, auth.hashPin(pin));
      first = true;
      log(ctx, 'pin_set', name, dev(b));
    } else if (!auth.checkPin(pin, p.pin_hash)) {
      const fails = (p.fails || 0) + 1;
      const locked = fails >= MAX_FAILS;
      if (locked) { await db.setFails(name, 0, new Date(Date.now() + LOCK_MS).toISOString()); }
      else { await db.setFails(name, fails, null); }
      log(ctx, 'login_fail', name, Object.assign({ fails: fails }, dev(b)));
      if (locked) log(ctx, 'lockout', name, {});
      throw fail(401, 'That PIN does not match. Try again.');
    } else if (p.fails) {
      await db.setFails(name, 0, null);
    }
    return startSession(name, secret, ctx, Object.assign({}, b, { first: first, after: p.fails || 0 }), fam);
  }

  // Someone with a family code adds themselves to that family.
  async function addPerson(b, ctx) {
    const fam = await familyPublic(b.code);
    const name = cleanName(b.name);
    const people = await db.listPeople();
    if (people.some(function (p) { return p.name.toLowerCase() === name.toLowerCase(); })) throw fail(409, 'That name is taken. Try adding a last initial, like ' + name + ' K.');
    const w = await loadWorld();
    if ((w.byFam[fam.id] || []).length >= MAX_PER_FAMILY) throw fail(400, 'This family is full.');
    await db.createPerson(name);
    await db.addMember(fam.id, name, 'member');
    log(ctx, 'person_added', null, { added: name, fam: fam.id });
    return { family: { name: fam.name }, people: await familyPeople(fam.id) };
  }
  async function familyPeople(fid) {
    const w = await loadWorld();
    const names = (w.byFam[fid] || []).map(function (m) { return m.person; });
    const rows = await db.listPeople();
    return rows.filter(function (p) { return names.indexOf(p.name) > -1; }).map(function (p) { return { name: p.name, hasPin: !!p.pin_hash }; });
  }

  // New person + new family in one step, from the sign-in screen.
  async function startFamily(b, secret, ctx) {
    const famName = cleanFamilyName(b.familyName), name = cleanName(b.name), pin = String(b.pin == null ? '' : b.pin).trim();
    if (!/^\d{4}$/.test(pin)) throw fail(400, 'Pick exactly 4 digits for your PIN.');
    const people = await db.listPeople();
    if (people.some(function (p) { return p.name.toLowerCase() === name.toLowerCase(); })) throw fail(409, 'That name is taken. Try adding a last initial, like ' + name + ' K.');
    if ((await db.listFamilies()).length >= MAX_FAMILIES) throw fail(400, 'No more families can be created right now.');
    await db.createPerson(name);
    await db.setPin(name, auth.hashPin(pin));
    const fam = await db.insertFamily({ name: famName, code: newCode(), created_by: name });
    await db.addMember(fam.id, name, 'admin');
    log(ctx, 'family_created', name, { fam: fam.id, via: 'signup' });
    log(ctx, 'pin_set', name, dev(b));
    return startSession(name, secret, ctx, b, fam);
  }

  async function run(req, ctx) {
    if (req.method !== 'POST') throw fail(405, 'Use POST.');
    const b = (req.body && typeof req.body === 'object') ? req.body : {};
    const secret = getEnv().SESSION_SECRET;
    if (!secret) throw fail(500, 'The server is missing SESSION_SECRET.');
    const act = String(b.action || '');
    ctx.act = act;

    if (act === 'people') { const f = await familyPublic(b.code); return { body: { family: { name: f.name }, code: f.code, people: await familyPeople(f.id) } }; }
    if (act === 'addPerson') { const r = await addPerson(b, ctx); return { body: r }; }
    if (act === 'startFamily') return startFamily(b, secret, ctx);
    if (act === 'login') return login(b, secret, ctx);
    if (act === 'logout') {
      const so = auth.verify(auth.parseCookies(req.headers && req.headers.cookie)[COOKIE], secret);
      if (so) log(ctx, 'logout', so.n, {});
      return { cookie: cookieHeader('', 0), body: { ok: true } };
    }

    const cookies = auth.parseCookies(req.headers && req.headers.cookie);
    const sess = auth.verify(cookies[COOKIE], secret);
    if (!sess) throw fail(401, 'Please sign in.');
    const me = sess.n;
    ctx.me = me;
    const meRow = await db.getPerson(me);
    if (!meRow) throw fail(401, 'Please sign in.');
    if (db.touchSeen && (!meRow.last_seen || Date.now() - new Date(meRow.last_seen).getTime() > SEEN_EVERY_MS)) {
      ctx.logs.push(db.touchSeen(me).catch(function () {}));
    }
    const w = await loadWorld();

    let item, claims, extra = null;
    switch (act) {
      case 'bootstrap':
        if (b.open) log(ctx, 'app_open', me, dev(b));
        break;

      case 'claim':
        item = await db.getItem(str(b.itemId, 60));
        if (!item || item.owner === me || item.removed || !w.canSee(me, item.owner)) throw fail(400, 'That item is not available.');
        claims = await db.listClaimsForItem(item.id);
        if (claims.indexOf(me) < 0) {
          if (item.mode === 'one' && claims.length > 0) throw fail(409, claims[0] + ' just claimed this.');
          await db.insertClaim(item.id, me);
          log(ctx, 'claim', me, { item: item.id, owner: item.owner, mode: item.mode });
        }
        break;

      case 'unclaim':
      case 'dismiss':
        item = await db.getItem(str(b.itemId, 60));
        if (!item) break;
        await db.deleteClaim(item.id, me);
        log(ctx, act, me, { item: item.id });
        break;

      case 'setMode':
        item = await db.getItem(str(b.itemId, 60));
        if (!item || item.owner === me || !w.canSee(me, item.owner)) throw fail(400, 'You can\'t change that.');
        if (MODES.indexOf(b.mode) < 0) throw fail(400, 'Unknown mode.');
        claims = await db.listClaimsForItem(item.id);
        if (b.mode === 'one' && claims.length > 1) throw fail(409, 'More than one person has already claimed this, so it can\'t be one-person-only.');
        await db.updateItem(item.id, { mode: b.mode });
        log(ctx, 'set_mode', me, { item: item.id, mode: b.mode });
        break;

      case 'comment': {
        item = await db.getItem(str(b.itemId, 60));
        const text = str(b.text, 500);
        if (!item || item.owner === me || item.removed || !w.canSee(me, item.owner)) throw fail(400, 'You can\'t comment there.');
        if (!text) throw fail(400, 'Write something first.');
        const shared = w.shared(me, item.owner);
        const fid = shared.indexOf(str(b.familyId, 60)) > -1 ? str(b.familyId, 60) : shared[0];
        await db.insertComment(item.id, me, text, fid);
        log(ctx, 'comment', me, { item: item.id, owner: item.owner, length: text.length, fam: fid });
        break;
      }

      case 'react': {
        const c = await db.getComment(str(b.commentId, 60));
        if (!c) throw fail(400, 'That comment is gone.');
        item = await db.getItem(c.item_id);
        if (!item || item.owner === me || w.famsOf(me).indexOf(c.family_id) < 0) throw fail(400, 'You can\'t react there.');
        if (EMOJI.indexOf(b.emoji) < 0) throw fail(400, 'Unknown reaction.');
        if (await db.hasReaction(c.id, me, b.emoji)) await db.deleteReaction(c.id, me, b.emoji);
        else await db.insertReaction(c.id, me, b.emoji);
        log(ctx, 'react', me, { item: item.id, emoji: b.emoji });
        break;
      }

      case 'saveItem': {
        const clean = cleanItem(b);
        if (b.id) {
          item = await db.getItem(str(b.id, 60));
          if (!item || item.owner !== me) throw fail(403, 'That is not your item.');
          await db.updateItem(item.id, clean);
          log(ctx, 'item_edit', me, { item: item.id });
        } else {
          const made = await db.insertItem(Object.assign({ owner: me, position: Math.floor(Date.now() / 1000) }, clean));
          log(ctx, 'item_add', me, { item: made && made.id });
        }
        break;
      }

      case 'removeItem':
        item = await db.getItem(str(b.id, 60));
        if (!item || item.owner !== me) throw fail(403, 'That is not your item.');
        claims = await db.listClaimsForItem(item.id);
        if (claims.length) await db.updateItem(item.id, { removed: true });
        else await db.deleteItem(item.id);
        log(ctx, 'item_remove', me, { item: item.id, had_claims: claims.length > 0 });
        break;

      case 'setStatus': {
        item = await db.getItem(str(b.itemId, 60));
        if (STATUSES.indexOf(b.status) < 0) throw fail(400, 'Unknown status.');
        if (!item || (await db.listClaimsForItem(item.id)).indexOf(me) < 0) throw fail(400, 'You have not claimed that.');
        await db.updateClaim(item.id, me, { status: b.status });
        log(ctx, 'status', me, { item: item.id, status: b.status });
        break;
      }

      case 'setSpent': {
        item = await db.getItem(str(b.itemId, 60));
        const amt = money(b.spent);
        if (!item || (await db.listClaimsForItem(item.id)).indexOf(me) < 0) throw fail(400, 'You have not claimed that.');
        await db.updateClaim(item.id, me, { spent: amt });
        log(ctx, 'spent', me, { item: item.id });
        break;
      }

      case 'setBudget': {
        const forP = str(b.forPerson, 30);
        if (forP && (forP === me || !(await db.getPerson(forP)))) throw fail(400, 'Pick someone else on the list.');
        const amt = money(b.amount);
        if (amt === null) await db.deleteBudget(me, forP);
        else await db.setBudget(me, forP, amt);
        log(ctx, 'budget', me, { scope: forP ? 'person' : 'overall' });
        break;
      }

      case 'reorder': {
        // The owner's order is their priority list. Everyone else sees it as is.
        const mineIds = (await db.listItems()).filter(function (i) { return i.owner === me && !i.removed; }).map(function (i) { return i.id; });
        const seen = {}, order = [];
        (Array.isArray(b.ids) ? b.ids : []).forEach(function (x) {
          const id = str(x, 60);
          if (mineIds.indexOf(id) > -1 && !seen[id]) { seen[id] = 1; order.push(id); }
        });
        mineIds.forEach(function (id) { if (!seen[id]) order.push(id); });
        await db.setOrder(order);
        log(ctx, 'reorder', me, { count: order.length });
        break;
      }

      // ---- families ----
      case 'createFamily': {
        const name = cleanFamilyName(b.familyName);
        if (w.famsOf(me).length >= MAX_FAMILIES_PER_PERSON) throw fail(400, 'You are in as many families as we allow.');
        if (w.fams.length >= MAX_FAMILIES) throw fail(400, 'No more families can be created right now.');
        const fam = await db.insertFamily({ name: name, code: newCode(), created_by: me });
        await db.addMember(fam.id, me, 'admin');
        log(ctx, 'family_created', me, { fam: fam.id });
        break;
      }

      case 'joinFamily': {
        const fam = await familyPublic(b.code);
        if (w.isMember(fam.id, me)) throw fail(409, 'You are already in ' + fam.name + '.');
        if (w.famsOf(me).length >= MAX_FAMILIES_PER_PERSON) throw fail(400, 'You are in as many families as we allow.');
        if ((w.byFam[fam.id] || []).length >= MAX_PER_FAMILY) throw fail(400, 'That family is full.');
        await db.addMember(fam.id, me, 'member');
        log(ctx, 'family_joined', me, { fam: fam.id });
        break;
      }

      case 'leaveFamily': {
        const fid = str(b.familyId, 60);
        if (!w.isMember(fid, me)) throw fail(400, 'You are not in that family.');
        if (w.famsOf(me).length < 2) throw fail(400, 'You need to be in at least one family.');
        const others = (w.byFam[fid] || []).filter(function (m) { return m.person !== me; });
        if (w.roleIn(fid, me) === 'admin' && others.length && !others.some(function (m) { return m.role === 'admin'; })) {
          throw fail(400, 'Make someone else an admin before you leave.');
        }
        await db.removeMember(fid, me);
        if (!others.length) await db.deleteFamily(fid);
        log(ctx, 'family_left', me, { fam: fid });
        break;
      }

      case 'adminInfo':
        if (!(isSuper(me) || w.adminFams(me).length)) throw fail(403, 'Only a family admin can do that.');
        extra = await adminExtra(me);
        break;

      case 'renameFamily': {
        const f = needAdmin(w, me, b.familyId);
        await db.updateFamily(f.id, { name: cleanFamilyName(b.name) });
        log(ctx, 'family_renamed', me, { fam: f.id });
        extra = await adminExtra(me);
        break;
      }

      case 'newCode': {
        const f = needAdmin(w, me, b.familyId);
        await db.updateFamily(f.id, { code: newCode() });
        log(ctx, 'family_code_changed', me, { fam: f.id });
        extra = await adminExtra(me);
        break;
      }

      case 'setShopBy': {
        const f = needAdmin(w, me, b.familyId);
        await db.updateFamily(f.id, { shop_by: cleanDate(b.date) });
        log(ctx, 'shop_by', me, { fam: f.id });
        extra = await adminExtra(me);
        break;
      }

      case 'removeMember': {
        const f = needAdmin(w, me, b.familyId), target = str(b.name, 30);
        if (!w.isMember(f.id, target)) throw fail(400, 'They are not in that family.');
        if (target === me) throw fail(400, 'Use Leave family to remove yourself.');
        if (w.famsOf(target).length < 2) throw fail(400, target + ' is only in this family, so they can\'t be removed.');
        await db.removeMember(f.id, target);
        log(ctx, 'member_removed', me, { fam: f.id, target: target });
        extra = await adminExtra(me);
        break;
      }

      case 'setRole': {
        const f = needAdmin(w, me, b.familyId), target = str(b.name, 30);
        if (!w.isMember(f.id, target)) throw fail(400, 'They are not in that family.');
        if (['admin', 'member'].indexOf(b.role) < 0) throw fail(400, 'Unknown role.');
        const admins = (w.byFam[f.id] || []).filter(function (m) { return m.role === 'admin'; });
        if (b.role === 'member' && admins.length === 1 && admins[0].person === target) throw fail(400, 'A family needs at least one admin.');
        await db.setRole(f.id, target, b.role);
        log(ctx, 'role_changed', me, { fam: f.id, target: target, role: b.role });
        extra = await adminExtra(me);
        break;
      }

      case 'resetPin':
      case 'unlock': {
        const target = str(b.name, 30);
        if (!(await db.getPerson(target))) throw fail(400, 'Pick a person from the list.');
        if (!canManagePerson(w, me, target)) throw fail(403, 'Only a family admin can do that.');
        if (act === 'resetPin') { await db.resetPin(target); log(ctx, 'pin_reset', me, { target: target }); }
        else { await db.setFails(target, 0, null); log(ctx, 'unlock', me, { target: target }); }
        extra = await adminExtra(me);
        break;
      }

      default:
        throw fail(400, 'Unknown action.');
    }
    return { body: Object.assign(await snapshot(me), extra || {}) };
  }

  return async function handler(req, res) {
    const ctx = makeCtx();
    try {
      const out = await run(req, ctx);
      await Promise.all(ctx.logs);
      if (out.cookie) res.setHeader('Set-Cookie', out.cookie);
      res.setHeader('Cache-Control', 'no-store');
      res.status(out.status || 200).json(out.body);
    } catch (e) {
      res.setHeader('Cache-Control', 'no-store');
      if (e && e.http === 409) log(ctx, 'conflict', ctx.me, { action: ctx.act });
      if (!(e && e.http)) { console.error(e); log(ctx, 'error', ctx.me, { action: ctx.act, message: String(e && e.message).slice(0, 200) }); }
      await Promise.all(ctx.logs);
      if (e && e.http) return res.status(e.http).json({ error: e.message });
      res.status(500).json({ error: 'Something went wrong on our side. Try again in a moment.' });
    }
  };
}

module.exports = { createHandler, safeUrl, canonCode };
