'use strict';
/* يشغّل scripts/verify-supabase.js على المحاكي المحلي فقط ليتأكد أن منطق السكربت سليم. ليس اختباراً على Supabase الحقيقي. */
const { spawn } = require('child_process');
const { start } = require('./e2e_server');
(async () => {
  const env = await start({ db: 'inv_verify' });
  const p = spawn('node', ['scripts/verify-supabase.js', '--yes'], { cwd: require('path').join(__dirname, '..'), stdio: 'inherit',
    env: { ...process.env, SUPABASE_URL: env.origin, SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY, SITE_URL: env.origin } });
  p.on('exit', (c) => { env.close(); process.exit(c); });
})();
