'use strict';
/*
 * اختبار تكامل دالة Netlify مع محاكي Supabase + Postgres محلي حقيقي.
 * يثبت منطق الدالة (تشفير، حدود، صلاحيات إدارة، تعارض) فقط. لا يثبت Auth/PostgREST/Realtime الحقيقية.
 * التشغيل: PGHOST=… PGPORT=… PGUSER=postgres node tests/api_integration.js
 */
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { create, sql } = require('./fake-supabase');

const ROOT = path.join(__dirname, '..');
const DB = process.env.APIDB || 'inv_api';
const JWTKEYS = process.env.KEYSTYLE === 'jwt';   // jwt = مفاتيح قديمة بصيغة JWT، وإلا مفاتيح جديدة غير JWT
const ANON = (JWTKEYS ? 'eyJanon' : 'sb_publishable_') + crypto.randomBytes(12).toString('hex'), SERVICE = (JWTKEYS ? 'eyJsvc' : 'sb_secret_') + crypto.randomBytes(12).toString('hex');
const KEY1 = crypto.randomBytes(32).toString('base64'), KEY2 = crypto.randomBytes(32).toString('base64');

// قاعدة نظيفة + الهجرات
const pg = (args, input) => spawnSync('psql', ['-X', '-q', ...(process.env.PGHOST ? ['-h', process.env.PGHOST] : []), ...(process.env.PGPORT ? ['-p', process.env.PGPORT] : []), ...(process.env.PGUSER ? ['-U', process.env.PGUSER] : []), ...args], { input, encoding: 'utf8' });
pg(['-d', 'postgres', '-c', `drop database if exists ${DB}`, '-c', `create database ${DB}`]);
for (const f of ['supabase/tests/00_stub_supabase.sql', 'supabase/migrations/001_schema.sql', 'supabase/migrations/002_functions.sql', 'supabase/migrations/003_security.sql']) {
  const r = pg(['-v', 'ON_ERROR_STOP=1', '-d', DB, '-f', path.join(ROOT, f)]);
  if (r.status !== 0) { console.error('فشل تطبيق', f, r.stderr); process.exit(2); }
}

let pass = 0, fail = 0;
const ok = (name, cond, detail) => { if (cond) { pass++; console.log(' PASS |', name); } else { fail++; console.log(' FAIL |', name, '|', detail === undefined ? '' : detail); } };

