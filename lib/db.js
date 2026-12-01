'use strict';
// Supabase data layer. Runs only on the server, with the secret key.
const { createClient } = require('@supabase/supabase-js');

let client = null;
function sb() {
  if (!client) {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error('Missing SUPABASE_URL or SUPABASE_SECRET_KEY');
    client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return client;
}

async function ok(query) {
  const r = await query;
  if (r.error) throw new Error(r.error.message);
  return r.data;
}

module.exports = {
  getPerson: (name) => ok(sb().from('people').select('*').eq('name', name).maybeSingle()),
  listPeople: () => ok(sb().from('people').select('name,label,share_id,public_on,pin_hash,created_at').order('created_at').order('name')),
  createPerson: (name, label, share_id) => ok(sb().from('people').insert({ name, label: label || name, share_id: share_id || null })),
  getPersonByShare: (id) => ok(sb().from('people').select('name,label,public_on').eq('share_id', id).maybeSingle()),
  setPublic: (name, on) => ok(sb().from('people').update({ public_on: !!on }).eq('name', name)),
  setShareId: (name, share_id) => ok(sb().from('people').update({ share_id }).eq('name', name).is('share_id', null)),
  setPin: (name, pin_hash) => ok(sb().from('people').update({ pin_hash, fails: 0, locked_until: null }).eq('name', name)),
  setFails: (name, fails, locked_until) => ok(sb().from('people').update({ fails, locked_until }).eq('name', name)),

  touchSeen: (name) => ok(sb().from('people').update({ last_seen: new Date().toISOString() }).eq('name', name)),
  logEvent: (row) => ok(sb().from('events').insert(row)),
  setOrder: (ids) => Promise.all(ids.map((id, i) => ok(sb().from('items').update({ position: (i + 1) * 10 }).eq('id', id)))),

  listBudgets: (person) => ok(sb().from('budgets').select('for_person,amount').eq('person', person)),
  setBudget: (person, for_person, amount) => ok(sb().from('budgets').upsert({ person, for_person, amount }, { onConflict: 'person,for_person' })),
  deleteBudget: (person, for_person) => ok(sb().from('budgets').delete().eq('person', person).eq('for_person', for_person)),
  listShopDone: (person) => ok(sb().from('shop_done').select('for_person').eq('person', person)),
  setShopDone: (person, for_person) => ok(sb().from('shop_done').upsert({ person, for_person }, { onConflict: 'person,for_person' })),
  clearShopDone: (person, for_person) => ok(sb().from('shop_done').delete().eq('person', person).eq('for_person', for_person)),
  listExtras: (person) => ok(sb().from('shop_extras').select('id,for_person,name,status,spent').eq('person', person).order('created_at')),
  listAllExtras: () => ok(sb().from('shop_extras').select('id,person,for_person,name').order('created_at')),
  getExtra: (id) => ok(sb().from('shop_extras').select('*').eq('id', id).maybeSingle()),
  countExtras: async (person) => (await ok(sb().from('shop_extras').select('id').eq('person', person))).length,
  insertExtra: (row) => ok(sb().from('shop_extras').insert(row).select().single()),
  updateExtra: (id, patch) => ok(sb().from('shop_extras').update(patch).eq('id', id)),
  deleteExtra: (id) => ok(sb().from('shop_extras').delete().eq('id', id)),
  listFamilies: () => ok(sb().from('families').select('*').order('created_at').order('name')),
  getFamilyByCode: (code) => ok(sb().from('families').select('*').eq('code', code).maybeSingle()),
  insertFamily: (row) => ok(sb().from('families').insert(row).select().single()),
  updateFamily: (id, patch) => ok(sb().from('families').update(patch).eq('id', id)),
  deleteFamily: (id) => ok(sb().from('families').delete().eq('id', id)),
  listMemberships: () => ok(sb().from('memberships').select('family_id,person,role')),
  addMember: (family_id, person, role) => ok(sb().from('memberships').upsert({ family_id, person, role }, { onConflict: 'family_id,person', ignoreDuplicates: true })),
  removeMember: (family_id, person) => ok(sb().from('memberships').delete().eq('family_id', family_id).eq('person', person)),
  setRole: (family_id, person, role) => ok(sb().from('memberships').update({ role }).eq('family_id', family_id).eq('person', person)),
  resetPin: (name, session_ver) => ok(sb().from('people').update({ pin_hash: null, fails: 0, locked_until: null, session_ver }).eq('name', name)),
  setSessionVer: (name, session_ver) => ok(sb().from('people').update({ session_ver }).eq('name', name)),
  deletePerson: (name) => ok(sb().from('people').delete().eq('name', name)),
  getSetting: async (key) => { const r = await ok(sb().from('settings').select('value').eq('key', key).maybeSingle()); return r ? r.value : null; },
  setSetting: (key, value) => ok(sb().from('settings').upsert({ key, value: String(value) }, { onConflict: 'key' })),
  rolloverYear: (y) => ok(sb().rpc('rollover_year', { y })),
  ping: () => ok(sb().from('settings').select('key').limit(1)),
  adminUsage: () => ok(sb().rpc('admin_usage')),
  adminInsights: () => ok(sb().rpc('admin_insights')),
  adminFeatures: () => ok(sb().rpc('admin_features')),

  listItems: () => ok(sb().from('items').select('*').order('position').order('created_at')),
  getItem: (id) => ok(sb().from('items').select('*').eq('id', id).maybeSingle()),
  insertItem: (row) => ok(sb().from('items').insert(row).select().single()),
  updateItem: (id, patch) => ok(sb().from('items').update(patch).eq('id', id)),
  deleteItem: (id) => ok(sb().from('items').delete().eq('id', id)),

  listClaims: async () => {
    try { return await ok(sb().from('claims').select('item_id,person,status,spent,covered').order('created_at')); }
    catch (e) { return ok(sb().from('claims').select('item_id,person,status,spent').order('created_at')); }
  },
  listClaimsForItem: async (itemId) => (await ok(sb().from('claims').select('person').eq('item_id', itemId).order('created_at'))).map((r) => r.person),
  insertClaim: (item_id, person) => ok(sb().from('claims').upsert({ item_id, person }, { onConflict: 'item_id,person', ignoreDuplicates: true })),
  updateClaim: (item_id, person, patch) => ok(sb().from('claims').update(patch).eq('item_id', item_id).eq('person', person)),
  deleteClaim: (item_id, person) => ok(sb().from('claims').delete().eq('item_id', item_id).eq('person', person)),

  listComments: () => ok(sb().from('comments').select('id,item_id,author,body,created_at,edited_at,family_id,mentions').order('created_at')),
  getComment: (id) => ok(sb().from('comments').select('id,item_id,author,family_id,mentions').eq('id', id).maybeSingle()),
  updateComment: (id, body) => ok(sb().from('comments').update({ body, edited_at: new Date().toISOString() }).eq('id', id)),
  deleteComment: (id) => ok(sb().from('comments').delete().eq('id', id)),
  insertComment: (item_id, author, body, family_id, mentions) => ok(sb().from('comments').insert({ item_id, author, body, family_id, mentions: mentions || [] }).select('id').single()),

  insertNotification: (rows) => ok(sb().from('notifications').insert(rows)),
  listNotifications: (person) => ok(sb().from('notifications').select('id,kind,from_person,item_id,comment_id,read_at,answered_at,created_at').eq('person', person).order('created_at', { ascending: false }).limit(40)),
  markRead: (person, id) => { let q = sb().from('notifications').update({ read_at: new Date().toISOString() }).eq('person', person).is('read_at', null); if (id) q = q.eq('id', id); return ok(q); },

  markAnswered: (person, id) => ok(sb().from('notifications').update({ answered_at: new Date().toISOString(), read_at: new Date().toISOString() }).eq('person', person).eq('id', id)),

  getThrottle: (key) => ok(sb().from('throttle').select('*').eq('key', key).maybeSingle()),
  setThrottle: (key, fails, locked_until) => ok(sb().from('throttle').upsert({ key, fails, locked_until, updated_at: new Date().toISOString() }, { onConflict: 'key' })),

  listReactions: () => ok(sb().from('reactions').select('comment_id,person,emoji')),
  hasReaction: async (comment_id, person, emoji) => !!(await ok(sb().from('reactions').select('comment_id').eq('comment_id', comment_id).eq('person', person).eq('emoji', emoji).maybeSingle())),
  insertReaction: (comment_id, person, emoji) => ok(sb().from('reactions').insert({ comment_id, person, emoji })),
  deleteReaction: (comment_id, person, emoji) => ok(sb().from('reactions').delete().eq('comment_id', comment_id).eq('person', person).eq('emoji', emoji))
};
