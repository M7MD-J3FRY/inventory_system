#!/usr/bin/env node
'use strict';
/*
 * حزمة التحقق الحي: تُشغَّلها أنت على مشروع Supabase الحقيقي (وعلى موقع Netlify بعد نشره) قبل الاعتماد النهائي.
 * تختبر فعلياً: التسجيل العام معطّل، منع anon، RLS والصلاحيات، تعارض الإصدارات (409)، صلاحية كلمات المرور وتسجيلها،
 * Realtime (يتطلب npm install)، وعند تمرير SITE_URL: دالة Netlify والتشفير والترويسات وإدارة المستخدمين.
 *
 * تُنشئ بيانات اختبار مسبوقة بـ __verify_ (مستخدمان وحساب واحد) وتحذفها في النهاية.
 *
 * الاستخدام:
 *   SUPABASE_URL=… SUPABASE_ANON_KEY=… SUPABASE_SERVICE_ROLE_KEY=… [SITE_URL=https://موقعك.netlify.app] \
 *   node scripts/verify-supabase.js --yes
 */
const crypto = require('crypto');
const url = String(process.env.SUPABASE_URL || '').replace(/\/$/, ''), ANON = process.env.SUPABASE_ANON_KEY, SVC = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SITE = String(process.env.SITE_URL || '').replace(/\/$/, '');
if (!url || !ANON || !SVC) { console.error('المتغيرات المطلوبة: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY'); process.exit(2); }
if (!process.argv.includes('--yes')) {
  console.error(`سيُنشئ هذا السكربت مستخدمين وبيانات اختبار (بادئتها __verify_) في:\n  ${url}\nويحذفها في النهاية. أعد التشغيل مع --yes للمتابعة.`); process.exit(2);
}
const keyH = (k) => ({ apikey: k, ...(/^eyJ/.test(k) ? { Authorization: `Bearer ${k}` } : {}) });
const RUN = crypto.randomBytes(4).toString('hex');
let pass = 0, fail = 0, skip = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log(' PASS |', n); } else { fail++; console.log(' FAIL |', n, d === undefined ? '' : '| ' + d); } };
const skipped = (n, why) => { skip++; console.log(' SKIP |', n, '|', why); };
const jwt = (t) => ({ apikey: ANON, Authorization: 'Bearer ' + t });

