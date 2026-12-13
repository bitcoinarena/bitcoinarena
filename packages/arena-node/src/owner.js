// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NODE'S OWNER (2026-10-09: "Under Node /Dashboard, a separate owner area. The owner must
// authenticate. First time: 24 Bitcoin words for restore, stored in local storage").
//
// The owner is a key, not an account. The browser makes 32 random bytes, shows them as 24 BIP-39 words to write down,
// keeps them in its local storage, and derives the owner key from them (`ownerSecretFromSeed`); the same words in any
// other browser are the same owner. The node keeps only the owner's public key (a JSON file beside its database).
//
// NO SESSION, NO COOKIE, as everywhere on this daemon: every owner request carries its own BIP-340 signature over a
// tagged hash of [node key, action, arguments, time] (`ownerMessage`). The node key in it means a request signed for one
// node does nothing at another; the time and the kept signatures mean a request cannot be sent twice.
//
// WHO MAY BECOME THE OWNER: whoever holds the node's claim code. A node with no owner makes one at start and writes it
// beside its database (readable by its operator only; never in its log, kanban #4855); the first signed claim with that code binds
// the owner and the code is gone. Nobody reaching the public address can claim a node without access to its machine.
//
// This file is shared: the node checks with it, and the owner page signs with it (bundled into pages/owner-client.js).
import { taggedHash, toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { utf8Encode } from '../../arena-protocol/src/utf8.js';

export const OWNER_MESSAGE_TAG = 'arena/node-owner/v1';
export const OWNER_KEY_TAG = 'arena/node-owner/key/v1';
export const OWNER_WINDOW_MS = 120000;       // a signed request older or newer than this is refused
export const OWNER_USED_MAX = 10000;         // the replay map's bound: owner requests kept at once (kanban #3583); full, new ones are refused
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** The owner's secret key from the 32 bytes the 24 words encode. */
export const ownerSecretFromSeed = (seed) => taggedHash(OWNER_KEY_TAG, seed);
// A NODE DRIVEN BY NOSTR (kanban #653, 2026-10-25: "Nostr basically drives the entire node" - "Only allow nsec then"): its seed comes
// from the owner's nsec on this path (the installer, arena-installer/src/seed.js seedOfNsec) and the nsec is its identity, so the owner page signed in with that nsec
// makes what the words would - the emergency code - and the same nsec restores the node. The owner file says so (nostrSeed).
export const NOSTR_SEED_TAG = 'arena/nostr-node-seed/v1';
export const nodeSeedFromNsecSecret = (secret) => taggedHash(NOSTR_SEED_TAG, secret);

// THE NODE'S OWN WORD ON ITS OWNER (audit 6, kanban #1418): GET /owner answers it signed with the node's identity key, so a reader that finds it at any
// seat checks it came from that node - before, the node bounty's checklist took an unsigned answer from whichever listed seat named the node, and
// a seat of one's own could name itself the owner of someone else's node
export const OWNER_STATEMENT_TAG = 'arena/owner-statement/v1';
/** What the node signs about its owner: [node key hex, owner key hex or '', atMs] as JSON, tagged. */
export const ownerStatementMessage = ({ node, owner, atMs }) =>
  taggedHash(OWNER_STATEMENT_TAG, utf8Encode(JSON.stringify([String(node).toLowerCase(), String(owner || '').toLowerCase(), Number(atMs)])));

/** What the owner signs: [node key hex, action, args, atMs] as JSON, tagged. */
export const ownerMessage = ({ node, action, args = {}, atMs }) =>
  taggedHash(OWNER_MESSAGE_TAG, utf8Encode(JSON.stringify([String(node), String(action), args, Number(atMs)])));

/** A signed owner request, as the page sends it. `sign(message, secret)` and `pubkeyOf(secret)` are BIP-340. */
export function signOwnerRequest({ node, action, args = {}, atMs = Date.now(), secret, sign, pubkeyOf }) {
  const sig = sign(ownerMessage({ node, action, args, atMs }), secret);
  return { pubkey: toHex(pubkeyOf(secret)), action, args, atMs, sig: toHex(sig) };
}

// LOGIN WITH NOSTR (2026-10-10: "277 contains a login with Nostr feature for node claiming instead of
// generating your own seed"): the owner key IS a Nostr key (both BIP-340), so an nsec signs requests as above; a browser
// extension (NIP-07) or a remote signer (NIP-46) signs only events, so its request is one: kind 27235 (NIP-98, HTTP auth),
// tagged with this node (u = arena-owner:<node key>), the action (method) and the SHA-256 of the arguments (payload), at the
// request's time. The node checks the event's id and signature and those tags; the pubkey is the event's.
export const OWNER_EVENT_KIND = 27235;
const nostrIdOf = (e) => toHex(sha256(utf8Encode(JSON.stringify([0, e.pubkey, e.created_at, e.kind, e.tags, e.content]))));
export const ownerPayloadHash = (args = {}) => toHex(sha256(utf8Encode(JSON.stringify(args))));
/** The event template a Nostr signer signs for an owner request; the request is { action, args, nostr: <signed event> }. */
export const ownerEventTemplate = ({ node, action, args = {}, atMs = Date.now() }) => ({ kind: OWNER_EVENT_KIND, created_at: Math.floor(Number(atMs) / 1000),
  tags: [['u', `arena-owner:${node}`], ['method', String(action)], ['payload', ownerPayloadHash(args)]], content: '' });
export async function signOwnerEvent({ node, action, args = {}, atMs = Date.now(), signEvent }) {
  const nostr = await signEvent(ownerEventTemplate({ node, action, args, atMs }));
  return { action, args, nostr };
}

const newCode = () => {
  const b = globalThis.crypto.getRandomValues(new Uint8Array(12));
  return [...b].map((x) => CODE_ALPHABET[x % CODE_ALPHABET.length]).join('').replace(/(.{4})(?=.)/g, '$1-');
};

/**
 * The node's side. `store`: { read() -> object|null, write(object), writeCode(code|null), codePath? (the claim file's full path) } (files in main.js, memory in
 * tests). `verify(sig, msg, key)`: BIP-340. `node`: this node's key, hex.
 */
export function createOwner({ store, verify, node, nowMs = () => Date.now(), log = () => {}, usedMax = OWNER_USED_MAX }) {
  let owner = store.read();                 // { pubkey, claimedAtMs } or null
  let code = null;
  // THE REPLAY MAP (kanban #3583): sig hex (or a Nostr request's event id) -> when it was taken. Only a request that admit() lets through (the
  // owner's key, or the claim's code) and whose signature checks goes in, so a stranger's well-signed requests leave nothing behind. Entries go
  // in by arrival and a Map keeps that order, so the old ones are dropped from the front, not with a walk over all of it on every request. One
  // taken at `a` was signed for at most a + OWNER_WINDOW_MS, so after a + 2 * OWNER_WINDOW_MS the clock check refuses it anyway: kept that long,
  // a replay is never let through. Full (usedMax), it refuses new requests (429) and evicts none.
  const used = new Map();
  const prune = () => {
    const now = nowMs();
    for (const [s, t] of used) { if (now - t <= 2 * OWNER_WINDOW_MS) break; used.delete(s); }
  };
  const replayed = (key) => {
    prune();
    if (used.has(key)) return { ok: false, why: 'this request was already sent' };
    if (used.size >= usedMax) return { ok: false, status: 429, why: 'too many owner requests in the last minutes; try again shortly' };
    return null;
  };
  if (!owner) {
    code = newCode();
    store.writeCode(code);
    // NO SECRET IN THE LOG (kanban #4855, prepub H-08): the code was logged too, so whoever reads the journal or node.log (no rotation)
    // could claim the node before its owner; it is in its 0600 file only, and the log names that file.
    log(`[owner] this node has no owner yet. Claim it at /Dashboard/owner with the code in ${store.codePath || 'the .owner-claim file beside the database'}`);
  }
  // A REQUEST AS A NOSTR EVENT (above): its id, its signature, this node, this action, these arguments, and its time
  const checkEvent = (req, action, admit) => {
    const e = req.nostr;
    if (!e || typeof e !== 'object' || e.kind !== OWNER_EVENT_KIND || !Array.isArray(e.tags)) return { ok: false, why: `a Nostr owner request is a kind ${OWNER_EVENT_KIND} event` };
    if (!/^[0-9a-f]{64}$/.test(String(e.pubkey)) || !/^[0-9a-f]{128}$/.test(String(e.sig)) || !/^[0-9a-f]{64}$/.test(String(e.id))) return { ok: false, why: 'an event names its id, pubkey and sig in hex' };
    const tag = (k) => { const t = e.tags.find((x) => Array.isArray(x) && x[0] === k); return t ? String(t[1]) : null; };
    if (tag('u') !== `arena-owner:${node}`) return { ok: false, why: 'that event is for another node' };
    if (tag('method') !== action) return { ok: false, why: `this door takes the action "${action}"` };
    if (tag('payload') !== ownerPayloadHash(req.args || {})) return { ok: false, why: 'that event signs other arguments' };
    if (!Number.isInteger(e.created_at) || Math.abs(nowMs() - e.created_at * 1000) > OWNER_WINDOW_MS) return { ok: false, why: 'the request is not from the last two minutes (check the clock)' };
    const refused = admit(e.pubkey) || replayed(e.id);
    if (refused) return refused;
    if (nostrIdOf(e) !== e.id) return { ok: false, why: 'the event\'s id is not its hash' };
    let good = false;
    try { good = verify(fromHex(e.sig), fromHex(e.id), fromHex(e.pubkey)); } catch { good = false; }
    if (!good) return { ok: false, why: 'the signature does not check' };
    used.set(e.id, nowMs());
    return { ok: true, pubkey: e.pubkey };
  };
  // admit(pubkey) -> null, or the refusal ({ ok: false, status, why }): it runs before the replay lookup and the signature check
  const check = (req, action, admit) => {
    if (!req || typeof req !== 'object') return { ok: false, why: 'an owner request is a JSON object' };
    if (req.nostr) return checkEvent(req, action, admit);
    if (req.action !== action) return { ok: false, why: `this door takes the action "${action}"` };
    if (!/^[0-9a-f]{64}$/.test(String(req.pubkey)) || !/^[0-9a-f]{128}$/.test(String(req.sig))) return { ok: false, why: 'a pubkey (32 bytes) and a signature (64 bytes), hex' };
    const at = Number(req.atMs);
    if (!Number.isFinite(at) || Math.abs(nowMs() - at) > OWNER_WINDOW_MS) return { ok: false, why: 'the request is not from the last two minutes (check the clock)' };
    const refused = admit(req.pubkey) || replayed(req.sig);
    if (refused) return refused;
    let good = false;
    try { good = verify(fromHex(req.sig), ownerMessage({ node, action, args: req.args || {}, atMs: at }), fromHex(req.pubkey)); } catch { good = false; }
    if (!good) return { ok: false, why: 'the signature does not check' };
    used.set(req.sig, nowMs());
    return { ok: true, pubkey: req.pubkey };
  };
  return {
    // the claim file's full path while there is no owner (kanban #550): the page names the file, not "<database>.owner-claim"
    state: () => ({ node, claimed: !!owner, owner: owner ? owner.pubkey : null, claimedAtMs: owner ? owner.claimedAtMs : null, nostrSeed: !!(owner && owner.nostrSeed), leavingAtMs: owner && owner.leaving ? owner.leaving.atMs : null,
      claimFile: !owner && store.codePath ? String(store.codePath) : null }),
    /** The first owner, with the claim code from the node's claim file. */
    claim(req) {
      if (owner) return { ok: false, status: 409, why: 'this node already has an owner' };
      const given = String((req && req.args && req.args.code) || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const c = check(req, 'claim', () => (!code || given !== code.replace(/-/g, '') ? { ok: false, status: 403, why: 'that is not this node\'s claim code (it is in the .owner-claim file beside the node\'s database)' } : null));
      if (!c.ok) return { status: 401, ...c };
      owner = { pubkey: c.pubkey, claimedAtMs: nowMs(), ...(req.nostr ? { via: 'nostr' } : {}) };
      store.write(owner);
      store.writeCode(null);
      code = null;
      log(`[owner] claimed by ${c.pubkey}${req.nostr ? ' (a Nostr signer)' : ''}`);
      return { ok: true, owner: owner.pubkey };
    },
    /** LEAVE: from now this seat takes no new round; it serves the ones it holds. Kept with the owner. */
    leave(req) {
      const a = this.authorize(req, 'leave');
      if (!a.ok) return a;
      if (owner.leaving) return { ok: true, leavingAtMs: owner.leaving.atMs, already: true };
      owner = { ...owner, leaving: { atMs: nowMs() } };
      store.write(owner);
      log(`[owner] leaving from ${new Date(owner.leaving.atMs).toISOString()}: no new rounds; the held ones are served to their end`);
      return { ok: true, leavingAtMs: owner.leaving.atMs };
    },
    /** STAY: the leave taken back; new rounds are taken again. */
    stay(req) {
      const a = this.authorize(req, 'stay');
      if (!a.ok) return a;
      if (owner.leaving) { const { leaving, ...rest } = owner; owner = rest; store.write(owner); log('[owner] staying: new rounds are taken again'); void leaving; }
      return { ok: true, leavingAtMs: null };
    },
    leavingAtMs: () => (owner && owner.leaving ? owner.leaving.atMs : null),
    /** THE STORE'S SETTINGS (2026-10-10: "updates can be automatic, that is a setting"): signed. */
    settings(req) {
      const a = this.authorize(req, 'settings');
      if (!a.ok) return a;
      const args = req.args || {};
      const sources = Array.isArray(args.sources) ? args.sources.map(String).map((u) => u.trim().replace(/(?<!\/)\/+$/, '')).filter((u) => /^https?:\/\/[^\s]+$/.test(u)).slice(0, 20) : [];
      owner = { ...owner, settings: { autoUpdate: !!args.autoUpdate, sources, ...(args.takeMarkets === false ? { takeMarkets: false } : {}) } };
      store.write(owner);
      log(`[owner] store settings: automatic updates ${owner.settings.autoUpdate ? 'on' : 'off'}, ${sources.length} source seat(s)`);
      return { ok: true, settings: owner.settings };
    },
    // apps update automatically, always (2026-10-26: "Should always be enabled"): the setting's sources stay, its switch is gone
    storeSettings: () => ({ sources: [], ...((owner && owner.settings) || {}), autoUpdate: true }),
    /** Any owner action: the signature, the time, and that the key is the owner's. */
    authorize(req, action) {
      if (!owner) return { ok: false, status: 409, why: 'this node has no owner yet' };
      const c = check(req, action, (pubkey) => (pubkey !== owner.pubkey ? { ok: false, status: 403, why: 'that key is not this node\'s owner' } : null));
      if (!c.ok) return { status: 401, ...c };
      return { ok: true, pubkey: c.pubkey };
    },
  };
}
