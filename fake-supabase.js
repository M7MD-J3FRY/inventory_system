'use strict';
/*
 * محاكي Supabase للاختبار المحلي فقط (ليس Supabase الحقيقي):
 *  - /auth/v1/*  : محاكاة بسيطة في الذاكرة (دخول، تحقق من الرمز، إدارة مستخدمين)
 *  - /rest/v1/rpc/* : يُنفَّذ فعلياً على Postgres المحلي بالدور وuid المناسبين (anon/authenticated/service_role)
 * يثبت سلوك دالة Netlify مع SQL الحقيقي، ولا يثبت سلوك GoTrue أو PostgREST أو Realtime الحقيقي.
 */
const http = require('http');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const PSQL = (db) => ['psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose',
  ...(process.env.PGHOST ? ['-h', process.env.PGHOST] : []), ...(process.env.PGPORT ? ['-p', process.env.PGPORT] : []),
  ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), '-d', db]];
const lit = (v) => (v === null || v === undefined ? 'null' : "'" + String(v).replace(/'/g, "''") + "'");

function sql(db, text) {
  const [bin, args] = PSQL(db);
  const r = spawnSync(bin, args, { input: text, encoding: 'utf8' });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: r.stderr || '' };
}

function create({ db, anonKey, serviceKey, onRequest }) {
  const users = new Map();      // email -> {id,email,password,banned}
  const tokens = new Map();     // token -> uid
  const refreshTokens = new Map(); // refresh token -> uid
  const calls = { adminBan: [], adminDelete: [] };

  function addUser(email, password) {
    const id = crypto.randomUUID();
    const r = sql(db, `insert into auth.users(id,email) values (${lit(id)},${lit(email)});`);
    if (!r.ok) throw new Error('auth.users insert: ' + r.err);
    users.set(email, { id, email, password, banned: false });
    return id;
  }
  function rpcSql(name, args, role, uid) {
    const a = args || {};
    const parts = Object.keys(a).map((k) => {
      const v = a[k];
      if (k === 'p_statuses' && Array.isArray(v)) return `${k} => array[${v.map(lit).join(',')}]::text[]`;
      if (v !== null && typeof v === 'object') return `${k} => ${lit(JSON.stringify(v))}::jsonb`;
      return `${k} => ${lit(v)}`;
    }).join(', ');
    const call = `public.${name}(${parts})`;
    const sel = name === 'get_all_password_enc' ? `select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) from ${call} t`
      : `select to_jsonb(${call})`;
    const claims = JSON.stringify(uid ? { sub: uid, role } : { role });
    return `begin; set local role ${role}; select set_config('request.jwt.claims', ${lit(claims)}, true) \\g /dev/null\n${sel};\ncommit;`;
  }
  function runRpc(name, args, role, uid) {
    const r = sql(db, rpcSql(name, args, role, uid));
    if (r.ok) {
      const last = r.out.split('\n').filter(Boolean).pop();
      return { status: 200, body: last === undefined || last === '' ? null : JSON.parse(last) };
    }
    const m = /ERROR:\s+(\w{5}):\s+(.*)/.exec(r.err) || [];
    const code = m[1] || '', msg = (m[2] || r.err).split('\n')[0];
    const status = code === 'PT409' ? 409 : code === 'PT404' ? 404 : code === 'PT400' ? 400 : code === '42501' ? (role === 'anon' ? 401 : 403) : 400;
    return { status, body: { code, message: msg } };
  }

  const ident = /^[a-z_][a-z0-9_]*$/;
  const TABLES = new Set(['account_groups', 'account_copies', 'people', 'activity_log', 'profiles', 'account_group_secrets', 'rate_limits']);
  function filtersOf(u) {
    const out = [];
    for (const [k, v] of u.searchParams) {
      if (['select', 'order', 'limit', 'offset'].includes(k)) continue;
      const m = /^eq\.(.*)$/.exec(v); if (!ident.test(k) || !m) throw new Error('bad filter');
      out.push(`${k} = ${lit(m[1])}`);
    }
    return out.length ? ' where ' + out.join(' and ') : '';
  }
  function restTable(method, table, u, body, headers, role, uid) {
    if (!TABLES.has(table)) return { status: 404, body: { message: 'no table' } };
    let q;
    try {
      const where = filtersOf(u);
      if (method === 'GET') {
        let order = '';
        const o = u.searchParams.get('order');
        if (o) { const [c, d] = o.split('.'); if (!ident.test(c)) throw new Error('bad order'); order = ` order by ${c} ${d === 'desc' ? 'desc' : 'asc'}`; }
        let lim = ''; const l = u.searchParams.get('limit');
        if (l) lim = ` limit ${parseInt(l, 10)}`;
        const rg = /^(\d+)-(\d+)$/.exec(headers.range || '');
        if (rg) lim = ` limit ${Number(rg[2]) - Number(rg[1]) + 1} offset ${Number(rg[1])}`;
        q = `select coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) from (select * from public.${table}${where}${order}${lim}) t`;
      } else if (method === 'POST') {
        const cols = Object.keys(body); cols.forEach((c) => { if (!ident.test(c)) throw new Error('bad col'); });
        q = `with r as (insert into public.${table}(${cols.join(',')}) values (${cols.map((c) => lit(body[c])).join(',')}) returning *) select coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) from r`;
      } else if (method === 'PATCH') {
        const cols = Object.keys(body); cols.forEach((c) => { if (!ident.test(c)) throw new Error('bad col'); });
        q = `with r as (update public.${table} set ${cols.map((c) => `${c} = ${lit(body[c])}`).join(',')}${where} returning *) select coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) from r`;
      } else if (method === 'DELETE') {
        q = `with r as (delete from public.${table}${where} returning *) select coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) from r`;
      } else return { status: 405, body: { message: 'method' } };
    } catch (e) { return { status: 400, body: { message: e.message } }; }
    const claims = JSON.stringify(uid ? { sub: uid, role } : { role });
    const r = sql(db, `begin; set local role ${role}; select set_config('request.jwt.claims', ${lit(claims)}, true) \\g /dev/null\n${q};\ncommit;`);
    if (r.ok) { const last = r.out.split('\n').filter(Boolean).pop(); return { status: method === 'POST' ? 201 : 200, body: JSON.parse(last) }; }
    const m = /ERROR:\s+(\w{5}):\s+(.*)/.exec(r.err) || [];
    return { status: m[1] === '42501' ? (role === 'anon' ? 401 : 403) : 400, body: { code: m[1] || '', message: (m[2] || r.err).split('\n')[0] } };
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const send = (s, b) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(b === undefined ? '' : JSON.stringify(b)); };
      if (onRequest && onRequest(req, res, Buffer.concat(chunks))) return;
      let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch (e) {}
      const u = new URL(req.url, 'http://x'); const p = u.pathname;
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '');
      const key = req.headers.apikey;
      if (key !== anonKey && key !== serviceKey) return send(401, { message: 'Invalid API key' });
      const isService = (bearer && bearer[1] === serviceKey) || (!bearer && key === serviceKey);

      if (p === '/auth/v1/settings') return send(200, { disable_signup: true, external: { email: true } });
      if (p === '/auth/v1/logout' && req.method === 'POST') return send(204);
      if (p === '/auth/v1/token' && u.searchParams.get('grant_type') === 'refresh_token' && req.method === 'POST') {
        const uid = refreshTokens.get(body.refresh_token);
        const us = uid && [...users.values()].find((x) => x.id === uid);
        if (!us) return send(400, { error: 'invalid_grant' });
        const t = 'tok' + crypto.randomBytes(24).toString('hex'); tokens.set(t, us.id);
        return send(200, { access_token: t, refresh_token: body.refresh_token, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: us.id, email: us.email } });
      }
      if (p === '/auth/v1/token' && req.method === 'POST') {
        const us = users.get(String(body.email || ''));
        if (!us || us.password !== body.password) return send(400, { error: 'invalid_grant', error_description: 'Invalid login credentials' });
        if (us.banned) return send(400, { error: 'user_banned', error_description: 'User is banned' });
        const t = 'tok' + crypto.randomBytes(24).toString('hex'); tokens.set(t, us.id);
        const rt = 'ref' + crypto.randomBytes(8).toString('hex'); refreshTokens.set(rt, us.id);
        return send(200, { access_token: t, refresh_token: rt, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: us.id, email: us.email } });
      }
      if (p === '/auth/v1/user' && req.method === 'GET') {
        const uid = bearer && tokens.get(bearer[1]);
        if (!uid) return send(401, { msg: 'invalid JWT' });
        return send(200, { id: uid });
      }
      if (p.startsWith('/auth/v1/admin/users')) {
        if (!isService) return send(403, { msg: 'not_admin' });
        const id = p.split('/')[5];
        if (req.method === 'POST') {
          if (users.has(body.email)) return send(422, { msg: 'A user with this email address has already been registered' });
          const nid = addUser(body.email, body.password); return send(200, { id: nid, email: body.email });
        }
        const us = [...users.values()].find((x) => x.id === id);
        if (!us) return send(404, { msg: 'not found' });
        if (req.method === 'PUT') {
          if (body.ban_duration) { us.banned = body.ban_duration !== 'none'; calls.adminBan.push({ id, v: body.ban_duration }); }
          if (body.password) us.password = body.password;
          return send(200, { id });
        }
        if (req.method === 'DELETE') { users.delete(us.email); calls.adminDelete.push(id); return send(200, {}); }
      }
      const m = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(p);
      if (m && req.method === 'POST') {
        let role = 'anon', uid = null;
        if (isService) role = 'service_role';
        else if (bearer && tokens.has(bearer[1])) { role = 'authenticated'; uid = tokens.get(bearer[1]); }
        else if (bearer && bearer[1] !== anonKey) return send(401, { message: 'JWT invalid' });
        const r = runRpc(m[1], body, role, uid);
        return send(r.status, r.body);
      }
      const tm = /^\/rest\/v1\/([a-z_]+)$/.exec(p);
      if (tm) {
        let role = 'anon', uid = null;
        if (isService) role = 'service_role';
        else if (bearer && tokens.has(bearer[1])) { role = 'authenticated'; uid = tokens.get(bearer[1]); }
        else if (bearer && bearer[1] !== anonKey) return send(401, { message: 'JWT invalid' });
        const r = restTable(req.method, tm[1], u, body, req.headers, role, uid);
        return send(r.status, r.body);
      }
      send(404, { message: 'not found' });
    });
  });
  return { server, users, tokens, calls, addUser, sql: (t) => sql(db, t) };
}
module.exports = { create, sql };