async function req(method, base, path, { headers, body } = {}) {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(headers || {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let data = null; try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
  return { status: r.status, data, headers: r.headers };
}
const rest = (method, path, h, body, extra) => req(method, url + '/rest/v1', path, { headers: { ...h, ...(extra || {}) }, body });
const rpc = (name, h, body) => rest('POST', '/rpc/' + name, h, body || {});
const denied = (r) => r.status === 401 || r.status === 403 || (r.status === 404) || (Array.isArray(r.data) && r.data.length === 0 && r.status === 200);
const hardDenied = (r) => r.status === 401 || r.status === 403;
const msg = (r) => JSON.stringify(r.data || '').slice(0, 160);

const created = { users: [], groups: [] };
async function mkUser(label, role) {
  const email = `__verify_${label}_${RUN}@example.com`, password = 'Vf-' + crypto.randomBytes(9).toString('base64url');
  const r = await req('POST', url + '/auth/v1', '/admin/users', { headers: keyH(SVC), body: { email, password, email_confirm: true, user_metadata: { full_name: '__verify_' + label } } });
  if (r.status >= 300 || !r.data || !r.data.id) throw new Error('تعذّر إنشاء مستخدم الاختبار: ' + r.status + ' ' + msg(r));
  created.users.push(r.data.id);
  const p = await rest('POST', '/profiles', keyH(SVC), { id: r.data.id, full_name: '__verify_' + label, email, role, active: true }, { Prefer: 'return=minimal' });
  if (p.status >= 300) throw new Error('تعذّر إنشاء profile (هل شغّلت الهجرات الثلاث؟): ' + p.status + ' ' + msg(p));
  return { id: r.data.id, email, password };
}
async function signIn(u) {
  const r = await req('POST', url + '/auth/v1', '/token?grant_type=password', { headers: { apikey: ANON }, body: { email: u.email, password: u.password } });
  if (r.status !== 200) throw new Error('فشل تسجيل دخول مستخدم الاختبار: ' + r.status + ' ' + msg(r));
  return r.data.access_token;
}

(async () => {
  console.log(`\nالمشروع: ${url}${SITE ? '\nالموقع: ' + SITE : '\n(بدون SITE_URL: لن تُفحص دالة Netlify والترويسات)'}\n`);
  try {
    // ===== A) إعدادات Auth =====
    const st = await req('GET', url + '/auth/v1', '/settings', { headers: { apikey: ANON } });
    ok('التسجيل الذاتي العام معطّل في Auth (disable_signup)', st.status === 200 && st.data && st.data.disable_signup === true, 'فعّله: Authentication → Sign In / Providers → "Allow new users to sign up" = OFF');
    const su = await req('POST', url + '/auth/v1', '/signup', { headers: { apikey: ANON }, body: { email: `__verify_signup_${RUN}@example.com`, password: 'Vf-' + crypto.randomBytes(9).toString('base64url') } });
    if (su.status < 300 && su.data && (su.data.id || (su.data.user && su.data.user.id))) {
      created.users.push(su.data.id || su.data.user.id);
      ok('محاولة تسجيل ذاتي بالـ anon تُرفض', false, 'قُبل التسجيل! عطّله فوراً');
    } else ok('محاولة تسجيل ذاتي بالـ anon تُرفض', true);

    // ===== B) anon (بلا جلسة) =====
    for (const t of ['account_groups', 'account_copies', 'people', 'activity_log', 'profiles', 'account_group_secrets', 'rate_limits']) {
      const r = await rest('GET', `/${t}?select=*&limit=1`, { apikey: ANON });
      ok(`anon لا يقرأ ${t}`, denied(r) && !(Array.isArray(r.data) && r.data.length), r.status + ' ' + msg(r));
    }
    for (const f of ['get_password_enc', 'get_all_password_enc', 'rate_limit_hit', 'admin_update_profile', 'create_account_group', 'log_password_copy']) {
      const ARGS = { get_password_enc: { p_id: 1 }, log_password_copy: { p_id: 1 }, get_all_password_enc: {}, rate_limit_hit: { p_bucket: 'x', p_max: 1, p_window_seconds: 1 }, admin_update_profile: { p_id: crypto.randomUUID() },
        create_account_group: { p_email: 'a', p_login: 'a', p_password_enc: null, p_plus: 'مشحون', p_charge_date: null, p_expiry_date: null, p_added_by: 'a', p_added_at: null, p_notes: '', p_statuses: null } };
      const r = await rpc(f, { apikey: ANON }, ARGS[f]);
      ok(`anon لا ينفّذ ${f}`, hardDenied(r) || r.status === 404, r.status + ' ' + msg(r));
    }

    // ===== C) موظف بلا صلاحية كلمات المرور =====
    const staff = await mkUser('staff', 'staff'); const T = await signIn(staff); const H = jwt(T);
    ok('دخول مستخدم الاختبار عبر Auth الحقيقي ينجح', !!T);
    let r = await rest('GET', '/account_groups?select=id&limit=1', H); ok('الموظف يقرأ الحسابات', r.status === 200, r.status + ' ' + msg(r));
    r = await rest('GET', '/account_group_secrets?select=*&limit=1', H); ok('الموظف لا يقرأ جدول كلمات المرور المشفّرة', hardDenied(r) || r.status === 404, r.status + ' ' + msg(r));
    r = await rest('GET', '/rate_limits?select=*&limit=1', H); ok('الموظف لا يقرأ rate_limits', hardDenied(r) || r.status === 404, r.status + ' ' + msg(r));
    r = await rest('POST', '/account_groups', H, { email: 'direct@x.test' }, { Prefer: 'return=minimal' }); ok('الموظف لا يُدرج حساباً مباشرة (يمر عبر الدوال فقط)', hardDenied(r), r.status + ' ' + msg(r));
    r = await rest('GET', '/profiles?select=id', H); ok('الموظف يرى صفّه فقط في profiles', r.status === 200 && Array.isArray(r.data) && r.data.length === 1 && r.data[0].id === staff.id, msg(r));
    r = await rest('PATCH', `/profiles?id=eq.${staff.id}`, H, { role: 'admin' }, { Prefer: 'return=representation' }); ok('الموظف لا يرقّي نفسه عبر profiles', hardDenied(r), r.status + ' ' + msg(r));
    r = await rest('PATCH', `/profiles?id=eq.${staff.id}`, H, { can_view_passwords: true }, { Prefer: 'return=representation' }); ok('الموظف لا يمنح نفسه صلاحية كلمات المرور', hardDenied(r), r.status + ' ' + msg(r));
    r = await rpc('admin_update_profile', H, { p_id: staff.id, p_role: 'admin' }); ok('الموظف لا يرقّي نفسه عبر admin_update_profile', r.status === 403 || r.status === 401, r.status + ' ' + msg(r));
    r = await rpc('rate_limit_hit', H, { p_bucket: 'x', p_max: 1, p_window_seconds: 1 }); ok('الموظف لا يستدعي rate_limit_hit', hardDenied(r), r.status + ' ' + msg(r));
    r = await rest('POST', '/people', H, { name: '__verify_person', job_title: 'admin' }, { Prefer: 'return=representation' });
    ok('الموظف يضيف شخصاً (المسمى الوظيفي نص فقط)', r.status === 201 && Array.isArray(r.data) && r.data[0].job_title === 'admin', r.status + ' ' + msg(r));
    const pid = r.data && r.data[0] && r.data[0].id;
    r = await rest('GET', `/profiles?id=eq.${staff.id}&select=role`, H); ok('...ولم يتغير دوره', r.data && r.data[0] && r.data[0].role === 'staff');
    if (pid) await rest('DELETE', `/people?id=eq.${pid}`, H);

    r = await rpc('create_account_group', H, { p_email: '__verify@x.test', p_login: '__verify', p_password_enc: 'k00000000:verify:verify:verify', p_plus: 'مشحون', p_charge_date: null, p_expiry_date: null, p_added_by: '__verify', p_added_at: null, p_notes: '', p_statuses: null });
    ok('إنشاء حساب عبر RPC يولّد 4 نسخ', r.status === 200 && r.data && r.data.copies && r.data.copies.length === 4, r.status + ' ' + msg(r));
    const g = r.data && r.data.group; if (g) created.groups.push(g.id);
    const upd = (ver, notes) => rpc('update_account_group', H, { p_id: g.id, p_expected_version: ver, p_email: '__verify@x.test', p_login: '__verify', p_password_enc: null, p_plus: 'مشحون', p_charge_date: null, p_expiry_date: null, p_added_by: '__verify', p_added_at: null, p_notes: notes, p_copy_changes: [] });
    if (g) {
      r = await upd(g.version, 'v2'); ok('تعديل بالإصدار الصحيح ينجح', r.status === 200, r.status + ' ' + msg(r));
      r = await upd(g.version, 'stale'); ok('تعديل بإصدار قديم يعيد HTTP 409 (تحويل PT409 في PostgREST الحقيقي)', r.status === 409 && /version_conflict/.test(msg(r)), r.status + ' ' + msg(r));
      r = await rpc('get_password_enc', H, { p_id: g.id }); ok('بلا صلاحية: كشف كلمة المرور مرفوض (403 forbidden_passwords)', r.status === 403 && /forbidden_passwords/.test(msg(r)), r.status + ' ' + msg(r));
      r = await rpc('get_all_password_enc', H); ok('بلا صلاحية: التصدير مرفوض', r.status === 403, r.status + ' ' + msg(r));
      r = await rpc('log_password_copy', H, { p_id: g.id }); ok('بلا صلاحية: تسجيل النسخ مرفوض', r.status === 403, r.status + ' ' + msg(r));
      r = await rpc('delete_account_group', H, { p_id: g.id }); ok('حذف ناعم ينجح', r.status === 200 && r.data && r.data.deleted_at, r.status + ' ' + msg(r));
      r = await rest('GET', `/account_groups?id=eq.${g.id}&select=id,deleted_at`, H); ok('الموظف يرى المحذوف (لإمكان الاستعادة)', r.data && r.data.length === 1 && r.data[0].deleted_at);
      r = await rpc('restore_account_group', H, { p_id: g.id }); ok('الاستعادة تنجح', r.status === 200 && r.data && r.data.deleted_at === null, r.status + ' ' + msg(r));
      // منح الصلاحية بالمفتاح الخدمي ثم الكشف
      await rest('PATCH', `/profiles?id=eq.${staff.id}`, keyH(SVC), { can_view_passwords: true }, { Prefer: 'return=minimal' });
      await rest('POST', '/account_group_secrets', keyH(SVC), { group_id: g.id, password_enc: 'k00000000:verify:verify:verify' }, { Prefer: 'resolution=merge-duplicates,return=minimal' });
      r = await rpc('get_password_enc', H, { p_id: g.id }); ok('بعد منح الصلاحية: الكشف ينجح', r.status === 200 && r.data === 'k00000000:verify:verify:verify', r.status + ' ' + msg(r));
      r = await rpc('log_password_copy', H, { p_id: g.id }); ok('تسجيل النسخ ينجح بالصلاحية', r.status < 300, r.status + ' ' + msg(r));
      r = await rest('GET', '/activity_log?select=type,user_name,ts&user_name=eq.__verify_staff', H);
      ok('الكشف والنسخ سُجّلا باسم المستخدم وبتوقيت', Array.isArray(r.data) && r.data.some((x) => x.type === 'كشف كلمة المرور') && r.data.some((x) => x.type === 'نسخ كلمة المرور') && r.data.every((x) => x.ts), r.status + ' ' + msg(r));
      ok('سجل الحذف والاستعادة موجود باسم المستخدم', Array.isArray(r.data) && r.data.some((x) => x.type === 'حذف حساب') && r.data.some((x) => x.type === 'استعادة حساب'), msg(r));
      r = await rest('PATCH', '/activity_log?user_name=eq.__verify_staff', H, { details: 'tamper' }, { Prefer: 'return=minimal' }); ok('السجل لا يُعدَّل من المتصفح', hardDenied(r), r.status);
      r = await rest('DELETE', '/activity_log?user_name=eq.__verify_staff', H); ok('السجل لا يُحذف من المتصفح', hardDenied(r), r.status);
    }

    // ===== D) Realtime =====
    let sbjs = null; try { sbjs = require('@supabase/supabase-js'); } catch (e) {}
    if (!sbjs || !g) skipped('Realtime', 'ثبّت المكتبة أولاً: npm install ثم أعد التشغيل (هذا فحص أساسي، لا تعتمد النشر بدونه)');
    else {
      const wait = (ms) => new Promise((r2) => setTimeout(r2, ms));
      const mk = (token) => { const c = sbjs.createClient(url, ANON, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }); if (token) c.realtime.setAuth(token); return c; };
      const listen = async (client, table, name) => {
        const ev = []; let status = '';
        const ch = client.channel(name + RUN).on('postgres_changes', { event: '*', schema: 'public', table }, (p) => ev.push(p)).subscribe((s) => { status = s; });
        for (let i = 0; i < 40 && status !== 'SUBSCRIBED'; i++) await wait(250);
        return { ch, ev, get status() { return status; } };
      };
      const A = mk(T), anonC = mk(null);
      const la = await listen(A, 'account_groups', 'a'), lanon = await listen(anonC, 'account_groups', 'n'), ls = await listen(A, 'account_group_secrets', 's');
      ok('Realtime: اتصال القناة بجلسة الموظف (SUBSCRIBED)', la.status === 'SUBSCRIBED', la.status);
      await rest('PATCH', `/account_groups?id=eq.${g.id}`, keyH(SVC), { notes: 'rt-' + RUN }, { Prefer: 'return=minimal' });
      await rest('PATCH', `/account_group_secrets?group_id=eq.${g.id}`, keyH(SVC), { password_enc: 'k00000000:rt:rt:rt' }, { Prefer: 'return=minimal' });
      await wait(6000);
      ok('Realtime: يصل حدث تعديل الحساب للموظف المصرّح', la.ev.some((e) => e.new && e.new.id === g.id), 'لم يصل خلال 6 ثوانٍ: تحقق من الهجرة 003 (supabase_realtime) ومن Realtime في إعدادات المشروع');
      ok('Realtime: لا يصل شيء لمشترك بلا جلسة (RLS)', lanon.ev.length === 0, 'وصلت أحداث لمستخدم anon!');
      ok('Realtime: جدول كلمات المرور لا يُبثّ إطلاقاً', ls.ev.length === 0, 'وصلت أحداث من جدول الأسرار!');
      try { await A.removeChannel(la.ch); await A.removeChannel(ls.ch); await anonC.removeChannel(lanon.ch); } catch (e) {}
    }

    // ===== E) موقع Netlify =====
    if (!SITE) skipped('فحوص موقع Netlify', 'مرّر SITE_URL=https://موقعك.netlify.app بعد النشر');
    else {
      const h = await req('GET', SITE, '/api/health'); const hd = h.data || {};
      ok('/api/health: كل الإعدادات موجودة (رابط، anon، service، مفتاح التشفير)', h.status === 200 && hd.supabaseUrl && hd.anonKey && hd.serviceRoleKey && hd.encryptionKey, msg(h));
      const idx = await fetch(SITE + '/'); const csp = idx.headers.get('content-security-policy') || '';
      ok('الصفحة تُخدَّم مع CSP صارمة (بلا unsafe-inline للسكربتات)', /script-src 'self'/.test(csp) && !/script-src[^;]*unsafe-inline/.test(csp), csp.slice(0, 120));
      const cfg = await (await fetch(SITE + '/config.js')).text();
      ok('config.js يحوي المفتاح العام فقط (لا service_role)', cfg.includes(ANON) && !cfg.includes(SVC));
      const appjs = await (await fetch(SITE + '/app.js')).text(); ok('app.js لا يحوي مفاتيح', !appjs.includes(SVC));
      const lib = await fetch(SITE + '/vendor/supabase.js'); ok('مكتبة supabase-js مخدومة من نطاقك', lib.status === 200 && (await lib.text()).length > 500);
      const siteRoot = (u) => req('POST', SITE, u.path, u.o);
      let l = await req('POST', SITE, '/api/auth/login', { body: { email: staff.email, password: 'wrong-' + RUN } }); ok('الدخول عبر الموقع: كلمة مرور خاطئة → 401', l.status === 401, l.status + ' ' + msg(l));
      l = await req('POST', SITE, '/api/auth/login', { body: { email: staff.email, password: staff.password } }); ok('الدخول عبر الموقع: صحيح → رمز جلسة', l.status === 200 && l.data && l.data.access_token, l.status + ' ' + msg(l));
      const ST = l.data && l.data.access_token; const SH = { Authorization: 'Bearer ' + ST };
      const PWV = 'Verify-Pw-' + RUN;
      // الموظف الآن يملك الصلاحية (مُنحت أعلاه). نسحبها أولاً لاختبار المنع عبر الدالة
      await rest('PATCH', `/profiles?id=eq.${staff.id}`, keyH(SVC), { can_view_passwords: false }, { Prefer: 'return=minimal' });
      const mkAcc = await req('POST', SITE, '/api/accounts', { headers: SH, body: { email: '__verify_site@x.test', login: '__verify', password: PWV, plus: 'مشحون' } });
      ok('إنشاء حساب عبر الموقع (تشفير على الخادم)', mkAcc.status === 201 && mkAcc.data && mkAcc.data.group, mkAcc.status + ' ' + msg(mkAcc));
      const sg = mkAcc.data && mkAcc.data.group; if (sg) created.groups.push(sg.id);
      if (sg) {
        const sec = await rest('GET', `/account_group_secrets?group_id=eq.${sg.id}&select=password_enc`, keyH(SVC));
        const enc = sec.data && sec.data[0] && sec.data[0].password_enc;
        ok('المخزَّن في Supabase مشفّر (AES-GCM) ولا يحوي كلمة المرور', typeof enc === 'string' && /^k[0-9a-f]{8}:/.test(enc) && !enc.includes(PWV), String(enc).slice(0, 30));
        let rv = await req('POST', SITE, `/api/accounts/${sg.id}/reveal`, { headers: SH, body: {} }); ok('الكشف عبر الموقع بلا صلاحية → 403 برسالة واضحة', rv.status === 403, rv.status + ' ' + msg(rv));
        await rest('PATCH', `/profiles?id=eq.${staff.id}`, keyH(SVC), { can_view_passwords: true }, { Prefer: 'return=minimal' });
        rv = await req('POST', SITE, `/api/accounts/${sg.id}/reveal`, { headers: SH, body: {} }); ok('الكشف عبر الموقع بالصلاحية يعيد كلمة المرور الأصلية (فكّ تشفير الخادم)', rv.status === 200 && rv.data && rv.data.password === PWV, rv.status + ' ' + msg(rv));
        const cp = await req('POST', SITE, `/api/accounts/${sg.id}/copied`, { headers: SH, body: {} }); ok('تسجيل النسخ عبر الموقع', cp.status === 200, cp.status + ' ' + msg(cp));
        const ex = await req('GET', SITE, '/api/accounts/passwords', { headers: SH }); ok('التصدير عبر الموقع بالصلاحية', ex.status === 200 && ex.data && ex.data.passwords && ex.data.passwords[sg.id] === PWV, ex.status);
      }
      let ad = await req('POST', SITE, '/api/admin/users', { headers: SH, body: { email: `__verify_x_${RUN}@example.com`, fullName: 'x', password: 'Long-enough-pass1' } }); ok('الموظف لا يضيف مستخدمين عبر الموقع → 403', ad.status === 403, ad.status + ' ' + msg(ad));
      ad = await req('PATCH', SITE, `/api/admin/users/${staff.id}`, { headers: SH, body: { role: 'admin' } }); ok('الموظف لا يرقّي نفسه عبر الموقع → 403', ad.status === 403, ad.status + ' ' + msg(ad));
      const adminU = await mkUser('admin', 'admin'); const AT = await req('POST', SITE, '/api/auth/login', { body: { email: adminU.email, password: adminU.password } });
      const AH = { Authorization: 'Bearer ' + (AT.data && AT.data.access_token) };
      const newEmail = `__verify_new_${RUN}@example.com`;
      ad = await req('POST', SITE, '/api/admin/users', { headers: AH, body: { email: newEmail, fullName: '__verify_new', password: 'Long-enough-pass1', role: 'staff' } });
      ok('المدير يضيف مستخدماً عبر الموقع', ad.status === 201, ad.status + ' ' + msg(ad));
      if (ad.data && ad.data.id) { created.users.push(ad.data.id);
        const nl = await req('POST', SITE, '/api/auth/login', { body: { email: newEmail, password: 'Long-enough-pass1' } }); ok('المستخدم الجديد يدخل', nl.status === 200, nl.status);
        ad = await req('PATCH', SITE, `/api/admin/users/${ad.data.id}`, { headers: AH, body: { active: false } }); ok('المدير يوقف المستخدم', ad.status === 200, ad.status + ' ' + msg(ad));
        const bl = await req('POST', SITE, '/api/auth/login', { body: { email: newEmail, password: 'Long-enough-pass1' } }); ok('الموقوف لا يستطيع الدخول (حظر Auth حقيقي)', bl.status === 401, bl.status + ' ' + msg(bl));
      }
      const xo = await req('POST', SITE, '/api/auth/login', { headers: { Origin: 'https://evil.example' }, body: { email: staff.email, password: staff.password } }); ok('طلب من نطاق آخر (Origin) مرفوض', xo.status === 403, xo.status);
    }
  } catch (e) { fail++; console.log(' FAIL | توقف السكربت بخطأ:', e.message); }
  finally {
    // ===== التنظيف =====
    for (const gid of created.groups) await rest('DELETE', `/account_groups?id=eq.${gid}`, keyH(SVC)).catch(() => {});
    for (const uid of created.users) {
      await rest('DELETE', `/activity_log?user_id=eq.${uid}`, keyH(SVC)).catch(() => {});
      await req('DELETE', url + '/auth/v1', `/admin/users/${uid}`, { headers: keyH(SVC) }).catch(() => {});
    }
    console.log(`\n---- النتيجة: ${pass} نجح، ${fail} فشل، ${skip} لم يُفحص ----`);
    if (skip) console.log('تنبيه: ما سبق وُسم SKIP لم يُتحقق منه، فلا تعتبر النظام جاهزاً للنشر النهائي قبل تشغيله.');
    console.log(fail ? 'النتيجة: غير جاهز. أصلح الإخفاقات أعلاه.' : (skip ? 'النتيجة: لا إخفاقات، لكن توجد فحوص لم تُنفَّذ.' : 'النتيجة: كل الفحوص نجحت على هذا المشروع.'));
    process.exit(fail ? 1 : 0);
  }
})();
