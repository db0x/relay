// Small helpers for building the page: elements without innerHTML for
// anything a person wrote, avatars, links in text, times.
import { t, localeTag } from '../i18n.js';

export const $ = (s, root = document) => root.querySelector(s);

/**
 * Builds an element: h('button.btn.btn-primary', {onclick, title}, 'text', child).
 * Strings become text nodes - what people write never becomes markup.
 */
export function h(tag, attrs, ...children) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el[k] = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'text') el.textContent = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/** A hue that stays the same for the same handle - on every device. */
export function hueOf(handle) {
  let x = 0;
  for (const ch of String(handle || '')) x = (x * 31 + ch.charCodeAt(0)) >>> 0;
  return x % 360;
}

export function initials(name) {
  const words = String(name || '?').trim().split(/\s+/).filter(Boolean);
  const first = [...(words[0] || '?')][0];
  const second = words.length > 1 ? [...words[words.length - 1]][0] : '';
  return (first + second).toUpperCase();
}

// Where a member's picture is and how they are: set once by main.js
// (handle -> address or null; handle -> 'offline' | 'active' | 'idle' | 'dnd' or null).
let pictureOf = () => null;
let statusOf = () => null;
export function avatarSource(pictures, statuses) { pictureOf = pictures; statusOf = statuses || statusOf; }

export const STATUSES = ['offline', 'active', 'idle', 'dnd'];

/**
 * Round avatar: the picture if there is one, else initials. Around it the
 * status as a coloured ring (img/status.svg) - for members, not for groups
 * or accounts that are gone.
 */
export function avatar(name, handle, { group = false, size = '' } = {}) {
  const src = group ? null : pictureOf(handle);
  const status = group ? null : statusOf(handle);
  const inner = group ? groupGlyph() : src ? h('img', { src, alt: '', loading: 'lazy', decoding: 'async' }) : initials(name);
  const el = h(`span.avatar${size ? '.' + size : ''}${group ? '.group' : ''}${src ? '.pic' : ''}`, { 'aria-hidden': 'true' },
    STATUSES.includes(status) ? h('span.ring.' + status) : null,
    h('span.face', inner));
  el.style.setProperty('--hue', hueOf(handle));
  return el;
}

/** "online", "abwesend", "nicht stören" or "zuletzt online vor …" - for a member. */
export function statusText(m) {
  if (!m) return t('word.former');
  if (m.status === 'dnd') return t('member.dnd');
  if (m.status === 'idle') return t('member.idle');
  if (m.status === 'active' || (m.online && !m.status)) return t('member.online');
  return lastSeen(m.seen);
}

function groupGlyph() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  for (const [cx, cy, r] of [[8, 9, 3.2], [16, 9, 3.2]]) {
    const c = document.createElementNS(ns, 'circle');
    c.setAttribute('cx', cx); c.setAttribute('cy', cy); c.setAttribute('r', r);
    svg.append(c);
  }
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M2.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5M10.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5');
  svg.append(p);
  return svg;
}

const URL_RE = /\bhttps?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'’”]/gi;

/** Text with its links made clickable - links as elements, the rest as text. */
export function linkify(text) {
  const frag = document.createDocumentFragment();
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    if (m.index > last) frag.append(text.slice(last, m.index));
    frag.append(h('a', { href: m[0], target: '_blank', rel: 'noopener noreferrer' }, m[0]));
    last = m.index + m[0].length;
  }
  if (last < text.length) frag.append(text.slice(last));
  return frag;
}

/** Only emoji, and few of them: shown large. */
export function emojiOnly(text) {
  return /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|\s){1,16}$/u.test(text)
    && /\p{Extended_Pictographic}/u.test(text) && !/\d/.test(text);
}

const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "14:05" today, "gestern", a weekday this week, else a date - for the chat list. */
export function shortTime(at) {
  const d = new Date(at), now = new Date();
  const days = Math.round((dayStart(now) - dayStart(d)) / 86400000);
  if (days === 0) return d.toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' });
  if (days === 1) return new Intl.RelativeTimeFormat(localeTag(), { numeric: 'auto' }).format(-1, 'day');
  if (days < 7) return d.toLocaleDateString(localeTag(), { weekday: 'short' });
  return d.toLocaleDateString(localeTag(), { day: 'numeric', month: 'numeric', year: '2-digit' });
}

export function clock(at) {
  return new Date(at).toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' });
}

/** The heading between days in a chat. */
export function dayLabel(at) {
  const d = new Date(at), now = new Date();
  const days = Math.round((dayStart(now) - dayStart(d)) / 86400000);
  if (days <= 1) {
    const s = new Intl.RelativeTimeFormat(localeTag(), { numeric: 'auto' }).format(-days, 'day');
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  return d.toLocaleDateString(localeTag(), {
    weekday: 'long', day: 'numeric', month: 'long', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {})
  });
}

export function sameDay(a, b) {
  return dayStart(new Date(a)) === dayStart(new Date(b));
}

/** "zuletzt online vor 5 Min." */
export function lastSeen(seen) {
  if (!seen) return t('member.offline');
  const s = Math.round((seen - Date.now()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(localeTag(), { numeric: 'auto', style: 'short' });
  const abs = Math.abs(s);
  const ago = abs < 60 ? t('member.justNow')
    : abs < 3600 ? rtf.format(Math.round(s / 60), 'minute')
      : abs < 86400 ? rtf.format(Math.round(s / 3600), 'hour')
        : rtf.format(Math.round(s / 86400), 'day');
  return t('member.seen', { ago });
}

let toastTimer;
/** A short note at the bottom of the screen. */
export function toast(text, bad = false) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.toggle('bad', bad);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast(t('word.copied')); } catch { toast(t('err.copy'), true); }
}
