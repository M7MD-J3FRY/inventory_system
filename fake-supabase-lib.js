/* xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx */
/* بديل للاختبار فقط عن supabase-js: لا يتصل بشيء. يتيح للاختبار إطلاق أحداث Realtime وتغيير حالة القناة. */
window.__rt = { cbs: [], statusCb: null, token: null, emit() { this.cbs.forEach((f) => f({})); }, status(s) { this.statusCb && this.statusCb(s); } };
window.supabase = { createClient() {
  return {
    realtime: { setAuth(t) { window.__rt.token = t; } },
    channel() { const c = { on(_t, _f, cb) { window.__rt.cbs.push(cb); return c; }, subscribe(cb) { window.__rt.statusCb = cb; setTimeout(() => cb('SUBSCRIBED'), 10); return c; } }; return c; },
    removeChannel() { window.__rt.cbs = []; },
  };
} };
