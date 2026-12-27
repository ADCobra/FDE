// Login for the ops console (idea 14). One shared password (OPS_PASSWORD), because
// the pilot desk is one team. After a correct password the browser gets a signed,
// HttpOnly cookie that lasts 12 hours. Without it, the console page sends you to
// /login.html and every /api/ops call answers 401.
// The customer chat (/chat, /api/chat) and the contest's /api/eval hooks stay open.
import crypto from 'node:crypto';

const COOKIE = 'ops_session';
const TTL_MS = 12 * 60 * 60 * 1000;

export function createAuth(password) {
  const enabled = Boolean(password);
  // The signing secret comes from the password, so changing it logs everyone out.
  const secret = crypto.createHash('sha256').update(`ops-console:${password}`).digest();
  const sign = (value) => crypto.createHmac('sha256', secret).update(value).digest('base64url');
  const attempts = new Map(); // ip -> recent failed attempt times (slows down guessing)

  function makeCookie() {
    const expires = String(Date.now() + TTL_MS);
    return `${expires}.${sign(expires)}`;
  }
  function validCookie(value = '') {
    const [expires, mac] = value.split('.');
    if (!expires || !mac || Number(expires) < Date.now()) return false;
    const want = Buffer.from(sign(expires));
    const got = Buffer.from(mac);
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  }
  function readCookie(req) {
    const m = (req.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
    return m ? decodeURIComponent(m[1]) : '';
  }
  const loggedIn = (req) => !enabled || validCookie(readCookie(req));

  function samePassword(given) {
    const a = crypto.createHash('sha256').update(String(given || '')).digest();
    const b = crypto.createHash('sha256').update(password).digest();
    return crypto.timingSafeEqual(a, b);
  }

  return {
    enabled,
    loggedIn,
    /** For /api/ops: 401 unless logged in. */
    requireApi(req, res, next) { if (loggedIn(req)) return next(); res.status(401).json({ error: 'login required' }); },
    /** For the console page: send to the login page unless logged in. */
    requirePage(req, res, next) { if (loggedIn(req)) return next(); res.redirect('/login.html'); },
    login(req, res) {
      if (!enabled) return res.json({ ok: true });
      const ip = req.ip || 'unknown';
      const recent = (attempts.get(ip) || []).filter((t) => Date.now() - t < 60_000);
      if (recent.length >= 10) return res.status(429).json({ error: 'Too many tries. Wait a minute.' });
      if (!samePassword(req.body?.password)) {
        attempts.set(ip, [...recent, Date.now()]);
        return res.status(401).json({ error: 'Wrong password' });
      }
      attempts.delete(ip);
      res.set('Set-Cookie', `${COOKIE}=${encodeURIComponent(makeCookie())}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${TTL_MS / 1000}`);
      res.json({ ok: true });
    },
    logout(req, res) {
      res.set('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
      res.json({ ok: true });
    },
  };
}
