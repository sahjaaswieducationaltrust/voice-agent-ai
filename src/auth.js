// Sign-in for demos: a login page, a session cookie and a real log out.
//
// Users come from DEMO_USER / DEMO_PASSWORD, plus DEMO_USERS="name:password,name2:password2"
// for a team. With no password set, sign-in is off and everything is open (local use).
//
// Sessions live in memory (one App Service instance), so a restart signs everyone
// out. The cookie holds only a random id: HttpOnly, SameSite=Lax, Secure over HTTPS.
// Sessions end after SESSION_HOURS without use, and on Log out.
// Scripts can still send HTTP Basic credentials (no browser pop-up is triggered).

import crypto from 'node:crypto';
import { config } from './config.js';
import { audit } from './gateway/audit.js';

export const COOKIE = 'vs_session';
const sessions = new Map(); // id -> { user, expires }
const failures = new Map(); // ip -> { count, until }
const MAX_FAILURES = 5;
const LOCK_MS = 60_000;

function users() {
  const list = new Map();
  if (config.auth.password) list.set(config.auth.user, config.auth.password);
  for (const pair of (config.auth.users ?? '').split(',')) {
    const i = pair.indexOf(':');
    if (i > 0) list.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
  return list;
}

export const authEnabled = () => users().size > 0;
const sessionMs = () => config.auth.sessionHours * 3600_000;

const sameText = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

// Returns the user name, or null. Every user is checked, so timing says nothing.
function checkPassword(user, password) {
  let match = null;
  for (const [name, pw] of users()) if (sameText(name, user) & sameText(pw, password)) match = name;
  return match;
}

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const isHttps = (req) => req.secure || req.headers['x-forwarded-proto']?.split(',')[0] === 'https';

function setCookie(req, res, value, maxAgeSeconds) {
  res.append(
    'Set-Cookie',
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${isHttps(req) ? '; Secure' : ''}`,
  );
}

// The signed-in user for a request (cookie or Basic header), or null. Sliding expiry.
export function currentUser(req) {
  if (!authEnabled()) return 'local';
  const id = cookies(req)[COOKIE];
  const s = id && sessions.get(id);
  if (s) {
    if (s.expires > Date.now()) {
      s.expires = Date.now() + sessionMs();
      return s.user;
    }
    sessions.delete(id);
  }
  const header = req.headers.authorization;
  if (header?.startsWith('Basic ')) {
    const raw = Buffer.from(header.slice(6), 'base64').toString();
    const i = raw.indexOf(':');
    if (i > 0) return checkPassword(raw.slice(0, i), raw.slice(i + 1));
  }
  return null;
}

const clientIp = (req) => req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress || 'unknown';

// POST /api/login { user, password }
export function login(req, res) {
  const ip = clientIp(req);
  const f = failures.get(ip);
  if (f?.until > Date.now()) {
    return res.status(429).json({ error: `Too many failed attempts. Try again in ${Math.ceil((f.until - Date.now()) / 1000)} seconds.` });
  }
  const { user, password } = req.body ?? {};
  const name = typeof user === 'string' && typeof password === 'string' ? checkPassword(user.trim(), password) : null;
  if (!name) {
    const count = (f?.until && f.until <= Date.now() ? 0 : f?.count ?? 0) + 1;
    failures.set(ip, { count, until: count >= MAX_FAILURES ? Date.now() + LOCK_MS : 0 });
    audit('login_failed', { user: typeof user === 'string' ? user.slice(0, 60) : null, ip });
    return res.status(401).json({ error: 'Wrong username or password.' });
  }
  failures.delete(ip);
  const id = crypto.randomBytes(32).toString('base64url');
  sessions.set(id, { user: name, expires: Date.now() + sessionMs() });
  setCookie(req, res, id, Math.round(sessionMs() / 1000));
  audit('login', { user: name, ip });
  res.json({ user: name });
}

// POST /api/logout: ends the session on the server and clears the cookie.
export function logout(req, res) {
  const id = cookies(req)[COOKIE];
  const s = id && sessions.get(id);
  if (s) {
    sessions.delete(id);
    audit('logout', { user: s.user });
  }
  setCookie(req, res, '', 0);
  res.json({ ok: true });
}

// Drop expired sessions and lockouts now and then.
setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) if (s.expires <= now) sessions.delete(id);
  for (const [ip, f] of failures) if (!f.until || f.until <= now) failures.delete(ip);
}, 10 * 60_000).unref();
