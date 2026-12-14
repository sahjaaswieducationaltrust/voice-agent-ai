// Live conversation view.
//  - Caller lines reveal word by word in step with the audio being played.
//  - Your lines appear while you speak (grey italic = still being recognised).
//  - Known UK slang is highlighted with its meaning once a line is complete.

import { esc, highlight, initials } from './util.js';

const normText = (s) => s.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

// Live speech-to-text and the voice agent both transcribe your speech. Remove the
// part of a live result that the agent has already confirmed (`done`), so words
// never show twice. Returns the remaining new words ('' if nothing new).
function stripOverlap(done, text) {
  if (!done) return text;
  const tokens = text.trim().split(/\s+/);
  const norm = tokens.map((t) => normText(t));
  const joined = norm.filter(Boolean).join(' ');
  if (!joined || ` ${done} `.includes(` ${joined} `)) return '';
  const dw = done.split(' ');
  for (let k = Math.min(dw.length, norm.length); k > 0; k--) {
    if (dw.slice(-k).join(' ') === norm.slice(0, k).join(' ')) return tokens.slice(k).join(' ');
  }
  // Two speech-to-text streams can disagree on a word or two ("Hiya" / "Hi"):
  // if most of a longer fragment is already in the committed text, it's a repeat.
  const words = norm.filter(Boolean);
  if (words.length >= 3) {
    const tail = new Set(dw.slice(-(words.length + 4)));
    if (words.filter((w) => tail.has(w)).length / words.length >= 0.7) return '';
  }
  return text;
}

class CallerTurn {
  constructor(convo, label) {
    this.convo = convo;
    this.text = '';
    this.words = []; // { el, len, t? }
    this.shown = 0;
    this.done = false;
    this.row = convo.addRow('assistant', label);
    this.bubble = this.row.querySelector('.bubble');
    this.body = document.createElement('span');
    this.bubble.append(this.body);
    this.bubble.classList.add('speaking');
    this.body.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
  }
  get charCount() {
    return this.text.length;
  }
  // Append text. `times` (optional) are start times in seconds for each word.
  addText(text, times) {
    if (!text) return;
    if (!this.words.length) this.body.innerHTML = '';
    const parts = text.trim().split(/\s+/);
    parts.forEach((w, i) => {
      const el = document.createElement('span');
      el.className = 'w';
      el.textContent = (this.words.length ? ' ' : '') + w;
      this.body.append(el);
      this.words.push({ el, len: w.length + 1, t: times?.[i] });
    });
    this.text = this.text ? `${this.text} ${text.trim()}` : text.trim();
    this.convo.scroll();
  }
  reveal(n) {
    n = Math.min(n, this.words.length);
    if (n <= this.shown) return;
    for (let i = this.shown; i < n; i++) this.words[i].el.classList.add('on');
    this.shown = n;
    this.convo.scroll();
  }
  revealFraction(f) {
    const total = this.words.reduce((s, w) => s + w.len, 0);
    let acc = 0;
    let n = 0;
    for (const w of this.words) {
      acc += w.len;
      if (acc / total <= f + 0.02) n++;
      else break;
    }
    this.reveal(n);
  }
  revealUntil(t) {
    let n = 0;
    while (n < this.words.length && (this.words[n].t ?? Infinity) <= t) n++;
    this.reveal(n);
  }
  finish() {
    if (this.done) return;
    this.done = true;
    this.bubble.classList.remove('speaking');
    if (!this.text) {
      this.row.remove();
      return;
    }
    const { html, found } = highlight(this.text);
    this.body.innerHTML = html;
    this.convo.onSlang?.(found);
  }
  interrupt() {
    if (this.done) return;
    if (this.shown >= this.words.length) return this.finish();
    this.done = true;
    this.bubble.classList.remove('speaking');
    if (!this.words.length) {
      this.row.remove();
      return;
    }
    for (let i = this.shown; i < this.words.length; i++) this.words[i].el.classList.add('cut');
    this.body.insertAdjacentHTML('beforeend', '<span class="cut-tag">interrupted</span>');
    this.convo.onSlang?.(highlight(this.words.slice(0, this.shown).map((w) => w.el.textContent).join('')).found);
  }
}

