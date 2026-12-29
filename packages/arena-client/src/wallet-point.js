// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE POINT A WALLET'S NEXT DEVICE STARTS ITS RESTORE AT (kanban #6019; restore-point.js), KEPT FOR IT: one replaceable event (kind 30078) on the game's relay, signed by a key made for
// this alone from the wallet's secret in this federation, its content encrypted under another one.
//   - It cannot be made up: only the wallet's secret signs and seals it, for its federation. An older one, or none, costs time and nothing else.
//   - What anyone who asks the relay for this kind can list: a public key that leads to no wallet, name or payment key, a name (d) that is the wallet's own and says nothing, when it was
//     written, and its size in steps of 2 KB - which tells it from the kind's other records, and roughly how many notes were open. The relay also sees the address that reads or writes it.
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { signEvent } from './nwc.js';
import { nostrEventSigned } from '../../arena-protocol/src/zap.js';
import { pointBytes, pointOf, furtherPoint } from './restore-point.js';

export const POINT_RELAYS = Object.freeze(['wss://relay.bitcoinarena.io']);
export const POINT_KIND = 30078, POINT_READ_MS = 3000, POINT_WRITE_MS = 8000, POINT_ASK_MS = 15000;
const pointB64 = (u) => { let s = ''; for (let i = 0; i < u.length; i += 4096) s += String.fromCharCode(...u.subarray(i, i + 4096)); return btoa(s); }, pointUnb64 = (t) => Uint8Array.from(atob(String(t)), (c) => c.charCodeAt(0));

/** From the wallet's 32-byte secret in one federation: { sign (a scalar), pubkey hex, seal (AES-256), name (the record's d) }. */
export function pointKeys(secret, curve) {
  for (let c = 0; c < 256; c++) {
    const sign = taggedHash('ARENA/v1/RestorePointSign', Uint8Array.from([...secret, c])), v = scalarFrom32(sign);
    if (v > 0n && v < FIELD) return { sign, pubkey: toHex(curve.pointX(sign)), seal: taggedHash('ARENA/v1/RestorePointSeal', secret), name: toHex(taggedHash('ARENA/v1/RestorePointName', secret)).slice(0, 32) };
  }
  throw new Error('no scalar of the group in 256 tries, which should not happen');
}
const pointCipher = (keys, federation, use, subtle) => subtle.importKey('raw', keys.seal, { name: 'AES-GCM' }, false, [use]).then((key) => ({ key, aad: fromHex(federation + keys.pubkey) }));
/** The event that keeps `point` for this wallet in `federation` (64 hex). */
export async function pointEvent({ secret, federation, point, curve, createdAt = Math.floor(Date.now() / 1000), subtle = globalThis.crypto.subtle, random = (k) => globalThis.crypto.getRandomValues(new Uint8Array(k)) }) {
  const plain = pointBytes(point), keys = pointKeys(secret, curve), iv = random(12), { key, aad } = await pointCipher(keys, federation, 'encrypt', subtle);
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plain)), all = new Uint8Array(12 + ct.length); all.set(iv, 0); all.set(ct, 12);
  return signEvent({ kind: POINT_KIND, tags: [['d', keys.name]], content: pointB64(all), now: () => createdAt * 1000, secret: keys.sign, curve });
}
/** The point an event keeps, or null: another key's, another federation's, altered, too long, or by a rule that is voided. */
export async function pointOfEvent(event, { secret, federation, curve, bad = undefined, subtle = globalThis.crypto.subtle }) {
  try {
    const keys = pointKeys(secret, curve);
    if (event.pubkey !== keys.pubkey || event.kind !== POINT_KIND || String(event.content).length > 65536) return null;
    const b = pointUnb64(event.content), { key, aad } = await pointCipher(keys, federation, 'decrypt', subtle);
    return pointOf(new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12), additionalData: aad }, key, b.subarray(12))), bad);
  } catch { return null; }
}
function pointPublish(url, event, { timeoutMs, WebSocketImpl }) {
  return new Promise((resolve) => {
    let sock = null, done = false; const finish = (ok) => { if (done) return; done = true; clearTimeout(timer); try { sock && sock.close(); } catch { /* gone */ } resolve(ok); };
    const timer = setTimeout(() => finish(false), timeoutMs);
    try { sock = new WebSocketImpl(url); } catch { finish(false); return; }
    sock.onopen = () => { try { sock.send(JSON.stringify(['EVENT', event])); } catch { finish(false); } };
    sock.onerror = sock.onclose = () => finish(false);
    sock.onmessage = (m) => { try { const s = JSON.parse(String(m.data)); if (Array.isArray(s) && s[0] === 'OK' && s[1] === event.id) finish(s[2] === true); } catch { /* not its answer */ } };
  });
}
/** What one relay keeps under that filter, or null when it did not say so to the end: silence is not "nothing there". */
function pointAsk(url, filter, { curve, timeoutMs, WebSocketImpl }) {
  return new Promise((resolve) => {
    let sock = null, done = false; const got = [], sub = 'point', finish = (ok) => { if (done) return; done = true; clearTimeout(timer); try { sock && sock.close(); } catch { /* gone */ } resolve(ok ? got : null); };
    const timer = setTimeout(() => finish(false), timeoutMs);
    try { sock = new WebSocketImpl(url); } catch { finish(false); return; }
    sock.onopen = () => { try { sock.send(JSON.stringify(['REQ', sub, filter])); } catch { finish(false); } };
    sock.onerror = sock.onclose = () => finish(false);
    sock.onmessage = (m) => {
      let s; try { s = JSON.parse(String(m.data)); } catch { return; }
      if (!Array.isArray(s) || s[1] !== sub) return;
      if (s[0] === 'EOSE' || s[0] === 'CLOSED') finish(s[0] === 'EOSE');
      else if (s[0] === 'EVENT' && s[2] && nostrEventSigned(s[2], { verify: (sig, msg, key) => curve.verify(sig, msg, key) }).ok) got.push(s[2]);
    };
  });
}
/**
 * What openPlayerWallet asks (page-lock.js useRestorePoints): load({ secret, federation }) -> { heard, point }: `heard` a relay answered, `point` the one that stands, or null;
 * save({ secret, federation, point }) -> whether every relay asked keeps it or a better one. `curve` { pointX, signSchnorr, verify } or a function that names it once it is loaded.
 */
