#!/usr/bin/env node
'use strict';
/*
 * عند الاستعادة إلى مشروع Supabase جديد (مستخدمو Auth غير موجودين): يعيد إنشاء مستخدمي Auth بنفس المعرّفات
 * من ملف profiles-*.csv الذي أنتجه backup.sh، بكلمات مرور مؤقتة عشوائية تُطبع لمرة واحدة. غيّرها بعدها من تبويب «المستخدمون».
 * يجب تشغيله قبل restore.sh (لأن profiles ترتبط بـ auth.users).
 * الاستخدام: SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/recreate-users.js profiles-….csv --yes
 * ملاحظة: لم يُجرَّب على GoTrue الحقيقي (يعتمد على قبول واجهة الإدارة للحقل id). جرّبه على مشروع تجريبي أولاً.
 */
const fs = require('fs'), crypto = require('crypto');
const url = String(process.env.SUPABASE_URL || '').replace(/\/$/, ''), svc = process.env.SUPABASE_SERVICE_ROLE_KEY, file = process.argv[2];
if (!url || !svc || !file || !process.argv.includes('--yes')) { console.error('الاستخدام: SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/recreate-users.js profiles.csv --yes'); process.exit(2); }
const rows = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).slice(1).map((l) => { const c = l.split(','); return { id: c[0], email: c[1].replace(/^"|"$/g, '') }; });
const H = { apikey: svc, ...(/^eyJ/.test(svc) ? { Authorization: `Bearer ${svc}` } : {}), 'Content-Type': 'application/json' };
(async () => {
  for (const u of rows) {
    const password = crypto.randomBytes(12).toString('base64url') + 'aA1';
    const r = await fetch(`${url}/auth/v1/admin/users`, { method: 'POST', headers: H, body: JSON.stringify({ id: u.id, email: u.email, password, email_confirm: true }) });
    console.log(r.ok ? `✓ ${u.email}  كلمة مرور مؤقتة: ${password}` : `✗ ${u.email}  (${r.status}) ${(await r.text()).slice(0, 120)}`);
  }
})();
