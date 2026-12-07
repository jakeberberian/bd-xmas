'use strict';
// All app rules live here. The database is passed in, so the same code runs
// against Supabase in production and an in-memory fake in tests.
const crypto = require('crypto');
const auth = require('./auth');

const EMOJI = ['👍', '❤️', '😂', '🎁', '🎄', '👀'];
const MODES = ['one', 'several', 'group'];
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const DUPE_DAYS = 14;
const MAX_FAILS = 5;
const LOCK_MS = 10 * 60 * 1000;
const MAX_PER_FAMILY = 20;
const MAX_FAMILIES = 40;
const MAX_FAMILIES_PER_PERSON = 5;
const COOKIE = 'bdx';
const APP_VERSION = '2026.12.01';
const CODE_FAILS = 5;
const CODE_LOCK_MS = 10 * 60 * 1000;
const CODE_WINDOW_MS = 30 * 60 * 1000;
const MAX_TAGS = 5;
const STATUSES = ['planned', 'bought', 'received', 'wrapped'];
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
  if (!name) throw fail(400, 'Give the group a name.');
  if (/[\u0000-\u001f<>]/.test(name)) throw fail(400, 'That name has characters we can\'t use.');
  return name;
}

// People may share a first name. Inside the database each person has a unique internal handle
// (their name, or name~2 if taken) and a label (what they typed). Handles never reach the screen.
function labelOf(row) { return (row && (row.label || row.name)) || ''; }
// A random, unguessable address for a person's list (/l/abc123xyz9). It names one specific person,
// so two people called Jake never share a link, and it shows nothing to anyone outside your groups.
function newShareId() {
  const b = crypto.randomBytes(10); let s = '';
  for (let i = 0; i < 10; i++) s += 'abcdefghjkmnpqrstuvwxyz23456789'[b[i] % 31];
  return s;
}
function newHandle(label, rows) {
  const used = {};
  rows.forEach(function (r) { used[String(r.name).toLowerCase()] = 1; });
  if (!used[label.toLowerCase()]) return label;
  for (let i = 2; i < 1000; i++) { const h = label + '~' + i; if (!used[h.toLowerCase()]) return h; }
  return label + '~' + crypto.randomBytes(3).toString('hex');
}
// What each viewer sees. Same-named people they can see are told apart by a shared group
// ("Kat · Smith family"), or by order if no group tells them apart. The client only ever
// sees these display names, and the server maps them back to handles on the way in.
// `scope` is a list of handles to name; `groupOf(handle)` gives a short tag for duplicates.
function buildNames(rows, scope, me, groupOf) {
  const byH = {}; rows.forEach(function (r) { byH[r.name] = r; });
  const d = {}, h = {}, byLabel = {};
  scope.forEach(function (n) { if (!byH[n]) return; const k = labelOf(byH[n]).toLowerCase(); (byLabel[k] = byLabel[k] || []).push(n); });
  Object.keys(byLabel).forEach(function (k) {
    const list = byLabel[k];
    list.sort(function (a, b) { return (a === me ? -1 : b === me ? 1 : 0) || String(byH[a].created_at).localeCompare(String(byH[b].created_at)) || (a < b ? -1 : 1); });
    const taken = {}, gcount = {};
    list.forEach(function (n) { if (n !== me && groupOf) { const g = groupOf(n); gcount[g] = (gcount[g] || 0) + 1; } });
    list.forEach(function (n, i) {
      let out = labelOf(byH[n]);
      // A group name only helps when it tells them apart; otherwise they are numbered in join order.
      if (list.length > 1 && n !== me && groupOf) { const g = groupOf(n); if (g && gcount[g] === 1) out += ' \u00b7 ' + g; }
      let base = out, c = 2;
      while (taken[out.toLowerCase()]) out = base + ' (' + (c++) + ')';
      taken[out.toLowerCase()] = 1; d[n] = out; h[out.toLowerCase()] = n;
    });
  });
  return {
    d: function (n) { return d[n] || (byH[n] ? labelOf(byH[n]) : n); },
    h: function (x) { x = String(x == null ? '' : x).trim(); return h[x.toLowerCase()] || x; }
  };
}

