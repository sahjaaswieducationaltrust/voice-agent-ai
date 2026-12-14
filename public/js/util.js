export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const initials = (name = '') =>
  name.split(/\s+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
export const clock = (sec) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

export async function api(path, opts = {}) {
  const res = await fetch(path, opts);
  // Session ended (logged out elsewhere, expired or server restarted): back to sign-in.
  if (res.status === 401 && !path.startsWith('/api/login')) {
    location.replace(`/login.html?next=${encodeURIComponent(location.pathname + location.hash)}`);
    throw new Error('Please sign in again.');
  }
  const type = res.headers.get('content-type') || '';
  const data = type.includes('application/json') ? await res.json() : await res.blob();
  if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
  return data;
}
export const json = (body, method = 'POST') => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

let toastTimer;
export function toast(text, isError = false) {
  const t = $('#toast');
  t.textContent = text;
  t.className = `toast${isError ? ' err' : ''}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), isError ? 7000 : 3500);
}

// ---------------------------------------------------------------------------
// Slang glossary: highlight known UK slang in any text.
// ---------------------------------------------------------------------------
let lexRe = null;
const lexMap = new Map();

export async function loadLexicon() {
  const entries = await api('/api/lexicon');
  for (const e of entries) {
    const k = e.term.toLowerCase();
    const prev = lexMap.get(k);
    if (prev) prev.region = [...new Set(`${prev.region}, ${e.region}`.split(', '))].join(', ');
    else lexMap.set(k, { ...e });
  }
  const alts = [...lexMap.keys()]
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  lexRe = new RegExp(`(?<![\\w'])(${alts.join('|')})(?![\\w'])`, 'gi');
}

// Returns { html, found: [{term, meaning, region}] }
// Standard dummy values the server swaps in for personal data (src/gateway/guardrails.js DUMMY).
const PII_DUMMIES = ['QQ 12 34 56 C', '01/01/1900', 'name@example.com', '0000 0000 0000 0000', '07700 900000', '00-00-00', '00000000', 'AA1 1AA'];
const PII_LABELS = /\[(?:NI number|date of birth|email|card number|phone number|sort code|account number|postcode)\]/g;
const piiRe = new RegExp(`${PII_DUMMIES.map((d) => d.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')}|${PII_LABELS.source}`, 'g');
const escPii = (s) => esc(s).replace(piiRe, (m) => `<mark class="pii" title="Personal data hidden: a standard dummy value is shown">${m}</mark>`);

export function highlight(text) {
  if (!lexRe || !text) return { html: escPii(text ?? ''), found: [] };
  let html = '';
  let last = 0;
  const found = [];
  for (const m of text.matchAll(lexRe)) {
    const entry = lexMap.get(m[0].toLowerCase());
    html += escPii(text.slice(last, m.index));
    html += `<mark class="slang" title="${esc(`${entry.meaning} · ${entry.region}`)}">${esc(m[0])}</mark>`;
    last = m.index + m[0].length;
    found.push(entry);
  }
  html += escPii(text.slice(last));
  return { html, found };
}

// Word-level comparison of expected vs heard text (for the accent round-trip check).
const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/'/g, '').split(/\s+/).filter(Boolean);
export function compareWords(expected, heard) {
  const a = norm(expected);
  const b = norm(heard);
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const marks = [];
  let i = 0;
  let j = 0;
  while (i < a.length) {
    if (j < b.length && a[i] === b[j]) { marks.push({ w: a[i], ok: true }); i++; j++; }
    else if (j < b.length && dp[i][j + 1] >= dp[i + 1][j]) j++;
    else { marks.push({ w: a[i], ok: false }); i++; }
  }
  const hits = marks.filter((m) => m.ok).length;
  return { accuracy: a.length ? Math.round((hits / a.length) * 100) : 0, marks };
}

// ---------------------------------------------------------------------------
// Call options from the server (speech-to-text engines, clone engines) and the
// trainer's speech-to-text choice, kept in this browser.
// ---------------------------------------------------------------------------
export const options = { stt: [], cloneEngines: [], llm: '', maxCallMinutes: 30 };

export async function loadOptions() {
  Object.assign(options, await api('/api/options'));
  return options;
}

export function sttChoice() {
  const saved = localStorage.getItem('stt');
  const usable = options.stt.filter((o) => o.available);
  if (usable.some((o) => o.id === saved)) return saved;
  return (usable.find((o) => o.default) ?? usable[0])?.id ?? '';
}

export const setSttChoice = (id) => localStorage.setItem('stt', id);
