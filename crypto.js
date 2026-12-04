'use strict';
/*
 * تشفير كلمات مرور الحسابات: AES-256-GCM.
 * المفتاح يأتي من متغير بيئة على الخادم فقط (PASSWORD_ENCRYPTION_KEY: 32 بايت بصيغة base64).
 * الصيغة المخزّنة: k<معرّف المفتاح>:<iv>:<tag>:<النص المشفّر>  (كلها base64)
 * معرّف المفتاح يسمح بتدوير المفاتيح: المفتاح القديم يبقى في PASSWORD_ENCRYPTION_KEY_PREVIOUS للفك فقط.
 */
const crypto = require('crypto');

function parseKey(b64) {
  const k = Buffer.from(String(b64 || ''), 'base64');
  if (k.length !== 32) throw new Error('PASSWORD_ENCRYPTION_KEY يجب أن يكون 32 بايت بصيغة base64 (استخدم: node scripts/gen-key.js)');
  return k;
}
const kid = (k) => crypto.createHash('sha256').update(k).digest('hex').slice(0, 8);

function keyring(env) {
  const current = parseKey(env.PASSWORD_ENCRYPTION_KEY);
  const ring = new Map([[kid(current), current]]);
  if (env.PASSWORD_ENCRYPTION_KEY_PREVIOUS) {
    const prev = parseKey(env.PASSWORD_ENCRYPTION_KEY_PREVIOUS);
    ring.set(kid(prev), prev);
  }
  return { current, currentId: kid(current), ring };
}

function encrypt(plain, env = process.env) {
  const { current, currentId } = keyring(env);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', current, iv);
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `k${currentId}:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${ct.toString('base64')}`;
}

function decrypt(stored, env = process.env) {
  const m = /^k([0-9a-f]{8}):([^:]+):([^:]+):([^:]*)$/.exec(String(stored || ''));
  if (!m) throw new Error('صيغة النص المشفّر غير معروفة');
  const { ring } = keyring(env);
  const key = ring.get(m[1]);
  if (!key) throw new Error('مفتاح فك التشفير غير متوفر (تحقق من PASSWORD_ENCRYPTION_KEY / _PREVIOUS)');
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(m[2], 'base64'));
  d.setAuthTag(Buffer.from(m[3], 'base64'));
  return Buffer.concat([d.update(Buffer.from(m[4], 'base64')), d.final()]).toString('utf8');
}

const keyIdOf = (stored) => (/^k([0-9a-f]{8}):/.exec(String(stored || '')) || [])[1] || null;

module.exports = { encrypt, decrypt, keyring, keyIdOf };
