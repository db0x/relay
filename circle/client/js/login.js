// Sign-in and the first password change. A separate,
// tiny page - the messenger itself is only served once the session stands.
import { initLocale, useLocale, onLocaleChange, applyI18n, localeName, availableLocales, getLocale, t } from './i18n.js';
import { setupKey, rewrapKey } from './e2e.js';
import { passwordProblem, MIN_PASSWORD } from '../shared/password.js';
import { selectBox } from './select.js';
import { scrollPage } from './scroll.js';

const $ = s => document.querySelector(s);
const NAME_KEY = 'circle-user';
const EYE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
const EYE_OFF = EYE.replace('</svg>', '<path d="M4 20 20 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>');

const loginForm = $('#form-login');
const changeForm = $('#form-change');
const params = new URLSearchParams(location.search);

initLocale();
languagePicker();
revealToggles();
scrollPage();

function languagePicker() {
  const options = () => availableLocales().map(c => ({ value: c, label: localeName(c) }));
  const box = selectBox({ options: options(), value: getLocale(), label: t('settings.language'), small: true, onChange: useLocale });
  $('#lang-box').replaceWith(box.el);
  const paint = () => {
    box.setOptions(options(), getLocale());
    box.setLabel(t('settings.language'));
    $('#change-intro').textContent = t('auth.change.intro');
    $('#pw-rule').textContent = t('auth.pwRule', { n: MIN_PASSWORD });
  };
  paint();
  onLocaleChange(paint);
}

/**
 * An eye in every password field: shows what has been typed, and hides it
 * again. Before sending, every field is hidden again - so the password is
 * not left readable on the screen.
 */
function revealToggles() {
  const toggles = [];
  for (const input of document.querySelectorAll('input[type=password]')) {
    const wrap = document.createElement('span');
    wrap.className = 'pw-wrap';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pw-eye';
    wrap.appendChild(btn);
    const paint = () => {
      const shown = input.type === 'text';
      btn.innerHTML = shown ? EYE_OFF : EYE;
      btn.setAttribute('aria-pressed', String(shown));
      btn.title = t(shown ? 'auth.hidePassword' : 'auth.showPassword');
      btn.setAttribute('aria-label', btn.title);
    };
    btn.onclick = () => {
      input.type = input.type === 'password' ? 'text' : 'password';
      paint();
      input.focus();
    };
    paint();
    toggles.push({ input, paint });
  }
  const hideAll = () => { for (const x of toggles) { x.input.type = 'password'; x.paint(); } };
  for (const form of document.querySelectorAll('form')) form.addEventListener('submit', hideAll, true);
  onLocaleChange(() => { for (const x of toggles) x.paint(); });
}

/**
 * Opens the message key with the password just typed - or makes the first
 * one - and leaves it in this browser (./e2e.js). Never in the way of
 * signing in: if it fails, the messenger asks for the password again.
 */
async function messageKey(handle, password, saved) {
  if (!handle || !globalThis.crypto?.subtle) return;
  try {
    await setupKey(handle, password, saved, async e2e => (await api('key', 'POST', { password, e2e })).e2e);
  } catch (e) {
    console.warn('Message key:', e.message);
  }
}

async function api(route, method, data) {
  const r = await fetch(`api/auth/${route}`, {
    method,
    headers: data ? { 'content-type': 'application/json' } : undefined,
    body: data ? JSON.stringify(data) : undefined,
    cache: 'no-store'
  });
  let body = {};
  try { body = await r.json(); } catch { /* an empty response is fine */ }
  return { ok: r.ok, status: r.status, ...body };
}

function showError(key, params, ok = false) {
  $('#login-error').classList.toggle('ok', ok);
  $('#login-error').textContent = key ? t(key, params) : '';
}

function show(which) {
  loginForm.classList.toggle('hidden', which !== 'login');
  changeForm.classList.toggle('hidden', which !== 'change');
  const first = which === 'login' ? ($('#in-user').value ? $('#in-pass') : $('#in-user'))
    : ($('#in-old').value ? $('#in-new') : $('#in-old'));
  first.focus();
}

const me = await api('me', 'GET');
applyI18n();
if (me.ok && !me.mustChange) {
  location.replace('./');
} else {
  try { $('#in-user').value = localStorage.getItem(NAME_KEY) || ''; } catch { /* never mind */ }
  show(me.ok ? 'change' : 'login');
  if (params.get('deleted') === '1') {
    showError('auth.del.done', null, true);
    history.replaceState(null, '', location.pathname);
  }
}

// --------------------------------------------------------------------- Sign in
loginForm.onsubmit = (e) => {
  e.preventDefault();
  const user = $('#in-user').value.trim();
  const password = $('#in-pass').value;
  if (!user || !password) return showError('auth.err.needFields');
  submit(loginForm, async () => {
    const a = await api('login', 'POST', { user, password });
    if (!a.ok) return { key: a.error || 'auth.err.badLogin', params: a.params };
    try { localStorage.setItem(NAME_KEY, user); } catch { /* never mind */ }
    if (!a.mustChange) {
      await messageKey(a.handle, password, a.e2e);
      location.replace('./');
      return null;
    }
    // The first password is only valid here - fill it in right away.
    $('#in-old').value = password;
    $('#in-pass').value = '';
    show('change');
    return null;
  });
};

// ------------------------------------------------------------- Password change
changeForm.onsubmit = (e) => {
  e.preventDefault();
  const password = $('#in-old').value;
  const newPassword = $('#in-new').value;
  if (!password || !newPassword) return showError('auth.err.needFields');
  if (newPassword !== $('#in-new2').value) return showError('auth.err.mismatch');
  const problem = passwordProblem(newPassword, $('#in-user').value.trim());
  if (problem) return showError(problem, { n: MIN_PASSWORD });
  submit(changeForm, async () => {
    // A key wrapped with the old password goes along rewrapped. After a
    // reset there is none - then the new password makes the first one.
    const current = await api('key', 'GET');
    const e2e = current.e2e && globalThis.crypto?.subtle ? await rewrapKey(current.e2e, password, newPassword) : null;
    const a = await api('change', 'POST', { password, newPassword, e2e });
    if (!a.ok) return { key: a.error || 'auth.err.server', params: a.params };
    await messageKey(a.handle, newPassword, a.e2e);
    location.replace('./');
    return null;
  });
};

/**
 * Submit a form: lock the button, show errors, unlock the button again.
 * The task returns null or the complaint as {key, params}.
 */
async function submit(form, task) {
  const button = form.querySelector('button[type=submit]');
  const before = button.textContent;
  button.disabled = true;
  button.textContent = t('auth.working');
  showError(null);
  try {
    const problem = await task();
    if (problem) showError(problem.key, { n: MIN_PASSWORD, ...problem.params });
  } catch {
    showError('auth.err.network');
  } finally {
    button.disabled = false;
    button.textContent = before;
  }
}
