'use strict';
// Runs once a day from the cron in vercel.json. A tiny read keeps the free Supabase project from pausing.
const db = require('../lib/db');

module.exports = async (req, res) => {
  const secret = process.env.CRON_SECRET;
  // Vercel sends "Authorization: Bearer <CRON_SECRET>" with every cron call.
  if (!secret || req.headers.authorization !== 'Bearer ' + secret) return res.status(401).json({ ok: false });
  try {
    await db.ping();
    return res.status(200).json({ ok: true });
  } catch (e) {
    return res.status(500).json({ ok: false });
  }
};