export function restorePoints({ curve, relays = POINT_RELAYS, WebSocketImpl = globalThis.WebSocket, readMs = POINT_READ_MS, writeMs = POINT_WRITE_MS, bad = undefined }) {
  const curveNow = () => (typeof curve === 'function' ? curve() : curve);
  const at = async (relay, { secret, federation }, c) => {
    const keys = pointKeys(secret, c), events = await pointAsk(relay, { kinds: [POINT_KIND], authors: [keys.pubkey], '#d': [keys.name], limit: 5 }, { curve: c, timeoutMs: readMs, WebSocketImpl });
    return events && { newest: Math.max(0, ...events.map((e) => Number(e.created_at) || 0)), point: (await Promise.all(events.map((e) => pointOfEvent(e, { secret, federation, curve: c, bad })))).reduce(furtherPoint, null) };
  };
  return {
    async load(who) {
      const c = curveNow(); if (!c) return { heard: false, point: null };
      const said = (await Promise.all(relays.map((r) => at(r, who, c)))).filter(Boolean);
      return { heard: said.length > 0, point: said.map((s) => s.point).reduce(furtherPoint, null) };
    },
    async save({ point, ...who }) {
      const c = curveNow(); if (!c) return false;
      return (await Promise.all(relays.map(async (r) => {
        const had = await at(r, who, c); if (!had) return false;   // not heard: what it keeps may be better, and is not written over
        if (furtherPoint(had.point, point) !== point) return true;   // a slower device, or one that has not heard of the full read, puts nothing back
        return pointPublish(r, await pointEvent({ ...who, point, curve: c, createdAt: Math.max(Math.floor(Date.now() / 1000), had.newest + 1) }), { timeoutMs: writeMs, WebSocketImpl });
      }))).every(Boolean);
    },
  };
}

/**
 * WHICH COPY OF A WALLET WAS USED LAST (kanban #7593, #5414). Every node's frame, the login page's own wallet page and every device keep a copy of the wallet, and none hears of what another
 * paid or received. So a copy that changes something leaves its name at the relay, sealed and signed like the restore point, one record a wallet; a copy that finds another's name there is
 * read on before its number is said. What anyone can list of it is what the restore point shows already: a key that leads nowhere, and when it was written.
 * It is written when the wallet changes hands, not at every use: a copy whose name is there already leaves it, so the times anyone can list do not follow a player's rounds.
 *   load({ secret, federation }) -> { heard, mark }: `heard` a relay answered; `mark` { copy (32 hex), at } or null
 *   save({ secret, federation, copy, over }) -> false when a relay did not take it, 'last' when the name was there already, else true. `over(mark)` is called with another copy's name before it is written over
 */
