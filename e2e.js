'use strict';
/*
 * اختبار الواجهة في متصفح حقيقي (Chromium) فوق: الواجهة الفعلية + دالة Netlify الفعلية + Postgres محلي + محاكي Supabase.
 * ما لا يثبته: supabase-js الحقيقي وRealtime الحقيقي وGoTrue/PostgREST الحقيقيين (يُحاكى Realtime هنا بمكتبة وهمية).
 */
const { chromium } = require('playwright');
const { start } = require('./e2e_server');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => { if (cond) { pass++; console.log(' PASS |', name); } else { fail++; console.log(' FAIL |', name, '|', detail === undefined ? '' : detail); } };
const PW = 'S3cret-PS-Pass!';

(async () => {
  const env = await start();
  const { origin, addUser } = env;
  const admin = addUser('admin@x.test', 'Admin-pass-123', 'المدير', 'admin');
  const s1 = addUser('s1@x.test', 'Staff1-pass-123', 'سارة', 'staff', true);
  const s2 = addUser('s2@x.test', 'Staff2-pass-123', 'خالد', 'staff', false);
  const browser = await chromium.launch();
  const errors = [];
  const newPage = async (perm) => {
    const c = await browser.newContext({ acceptDownloads: true, locale: 'ar-SA', permissions: perm ? ['clipboard-read', 'clipboard-write'] : [] });
    const p = await c.newPage();
    p.on('pageerror', (e) => errors.push(String(e)));
    p.on('console', (m) => { if (m.type() === 'error' && !/401|403|409|429|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    p.on('dialog', (d) => d.accept());
    return p;
  };
  const login = async (p, email, pw, hash = '#accounts') => {
    await p.goto(origin + '/' + hash);
    await p.fill('#le', email); await p.fill('#lp', pw); await p.click('#lbtn');
  };
  const loggedIn = async (p) => { await p.waitForSelector('#app:not([hidden])', { timeout: 8000 }); };
  const resetLimits = () => env.sql('delete from public.rate_limits;');
  const txt = (p, sel) => p.locator(sel).first().innerText();

  // ---------- شاشة الدخول ----------
  const A = await newPage(true);
  await A.goto(origin + '/#accounts');
  ok('تظهر شاشة الدخول أولاً والتطبيق مخفي', await A.locator('#login').isVisible() && !(await A.locator('#app').isVisible()));
  const html = await (await A.request.get(origin + '/app.js')).text() + await (await A.request.get(origin + '/config.js')).text() + await A.content();
  ok('لا مفتاح service_role ولا مفتاح تشفير في ملفات الواجهة', !html.includes(process.env.SUPABASE_SERVICE_ROLE_KEY) && !html.includes(process.env.PASSWORD_ENCRYPTION_KEY));
  await login(A, 'admin@x.test', 'wrong-password');
  await A.waitForFunction(() => document.querySelector('#lerr').textContent.length > 0);
  ok('كلمة مرور خاطئة: رسالة واضحة وتبقى شاشة الدخول', /غير صحيحة/.test(await txt(A, '#lerr')) && await A.locator('#login').isVisible(), await txt(A, '#lerr'));
  await A.fill('#lp', 'Admin-pass-123'); await A.click('#lbtn'); await loggedIn(A);
  ok('دخول المدير ويظهر اسمه ودوره', /المدير/.test(await txt(A, '#who')), await txt(A, '#who'));
  ok('تبويب المستخدمين ظاهر للمدير', await A.locator('[data-tab="users"]').isVisible());
  await A.waitForFunction(() => /متصل/.test(document.querySelector('#sync').innerText));
  ok('مؤشر الاتصال: مباشر (Realtime)', /مباشر/.test(await txt(A, '#sync')), await txt(A, '#sync'));

  // ---------- إضافة حساب ----------
  await A.click('[data-act="new-acc"]');
  await A.fill('#f_email', 'ps1@x.test'); await A.fill('#f_login', 'ps1-login'); await A.fill('#f_password', PW); await A.fill('#f_notes', 'ملاحظة أولى');
  await A.click('#fsave');
  await A.waitForSelector('.card');
  ok('إضافة حساب تُنشئ بطاقة بأربع نسخ (2 PS4 + 2 PS5)', await A.locator('.card .copies li').count() === 4 && await A.locator('.copies .dev:text("PS4")').count() === 2);
  ok('كلمة المرور لا تظهر في الصفحة (مخفية)', !(await A.content()).includes(PW));
  const gid = Number(env.sql('select id from public.account_groups limit 1;').out);
  ok('المخزَّن مشفّر وليس نصاً صريحاً', !env.sql(`select password_enc from public.account_group_secrets where group_id=${gid};`).out.includes(PW));

  // ---------- كشف ونسخ ----------
  await A.click('[data-act="toggle-pw"]');
  await A.waitForFunction((p) => document.querySelector('.card-info').innerText.includes(p), PW);
  ok('المدير يكشف كلمة المرور (عبر الخادم)', true);
  ok('الكشف مسجَّل باسم المدير', env.sql(`select count(*) from public.activity_log where type='كشف كلمة المرور' and user_name='المدير';`).out === '1');
  await A.click('[data-act="toggle-pw"]');
  ok('إخفاء كلمة المرور', !(await A.content()).includes(PW));
  await A.click('[data-act="copy-pw"]');
  await A.waitForFunction(() => /تم نسخ/.test(document.querySelector('#toast').innerText));
  ok('النسخ يضع كلمة المرور في الحافظة', (await A.evaluate(() => navigator.clipboard.readText())) === PW);
  ok('النسخ مسجَّل باسم المدير', env.sql(`select count(*) from public.activity_log where type='نسخ كلمة المرور' and user_name='المدير';`).out === '1');
  const dl = A.waitForEvent('download');
  await A.click('[data-act="export-acc"]');
  const csv = require('fs').readFileSync(await (await dl).path(), 'utf8');
  ok('تصدير المدير يحوي كلمات المرور ويُسجَّل', csv.includes(PW) && env.sql(`select count(*) from public.activity_log where type='تصدير كلمات المرور';`).out === '1');

  // ---------- موظف بلا صلاحية كلمات المرور ----------
  const C = await newPage(false);
  await login(C, 's2@x.test', 'Staff2-pass-123'); await loggedIn(C); await C.waitForSelector('.card');
  ok('الموظف بلا صلاحية: لا زر إظهار ولا نسخ كلمة المرور وتظهر رسالة', await C.locator('[data-act="toggle-pw"]').count() === 0 && await C.locator('[data-act="copy-pw"]').count() === 0 && /لا تملك صلاحية كلمات المرور/.test(await C.content()));
  ok('تبويب المستخدمين مخفي عن الموظف', !(await C.locator('[data-tab="users"]').isVisible()));
  await C.evaluate(() => { location.hash = '#users'; });
  await C.waitForTimeout(300);
  ok('فتح #users مباشرة يعيده للوحة التحكم', await C.evaluate(() => tab) === 'dashboard');
  await C.evaluate(() => { location.hash = '#accounts'; }); await C.waitForSelector('.card');
  const dl2 = C.waitForEvent('download'); await C.click('[data-act="export-acc"]');
  const csv2 = require('fs').readFileSync(await (await dl2).path(), 'utf8');
  ok('تصدير الموظف بلا عمود ولا قيم كلمات المرور', !csv2.includes('كلمة المرور') && !csv2.includes(PW));
  ok('الموظف لا يستطيع الكشف حتى بطلب مباشر للخادم → 403 برسالة', await C.evaluate(async (g) => { const r = await fn('POST', '/accounts/' + g + '/reveal').then(() => 'ok', (e) => e.status + ':' + e.message); return r; }, gid).then((r) => r.startsWith('403:') && /صلاحية/.test(r)));

  // ---------- تعارض تعديل الحساب ----------
  const B = await newPage(true);
  await login(B, 's1@x.test', 'Staff1-pass-123'); await loggedIn(B); await B.waitForSelector('.card');
  await A.click('[data-act="edit-acc"]'); await B.click('[data-act="edit-acc"]');
  await B.fill('#f_notes', 'تعديل سارة'); await B.click('#fsave');
  await B.waitForFunction(() => /تم حفظ التعديل/.test(document.querySelector('#toast').innerText));
  await A.fill('#f_notes', 'تعديل المدير'); await A.click('#fsave');
  await A.waitForSelector('#cfReload');
  ok('تعارض التعديل: تظهر رسالة واضحة', /لم يُحفظ تعديلك/.test(await A.content()));
  ok('تعديل سارة لم يُكتب فوقه', env.sql(`select notes from public.account_groups where id=${gid};`).out === 'تعديل سارة');
  await A.click('#cfReload'); await A.waitForSelector('#mform');
  ok('إعادة فتح النموذج بآخر البيانات مع الفروقات', /كانت قيمتك «تعديل المدير»/.test(await A.content()) && (await A.inputValue('#f_notes')) === 'تعديل سارة');
  await A.fill('#f_notes', 'المدير بعد المراجعة'); await A.click('#fsave');
  await A.waitForFunction(() => /تم حفظ التعديل/.test(document.querySelector('#toast').innerText));
  ok('الحفظ بعد المراجعة ينجح', env.sql(`select notes from public.account_groups where id=${gid};`).out === 'المدير بعد المراجعة');
  // حفظ فوق تعديل الآخر (صريح)
  await B.evaluate(() => window.__rt.emit()); await B.waitForTimeout(800); await A.waitForTimeout(800);
  await A.click('[data-act="edit-acc"]'); await B.click('[data-act="edit-acc"]');
  await B.fill('#f_notes', 'سارة 2'); await B.click('#fsave'); await B.waitForFunction(() => /تم حفظ التعديل/.test(document.querySelector('#toast').innerText));
  await A.fill('#f_notes', 'المدير يفرض'); await A.click('#fsave'); await A.waitForSelector('#cfForce'); await A.click('#cfForce');
  await A.waitForFunction(() => /فوق التعديل السابق/.test(document.querySelector('#toast').innerText));
  ok('«حفظ تعديلي فوق تعديله» يعمل بقرار صريح', env.sql(`select notes from public.account_groups where id=${gid};`).out === 'المدير يفرض');

  // ---------- تعارض حالة نسخة ----------
  await B.evaluate(() => window.__rt.emit()); await A.evaluate(() => window.__rt.emit()); await B.waitForTimeout(800);
  const stSel = '.stsel >> nth=0';
  await B.selectOption(stSel, 'محجوز');
  await B.waitForFunction(() => /تم تحديث/.test(document.querySelector('#toast').innerText));
  await A.selectOption(stSel, 'قيد التجهيز');
  await A.waitForFunction(() => /غيّر موظف آخر/.test(document.querySelector('#toast').innerText));
  ok('تعارض حالة نسخة: رسالة واضحة ولا تُكتب فوق تغيير الآخر', env.sql(`select status from public.account_copies order by id limit 1;`).out === 'محجوز');
  await A.waitForFunction(() => document.querySelector('.stsel').value === 'محجوز', null, { timeout: 5000 });
  ok('ثم يتحدّث عرض A إلى الحالة الفعلية', true);

  // ---------- زر تم البيع ----------
  await A.click('[data-act="sell"] >> nth=0');
  await A.waitForFunction(() => /غير متوفرة/.test(document.querySelector('#toast').innerText));
  ok('«تم البيع» يجعل النسخة غير متوفرة فوراً', env.sql(`select count(*) from public.account_copies where status='غير متوفر';`).out === '1');

  // ---------- Realtime والاحتياطي ----------
  await B.click('[data-act="new-acc"]'); await B.fill('#f_email', 'ps2@x.test'); await B.fill('#f_password', 'Another-Pw-1'); await B.click('#fsave');
  await B.waitForFunction(() => document.querySelectorAll('.card').length === 2);
  ok('A لا يرى الحساب الجديد قبل وصول الحدث (Realtime/المزامنة بعيدة)', await A.locator('.card').count() === 1);
  await A.evaluate(() => window.__rt.emit());
  await A.waitForFunction(() => document.querySelectorAll('.card').length === 2, null, { timeout: 4000 });
  ok('حدث Realtime يحدّث العرض فوراً دون إعادة تحميل', true);
  await A.evaluate(() => window.__rt.status('CHANNEL_ERROR'));
  await A.waitForFunction(() => /دورية/.test(document.querySelector('#sync').innerText));
  ok('عند انقطاع Realtime: المؤشر يتحول لمزامنة دورية', true);
  await B.click('[data-act="new-acc"]'); await B.fill('#f_email', 'ps3@x.test'); await B.click('#fsave');
  await B.waitForFunction(() => document.querySelectorAll('.card').length === 3);
  await A.waitForFunction(() => document.querySelectorAll('.card').length === 3, null, { timeout: 12000 });
  ok('المزامنة الاحتياطية تلتقط التغيير دون Realtime (خلال ثوانٍ)', true);
  await A.evaluate(() => window.__rt.status('SUBSCRIBED'));

  // ---------- الحذف والاستعادة ----------
  await A.click('[data-act="del-acc"] >> nth=0');
  await A.waitForFunction(() => document.querySelectorAll('.card').length === 2);
  ok('الحذف فوري ويظهر خيار التراجع', await A.locator('#undoBtn').count() === 1);
  await A.evaluate(() => { location.hash = '#trash'; });
  await A.waitForSelector('#trashList tbody tr');
  ok('الحساب المحذوف يظهر في «المحذوفات» مع اسم من حذفه', /المدير/.test(await txt(A, '#trashList tbody tr')) && await A.locator('#trashList tbody tr').count() === 1, await txt(A, '#trashList tbody tr'));
  await A.click('[data-act="restore"]');
  await A.waitForFunction(() => /تمت استعادة/.test(document.querySelector('#toast').innerText));
  await A.waitForFunction(() => document.querySelectorAll('#trashList tbody tr').length === 0);
  ok('الاستعادة تُرجعه للحسابات', env.sql(`select count(*) from public.account_groups where deleted_at is null;`).out === '3');
  ok('سجل الحذف والاستعادة موجود باسم المدير', env.sql(`select count(*) from public.activity_log where type in ('حذف حساب','استعادة حساب') and user_name='المدير';`).out === '2');

  // ---------- الأشخاص ----------
  await A.evaluate(() => { location.hash = '#people'; });
  await B.evaluate(() => { location.hash = '#people'; });
  await A.click('[data-act="new-ppl"]'); await A.fill('#f_name', 'علي'); await A.click('#fsave');
  await A.waitForSelector('#pplList tbody tr');
  await B.evaluate(() => window.__rt.emit()); await B.waitForSelector('#pplList tbody tr');
  await A.click('[data-act="edit-ppl"]'); await B.click('[data-act="edit-ppl"]');
  await B.fill('#f_phone', '0555'); await B.click('#fsave'); await B.waitForFunction(() => /تم الحفظ/.test(document.querySelector('#toast').innerText));
  await A.fill('#f_notes', 'من المدير'); await A.click('#fsave');
  await A.waitForFunction(() => /بواسطة موظف آخر/.test(document.querySelector('#toast').innerText));
  ok('تعارض تعديل شخص: رسالة واضحة ولا كتابة فوق', env.sql(`select phone || '|' || notes from public.people;`).out === '0555|');
  const pj = env.sql(`select job_title from public.people;`).out;
  ok('الأشخاص: المسمى الوظيفي نصي ولا يغيّر أي صلاحية', pj !== 'admin' && env.sql(`select role from public.profiles where full_name='سارة';`).out === 'staff');

  // ---------- المستخدمون (للمدير) ----------
  await A.evaluate(() => { location.hash = '#users'; });
  await A.waitForSelector('#usrList tbody tr');
  ok('جدول المستخدمين يعرض الثلاثة', await A.locator('#usrList tbody tr').count() === 3);
  await A.click('[data-act="new-usr"]');
  await A.fill('#f_fullName', 'نورة'); await A.fill('#f_email', 'nora@x.test'); await A.fill('#f_password', 'Long-enough-pass1'); await A.click('#fsave');
  await A.waitForFunction(() => document.querySelectorAll('#usrList tbody tr').length === 4, null, { timeout: 8000 });
  ok('إضافة مستخدم من الواجهة (بدون صلاحية كلمات المرور افتراضياً)', env.sql(`select role||'|'||can_view_passwords from public.profiles where email='nora@x.test';`).out === 'staff|false');
  const nora = await newPage(false); await login(nora, 'nora@x.test', 'Long-enough-pass1'); await loggedIn(nora);
  ok('المستخدم الجديد يدخل', /نورة/.test(await txt(nora, '#who')));
  await A.locator('#usrList tbody tr', { hasText: 'نورة' }).locator('[data-act="edit-usr"]').click();
  await A.check('input[name="canViewPasswords"]'); await A.click('#fsave');
  await A.waitForFunction(() => /تم حفظ/.test(document.querySelector('#toast').innerText));
  ok('المدير يمنح صلاحية كلمات المرور وتُسجَّل', env.sql(`select can_view_passwords from public.profiles where email='nora@x.test';`).out === 't' && env.sql(`select count(*) from public.activity_log where type='منح صلاحية كلمات المرور';`).out === '1');
  await nora.evaluate(() => refresh()); await nora.waitForSelector('[data-act="toggle-pw"]');
  ok('الصلاحية تظهر عند المستخدم بعد التحديث دون إعادة دخول', true);
  // إيقاف مستخدم
  await A.locator('#usrList tbody tr', { hasText: 'خالد' }).locator('[data-act="edit-usr"]').click();
  await A.uncheck('input[name="active"]'); await A.click('#fsave');
  await A.waitForFunction(() => /تم حفظ/.test(document.querySelector('#toast').innerText));
  await C.evaluate(() => refresh()); await C.waitForSelector('#login:not([hidden])');
  ok('الموظف الموقوف يُخرَج من النظام ويرى سبب ذلك', /موقوف/.test(await txt(C, '#lerr')), await txt(C, '#lerr'));
  ok('لا يرى المدير زر تغيير دوره أو إيقاف نفسه', await (async () => { await A.locator('#usrList tbody tr', { hasText: 'أنت' }).locator('[data-act="edit-usr"]').click(); const d = await A.locator('select[name="role"]').isDisabled() && await A.locator('input[name="active"]').isDisabled(); await A.click('[data-act="close"]'); return d; })());

  // ---------- خروج وعودة ----------
  await resetLimits();
  await A.click('[data-act="logout"]'); await A.waitForSelector('#login:not([hidden])');
  ok('الخروج يعيد شاشة الدخول ويمسح البيانات من الذاكرة', await A.evaluate(() => state.accounts.length === 0 && !S.access));
  await A.reload(); await A.waitForSelector('#login:not([hidden])');
  ok('بعد إعادة التحميل بلا جلسة: شاشة الدخول', true);
  await login(A, 'admin@x.test', 'Admin-pass-123'); await loggedIn(A); await A.reload(); await loggedIn(A);
  ok('الجلسة تُستعاد بعد إعادة تحميل الصفحة (refresh token)', await A.locator('.card, #view').first().isVisible());

  ok('لا أخطاء جافاسكربت في أي صفحة', errors.length === 0, errors.slice(0, 3).join(' || '));
  console.log(`---- النتيجة: ${pass} نجح، ${fail} فشل`);
  await browser.close(); env.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('خطأ في الاختبار:', e); process.exit(2); });
