/**
 * Optional Supabase mirror for the two stores (campaigns + CLIL test attempts).
 *
 * Free hosts such as Render wipe the local disk on every restart/redeploy, so
 * data/rooms.json and data/exams.json alone lose a classroom's results. When
 * SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set, every save is also
 * upserted into Supabase tables and the stores are reloaded from there at boot.
 * Without them nothing changes: the JSON files keep working exactly as before.
 *
 * Talks to Supabase's REST API (PostgREST) with Node's built-in fetch, so no
 * extra dependency. Tables come from supabase/schema.sql.
 */
'use strict';

function createSupabaseClient(options = {}) {
  const url = String(options.url || '').replace(/\/+$/, '');
  const key = String(options.key || '');
  if (!url || !key) return null;
  const schema = options.schema || 'public';
  const prefix = options.tablePrefix || 'walkie_';

  function headers(extra) {
    return Object.assign({
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'Accept-Profile': schema,
      'Content-Profile': schema
    }, extra);
  }

  async function request(method, path, body, extra) {
    const res = await fetch(`${url}/rest/v1/${path}`, {
      method,
      headers: headers(extra),
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Supabase ${method} ${path.split('?')[0]} -> ${res.status} ${text.slice(0, 200)}`);
    }
    return res.status === 204 ? null : res.json().catch(() => null);
  }

  return {
    table: (name) => prefix + name,
    /** Every row of a table (the tables stay small: one row per room / attempt). */
    selectAll(table, columns = '*') {
      return request('GET', `${prefix + table}?select=${columns}`);
    },
    /** Insert-or-update rows by primary key. */
    upsert(table, rows) {
      if (!rows.length) return Promise.resolve(null);
      return request('POST', prefix + table, rows, {
        Prefer: 'resolution=merge-duplicates,return=minimal'
      });
    }
  };
}

/** Reads the standard env vars; null when Supabase is not configured. */
function supabaseFromEnv(env = process.env) {
  return createSupabaseClient({
    url: env.SUPABASE_URL,
    key: env.SUPABASE_SERVICE_ROLE_KEY,
    schema: env.SUPABASE_SCHEMA,
    tablePrefix: env.SUPABASE_TABLE_PREFIX
  });
}

module.exports = { createSupabaseClient, supabaseFromEnv };