export function usedMarks({ curve, relays = POINT_RELAYS, WebSocketImpl = globalThis.WebSocket, readMs = POINT_READ_MS, writeMs = POINT_WRITE_MS, subtle = globalThis.crypto.subtle, random = (k) => globalThis.crypto.getRandomValues(new Uint8Array(k)) }) {
  const nameOf = (secret) => toHex(taggedHash('ARENA/v1/WalletUsedName', secret)).slice(0, 32), sealOf = async (secret, federation, use) => { const keys = { ...pointKeys(secret, curve), d: nameOf(secret) }; return { keys, ...(await pointCipher({ ...keys, pubkey: keys.pubkey + nameOf(secret) }, federation, use, subtle)) }; };
  // signed by the wallet's own key under this very name, and it does not open (a later format, cut short): somebody's word all the same, never "nothing there"
  const unread = (e, keys) => (e.pubkey === keys.pubkey && e.kind === POINT_KIND && e.tags.some((t) => t[0] === 'd' && t[1] === keys.d) ? { copy: 'unread', at: Number(e.created_at) || 0, made: Number(e.created_at) || 0 } : null);
  const at = async (relay, { secret, federation }) => {
    const { keys, key, aad } = await sealOf(secret, federation, 'decrypt'), events = await pointAsk(relay, { kinds: [POINT_KIND], authors: [keys.pubkey], '#d': [nameOf(secret)], limit: 5 }, { curve, timeoutMs: readMs, WebSocketImpl });
    if (!events) return null;
    const marks = await Promise.all(events.map(async (e) => { try { const b = pointUnb64(e.content), p = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12), additionalData: aad }, key, b.subarray(12))); return e.pubkey === keys.pubkey && p.length === 24 ? { copy: toHex(p.subarray(0, 16)), at: Number(new DataView(p.buffer).getBigUint64(16)), made: Number(e.created_at) || 0 } : unread(e, keys); } catch { return unread(e, keys); } }));
    return { mark: marks.filter(Boolean).reduce((a, m) => (!a || m.made > a.made ? m : a), null), newest: Math.max(0, ...events.map((e) => Number(e.created_at) || 0)) };
  };
  return {
    async load(who) { const said = (await Promise.all(relays.map((r) => at(r, who).catch(() => null)))).filter(Boolean); const m = said.map((x) => x.mark).filter(Boolean).reduce((a, x) => (!a || x.made > a.made ? x : a), null); return { heard: said.length > 0, mark: m && { copy: m.copy, at: m.at } }; },
    async save({ copy, over = () => {}, ...who }) {
      const { keys, key, aad } = await sealOf(who.secret, who.federation, 'encrypt'), plain = new Uint8Array(24); plain.set(fromHex(copy)); new DataView(plain.buffer).setBigUint64(16, BigInt(Date.now()));
      const said = await Promise.all(relays.map(async (r) => { try {
        const had = await at(r, who); if (!had) return false;
        if (had.mark && had.mark.copy === copy) return 'last';
        if (had.mark) over({ copy: had.mark.copy, at: had.mark.at });
        const iv = random(12), ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plain)), all = new Uint8Array(12 + ct.length); all.set(iv, 0); all.set(ct, 12);
        return await pointPublish(r, await signEvent({ kind: POINT_KIND, tags: [['d', nameOf(who.secret)]], content: pointB64(all), now: () => Math.max(Math.floor(Date.now() / 1000), had.newest + 1) * 1000, secret: keys.sign, curve }), { timeoutMs: writeMs, WebSocketImpl });
      } catch { return false; } }));
      return said.every(Boolean) && (said.every((x) => x === 'last') ? 'last' : true);
    },
  };
}

/**
 * DOES THIS WALLET RUN ON A POCKET? (kanban #5414) While only some wallets do, a browser that has never seen this one cannot know, and would hand its seed to the node. So a wallet that runs on
 * one leaves that word at the relay, sealed and signed by keys made from its seed alone (no federation: the login page asks before it knows one), written once and never changed.
 *   says(seed, ms) -> 'runs' | 'none' | null, null when no relay answered in `ms`, asked again meanwhile: that is not "none". tell(seed, ms) -> whether it is kept there; written only where it is not
 */
export function pocketWord(deps) {
  const who = (seed) => ({ secret: taggedHash('ARENA/v1/WalletOnPocket', seed), federation: '00'.repeat(32) });
  return {
    async says(seed, ms = POINT_ASK_MS) {
      for (const until = Date.now() + ms; ;) { const left = until - Date.now(); if (left <= 0) return null; const l = await usedMarks({ ...deps, readMs: left }).load(who(seed)); if (l.heard) return l.mark ? 'runs' : 'none'; await new Promise((ok) => setTimeout(ok, Math.min(1000, Math.max(0, until - Date.now())))); }
    },
    async tell(seed, ms = POINT_ASK_MS) {
      for (const until = Date.now() + ms; ;) {
        const said = await this.says(seed, until - Date.now()); if (said !== 'none') return said === 'runs';
        if (await usedMarks({ ...deps, writeMs: Math.max(1, until - Date.now()) }).save({ ...who(seed), copy: '01'.repeat(16) })) return true;
        await new Promise((ok) => setTimeout(ok, Math.min(1000, Math.max(0, until - Date.now()))));
      }
    },
  };
}
