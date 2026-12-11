// Solstice push reminders.
// POST from Supabase Cron (x-cron-secret header, checked against Vault): send due reminders.
// POST from a signed-in user (their access token): send a test push to their own devices.
// GET ?vapid: the public half of the signing key, which the app needs to subscribe.
// Deploy with JWT verification off: it checks every caller itself.
// The signing key is made on first run and kept in Vault, so there are no secrets to set.
import { createClient } from 'npm:@supabase/supabase-js@2';

function serverKey(): string {
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
    if (keys && typeof keys.default === 'string') return keys.default;
  } catch (_) { /* fall back to the legacy key */ }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
}

const db = createClient(Deno.env.get('SUPABASE_URL') ?? '', serverKey(), {
  auth: { persistSession: false, autoRefreshToken: false },
});
const CONTACT = Deno.env.get('VAPID_SUBJECT') ?? 'https://venus-beetroot.github.io/Solstice-App/';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}
function fmtTime(t: string): string {
  const [h, m] = t.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

type Device = { endpoint: string; p256dh: string; auth: string };
type Due = Device & { user_id: string; act_id: string; title: string; start_t: string; remind: number };

/* ---- Web Push (RFC 8030), message encryption (RFC 8291, aes128gcm) and VAPID (RFC 8292), using Web Crypto only ---- */
const enc = new TextEncoder();
function b64u(buf: ArrayBuffer | Uint8Array): string {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64u(s: string): Uint8Array {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', key as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data as BufferSource));
}

let vapidKey: CryptoKey | null = null;
let vapidPublic = '';
async function loadVapid(): Promise<void> {
  if (vapidKey) return;
  const got = await db.rpc('solstice_vapid_get');
  if (got.error) throw new Error(got.error.message);
  let stored = got.data as { jwk: JsonWebKey; pub: string } | null;
  if (!stored) {
    // first run: make a key pair and store it (if another run beat us, we get theirs back)
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
    const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const pub = b64u(await crypto.subtle.exportKey('raw', pair.publicKey));
    const set = await db.rpc('solstice_vapid_set', { k: { jwk: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d }, pub } });
    if (set.error) throw new Error(set.error.message);
    stored = set.data as { jwk: JsonWebKey; pub: string };
  }
  vapidKey = await crypto.subtle.importKey('jwk', stored.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  vapidPublic = stored.pub;
}
async function vapidHeader(endpoint: string): Promise<string> {
  await loadVapid();
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: CONTACT })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, vapidKey as CryptoKey, enc.encode(`${head}.${claims}`));
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${vapidPublic}`;
}

async function encrypt(text: string, p256dh: string, authSecret: string): Promise<Uint8Array> {
  const uaPublic = unb64u(p256dh), auth = unb64u(authSecret);
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic as BufferSource, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));
  const ikm = await hmac(await hmac(auth, shared), concat(enc.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const key = await crypto.subtle.importKey('raw', cek as BufferSource, 'AES-GCM', false, ['encrypt']);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce as BufferSource }, key, concat(enc.encode(text), new Uint8Array([2])) as BufferSource));
  // header: salt, record size 4096, key id length, sender public key
  return concat(salt, new Uint8Array([0, 0, 16, 0]), new Uint8Array([asPublic.length]), asPublic, sealed);
}

async function send(dev: Device, payload: Record<string, string>, ttl: number): Promise<string> {
  try {
    if (!/^https:\/\//.test(dev.endpoint)) return 'error not an https push address';
    const res = await fetch(dev.endpoint, {
      method: 'POST',
      headers: {
        Authorization: await vapidHeader(dev.endpoint),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(ttl),
        Urgency: 'high',
      },
      body: (await encrypt(JSON.stringify(payload), dev.p256dh, dev.auth)) as BufferSource,
    });
    if (res.status === 404 || res.status === 410) {
      // the device unsubscribed or reinstalled: forget it
      await db.from('solstice_push').delete().eq('endpoint', dev.endpoint);
      return 'gone';
    }
    if (!res.ok) return `error ${res.status} ${(await res.text()).slice(0, 200)}`;
    await db.from('solstice_push').update({ last_ok: new Date().toISOString() }).eq('endpoint', dev.endpoint);
    return 'ok';
  } catch (e) {
    return `error ${e instanceof Error ? e.message : String(e)}`;
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method === 'GET') {
    try {
      await loadVapid();
      return json({ publicKey: vapidPublic });
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : String(e) }, 500);
    }
  }
  if (req.method !== 'POST') return json({ error: 'GET or POST only' }, 405);

  // Every-minute run from Supabase Cron
  const cronHeader = req.headers.get('x-cron-secret');
  if (cronHeader) {
    const ok = await db.rpc('solstice_cron_ok', { candidate: cronHeader });
    if (ok.error || ok.data !== true) return json({ error: 'Unauthorized' }, 401);
    const { data, error } = await db.rpc('solstice_claim_due');
    if (error) return json({ error: error.message }, 500);
    const rows = (data ?? []) as Due[];
    const results = await Promise.all(rows.map((r) => send(r, {
      title: r.title,
      body: r.remind > 0 ? `Starts in ${r.remind} min, at ${fmtTime(r.start_t)}` : `Starting now, at ${fmtTime(r.start_t)}`,
      tag: `solstice-${r.act_id}`,
      url: './',
    }, 900)));
    return json({ sent: results.filter((x) => x === 'ok').length, results });
  }

  // Test push for a signed-in user's own devices
  const auth = req.headers.get('authorization') ?? '';
  if (auth.startsWith('Bearer ')) {
    const { data: u, error } = await db.auth.getUser(auth.slice(7));
    if (error || !u?.user) return json({ error: 'Sign in again to send a test.' }, 401);
    const { data: devs, error: e2 } = await db.from('solstice_push').select('endpoint,p256dh,auth').eq('user_id', u.user.id);
    if (e2) return json({ error: e2.message }, 500);
    if (!devs?.length) return json({ error: 'No devices are registered for push yet.' }, 404);
    const results = await Promise.all((devs as Device[]).map((d) => send(d, {
      title: 'Solstice test',
      body: 'Push works. Reminders will reach this device even when Solstice is closed.',
      tag: 'solstice-test',
      url: './',
    }, 300)));
    return json({ sent: results.filter((x) => x === 'ok').length, results });
  }

  return json({ error: 'Unauthorized' }, 401);
});
