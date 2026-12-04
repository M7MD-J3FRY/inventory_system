'use strict';
/*
 * دالة Netlify: ما يحتاج سرّاً على الخادم فقط.
 *  - تشفير/فك تشفير كلمات مرور الحسابات (المفتاح في بيئة Netlify، لا يصل للمتصفح)
 *  - إدارة المستخدمين (إنشاء/إيقاف/أدوار) للمدير فقط، وهي الجهة الوحيدة التي تستخدم service_role
 * كل عمليات قاعدة البيانات تُنفَّذ بجلسة المستخدم نفسه، فتبقى RLS والصلاحيات هي الحَكَم.
 */
const crypto = require('crypto');
const { encrypt, decrypt } = require('../lib/crypto');

const STATUSES = ['جاهز', 'محجوز', 'مباع', 'قيد التجهيز', 'غير متوفر'];
const PLUS = ['مشحون', 'غير مشحون', 'منتهي'];
const HDR = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const reply = (code, body) => ({ statusCode: code, headers: HDR, body: JSON.stringify(body) });

class HttpError extends Error { constructor(status, message, retryAfter) { super(message); this.status = status; this.retryAfter = retryAfter; } }

const cfg = () => {
  const e = process.env;
  return { url: String(e.SUPABASE_URL || '').replace(/\/$/, ''), anon: e.SUPABASE_ANON_KEY, service: e.SUPABASE_SERVICE_ROLE_KEY, env: e };
};

// مفتاح بصيغة JWT (قديم) يُرسل أيضاً في Authorization؛ المفاتيح الجديدة (sb_secret_…) ليست JWT فتُرسل في apikey فقط
const keyHeaders = (key) => ({ apikey: key, ...(/^eyJ/.test(String(key)) ? { Authorization: `Bearer ${key}` } : {}) });

