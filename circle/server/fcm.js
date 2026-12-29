// Notes to the Android app: Firebase Cloud Messaging (HTTP v1), with what
// Node brings along - no library.
//
// The app hands the server its FCM token over the WebSocket ({t:'push',
// fcm}); push.js keeps it next to the Web Push subscriptions. A note is a
// data message with no more than the chat, the message number and the
// recipient's handle: unlike Web Push, FCM data is not encrypted to the
// device, so names and texts stay out. The app fetches the message itself
// (api/push/msg, still end-to-end encrypted) and knows the names.
//
// Credentials: the service account JSON of the Firebase project, from
// CIRCLE_FCM_CREDENTIALS or as fcm-service-account.json in the data folder.
// Without it there are no FCM notes; everything else works as before.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { dataDir } from './userstore.js';

const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const TIMEOUT_MS = 10_000;
// Node gives each address of a host 250 ms to answer before it gives up - on a
// slow line Google then counts as unreachable. TIMEOUT_MS still limits the whole.
net.setDefaultAutoSelectFamilyAttemptTimeout(2_000);
/** How long a push service keeps a note for a device that is off - Web Push too (push.js). */
export const TTL = 7 * 24 * 3600;

let account;            // the parsed service account, null if there is none
let accountFile = null;
let token = null;       // {value, until}

function credentialsFile() {
  return process.env.CIRCLE_FCM_CREDENTIALS || path.join(dataDir(), 'fcm-service-account.json');
}

function serviceAccount() {
  const file = credentialsFile();
  if (account !== undefined && accountFile === file) return account;
  accountFile = file;
  token = null;
  try {
    const a = JSON.parse(fs.readFileSync(file, 'utf8'));
    account = a?.client_email && a?.private_key && a?.project_id ? a : null;
    if (!account) console.error(`FCM: ${file} is not a service account`);
  } catch (e) {
    if (e.code !== 'ENOENT') console.error(`FCM: ${file} is unreadable: ${e.message}`);
    account = null;
  }
  return account;
}

/** Whether notes to the app can go out at all. */
export function available() { return !!serviceAccount(); }

const b64u = (x) => Buffer.from(x).toString('base64url');

/** An OAuth access token for FCM, kept until shortly before it runs out. */
async function accessToken(a) {
  if (token && token.until > Date.now()) return token.value;
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = a.token_uri || 'https://oauth2.googleapis.com/token';
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64u(JSON.stringify({ iss: a.client_email, scope: SCOPE, aud: tokenUri, iat: now, exp: now + 3600 }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), a.private_key);
  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claims}.${b64u(sig)}` }),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw new Error(`FCM token: HTTP ${res.status} ${body.error || ''}`);
  token = { value: body.access_token, until: Date.now() + Math.max(60, (body.expires_in || 3600) - 300) * 1000 };
  return token.value;
}

/** Plausible FCM registration token - what the app sends, nothing else. */
export function validToken(t) {
  return typeof t === 'string' && t.length >= 20 && t.length <= 4096 && /^[A-Za-z0-9_:\-.]+$/.test(t);
}

/**
 * One data message to one device. Resolves to 'ok', 'gone' (the token is no
 * longer valid: forget it) or 'error'. Never throws.
 */
export async function send(deviceToken, data, { collapse } = {}) {
  const a = serviceAccount();
  if (!a) return 'error';
  try {
    const message = {
      token: deviceToken,
      data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v ?? '')])),
      android: { priority: 'high', ttl: `${TTL}s`, ...(collapse ? { collapse_key: collapse } : {}) }
    };
    const res = await fetch(`${process.env.CIRCLE_FCM_BASE || 'https://fcm.googleapis.com'}/v1/projects/${encodeURIComponent(a.project_id)}/messages:send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await accessToken(a)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message }),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (res.ok) { await res.arrayBuffer().catch(() => {}); return 'ok'; }
    const body = await res.json().catch(() => ({}));
    const code = body?.error?.details?.find?.(d => d.errorCode)?.errorCode || body?.error?.status || '';
    if (res.status === 404 || code === 'UNREGISTERED' || (res.status === 400 && code === 'INVALID_ARGUMENT')) return 'gone';
    if (res.status === 401) token = null;
    console.error(`FCM: HTTP ${res.status} ${code}`);
    return 'error';
  } catch (e) {
    console.error(`FCM: ${e.message}${e.cause?.code ? ` (${e.cause.code})` : ''}`);
    return 'error';
  }
}

/** For the tests: read the credentials anew. */
export function resetFcm() { account = undefined; token = null; }