export class Convo {
  constructor(el, { callerName = 'Caller', onSlang } = {}) {
    this.el = el;
    this.callerName = callerName;
    this.onSlang = onSlang;
    this.user = null;
    this.typingEl = null;
  }
  clear() {
    this.el.innerHTML = '';
    this.user = null;
    this.typingEl = null;
  }
  scroll(force) {
    const el = this.el;
    if (force || el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight;
  }
  addRow(role, label) {
    const row = document.createElement('div');
    row.className = `msg-row ${role}`;
    const who = role === 'user' ? 'You' : role === 'reference' ? '↺' : initials(this.callerName);
    row.innerHTML = `<div class="who">${esc(who)}</div><div class="bubble"><span class="label">${esc(label)}</span></div>`;
    if (this.typingEl) this.el.insertBefore(row, this.typingEl);
    else this.el.append(row);
    this.scroll(true);
    return row;
  }
  sys(text) {
    const d = document.createElement('div');
    d.className = 'sys';
    d.textContent = text;
    if (this.typingEl) this.el.insertBefore(d, this.typingEl);
    else this.el.append(d);
    this.scroll();
  }
  typing(on) {
    if (on && !this.typingEl) {
      this.typingEl = document.createElement('div');
      this.typingEl.className = 'msg-row assistant';
      this.typingEl.innerHTML = `<div class="who">${esc(initials(this.callerName))}</div><div class="bubble"><span class="typing"><i></i><i></i><i></i></span></div>`;
      this.el.append(this.typingEl);
      this.scroll();
    } else if (!on && this.typingEl) {
      this.typingEl.remove();
      this.typingEl = null;
    }
  }

  // ---- caller ----
  callerTurn(label) {
    this.closeUser();
    this.typing(false);
    return new CallerTurn(this, label ?? this.callerName);
  }

  // ---- you ----
  #ensureUser() {
    if (!this.user) {
      const row = this.addRow('user', 'You');
      const body = document.createElement('span');
      row.querySelector('.bubble').append(body);
      row.querySelector('.bubble').classList.add('speaking');
      this.user = { row, body, committed: '', finals: '', interim: '' };
    }
    return this.user;
  }
  #renderUser() {
    const u = this.user;
    const solid = [u.committed, u.finals].filter(Boolean).join(' ');
    u.body.innerHTML = `${esc(solid)}${u.interim ? `${solid ? ' ' : ''}<span class="interim">${esc(u.interim)}</span>` : ''}`;
    this.scroll();
  }
  // Streaming result from live speech-to-text.
  userLive(text, isFinal) {
    if (!text?.trim()) return;
    // Live results can arrive after the voice agent has confirmed the same words; drop the repeats.
    const done = this.user ? normText(this.user.committed) : this.recent;
    text = stripOverlap(done, text);
    if (!text) {
      if (this.user && !isFinal) {
        this.user.interim = '';
        this.#renderUser();
      }
      return;
    }
    if (!this.user) this.recent = '';
    const u = this.#ensureUser();
    if (isFinal) {
      u.finals = [u.finals, text.trim()].filter(Boolean).join(' ');
      u.interim = '';
    } else u.interim = text.trim();
    this.#renderUser();
  }
  // Authoritative text for one of your speaking turns (from the voice agent).
  // `full`: the text is the whole turn so far (re-masked by the server), not a new piece.
  userCommit(text, full = false) {
    const u = this.#ensureUser();
    u.committed = full ? text.trim() : [u.committed, text.trim()].filter(Boolean).join(' ');
    u.finals = '';
    u.interim = '';
    this.#renderUser();
  }
  hasUserText() {
    return Boolean(this.user && (this.user.committed || this.user.finals || this.user.interim));
  }
  userText() {
    const u = this.user;
    return u ? [u.committed, u.finals, u.interim].filter(Boolean).join(' ') : '';
  }
  closeUser() {
    const u = this.user;
    if (!u) return '';
    this.user = null;
    this.recent = normText(u.committed);
    const text = [u.committed, u.finals, u.interim].filter(Boolean).join(' ');
    u.row.querySelector('.bubble').classList.remove('speaking');
    if (!text) {
      u.row.remove();
      return '';
    }
    const { html, found } = highlight(text);
    u.body.innerHTML = html;
    this.onSlang?.(found);
    return text;
  }

  // ---- static lines (feedback transcript, original agent in a recording) ----
  addLine(role, text, label) {
    const row = this.addRow(role, label ?? (role === 'user' ? 'You' : role === 'reference' ? 'Original agent' : this.callerName));
    const body = document.createElement('span');
    body.innerHTML = highlight(text).html;
    row.querySelector('.bubble').append(body);
    return row;
  }
}
