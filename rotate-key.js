#!/usr/bin/env node
'use strict';
/*
 * تدوير مفتاح تشفير كلمات المرور (يُشغَّل على جهازك، لا في المتصفح).
 * الخطوات:
 *   1) node scripts/gen-key.js            → مفتاح جديد
 *   2) في Netlify: PASSWORD_ENCRYPTION_KEY_PREVIOUS = المفتاح الحالي، PASSWORD_ENCRYPTION_KEY = الجديد، ثم أعد النشر
 *   3) شغّل هذا السكربت لإعادة تشفير كل الصفوف بالمفتاح الجديد:
 *        SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… PASSWORD_ENCRYPTION_KEY=<الجديد> PASSWORD_ENCRYPTION_KEY_PREVIOUS=<القديم> \
 *        node scripts/rotate-key.js            (تجربة فقط، لا يكتب)
 *        … node scripts/rotate-key.js --apply  (ينفّذ)
 *   4) بعد نجاحه بالكامل احذف PASSWORD_ENCRYPTION_KEY_PREVIOUS من Netlify. احتفظ بنسخة من المفتاح القديم حتى تتأكد.
 * التحديث مشروط بالقيمة القديمة نفسها فلا يكتب فوق تعديل حدث أثناء التشغيل.
 */
const { encrypt, decrypt, keyring } = require('../netlify/lib/crypto');
const apply = process.argv.includes('--apply');
const url = String(process.env.SUPABASE_URL || '').replace(/\/$/, ''), svc = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !svc || !process.env.PASSWORD_ENCRYPTION_KEY) { console.error('المتغيرات المطلوبة: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, PASSWORD_ENCRYPTION_KEY (+ _PREVIOUS)'); process.exit(1); }
const H = { apikey: svc, Authorization: `Bearer ${svc}`, 'Content-Type': 'application/json' };

(async () => {
  const cur = keyring(process.env).currentId;
  const res = await fetch(`${url}/rest/v1/account_group_secrets?select=group_id,password_enc`, { headers: H });
  if (!res.ok) { console.error('تعذّرت القراءة:', res.status, await res.text()); process.exit(1); }
  const rows = await res.json();
  let already = 0, rotated = 0, failed = 0;
  for (const r of rows) {
    if (!r.password_enc) continue;
    if (r.password_enc.startsWith('k' + cur + ':')) { already++; continue; }
    let plain;
    try { plain = decrypt(r.password_enc, process.env); } catch (e) { failed++; console.error('تعذّر فك الصف', r.group_id, '(المفتاح القديم غير متوفر؟)'); continue; }
    if (!apply) { rotated++; continue; }
    const p = await fetch(`${url}/rest/v1/account_group_secrets?group_id=eq.${r.group_id}&password_enc=eq.${encodeURIComponent(r.password_enc)}`,
      { method: 'PATCH', headers: { ...H, Prefer: 'return=representation' }, body: JSON.stringify({ password_enc: encrypt(plain, process.env) }) });
    const out = p.ok ? await p.json() : [];
    if (out.length === 1) rotated++; else { failed++; console.error('لم يُحدَّث الصف', r.group_id, p.status); }
  }
  console.log(`${apply ? 'نُفّذ' : 'تجربة'}: صفوف بالمفتاح الحالي مسبقاً=${already}، ${apply ? 'أُعيد تشفيرها' : 'ستُعاد تشفيرها'}=${rotated}، فشل=${failed}`);
  process.exit(failed ? 1 : 0);
})();
