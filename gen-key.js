#!/usr/bin/env node
// يولّد مفتاح تشفير جديداً (32 بايت عشوائية). ضعه في Netlify كمتغير PASSWORD_ENCRYPTION_KEY ولا تضعه في الكود.
console.log(require('crypto').randomBytes(32).toString('base64'));