function clientKey(req, secret) {
  const h = (req && req.headers) || {};
  const ip = String(h['x-forwarded-for'] || h['x-real-ip'] || 'unknown').split(',')[0].trim();
  return crypto.createHash('sha256').update(String(secret) + '|' + ip).digest('hex').slice(0, 24);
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

  // The super-admin (default Jake) can manage every group. Others only the groups they run.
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
    if (!f) throw fail(404, 'That group was not found.');
    if (!isSuper(me) && w.roleIn(f.id, me) !== 'admin') throw fail(403, 'Only a group admin can do that.');
    return f;
  }
  // Names as the viewer sees them (see buildNames).
  function namesFor(me, w, rows) {
    const scope = isSuper(me) ? rows.map(function (r) { return r.name; }) : (function () {
      const set = { }; set[me] = 1;
      w.famsOf(me).forEach(function (fid) { (w.byFam[fid] || []).forEach(function (m) { set[m.person] = 1; }); });
      return Object.keys(set);
    })();
    return buildNames(rows, scope, me, function (n) {
      const sh = w.shared(me, n); const f = w.famById[sh[0] || w.famsOf(n)[0]];
      return f ? f.name : '';
    });
  }

  // A family admin may reset a PIN only for people who belong to no family they don't run.
  function canManagePerson(w, me, target) {
    if (isSuper(me)) return true;
    const theirs = w.famsOf(target), mine = w.adminFams(me);
    return theirs.length > 0 && theirs.every(function (id) { return mine.indexOf(id) > -1; });
  }

  // Wrong group codes are counted per visitor (hashed address). 5 misses = a 10 minute block.
  async function familyPublic(code, ctx) {
    let row = null;
    try { row = ctx && ctx.tkey ? await db.getThrottle(ctx.tkey) : null; } catch (e) { console.error('throttle read failed:', e && e.message); }
    const now = Date.now();
    if (row && row.locked_until && new Date(row.locked_until).getTime() > now) {
      const mins = Math.max(1, Math.ceil((new Date(row.locked_until).getTime() - now) / 60000));
      throw fail(429, 'Too many wrong codes. Wait about ' + mins + ' minute' + (mins === 1 ? '' : 's') + ' and try again.');
    }
    const c = canonCode(code);
    const f = c ? await db.getFamilyByCode(c) : null;
    if (!f) {
      const fresh = row && row.updated_at && now - new Date(row.updated_at).getTime() < CODE_WINDOW_MS && !row.locked_until;
      const n = (fresh ? row.fails || 0 : 0) + 1;
      try {
        if (ctx && ctx.tkey) await db.setThrottle(ctx.tkey, n >= CODE_FAILS ? 0 : n, n >= CODE_FAILS ? new Date(now + CODE_LOCK_MS).toISOString() : null);
      } catch (e) { console.error('throttle write failed:', e && e.message); }
      if (n >= CODE_FAILS) {
        log(ctx, 'code_blocked', null, {});
        throw fail(429, 'Too many wrong codes. Wait about 10 minutes and try again.');
      }
      log(ctx, 'code_miss', null, { n: n });
      throw fail(404, 'That group code does not match. Check it and try again.');
    }
    return f;
  }

  const OTHER = 'Someone from another group';

  async function snapshot(me) {
    const w = await loadWorld();
    const all = await Promise.all([db.listPeople(), db.listItems(), db.listClaims(), db.listComments(), db.listReactions(), db.listBudgets(me), db.listNotifications ? db.listNotifications(me) : [], db.listShopDone ? db.listShopDone(me).catch(function () { return []; }) : [], db.listExtras ? db.listExtras(me).catch(function () { return []; }) : [], db.listAllExtras ? db.listAllExtras().catch(function () { return []; }) : []]);
    const people = all[0], items = all[1], claims = all[2], comments = all[3], reactions = all[4], budgetRows = all[5], notes = all[6] || [], doneRows = all[7] || [], extraRows = all[8] || [], allExtraRows = all[9] || [];
    const nm = namesFor(me, w, people), D = nm.d;
    const myFams = w.famsOf(me);
    const visible = {};
    myFams.forEach(function (fid) { (w.byFam[fid] || []).forEach(function (m) { visible[m.person] = 1; }); });
    visible[me] = 1;
    // You only ever see the name of someone who shares a group with you.
    const known = function (n) { return n === me || w.shared(me, n).length > 0; };
    const ownerOf = {}, rawItem = {}, rawComment = {};
    items.forEach(function (it) { ownerOf[it.id] = it.owner; rawItem[it.id] = it; });
    comments.forEach(function (c) { rawComment[c.id] = c; });
    const claimsBy = {}, commentsBy = {}, reactBy = {}, commentById = {}, coveredBy = {};
    claims.forEach(function (c) { (claimsBy[c.item_id] = claimsBy[c.item_id] || []).push(c.person); if (c.covered) coveredBy[c.item_id] = c.person; });
    reactions.forEach(function (r) {
      const m = (reactBy[r.comment_id] = reactBy[r.comment_id] || {});
      (m[r.emoji] = m[r.emoji] || []).push(known(r.person) ? D(r.person) : 'Someone');
    });
    comments.forEach(function (c) {
      const owner = ownerOf[c.item_id];
      if (!owner || owner === me || !visible[owner]) return;
      const tags = c.mentions || [];
      const tagged = tags.indexOf(me) > -1;
      if (!(c.author === me || tagged || c.family_id == null || myFams.indexOf(c.family_id) > -1)) return;
      const out = { id: c.id, by: (known(c.author) || tagged) ? D(c.author) : OTHER, text: c.body, at: c.created_at, edited: !!c.edited_at, mine: c.author === me,
        scope: c.family_id == null ? 'all' : 'group', fam: c.family_id != null && myFams.indexOf(c.family_id) > -1 ? c.family_id : null,
        tags: tags.map(function (n) { return known(n) ? D(n) : 'someone'; }), tagsMe: tagged, reacts: reactBy[c.id] || {} };
      commentById[c.id] = out;
      (commentsBy[c.item_id] = commentsBy[c.item_id] || []).push(out);
    });
    const out = [], itemById = {};
    items.forEach(function (it) {
      if (!visible[it.owner]) return;
      const base = { id: it.id, owner: D(it.owner), name: it.name, specs: it.specs, price: it.price, notes: it.notes, added: it.created_at,
        links: it.links || [], mode: it.mode, removed: false, claims: [], others: 0, comments: [] };
      // The owner never receives claims or comments for their own items.
      if (it.owner === me) { if (!it.removed) out.push(base); return; }
      const cl = claimsBy[it.id] || [];
      if (it.removed && cl.indexOf(me) < 0) return;
      base.removed = !!it.removed;
      base.claims = cl.filter(known).map(D);
      base.others = cl.length - base.claims.length;
      if (coveredBy[it.id] && coveredBy[it.id] !== me) base.covered = known(coveredBy[it.id]) ? D(coveredBy[it.id]) : OTHER;
      base.comments = commentsBy[it.id] || [];
      out.push(base); itemById[it.id] = base;
    });
    // Statuses, amounts spent and budgets belong to the person who set them. Only their own come back.
    const mine = {}, budgets = {}, done = {};
    claims.forEach(function (c) { if (c.person === me) mine[c.item_id] = { status: c.status || 'planned', spent: c.spent == null ? null : Number(c.spent), covered: !!c.covered }; });
    (budgetRows || []).forEach(function (r) { budgets[r.for_person ? D(r.for_person) : ''] = Number(r.amount); });
    doneRows.forEach(function (r) { done[D(r.for_person)] = true; });
    const order = people.map(function (p) { return p.name; });
    const families = w.fams.filter(function (f) { return myFams.indexOf(f.id) > -1; }).map(function (f) {
      const names = (w.byFam[f.id] || []).map(function (m) { return m.person; });
      return { id: f.id, name: f.name, code: f.code, role: w.roleIn(f.id, me), shopBy: f.shop_by || '', welcome: f.welcome || '',
        members: order.filter(function (n) { return names.indexOf(n) > -1; }).map(D) };
    });
    // Inbox: only things aimed at you. The sender is shown because you were tagged by them.
    const inbox = [];
    notes.forEach(function (n) {
      if (n.kind === 'ask') {
        // An anonymous question for the list owner: just this comment, no author, no thread.
        const ri = rawItem[n.item_id], rc = rawComment[n.comment_id];
        if (!ri || !rc || ri.owner !== me) return;
        inbox.push({ id: n.id, kind: 'ask', from: 'Someone', itemId: ri.id, itemName: ri.name, owner: D(me),
          text: String(rc.body || '').slice(0, 300), at: n.created_at, read: !!n.read_at, answered: !!n.answered_at });
        return;
      }
      const it = itemById[n.item_id], cm = commentById[n.comment_id];
      if (!it || !cm) return;
      inbox.push({ id: n.id, kind: n.kind, from: n.from_person ? D(n.from_person) : 'Someone', itemId: it.id, itemName: it.name, owner: D(it.owner),
        text: String(cm.text || '').slice(0, 160), at: n.created_at, read: !!n.read_at, answered: false });
    });
    // Each visible person's share id, keyed by the name this viewer sees.
    const shareIds = {};
    for (const p of people) {
      if (!visible[p.name]) continue;
      let sid = p.share_id;
      if (!sid && db.setShareId) { sid = newShareId(); try { await db.setShareId(p.name, sid); } catch (e) { sid = null; } }
      if (sid) shareIds[D(p.name)] = sid;
    }
    const meP = people.filter(function (p) { return p.name === me; })[0];
    return { me: D(me), publicOn: !!(meP && meP.public_on), shareIds: shareIds, people: order.filter(function (n) { return visible[n]; }).map(D), items: out, families: families,
      extrasFor: allExtraRows.filter(function (r) { return r.for_person !== me && visible[r.for_person]; }).map(function (r) { return { id: r.id, forPerson: D(r.for_person), name: r.name, by: r.person === me ? 'You' : known(r.person) ? D(r.person) : OTHER, mine: r.person === me }; }),
      shop: { claims: mine, budgets: budgets, done: done, extras: extraRows.map(function (r) { return { id: r.id, forPerson: D(r.for_person), name: r.name, status: r.status || 'planned', spent: r.spent == null ? null : Number(r.spent) }; }) }, inbox: inbox, unread: inbox.filter(function (n) { return !n.read; }).length,
      admin: isSuper(me) || w.adminFams(me).length > 0, superAdmin: isSuper(me) };
  }

  // Rollover opens the day after Christmas and closes again once it has been run for that year.
  async function rolloverInfo() {
    const e = getEnv(), n = e.ROLLOVER_TEST_NOW ? new Date(e.ROLLOVER_TEST_NOW) : new Date();
    let y = n.getFullYear();
    if (n < new Date(y, 11, 26)) y -= 1;
    const rolled = Number(await db.getSetting('rolled_for')) || 2025;
    return { allowed: rolled < y, year: y, next: rolled + 2 };
  }
  // People who share a name, flagged only while the newer account is recent (DUPE_DAYS), so the
  // reminder clears itself. Two real people with one name stop showing up after that.
  async function sameNames() {
    const [rows, w, items] = await Promise.all([db.listPeople(), loadWorld(), db.listItems()]);
    const by = {};
    rows.forEach(function (r) { const k = labelOf(r).toLowerCase(); (by[k] = by[k] || []).push(r); });
    const fresh = Date.now() - DUPE_DAYS * 864e5, out = [];
    Object.keys(by).forEach(function (k) {
      const g = by[k];
      if (g.length < 2) return;
      if (!g.some(function (r) { return r !== g[0] && new Date(r.created_at).getTime() > fresh; })) return;
      out.push({ name: labelOf(g[0]), people: g.map(function (r) {
        return {
          groups: w.famsOf(r.name).map(function (id) { const f = w.fams.filter(function (x) { return x.id === id; })[0]; return f ? f.name : ''; }).filter(Boolean),
          items: items.filter(function (it) { return it.owner === r.name && !it.removed; }).length,
          hasPin: !!r.pin_hash, created: r.created_at
        };
      }) });
    });
    return out;
  }
  // The site admin can clear an insight or send it to the bottom. The saved choice remembers what the
  // card said (its "sig"), so if the situation changes the card comes back on its own.
  async function readInsightPrefs() {
    try { const v = JSON.parse((await db.getSetting('insight_prefs')) || '{}'); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; }
  }
  async function adminExtra(me) {
    const w = await loadWorld();
    const manage = isSuper(me) ? w.fams : w.fams.filter(function (f) { return w.roleIn(f.id, me) === 'admin'; });
    const names = {};
    const nm = namesFor(me, w, await db.listPeople()), D = nm.d;
    const adminFamilies = manage.map(function (f) {
      const ms = w.byFam[f.id] || [];
      ms.forEach(function (m) { names[m.person] = 1; });
      return { id: f.id, name: f.name, code: f.code, shopBy: f.shop_by || '', welcome: f.welcome || '', members: ms.map(function (m) { return { name: D(m.person), role: m.role, families: w.famsOf(m.person).length, site: isSuper(m.person) }; }) };
    });
    const usage = (await db.adminUsage()).filter(function (u) { return names[u.name]; }).map(function (u) { const o = Object.assign({}, u, { name: D(u.name) }); delete o.items; delete o.unclaimed; return o; });
    const out = { usage: usage, adminFamilies: adminFamilies };
    if (isSuper(me)) out.rollover = await rolloverInfo();
    return out;
  }

  async function startSession(name, secret, ctx, b, fam) {
    log(ctx, 'login_ok', name, Object.assign({ fam: fam && fam.id, first: !!b.first, after_fails: b.after || 0 }, dev(b)));
    if (db.touchSeen) ctx.logs.push(db.touchSeen(name).catch(function () {}));
    const prow = await db.getPerson(name);
    const token = auth.sign({ n: name, e: Date.now() + SESSION_MS, v: (prow && prow.session_ver) || 0 }, secret);
    const body = await snapshot(name);
    if (fam) body.code = fam.code;
    return { cookie: cookieHeader(token, SESSION_MS / 1000), body: body };
  }

  async function login(b, secret, ctx) {
    const pin = String(b.pin == null ? '' : b.pin).trim();
    const fam = await familyPublic(b.code, ctx);
    const w = await loadWorld();
    const name = (await groupNames(fam.id, w)).h(str(b.name, 40));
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

  // "I've been here before": a returning person types their name and PIN from any group's code.
  // The PIN is the proof, so no one is ever created twice. Wrong answers all look the same.
  async function returning(b, secret, ctx) {
    const pin = String(b.pin == null ? '' : b.pin).trim();
    const fam = await familyPublic(b.code, ctx);
    const label = cleanName(b.name).toLowerCase();
    if (!/^\d{4}$/.test(pin)) throw fail(400, 'Enter exactly 4 digits.');
    const w = await loadWorld();
    const cands = (await db.listPeople()).filter(function (r) { return r.pin_hash && labelOf(r).toLowerCase() === label; }).slice(0, 5);
    const bad = fail(401, 'That name and PIN do not match. Check the spelling, or pick "I\'m new".');
    if (!cands.length) throw bad;
    const open = [];
    for (const r of cands) {
      const p = await db.getPerson(r.name);
      if (p && !(p.locked_until && new Date(p.locked_until).getTime() > Date.now())) open.push(p);
    }
    if (!open.length) { log(ctx, 'login_blocked', null, dev(b)); throw fail(429, 'Too many wrong tries. Wait a few minutes and try again.'); }
    const hit = open.filter(function (p) { return auth.checkPin(pin, p.pin_hash); })[0];
    if (!hit) {
      for (const p of open) {
        const fails = (p.fails || 0) + 1, locked = fails >= MAX_FAILS;
        await db.setFails(p.name, locked ? 0 : fails, locked ? new Date(Date.now() + LOCK_MS).toISOString() : null);
        if (locked) log(ctx, 'lockout', p.name, {});
      }
      log(ctx, 'login_fail', null, Object.assign({ via: 'returning' }, dev(b)));
      throw bad;
    }
    const name = hit.name;
    if (hit.fails) await db.setFails(name, 0, null);
    if (!w.isMember(fam.id, name)) {
      if (w.famsOf(name).length >= MAX_FAMILIES_PER_PERSON) throw fail(400, 'You are in as many groups as we allow.');
      if ((w.byFam[fam.id] || []).length >= MAX_PER_FAMILY) throw fail(400, 'That group is full.');
      await db.addMember(fam.id, name, 'member');
      log(ctx, 'family_joined', name, { fam: fam.id, via: 'returning' });
    }
    return startSession(name, secret, ctx, Object.assign({}, b, { first: false, after: hit.fails || 0 }), fam);
  }

  // Someone with a group code adds themselves to that group.
  async function addPerson(b, ctx) {
    const fam = await familyPublic(b.code, ctx);
    const name = cleanName(b.name);
    const people = await db.listPeople();
    const w = await loadWorld();
    if ((w.byFam[fam.id] || []).length >= MAX_PER_FAMILY) throw fail(400, 'This group is full.');
    const handle = newHandle(name, people);
    await db.createPerson(handle, name, newShareId());
    await db.addMember(fam.id, handle, 'member');
    log(ctx, 'person_added', null, { fam: fam.id });
    const list = await familyPeople(fam.id);
    const nmw = await groupNames(fam.id, await loadWorld());
    list.forEach(function (x) { x.isNew = x.name === nmw.d(handle); });
    return { family: { name: fam.name, welcome: fam.welcome || '' }, people: list };
  }
  async function familyPeople(fid) {
    const w = await loadWorld();
    const names = (w.byFam[fid] || []).map(function (m) { return m.person; });
    const rows = await db.listPeople();
    const nm = await groupNames(fid, w, rows);
    return rows.filter(function (p) { return names.indexOf(p.name) > -1; }).map(function (p) { return { name: nm.d(p.name), hasPin: !!p.pin_hash }; });
  }
  // Names inside one group, before sign-in: same-named people are told apart by order ("Kat", "Kat (2)").
  async function groupNames(fid, w, rows) {
    rows = rows || await db.listPeople();
    return buildNames(rows, (w.byFam[fid] || []).map(function (m) { return m.person; }), null, null);
  }

  // New person + new group in one step, from the sign-in screen.
  // A public, read-only copy of one list, for people outside every group. Off unless the owner turns it on.
  // It shows which gifts are taken but never by whom, and shows nothing at all to the owner themself.
  async function publicList(b, req, secret) {
    const id = str(b.id, 40);
    const p = id ? await db.getPersonByShare(id) : null;
    if (!p || !p.public_on) throw fail(404, 'That list is not shared publicly.');
    const so = auth.verify(auth.parseCookies(req.headers && req.headers.cookie)[COOKIE], secret);
    const ownerViewing = !!(so && so.n === p.name);
    const [items, claims] = await Promise.all([db.listItems(), db.listClaims()]);
    const taken = {};
    claims.forEach(function (c) { taken[c.item_id] = (taken[c.item_id] || 0) + 1; });
    return { publicList: {
      owner: labelOf(p),
      items: items.filter(function (it) { return it.owner === p.name && !it.removed; }).map(function (it) {
        const n = ownerViewing ? 0 : (taken[it.id] || 0);
        return { id: it.id, name: it.name, specs: it.specs, price: it.price, notes: it.notes, links: it.links || [], mode: it.mode, taken: n > 0 };
      })
    } };
  }

  async function startFamily(b, secret, ctx) {
    const famName = cleanFamilyName(b.familyName), name = cleanName(b.name), pin = String(b.pin == null ? '' : b.pin).trim();
    if (!/^\d{4}$/.test(pin)) throw fail(400, 'Pick exactly 4 digits for your PIN.');
    const people = await db.listPeople();
    if ((await db.listFamilies()).length >= MAX_FAMILIES) throw fail(400, 'No more groups can be created right now.');
    const handle = newHandle(name, people);
    await db.createPerson(handle, name, newShareId());
    await db.setPin(handle, auth.hashPin(pin));
    const fam = await db.insertFamily({ name: famName, code: newCode(), created_by: handle });
    await db.addMember(fam.id, handle, 'admin');
    log(ctx, 'family_created', handle, { fam: fam.id, via: 'signup' });
    log(ctx, 'pin_set', handle, dev(b));
    return startSession(handle, secret, ctx, b, fam);
  }

  async function run(req, ctx) {
    if (req.method !== 'POST') throw fail(405, 'Use POST.');
    const b = (req.body && typeof req.body === 'object') ? req.body : {};
    const secret = getEnv().SESSION_SECRET;
    if (!secret) throw fail(500, 'The server is missing SESSION_SECRET.');
    const act = String(b.action || '');
    ctx.act = act;

    ctx.tkey = clientKey(req, secret);
    if (act === 'people') { const f = await familyPublic(b.code, ctx); return { body: { family: { name: f.name, welcome: f.welcome || '' }, code: f.code, people: await familyPeople(f.id) } }; }
    if (act === 'addPerson') { const r = await addPerson(b, ctx); return { body: r }; }
    if (act === 'startFamily') return startFamily(b, secret, ctx);
    if (act === 'login') return login(b, secret, ctx);
    if (act === 'returning') return returning(b, secret, ctx);
    if (act === 'logout') {
      const so = auth.verify(auth.parseCookies(req.headers && req.headers.cookie)[COOKIE], secret);
      if (so) log(ctx, 'logout', so.n, {});
      return { cookie: cookieHeader('', 0), body: { ok: true } };
    }

    if (act === 'publicList') return { body: await publicList(b, req, secret) };

    const cookies = auth.parseCookies(req.headers && req.headers.cookie);
    const sess = auth.verify(cookies[COOKIE], secret);
    if (!sess) throw fail(401, 'Please sign in.');
    const me = sess.n;
    ctx.me = me;
    const meRow = await db.getPerson(me);
    // A PIN reset or "sign out everywhere" bumps the version, which ends every older session.
    if (!meRow || (sess.v || 0) !== (meRow.session_ver || 0)) throw fail(401, 'Please sign in.');
    if (db.touchSeen && (!meRow.last_seen || Date.now() - new Date(meRow.last_seen).getTime() > SEEN_EVERY_MS)) {
      ctx.logs.push(db.touchSeen(me).catch(function () {}));
    }
    const w = await loadWorld();
    // The app speaks in display names. Turn the ones it sends back into handles.
    const peopleRows = await db.listPeople();
    const nm = namesFor(me, w, peopleRows);
    if (['removeMember', 'setRole', 'resetPin', 'unlock'].indexOf(act) > -1) b.name = nm.h(b.name);
    if ((act === 'setBudget' || act === 'setDone' || act === 'addExtra') && b.forPerson) b.forPerson = nm.h(b.forPerson);
    if (act === 'comment' && Array.isArray(b.mentions)) b.mentions = b.mentions.map(function (x) { return nm.h(x); });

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
          if (item.mode === 'one' && claims.length > 0) {
            const seen = claims[0] === me || w.shared(me, claims[0]).length > 0;
            throw fail(409, (seen ? nm.d(claims[0]) : 'Someone from another group') + ' just claimed this.');
          }
          const cov = (await db.listClaims()).filter(function (c) { return c.item_id === item.id && c.covered && c.person !== me; })[0];
          if (cov) throw fail(409, ((cov.person === me || w.shared(me, cov.person).length > 0) ? nm.d(cov.person) : 'Someone from another group') + ' is already covering this one.');
          await db.insertClaim(item.id, me);
          log(ctx, 'claim', me, { item: item.id, owner: item.owner, mode: item.mode });
        }
        break;

      case 'setCovered': {
        item = await db.getItem(str(b.itemId, 60));
        if (!item || item.mode !== 'group' || (await db.listClaimsForItem(item.id)).indexOf(me) < 0) throw fail(400, 'You can only do that on a group gift you are in on.');
        await db.updateClaim(item.id, me, { covered: !!b.on });
        log(ctx, b.on ? 'covered_on' : 'covered_off', me, { item: item.id });
        break;
      }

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
        // Default: everyone who can see the list (except the owner). "Just my group" limits it to one shared group.
        let fid = null;
        if (b.scope === 'group') {
          const shared = w.shared(me, item.owner);
          fid = shared.indexOf(str(b.familyId, 60)) > -1 ? str(b.familyId, 60) : shared[0];
        }
        const tags = [];
        (Array.isArray(b.mentions) ? b.mentions : []).forEach(function (n) { n = str(n, 30); if (n && tags.indexOf(n) < 0) tags.push(n); });
        if (tags.length > MAX_TAGS) throw fail(400, 'Ask up to ' + MAX_TAGS + ' people at a time.');
        for (let i = 0; i < tags.length; i++) {
          const t = tags[i];
          if (t === me || !(await db.getPerson(t)) || !w.canSee(t, item.owner)) {
            throw fail(400, 'You can only ask people who can already see ' + nm.d(item.owner) + '\'s list.');
          }
        }
        const made = await db.insertComment(item.id, me, text, fid, tags);
        if (tags.length && made && made.id && db.insertNotification) {
          // The list owner gets only this one comment, in their inbox, and never learns who wrote it.
          await db.insertNotification(tags.map(function (t) { return { person: t, kind: t === item.owner ? 'ask' : 'tag', from_person: me, item_id: item.id, comment_id: made.id }; }));
          log(ctx, 'tag_sent', me, { item: item.id, count: tags.length });
          if (tags.indexOf(item.owner) > -1) log(ctx, 'ask_owner', me, { item: item.id });
        }
        log(ctx, 'comment', me, { item: item.id, owner: item.owner, length: text.length, scope: fid ? 'group' : 'all', tags: tags.length });
        break;
      }

      case 'askable': {
        item = await db.getItem(str(b.itemId, 60));
        if (!item || item.owner === me || !w.canSee(me, item.owner)) throw fail(400, 'You can\'t ask about that.');
        const names = {};
        w.famsOf(item.owner).forEach(function (fid) { (w.byFam[fid] || []).forEach(function (m) { names[m.person] = 1; }); });
        names[item.owner] = 1; delete names[me];
        const order = peopleRows.map(function (p) { return p.name; });
        extra = { askable: [item.owner].concat(order.filter(function (n) { return names[n] && n !== item.owner; })).map(nm.d) };
        break;
      }

      case 'answer': {
        const mine = (await db.listNotifications(me)).filter(function (x) { return x.id === str(b.id, 60) && x.kind === 'ask'; })[0];
        if (!mine) throw fail(400, 'That question is gone.');
        if (mine.answered_at) throw fail(409, 'You already answered that.');
        const text = str(b.text, 500);
        if (!text) throw fail(400, 'Write an answer first.');
        const qc = await db.getComment(mine.comment_id);
        item = await db.getItem(mine.item_id);
        if (!qc || !item || item.owner !== me) throw fail(400, 'That question is gone.');
        // The answer goes into the thread, where the people who could read the question can see it,
        // and straight to the asker's inbox.
        const made = await db.insertComment(item.id, me, text, qc.family_id, [qc.author]);
        await db.insertNotification([{ person: qc.author, kind: 'answer', from_person: me, item_id: item.id, comment_id: made.id }]);
        await db.markAnswered(me, mine.id);
        if (b.addToNotes) await db.updateItem(item.id, { notes: ((item.notes ? item.notes + '\n' : '') + 'Update: ' + text).slice(0, 800) });
        log(ctx, 'ask_answered', me, { item: item.id, notes: !!b.addToNotes });
        break;
      }

      case 'setPublic': {
        await db.setPublic(me, !!b.on);
        log(ctx, b.on ? 'public_link_on' : 'public_link_off', me, {});
        break;
      }

      case 'markRead':
        if (db.markRead) await db.markRead(me, b.all ? null : str(b.id, 60));
        if (!b.all) log(ctx, 'inbox_open', me, {});
        break;

      case 'editComment': {
        const c = await db.getComment(str(b.commentId, 60));
        const text = str(b.text, 500);
        if (!c || c.author !== me) throw fail(400, 'You can only edit your own comments.');
        if (!text) throw fail(400, 'Write something first.');
        await db.updateComment(c.id, text);
        log(ctx, 'comment_edit', me, { item: c.item_id, length: text.length });
        break;
      }

      case 'deleteComment': {
        const c = await db.getComment(str(b.commentId, 60));
        if (!c || c.author !== me) throw fail(400, 'You can only delete your own comments.');
        await db.deleteComment(c.id);
        log(ctx, 'comment_delete', me, { item: c.item_id });
        break;
      }

      case 'react': {
        const c = await db.getComment(str(b.commentId, 60));
        if (!c) throw fail(400, 'That comment is gone.');
        item = await db.getItem(c.item_id);
        const seesIt = item && item.owner !== me && w.canSee(me, item.owner) &&
          (c.author === me || (c.mentions || []).indexOf(me) > -1 || c.family_id == null || w.isMember(c.family_id, me));
        if (!seesIt) throw fail(400, 'You can\'t react there.');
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

      case 'addExtra': {
        const forP = str(b.forPerson, 30), nameX = str(b.name, 100);
        if (!nameX) throw fail(400, 'Type what you are getting.');
        if (!forP || forP === me || !(await db.getPerson(forP)) || !w.canSee(me, forP)) throw fail(400, 'Pick someone from your groups.');
        if ((await db.countExtras(me)) >= 80) throw fail(400, 'That is a lot of extra gifts. Remove a few first.');
        await db.insertExtra({ person: me, for_person: forP, name: nameX });
        log(ctx, 'extra_add', me, {});
        break;
      }

      case 'setExtra': {
        const ex = await db.getExtra(str(b.id, 60));
        if (!ex || ex.person !== me) throw fail(400, 'That gift was not found.');
        const patch = {};
        if (b.status !== undefined) { if (STATUSES.indexOf(b.status) < 0 || b.status === 'given') throw fail(400, 'Unknown status.'); patch.status = b.status; }
        if (b.spent !== undefined) patch.spent = money(b.spent);
        if (b.name !== undefined) { const n2 = str(b.name, 100); if (!n2) throw fail(400, 'Type what you are getting.'); patch.name = n2; }
        await db.updateExtra(ex.id, patch);
        log(ctx, 'extra_set', me, {});
        break;
      }

      case 'removeExtra': {
        const ex = await db.getExtra(str(b.id, 60));
        if (!ex || ex.person !== me) throw fail(400, 'That gift was not found.');
        await db.deleteExtra(ex.id);
        break;
      }

      case 'setDone': {
        const forP = str(b.forPerson, 30);
        if (!forP || forP === me || !(await db.getPerson(forP))) throw fail(400, 'Pick someone else on the list.');
        if (b.done) await db.setShopDone(me, forP); else await db.clearShopDone(me, forP);
        log(ctx, b.done ? 'shop_done' : 'shop_undone', me, {});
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

      case 'createFamily': {
        const name = cleanFamilyName(b.familyName);
        if (w.famsOf(me).length >= MAX_FAMILIES_PER_PERSON) throw fail(400, 'You are in as many groups as we allow.');
        if (w.fams.length >= MAX_FAMILIES) throw fail(400, 'No more groups can be created right now.');
        const fam = await db.insertFamily({ name: name, code: newCode(), created_by: me });
        await db.addMember(fam.id, me, 'admin');
        log(ctx, 'family_created', me, { fam: fam.id });
        break;
      }

      // ---- groups ----
      case 'joinFamily': {
        const fam = await familyPublic(b.code, ctx);
        if (w.isMember(fam.id, me)) throw fail(409, 'You are already in ' + fam.name + '.');
        if (w.famsOf(me).length >= MAX_FAMILIES_PER_PERSON) throw fail(400, 'You are in as many groups as we allow.');
        if ((w.byFam[fam.id] || []).length >= MAX_PER_FAMILY) throw fail(400, 'That group is full.');
        await db.addMember(fam.id, me, 'member');
        log(ctx, 'family_joined', me, { fam: fam.id });
        break;
      }

      case 'leaveFamily': {
        const fid = str(b.familyId, 60);
        if (!w.isMember(fid, me)) throw fail(400, 'You are not in that group.');
        if (w.famsOf(me).length < 2) throw fail(400, 'You need to be in at least one group.');
        const others = (w.byFam[fid] || []).filter(function (m) { return m.person !== me; });
        if (w.roleIn(fid, me) === 'admin' && others.length && !others.some(function (m) { return m.role === 'admin'; })) {
          throw fail(400, 'Make someone else an admin before you leave.');
        }
        await db.removeMember(fid, me);
        if (!others.length) await db.deleteFamily(fid);
        log(ctx, 'family_left', me, { fam: fid });
        break;
      }

      case 'rolloverYear': {
        if (!isSuper(me)) throw fail(403, 'Only the site admin can do that.');
        const ri = await rolloverInfo();
        if (!ri.allowed) throw fail(400, 'Not available until after Christmas.');
        if (String(b.confirm || '').trim().toUpperCase() !== 'RESET') throw fail(400, 'Type RESET to confirm.');
        await db.rolloverYear(ri.year);
        await db.setSetting('rolled_for', ri.year);
        log(ctx, 'rollover', me, { year: ri.year });
        extra = await adminExtra(me);
        break;
      }

      case 'adminInfo':
        if (!(isSuper(me) || w.adminFams(me).length)) throw fail(403, 'Only a group admin can do that.');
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
        if (!w.isMember(f.id, target)) throw fail(400, 'They are not in that group.');
        if (target === me) throw fail(400, 'Use Leave group to remove yourself.');
        if (isSuper(target)) throw fail(403, 'The site admin can\'t be removed.');
        if (w.roleIn(f.id, target) === 'admin' && (w.byFam[f.id] || []).filter(function (m) { return m.role === 'admin'; }).length < 2) throw fail(400, 'A group needs at least one admin.');
        if (w.famsOf(target).length < 2) {
          // Their only group: removing them deletes the account, their list and their claims.
          await db.deletePerson(target);
          log(ctx, 'member_deleted', me, { fam: f.id });
        } else {
          await db.removeMember(f.id, target);
          log(ctx, 'member_removed', me, { fam: f.id });
        }
        extra = await adminExtra(me);
        break;
      }

      case 'setWelcome': {
        const f = needAdmin(w, me, b.familyId);
        const text = str(b.text, 400);
        if (/[\u0000-\u0008\u000b-\u001f<>]/.test(text)) throw fail(400, 'That note has characters we can\'t use.');
        await db.updateFamily(f.id, { welcome: text });
        log(ctx, 'welcome_set', me, { fam: f.id, cleared: !text });
        extra = await adminExtra(me);
        break;
      }

      case 'signOutAll': {
        await db.setSessionVer(me, (meRow.session_ver || 0) + 1);
        log(ctx, 'sign_out_all', me, {});
        return { cookie: cookieHeader('', 0), body: { ok: true } };
      }

      case 'insightPref': {
        if (!isSuper(me)) throw fail(403, 'Only the site admin can do that.');
        const key = String(b.key || '').slice(0, 60);
        if (!/^[a-z0-9:_-]+$/.test(key)) throw fail(400, 'Unknown insight.');
        const mode = b.mode, prefs = await readInsightPrefs();
        if (mode === 'reset') delete prefs[key];
        else if (mode === 'clear' || mode === 'later') prefs[key] = { m: mode, s: String(b.sig || '').slice(0, 300) };
        else throw fail(400, 'Pick clear or later.');
        const keys = Object.keys(prefs);
        if (keys.length > 60) delete prefs[keys[0]];
        await db.setSetting('insight_prefs', JSON.stringify(prefs));
        extra = { insightPrefs: prefs };
        break;
      }

      case 'insights':
        if (!isSuper(me)) throw fail(403, 'Only the site admin can see insights.');
        extra = Object.assign({ insights: Object.assign({}, await db.adminInsights(), db.adminFeatures ? await db.adminFeatures().catch(function () { return {}; }) : {}), dupes: await sameNames(), insightPrefs: await readInsightPrefs() }, await adminExtra(me));
        break;

      case 'setRole': {
        const f = needAdmin(w, me, b.familyId), target = str(b.name, 30);
        if (!w.isMember(f.id, target)) throw fail(400, 'They are not in that group.');
        if (['admin', 'member'].indexOf(b.role) < 0) throw fail(400, 'Unknown role.');
        const admins = (w.byFam[f.id] || []).filter(function (m) { return m.role === 'admin'; });
        if (b.role === 'member' && admins.length === 1 && admins[0].person === target) throw fail(400, 'A group needs at least one admin.');
        await db.setRole(f.id, target, b.role);
        log(ctx, 'role_changed', me, { fam: f.id, target: target, role: b.role });
        extra = await adminExtra(me);
        break;
      }

      case 'resetPin':
      case 'unlock': {
        const target = str(b.name, 30);
        if (!(await db.getPerson(target))) throw fail(400, 'Pick a person from the list.');
        if (!canManagePerson(w, me, target)) throw fail(403, 'Only a group admin can do that.');
        if (act === 'resetPin') { const tp = await db.getPerson(target); await db.resetPin(target, ((tp && tp.session_ver) || 0) + 1); log(ctx, 'pin_reset', me, { target: target }); }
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
