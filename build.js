#!/usr/bin/env node
'use strict';
/*
 * يُشغَّل عند البناء على Netlify (npm run build):
 *  1) يتحقق من متغيرات البيئة ويرفض مفتاح service_role في الواجهة
 *  2) يولّد public/config.js (رابط Supabase + المفتاح العام anon فقط)
 *  3) ينسخ مكتبة supabase-js إلى public/vendor/ (تُخدَّم من نطاقك، بلا CDN خارجي)
 */
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const fail = (m) => { console.error('\n✗ ' + m + '\n'); process.exit(1); };

const url = String(process.env.SUPABASE_URL || '').trim().replace(/\/$/, '');
const anon = String(process.env.SUPABASE_ANON_KEY || '').trim();
if (!/^https:\/\/[a-z0-9-]+\.supabase\.(co|in)$/i.test(url)) fail('SUPABASE_URL غير صالح. المتوقع: https://xxxx.supabase.co');
if (!anon) fail('SUPABASE_ANON_KEY غير مضبوط');
if (/^sb_secret_/.test(anon)) fail('SUPABASE_ANON_KEY يحوي مفتاحاً سرياً (sb_secret_). استخدم المفتاح العام فقط.');
if (/^eyJ/.test(anon)) {
  try {
    const role = JSON.parse(Buffer.from(anon.split('.')[1], 'base64url').toString()).role;
    if (role !== 'anon') fail(`SUPABASE_ANON_KEY دوره "${role}" وليس anon. لا تضع مفتاح service_role هنا إطلاقاً.`);
  } catch (e) { fail('SUPABASE_ANON_KEY ليس JWT صالحاً'); }
}
if (process.env.SUPABASE_SERVICE_ROLE_KEY && anon === process.env.SUPABASE_SERVICE_ROLE_KEY) fail('SUPABASE_ANON_KEY مطابق لمفتاح service_role!');
if (!process.env.SUPABASE_SERVICE_ROLE_KEY) console.warn('! تنبيه: SUPABASE_SERVICE_ROLE_KEY غير مضبوط. الدالة تحتاجه (إدارة المستخدمين وحدّ المحاولات).');
if (!process.env.PASSWORD_ENCRYPTION_KEY) console.warn('! تنبيه: PASSWORD_ENCRYPTION_KEY غير مضبوط. الدالة ترفض حفظ كلمات المرور بدونه.');
else { try { if (Buffer.from(process.env.PASSWORD_ENCRYPTION_KEY, 'base64').length !== 32) fail('PASSWORD_ENCRYPTION_KEY يجب أن يكون 32 بايت base64 (node scripts/gen-key.js)'); } catch (e) { fail('PASSWORD_ENCRYPTION_KEY غير صالح'); } }

const pub = path.join(root, 'public');
fs.writeFileSync(path.join(pub, 'config.js'), `window.APP_CONFIG=${JSON.stringify({ supabaseUrl: url, anonKey: anon })};\n`);

const lib = path.join(root, 'node_modules', '@supabase', 'supabase-js', 'dist', 'umd', 'supabase.js');
if (!fs.existsSync(lib)) fail('مكتبة supabase-js غير مثبّتة (npm install). بدونها لن يعمل Realtime.');
fs.mkdirSync(path.join(pub, 'vendor'), { recursive: true });
fs.copyFileSync(lib, path.join(pub, 'vendor', 'supabase.js'));

// فحص أخير: لا أسرار في الملفات المنشورة
const secrets = [process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.PASSWORD_ENCRYPTION_KEY].filter((x) => x && x.length > 16);
(function scan(dir) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f); const st = fs.statSync(p);
    if (st.isDirectory()) scan(p);
    else if (st.size < 5e6) { const t = fs.readFileSync(p, 'utf8'); for (const s of secrets) if (t.includes(s)) fail('سرّ ظهر داخل ملف منشور: ' + p); }
  }
})(pub);
console.log('✓ build ok · config.js وvendor/supabase.js جاهزان · لا أسرار في public/');