(async () => {
  const fake = create({ db: DB, anonKey: ANON, serviceKey: SERVICE });
  await new Promise((r) => fake.server.listen(0, '127.0.0.1', r));
  process.env.SUPABASE_URL = 'http://127.0.0.1:' + fake.server.address().port;
  process.env.SUPABASE_ANON_KEY = ANON; process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE;
  process.env.PASSWORD_ENCRYPTION_KEY = KEY1; delete process.env.PASSWORD_ENCRYPTION_KEY_PREVIOUS;
  const api = require('../netlify/functions/api.js');

  let ipN = 0;
  const call = async (method, p, { token, body, ip, headers } = {}) => {
    const r = await api.handler({
      httpMethod: method, path: '/.netlify/functions/api' + p.replace(/^/, '').replace(/^\/api/, ''),
      headers: { host: 'site.test', 'content-type': 'application/json', 'x-nf-client-connection-ip': ip || ('10.0.0.' + (++ipN)), ...(token ? { authorization: 'Bearer ' + token } : {}), ...(headers || {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.statusCode, body: JSON.parse(r.body || '{}'), headers: r.headers };
  };
  const login = async (email, password, ip) => call('POST', '/auth/login', { body: { email, password }, ip });

  // مستخدمون: مدير وموظفان
  const adminId = fake.addUser('admin@x.test', 'Admin-pass-123');
  const s1Id = fake.addUser('s1@x.test', 'Staff1-pass-123');
  const s2Id = fake.addUser('s2@x.test', 'Staff2-pass-123');
  sql(DB, `insert into public.profiles(id,full_name,email,role,active) values ('${adminId}','المدير','admin@x.test','admin',true),('${s1Id}','موظف1','s1@x.test','staff',true),('${s2Id}','موظف2','s2@x.test','staff',true);\nupdate public.profiles set can_view_passwords = true where id='${s2Id}';`);

  // ---- /health ----
  let r = await call('GET', '/health');
  ok('health: يبيّن وجود الإعدادات دون كشف قيمها', r.status === 200 && r.body.encryptionKey === true && !JSON.stringify(r.body).includes(KEY1) && !JSON.stringify(r.body).includes(SERVICE));

  // ---- بدون جلسة ----
  r = await call('GET', '/accounts/passwords'); ok('بلا رمز → 401', r.status === 401, r.status);
  r = await call('GET', '/accounts/passwords', { token: 'x'.repeat(40) }); ok('رمز مزوّر → 401', r.status === 401, r.status);
  r = await call('POST', '/accounts', { token: ANON + '000000', body: {} }); ok('مفتاح anon كرمز مستخدم → 401', r.status === 401, r.status);

  // ---- تسجيل الدخول ----
  r = await login('s1@x.test', 'wrong'); const msgWrong = r.body.error;
  ok('كلمة مرور خاطئة → 401', r.status === 401, r.status);
  r = await login('nobody@x.test', 'whatever'); ok('بريد غير موجود → 401 بنفس الرسالة (لا كشف للحسابات)', r.status === 401 && r.body.error === msgWrong, JSON.stringify(r.body));
  r = await login('s1@x.test', 'Staff1-pass-123'); const S1 = r.body.access_token;
  ok('دخول صحيح يعيد رمزاً وبيانات المستخدم', r.status === 200 && !!S1 && r.body.user.email === 's1@x.test', r.status);
  const S2 = (await login('s2@x.test', 'Staff2-pass-123')).body.access_token;
  const AD = (await login('admin@x.test', 'Admin-pass-123')).body.access_token;

  // حدّ المحاولات لكل بريد: 8 خاطئة ثم حجب حتى لو كانت الكلمة صحيحة
  let codes = []; for (let i = 0; i < 10; i++) codes.push((await login('s2@x.test', 'bad' + i)).status);
  ok('بعد 8 محاولات خاطئة لبريد واحد → 429 (من عناوين IP مختلفة)', codes.slice(0, 7).every((c) => c === 401) && codes.slice(8).every((c) => c === 429), codes.join(','));
  r = await login('s2@x.test', 'Staff2-pass-123'); ok('الحجب يشمل الكلمة الصحيحة أثناء النافذة', r.status === 429 && !!r.headers['Retry-After'], r.status + ' ' + (r.headers && r.headers['Retry-After']));
  sql(DB, `select public.rate_limit_reset('login:em:' || left(encode(sha256('s2@x.test'::bytea),'hex'),32));`);
  r = await login('s2@x.test', 'Staff2-pass-123'); ok('بعد انتهاء الحجب (تصفير يدوي هنا) يعود الدخول', r.status === 200, r.status);
  // لكل IP: 30 محاولة
  codes = []; for (let i = 0; i < 33; i++) codes.push((await login('u' + i + '@x.test', 'p', '9.9.9.9')).status);
  ok('حدّ لكل IP: بعد 30 محاولة → 429', codes.slice(0, 30).every((c) => c === 401) && codes.slice(30).every((c) => c === 429), codes.join(','));

  // ---- الحسابات والتشفير ----
  const acc = { email: 'ps@x.test', login: 'ps-login', password: 'S3cret-PS-Pass!', plus: 'مشحون', notes: 'n' };
  r = await call('POST', '/accounts', { token: S1, body: acc });
  ok('إنشاء حساب → 201 بأربع نسخ', r.status === 201 && r.body && r.body.copies && r.body.copies.length === 4, r.status + JSON.stringify(r.body).slice(0, 150));
  const gid = r.body.group ? r.body.group.id : (r.body.id || r.body.group_id);
  ok('الاستجابة لا تحوي كلمة المرور', !JSON.stringify(r.body).includes(acc.password));
  const dump = sql(DB, `select string_agg(x::text, ' ') from (select to_jsonb(t) x from public.account_groups t union all select to_jsonb(t) from public.account_copies t union all select to_jsonb(t) from public.activity_log t) q;`).out;
  ok('كلمة المرور الصريحة غير موجودة في جداول الحسابات والنسخ والسجل', !dump.includes(acc.password));
  const enc = sql(DB, `select password_enc from public.account_group_secrets where group_id=${gid};`).out;
  ok('المخزَّن مشفّر (AES-GCM بمعرّف مفتاح) ولا يحوي النص الصريح', /^k[0-9a-f]+:/.test(enc) && !enc.includes(acc.password), enc.slice(0, 20));
  r = await call('POST', `/accounts/${gid}/reveal`, { token: S1 }); ok('موظف بلا صلاحية كلمات المرور → 403 برسالة واضحة', r.status === 403 && /كلمات المرور/.test(r.body.error) && !r.body.password, r.status);
  r = await call('GET', '/accounts/passwords', { token: S1 }); ok('موظف بلا صلاحية لا يصدّر → 403', r.status === 403, r.status);
  r = await call('POST', `/accounts/${gid}/copied`, { token: S1 }); ok('موظف بلا صلاحية لا يسجّل نسخاً → 403', r.status === 403, r.status);
  r = await call('POST', `/accounts/${gid}/reveal`, { token: S2 }); ok('موظف بصلاحية يكشف كلمة المرور من الخادم', r.status === 200 && r.body.password === acc.password, JSON.stringify(r.body));
  r = await call('POST', `/accounts/${gid}/copied`, { token: S2 }); ok('تسجيل النسخ ينجح', r.status === 200, r.status);
  ok('السجل يحوي الكشف والنسخ باسم S2 وبتوقيت', sql(DB, `select count(*) from public.activity_log where user_id='${s2Id}' and type in ('كشف كلمة المرور','نسخ كلمة المرور') and ts is not null;`).out >= '2');
  r = await call('GET', '/accounts/passwords', { token: S2 }); ok('تصدير كلمات المرور مفكوكة للموظف المصرّح', r.status === 200 && r.body.passwords[gid] === acc.password, JSON.stringify(r.body));
  r = await call('POST', `/accounts/${gid}/reveal`, {}); ok('الكشف بلا رمز → 401', r.status === 401);

  // ---- التعارض ----
  const row = JSON.parse(sql(DB, `select to_jsonb(g) from public.account_groups g where id=${gid};`).out);
  r = await call('PUT', `/accounts/${gid}`, { token: S1, body: { ...acc, notes: 'v-S1', expectedVersion: row.version, copyChanges: [] } });
  ok('تعديل بإصدار صحيح → 200', r.status === 200, r.status + JSON.stringify(r.body).slice(0, 120));
  r = await call('PUT', `/accounts/${gid}`, { token: S2, body: { ...acc, notes: 'v-S2', expectedVersion: row.version, copyChanges: [] } });
  ok('تعديل بإصدار قديم → 409 version_conflict (لا كتابة فوق عمل الآخر)', r.status === 409 && r.body.error === 'version_conflict', r.status + JSON.stringify(r.body));
  ok('ملاحظات S1 باقية', sql(DB, `select notes from public.account_groups where id=${gid};`).out === 'v-S1');
  const v2 = JSON.parse(sql(DB, `select to_jsonb(g) from public.account_groups g where id=${gid};`).out).version;
  r = await call('PUT', `/accounts/${gid}`, { token: S1, body: { ...acc, password: 'New-Pass-999', expectedVersion: v2, copyChanges: [] } });
  r = await call('POST', `/accounts/${gid}/reveal`, { token: S2 }); ok('تغيير كلمة المرور يُشفَّر ويُكشف الجديد', r.body.password === 'New-Pass-999', JSON.stringify(r.body));

  // ---- تدوير المفتاح ----
  process.env.PASSWORD_ENCRYPTION_KEY = KEY2; process.env.PASSWORD_ENCRYPTION_KEY_PREVIOUS = KEY1;
  r = await call('POST', `/accounts/${gid}/reveal`, { token: S2 }); ok('بعد تدوير المفتاح: القديم (PREVIOUS) يفكّ القديم', r.body.password === 'New-Pass-999', JSON.stringify(r.body));
  delete process.env.PASSWORD_ENCRYPTION_KEY_PREVIOUS;
  r = await call('POST', `/accounts/${gid}/reveal`, { token: S2 }); ok('دون المفتاح القديم: فشل واضح لا كشف خاطئ', r.status === 500 && !r.body.password, r.status);
  process.env.PASSWORD_ENCRYPTION_KEY = KEY1;

  // ---- إدارة المستخدمين والصلاحيات ----
  r = await call('POST', '/admin/users', { token: S1, body: { email: 'n@x.test', fullName: 'ن', password: 'Long-enough-pass1', role: 'staff' } }); ok('الموظف لا ينشئ مستخدمين → 403', r.status === 403, r.status);
  r = await call('PATCH', `/admin/users/${s1Id}`, { token: S1, body: { role: 'admin' } }); ok('الموظف لا يرقّي نفسه → 403', r.status === 403, r.status);
  r = await call('PATCH', `/admin/users/${adminId}`, { token: S1, body: { active: false } }); ok('الموظف لا يوقف المدير → 403', r.status === 403, r.status);
  ok('دور الموظف لم يتغير', sql(DB, `select role from public.profiles where id='${s1Id}';`).out === 'staff');
  r = await call('POST', '/admin/users', { token: AD, body: { email: 'new@x.test', fullName: 'جديد', password: 'Long-enough-pass1', role: 'staff' } }); ok('المدير ينشئ مستخدماً → 201', r.status === 201, r.status + JSON.stringify(r.body));
  r = await login('new@x.test', 'Long-enough-pass1'); ok('المستخدم الجديد يدخل', r.status === 200, r.status);
  r = await call('POST', '/admin/users', { token: AD, body: { email: 'new@x.test', fullName: 'جديد', password: 'Long-enough-pass1' } }); ok('بريد مكرر → 409', r.status === 409, r.status);
  r = await call('POST', '/admin/users', { token: AD, body: { email: 'w@x.test', fullName: 'ضعيف', password: 'short' } }); ok('كلمة مرور قصيرة → 400', r.status === 400, r.status);
  r = await call('PATCH', `/admin/users/${adminId}`, { token: AD, body: { role: 'staff' } }); ok('المدير لا يخفّض نفسه → 400', r.status === 400, r.status + JSON.stringify(r.body));
  r = await call('PATCH', `/admin/users/${s2Id}`, { token: AD, body: { active: false } });
  ok('المدير يوقف موظفاً (profiles.active=false + حظر في Auth)', r.status === 200 && sql(DB, `select active from public.profiles where id='${s2Id}';`).out === 'f' && fake.calls.adminBan.some((b) => b.id === s2Id), r.status);
  r = await call('POST', `/accounts/${gid}/reveal`, { token: S2 }); ok('الموظف الموقوف يُمنع فوراً حتى برمز ما زال صالحاً (RLS)', r.status === 403 || r.status === 401, r.status);
  r = await login('s2@x.test', 'Staff2-pass-123'); ok('الموقوف لا يستطيع الدخول من جديد', r.status === 401, r.status);
  r = await call('PATCH', `/admin/users/${s2Id}`, { token: AD, body: { active: true } }); ok('إعادة التفعيل', r.status === 200);
  r = await call('PATCH', `/admin/users/${s1Id}`, { token: S1, body: { canViewPasswords: true } }); ok('الموظف لا يمنح نفسه صلاحية كلمات المرور → 403', r.status === 403, r.status);
  r = await call('PATCH', `/admin/users/${s1Id}`, { token: AD, body: { canViewPasswords: true } }); ok('المدير يمنح صلاحية كلمات المرور', r.status === 200 && r.body.can_view_passwords === true, r.status + JSON.stringify(r.body));
  r = await call('POST', `/accounts/${gid}/reveal`, { token: S1 }); ok('وبعد المنح يكشف S1', r.status === 200 && r.body.password === 'New-Pass-999', r.status);
  r = await call('PATCH', `/admin/users/${s1Id}`, { token: AD, body: { canViewPasswords: false } });
  r = await call('POST', `/accounts/${gid}/reveal`, { token: S1 }); ok('وبعد السحب يُمنع فوراً برمزه الحالي', r.status === 403, r.status);
  r = await call('POST', '/admin/users', { token: AD, body: { email: 'pw@x.test', fullName: 'بصلاحية', password: 'Long-enough-pass1', canViewPasswords: true } }); ok('إنشاء مستخدم بصلاحية كلمات المرور', r.status === 201 && r.body.can_view_passwords === true, r.status);
  // ترحيل: حذف واستعادة عبر الواجهة المباشرة للقاعدة (RPC) تم اختبارهما في اختبارات SQL

  // ---- حدود لكل مستخدم ----
  codes = []; for (let i = 0; i < 7; i++) codes.push((await call('GET', '/accounts/passwords', { token: S2 })).status);
  ok('تصدير كلمات المرور محدود (5 كل 10 دقائق) ثم 429', codes.filter((c) => c === 200).length <= 4 && codes[codes.length - 1] === 429, codes.join(','));

  // ---- أمان الطلب ----
  r = await call('POST', '/accounts', { token: S1, body: acc, headers: { origin: 'https://evil.test' } }); ok('طلب من موقع آخر (Origin) → 403', r.status === 403, r.status);
  r = await call('POST', '/accounts', { token: S1, body: acc, headers: { 'content-type': 'text/plain' } }); ok('محتوى غير JSON → 415', r.status === 415, r.status);
  r = await call('POST', '/accounts', { token: S1, body: { ...acc, plus: 'x' } }); ok('قيمة غير مسموحة → 400', r.status === 400, r.status);
  r = await call('GET', '/nope', { token: S1 }); ok('مسار غير معروف → 404', r.status === 404, r.status);

  console.log(`---- النتيجة: ${pass} نجح، ${fail} فشل`);
  fake.server.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('خطأ في الاختبار:', e); process.exit(2); });
