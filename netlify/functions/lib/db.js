'use strict';
// ============================================================
// Gadox — Supabase client helper (server-side only)
// Uses the SERVICE ROLE key (bypasses RLS) — this file MUST
// never be imported by browser code.
// ============================================================
const { createClient } = require('@supabase/supabase-js');

let _sb = null;

function supabase() {
  if (_sb) return _sb;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    const err = new Error('Supabase is not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Netlify env vars.');
    err.code = 'GADOX_DB_NOT_CONFIGURED';
    throw err;
  }
  _sb = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return _sb;
}

function dbReady() {
  return !!(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

module.exports = { supabase, dbReady };