// ---- مساعدات الاتصال بـ Supabase ----
async function call(url, opts) {
  let r;
  try { r = await fetch(url, opts); } catch (e) { throw new HttpError(502, 'تعذّر الاتصال بقاعدة البيانات'); }
  const text = await r.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
  return { ok: r.ok, status: r.status, data };
}
function mapDbError(r) {
  const msg = (r.data && (r.data.message || r.data.msg || r.data.error_description)) || '';
  if (/forbidden_passwords/.test(msg)) return new HttpError(403, 'ليست لديك صلاحية الوصول إلى كلمات المرور. اطلبها من المدير');
  if (r.status === 401 || r.status === 403 || /forbidden/.test(msg)) return new HttpError(403, 'ليست لديك صلاحية لهذه العملية');
  if (r.status === 409 || /version_conflict/.test(msg)) return new HttpError(409, 'version_conflict');
  if (r.status === 404 || /not_found/.test(msg)) return new HttpError(404, 'غير موجود');
  if (/cannot_modify_self/.test(msg)) return new HttpError(400, 'لا يمكنك تعديل صلاحياتك أو إيقاف حسابك بنفسك');
  if (/last_admin/.test(msg)) return new HttpError(400, 'يجب أن يبقى مدير واحد مفعّل على الأقل');
  if (r.status === 400 || r.status === 422) return new HttpError(400, 'مدخلات غير صالحة');
  return new HttpError(502, 'تعذّر تنفيذ العملية في قاعدة البيانات');
}
async function rpc(token, name, args) {
  const { url, anon } = cfg();
  const r = await call(`${url}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: anon, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args || {}),
  });
  if (!r.ok) throw mapDbError(r);
  return r.data;
}
async function authAdmin(method, path, body) {
  const { url, service } = cfg();
  if (!service) throw new HttpError(500, 'SUPABASE_SERVICE_ROLE_KEY غير مضبوط');
  return call(`${url}/auth/v1/admin/users${path}`, {
    method, headers: { ...keyHeaders(service), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
}

// ---- الحد من المحاولات (العدّاد في Postgres عبر service_role، فيصمد مع تعدد نسخ الدالة) ----
async function rateHit(bucket, max, windowSec) {
  const { url, service } = cfg();
  if (!service) throw new HttpError(500, 'SUPABASE_SERVICE_ROLE_KEY غير مضبوط');
  const r = await call(`${url}/rest/v1/rpc/rate_limit_hit`, {
    method: 'POST', headers: { ...keyHeaders(service), 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_bucket: bucket, p_max: max, p_window_seconds: windowSec }),
  });
  if (!r.ok || !r.data) throw new HttpError(503, 'تعذّر التحقق من حدّ الطلبات، حاول لاحقاً');   // نغلق عند الفشل لا نفتح
  if (!r.data.allowed) throw new HttpError(429, 'محاولات كثيرة. حاول بعد قليل', r.data.retry_after || windowSec);
}
const hash = (v) => crypto.createHash('sha256').update(String(v)).digest('hex').slice(0, 32);
// الحدود: [العدد الأقصى, النافذة بالثواني]
const LIMITS = {
  loginIp: [30, 900], loginEmail: [8, 900], anonIp: [120, 60],
  userAll: [180, 60], userReveal: [40, 60], userExport: [5, 600], userAdmin: [30, 60],
};
const lim = (bucket, k) => rateHit(bucket, LIMITS[k][0], LIMITS[k][1]);

// يتحقق من الرمز لدى Auth (يرفض المنتهي والموقوف) ويعيد معرّف المستخدم
async function verifyUser(token) {
  const { url, anon } = cfg();
  const r = await call(`${url}/auth/v1/user`, { headers: { apikey: anon, Authorization: `Bearer ${token}` } });
  if (!r.ok || !r.data || !r.data.id) throw new HttpError(401, 'انتهت الجلسة، سجّل الدخول من جديد');
  return r.data.id;
}

// ---- تحقق من المدخلات ----
const str = (v, max, name) => {
  const s = v == null ? '' : String(v).trim();
  if (s.length > max) throw new HttpError(400, `${name} أطول من المسموح`);
  return s;
};
const date = (v) => {
  if (v == null || v === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new HttpError(400, 'تاريخ غير صالح');
  return String(v);
};
const oneOf = (v, list, dflt) => {
  if (v == null || v === '') return dflt;
  if (!list.includes(v)) throw new HttpError(400, 'قيمة غير مسموحة');
  return v;
};
function accountArgs(b) {
  return {
    p_email: str(b.email, 254, 'البريد'), p_login: str(b.login, 200, 'اسم الدخول'),
    p_plus: oneOf(b.plus, PLUS, 'مشحون'),
    p_charge_date: date(b.chargeDate), p_expiry_date: date(b.expiryDate),
    p_added_by: str(b.addedBy, 120, 'أضيف بواسطة'), p_added_at: date(b.addedAt),
    p_notes: str(b.notes, 2000, 'الملاحظات'),
  };
}
const encPassword = (pw) => {
  const p = pw == null ? '' : String(pw);
  if (p.length > 300) throw new HttpError(400, 'كلمة المرور أطول من المسموح');
  return p === '' ? null : encrypt(p, process.env);
};

// ---- المسارات ----
async function route(method, path, token, body, ctx = {}) {
  let m;
  const ip = ctx.ip || 'unknown';
  if (method === 'GET' && path === '/health') {
    const e = process.env;
    return { status: 200, body: { ok: true, supabaseUrl: !!e.SUPABASE_URL, anonKey: !!e.SUPABASE_ANON_KEY, serviceRoleKey: !!e.SUPABASE_SERVICE_ROLE_KEY, encryptionKey: !!e.PASSWORD_ENCRYPTION_KEY } };
  }
  // تسجيل الدخول عبر الخادم كي يمرّ بحدّ المحاولات (لكل IP ولكل بريد)
  if (method === 'POST' && path === '/auth/login') {
    const email = str(body.email, 254, 'البريد').toLowerCase();
    const password = String(body.password == null ? '' : body.password);
    if (!email || !password || password.length > 200) throw new HttpError(400, 'أدخل البريد وكلمة المرور');
    await lim('login:ip:' + hash(ip), 'loginIp');
    await lim('login:em:' + hash(email), 'loginEmail');
    const { url, anon } = cfg();
    const r = await call(`${url}/auth/v1/token?grant_type=password`, {
      method: 'POST', headers: { apikey: anon, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    });
    if (r.status === 429) throw new HttpError(429, 'محاولات كثيرة. حاول بعد قليل', 60);
    if (!r.ok || !r.data || !r.data.access_token) throw new HttpError(401, 'البريد أو كلمة المرور غير صحيحة');   // رسالة واحدة لا تفرّق بين الحالات
    await call(`${url}/rest/v1/rpc/rate_limit_reset`, {
      method: 'POST', headers: { ...keyHeaders(cfg().service), 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_bucket: 'login:em:' + hash(email) }),
    }).catch(() => {});
    const d = r.data;
    return { status: 200, body: { access_token: d.access_token, refresh_token: d.refresh_token, expires_in: d.expires_in, expires_at: d.expires_at, user: { id: d.user && d.user.id, email: d.user && d.user.email } } };
  }

  if (!token) { await lim('anon:' + hash(ip), 'anonIp'); throw new HttpError(401, 'يلزم تسجيل الدخول'); }
  const uid = await verifyUser(token);
  await lim('u:' + uid, 'userAll');
  if (/\/(reveal|copied)$/.test(path)) await lim('ureveal:' + uid, 'userReveal');
  if (path === '/accounts/passwords') await lim('uexport:' + uid, 'userExport');
  if (path.startsWith('/admin/')) await lim('uadmin:' + uid, 'userAdmin');

  // إنشاء حساب (4 نسخ) مع تشفير كلمة المرور
  if (method === 'POST' && path === '/accounts') {
    const statuses = Array.isArray(body.statuses) ? body.statuses.slice(0, 4).map((s) => oneOf(s, STATUSES, 'جاهز')) : null;
    const data = await rpc(token, 'create_account_group', { ...accountArgs(body), p_password_enc: encPassword(body.password), p_statuses: statuses });
    return { status: 201, body: data };
  }
  // تصدير كل كلمات المرور (مفكوكة) لملف CSV
  if (method === 'GET' && path === '/accounts/passwords') {
    const rows = (await rpc(token, 'get_all_password_enc', {})) || [];
    const out = {};
    for (const r of rows) { try { out[r.group_id] = decrypt(r.password_enc, process.env); } catch (e) { out[r.group_id] = ''; } }
    return { status: 200, body: { passwords: out } };
  }
  // عرض كلمة مرور حساب
  if (method === 'POST' && (m = /^\/accounts\/(\d+)\/reveal$/.exec(path))) {
    const enc = await rpc(token, 'get_password_enc', { p_id: Number(m[1]) });
    if (!enc) return { status: 200, body: { password: '' } };
    let password;
    try { password = decrypt(enc, process.env); } catch (e) { throw new HttpError(500, 'تعذّر فك تشفير كلمة المرور (تحقق من مفتاح التشفير)'); }
    return { status: 200, body: { password } };
  }
  // تسجيل نسخ كلمة المرور (النسخ يتم في المتصفح بعد الكشف، ويُوثَّق هنا)
  if (method === 'POST' && (m = /^\/accounts\/(\d+)\/copied$/.exec(path))) {
    await rpc(token, 'log_password_copy', { p_id: Number(m[1]) });
    return { status: 200, body: { ok: true } };
  }
  // تعديل حساب (مع كشف التعارض)
  if (method === 'PUT' && (m = /^\/accounts\/(\d+)$/.exec(path))) {
    if (!Number.isInteger(body.expectedVersion)) throw new HttpError(400, 'expectedVersion مطلوب');
    const changes = (Array.isArray(body.copyChanges) ? body.copyChanges : []).slice(0, 4).map((c) => {
      if (!Number.isInteger(c.id) || !Number.isInteger(c.version)) throw new HttpError(400, 'تغيير نسخة غير صالح');
      return { id: c.id, status: oneOf(c.status, STATUSES, 'جاهز'), version: c.version };
    });
    const data = await rpc(token, 'update_account_group', {
      p_id: Number(m[1]), p_expected_version: body.expectedVersion, ...accountArgs(body),
      p_password_enc: encPassword(body.password), p_copy_changes: changes,
    });
    return { status: 200, body: data };
  }

  // ---- إدارة المستخدمين (المدير فقط) ----
  if (path === '/admin/users' || path.startsWith('/admin/users/')) {
    if ((await rpc(token, 'is_admin', {})) !== true) throw new HttpError(403, 'هذه العملية للمدير فقط');

    if (method === 'POST' && path === '/admin/users') {
      const email = str(body.email, 254, 'البريد').toLowerCase();
      const fullName = str(body.fullName, 120, 'الاسم');
      const role = oneOf(body.role, ['admin', 'staff'], 'staff');
      const canPw = body.canViewPasswords === true;
      const password = String(body.password || '');
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'بريد غير صالح');
      if (!fullName) throw new HttpError(400, 'الاسم مطلوب');
      if (password.length < 10 || password.length > 72) throw new HttpError(400, 'كلمة المرور يجب أن تكون بين 10 و72 حرفاً');
      const created = await authAdmin('POST', '', { email, password, email_confirm: true, user_metadata: { full_name: fullName } });
      if (!created.ok) {
        if (created.status === 422 || /already|registered|exists/i.test(JSON.stringify(created.data))) throw new HttpError(409, 'هذا البريد مسجّل مسبقاً');
        throw new HttpError(502, 'تعذّر إنشاء المستخدم');
      }
      try {
        const profile = await rpc(token, 'admin_create_profile', { p_id: created.data.id, p_full_name: fullName, p_email: email, p_role: role, p_can_view_passwords: canPw });
        return { status: 201, body: profile };
      } catch (e) {
        await authAdmin('DELETE', `/${created.data.id}`).catch(() => {});   // تراجع: لا نترك مستخدماً بلا صلاحيات
        throw e;
      }
    }
    if (method === 'PATCH' && (m = /^\/admin\/users\/([0-9a-fA-F-]{36})$/.exec(path))) {
      const id = m[1];
      const args = { p_id: id, p_full_name: body.fullName == null ? null : str(body.fullName, 120, 'الاسم'),
                     p_role: body.role == null ? null : oneOf(body.role, ['admin', 'staff']),
                     p_active: typeof body.active === 'boolean' ? body.active : null,
                     p_can_view_passwords: typeof body.canViewPasswords === 'boolean' ? body.canViewPasswords : null };
      let profile = await rpc(token, 'admin_update_profile', args);
      if (typeof body.active === 'boolean') {
        const r = await authAdmin('PUT', `/${id}`, { ban_duration: body.active ? 'none' : '876000h' });
        if (!r.ok) throw new HttpError(502, 'تم تحديث الصلاحيات لكن تعذّر تحديث حالة الدخول في Auth');
      }
      if (body.password != null && body.password !== '') {
        const pw = String(body.password);
        if (pw.length < 10 || pw.length > 72) throw new HttpError(400, 'كلمة المرور يجب أن تكون بين 10 و72 حرفاً');
        const r = await authAdmin('PUT', `/${id}`, { password: pw });
        if (!r.ok) throw new HttpError(502, 'تعذّر تغيير كلمة المرور');
      }
      return { status: 200, body: profile };
    }
  }
  throw new HttpError(404, 'غير موجود');
}

exports.handler = async (event) => {
  try {
    const c = cfg();
    if (!c.url || !c.anon) return reply(500, { error: 'إعدادات الخادم ناقصة (SUPABASE_URL / SUPABASE_ANON_KEY)' });
    const h = {}; for (const k in event.headers || {}) h[k.toLowerCase()] = event.headers[k];
    const method = event.httpMethod;
    const path = String(event.path || '').replace(/^.*?\/api(?=\/|$)/, '').replace(/\/+$/, '') || '/';

    if (method !== 'GET') {
      if (h.origin) { let ok = false; try { ok = new URL(h.origin).host === h.host; } catch (e) {} if (!ok) return reply(403, { error: 'مصدر الطلب غير مسموح' }); }
      if (!String(h['content-type'] || '').includes('application/json')) return reply(415, { error: 'json only' });
    }
    let body = {};
    if (event.body && method !== 'GET') {
      const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
      if (raw.length > 100 * 1024) return reply(413, { error: 'الطلب كبير جداً' });
      try { body = JSON.parse(raw || '{}'); } catch (e) { return reply(400, { error: 'JSON غير صالح' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return reply(400, { error: 'JSON غير صالح' });
    }
    const m = /^Bearer\s+([A-Za-z0-9._-]{20,})$/.exec(h.authorization || '');
    const ip = h['x-nf-client-connection-ip'] || String(h['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
    const r = await route(method, path, m ? m[1] : null, body, { ip });
    return reply(r.status, r.body);
  } catch (e) {
    if (e instanceof HttpError) { const x = reply(e.status, { error: e.message }); if (e.retryAfter) { x.headers = { ...x.headers, 'Retry-After': String(e.retryAfter) }; } return x; }
    console.error('api error:', e && e.message);
    return reply(500, { error: 'خطأ داخلي في الخادم' });
  }
};
exports.route = route;
