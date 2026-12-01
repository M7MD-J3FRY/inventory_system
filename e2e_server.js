'use strict';
/* خادم اختبار الواجهة: الملفات الثابتة + دالة Netlify الحقيقية + محاكي Supabase فوق Postgres محلي. للاختبار فقط. */
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { spawnSync } = require('child_process');
const { create, sql } = require('./fake-supabase');
const ROOT = path.join(__dirname, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css' };

// نفس CSP المنشورة في netlify.toml فيفرضها المتصفح أثناء الاختبار
const CSP = (/Content-Security-Policy = "([^"]+)"/.exec(fs.readFileSync(path.join(ROOT, 'netlify.toml'), 'utf8')) || [])[1];
async function start({ db = 'inv_e2e' } = {}) {
  const pg = (args, input) => spawnSync('psql', ['-X', '-q', ...(process.env.PGHOST ? ['-h', process.env.PGHOST] : []), ...(process.env.PGPORT ? ['-p', process.env.PGPORT] : []), ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), ...args], { input, encoding: 'utf8' });
  pg(['-d', 'postgres', '-c', `drop database if exists ${db}`, '-c', `create database ${db}`]);
  for (const f of ['supabase/tests/00_stub_supabase.sql', 'supabase/migrations/001_schema.sql', 'supabase/migrations/002_functions.sql', 'supabase/migrations/003_security.sql']) {
    const r = pg(['-v', 'ON_ERROR_STOP=1', '-d', db, '-f', path.join(ROOT, f)]); if (r.status !== 0) throw new Error(f + r.stderr);
  }
  const ANON = 'anon-' + crypto.randomBytes(12).toString('hex'), SERVICE = 'service-' + crypto.randomBytes(12).toString('hex');
  let origin = '';
  process.env.SUPABASE_ANON_KEY = ANON; process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE;
  process.env.PASSWORD_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
  const api = require('../netlify/functions/api.js');
  const onRequest = (req, res, buf) => {
    const u = new URL(req.url, 'http://x'); const p = u.pathname;
    if (p.startsWith('/api/')) {
      const headers = { ...req.headers };
      api.handler({ httpMethod: req.method, path: '/.netlify/functions/api' + p.slice(4), headers, body: buf.length ? buf.toString() : undefined })
        .then((r) => { res.writeHead(r.statusCode, r.headers); res.end(r.body); });
      return true;
    }
    if (req.method !== 'GET') return false;
    if (p === '/config.js') { res.writeHead(200, { 'Content-Type': MIME['.js'] }); res.end(`window.APP_CONFIG=${JSON.stringify({ supabaseUrl: origin, anonKey: ANON })};`); return true; }
    if (p === '/vendor/supabase.js') { res.writeHead(200, { 'Content-Type': MIME['.js'] }); res.end(fs.readFileSync(path.join(__dirname, 'fake-supabase-lib.js'))); return true; }
    const f = p === '/' ? '/index.html' : p;
    const file = path.join(ROOT, 'public', f);
    if (!file.startsWith(path.join(ROOT, 'public')) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return false;
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', ...(CSP ? { 'Content-Security-Policy': CSP } : {}) }); res.end(fs.readFileSync(file)); return true;
  };
  const fake = create({ db, anonKey: ANON, serviceKey: SERVICE, onRequest });
  await new Promise((r) => fake.server.listen(0, '127.0.0.1', r));
  origin = 'http://127.0.0.1:' + fake.server.address().port;
  process.env.SUPABASE_URL = origin;
  const addUser = (email, password, fullName, role = 'staff', canPw = false) => {
    const id = fake.addUser(email, password);
    sql(db, `insert into public.profiles(id,full_name,email,role,active,can_view_passwords) values ('${id}','${fullName}','${email}','${role}',true,${canPw});`);
    return id;
  };
  return { origin, fake, db, addUser, sql: (t) => sql(db, t), close: () => fake.server.close() };
}
module.exports = { start };
