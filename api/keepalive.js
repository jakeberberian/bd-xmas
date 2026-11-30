'use strict';
// Runs once a day from the schedule in vercel.json. A tiny read keeps the free Supabase project from pausing.
const db = require('../lib/db');

module.exports = async (req, res) => {
  const secret = process.env.CRON_SECRET;
  // Vercel sends "Authorization: Bearer <CRON_SECRET>" with every scheduled call.
  if (!secret || req.headers.authorization !== 'Bearer ' + secret) { console.log('keepalive: rejected (missing or wrong CRON_SECRET)'); return res.status(401).json({ ok: false }); }
  try {
    await db.ping();
    console.log('keepalive: ok');
    return res.status(200).json({ ok: true });
  } catch (e) {
    console.log('keepalive: database error', e && e.message);
    return res.status(500).json({ ok: false });
  }
};
