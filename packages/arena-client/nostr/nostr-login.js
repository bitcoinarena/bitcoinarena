// LOGIN WITH NOSTR (2026-10-09/10: "Nostr is the account ... the user must save the nsec ... If they
// already have an nsec, connect a remote signer: Bunker, Amber, Alby"; 2026-10-10: "All is approved ... Figure out how that
// works properly"). The game's wallet is one 32-byte seed (the 24 words); Nostr gives it back on any device:
//   - THE SEED LIVES IN ONE EVENT: kind 30078 (NIP-78 app data), d = "bitcoin-arena/seed", its content the seed encrypted
//     to the player's OWN key (NIP-44) - only that key can read it. Kept on our relay and a few public ones.
//   - FIRST LOGIN, NO SUCH EVENT YET: with an nsec the seed is DERIVED from it (a tagged hash), so the nsec alone brings it
//     back even if every relay forgot the event; with a signer (extension, bunker, Amber) the secret never leaves the
//     signer, so the seed is random and the event is the only copy - the page then shows the 24 words to write down.
//   - AN EXISTING EVENT IS NEVER OVERWRITTEN: one that does not decrypt is an error, not a reason to make a new seed; and no
//     new seed is made unless a relay answered (an offline page must not mint a second wallet for an account that has one).
// Three ways in, one interface { method, pubkey, signEvent(template), encrypt(peer, text), decrypt(peer, text), close() }:
//   nsec (pasted, or a new account made here), extension (NIP-07: Alby, nos2x...), bunker (NIP-46: bunker:// pasted, or
//   nostrconnect:// shown as a QR for Amber and similar).
import { generateSecretKey, getPublicKey, finalizeEvent, verifyEvent } from 'nostr-tools/pure';
import * as nip19 from 'nostr-tools/nip19';
import * as nip44 from 'nostr-tools/nip44';
import { BunkerSigner, parseBunkerInput, createNostrConnectURI } from 'nostr-tools/nip46';
import { SimplePool } from 'nostr-tools/pool';
import { getPow } from 'nostr-tools/nip13';

/** What a signer, a relay or an extension threw, as text (nostr-tools rejects a refusal with a plain string). */
const why = (e) => String((e && e.message) || e || 'no reason given').slice(0, 200);
/**
 * A LOGIN THAT WAS ENDED PUBLISHES NOTHING MORE (kanban #6606): Back, a node change or a log-out ends a login that may still wait for a signer or a
 * relay. `held(signal)` answers a function every such wait goes through: it throws as soon as the signal is aborted, whatever is still running.
 */
const ENDED = 'this login was ended: nothing more is published';
function held(signal) {
  const check = () => { if (signal && signal.aborted) throw new Error(ENDED); };
  const wait = async (p) => {
    check();
    if (!signal) return p;
    let stop; const end = new Promise((_, no) => { stop = () => no(new Error(ENDED)); signal.addEventListener('abort', stop, { once: true }); });
    try { const v = await Promise.race([p, end]); check(); return v; } finally { signal.removeEventListener('abort', stop); }
  };
  wait.check = check;
  return wait;
}
/**
 * AN EVENT IS PUBLISHED ONLY WHEN IT IS THE ONE ASKED FOR, SIGNED BY THE ACCOUNT THAT LOGGED IN (kanban #7191): an extension or signer app switched to
 * another account signs for THAT account, and its seed event would replace the other account's seed. The signature is checked here, on a copy: a
 * "verified" mark the library left on the object does not count.
 */
function signedAs(ev, pubkey, asked) {
  let e; try { e = JSON.parse(JSON.stringify(ev)); } catch { e = null; }
  if (!e || typeof e !== 'object') throw new Error('your signer did not sign: nothing was published, try again');
  if (e.pubkey !== pubkey) throw new Error('your signer signed for another account than the one you logged in with: nothing was published - choose that account again and try again');
  const tags = (t) => JSON.stringify(t || []);
  if (e.kind !== asked.kind || e.content !== asked.content || tags(e.tags) !== tags(asked.tags) || !Number.isInteger(e.created_at) || !verifyEvent(e))
    throw new Error('your signer answered something else than it was asked to sign: nothing was published, try again');
  return { id: e.id, pubkey: e.pubkey, created_at: e.created_at, kind: e.kind, tags: e.tags, content: e.content, sig: e.sig };
}
/** Newest first; of one second the lowest id, as the relays keep them (NIP-01). */
const newestFirst = (a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * PUBLISH, AND PAY THE PROOF OF WORK A RELAY ASKS FOR (kanban #2847, ruling 2026-11-16): the game's relay asks an author it has never kept for
 * NIP-13 proof of work while it is nearly full ('pow: difficulty N required'). The event is mined here to the highest difficulty asked (`onMining`
 * says so meanwhile: "preparing your profile ..."), signed again and sent to those relays. Answers the relays that took it.
 * `before` is awaited right before each of the two publishes (what it throws ends it); `signal` ends it (kanban #7855).
 */
/** The most proof of work the page mines for one event (kanban #3030): the game relay's POW_MAX. */
export const POW_MINE_MAX = 28;
const MINE_SLICE_MS = 30, MINE_SLICE_HIDDEN_MS = 900;   // a hidden page's timers come once a second: it works longer between two
/**
 * Proof of work (NIP-13) in small steps (kanban #7855): the page draws, counts and hears "Back" between two of them; mined in one go it stood still
 * for the whole work. `onWork(tries / expected tries)` after each step; `wait` (held) ends it.
 */
async function mineInSteps(t, need, wait, onWork) {
  const NONCE = '\u0000nonce\u0000', mark = JSON.stringify(NONCE);
  for (let tries = 0, n = 0, at = 0, head = '', tail = ''; ;) {
    const until = Date.now() + (globalThis.document && document.hidden ? MINE_SLICE_HIDDEN_MS : MINE_SLICE_MS);
    do {
      const now = Math.floor(Date.now() / 1000);
      if (now !== at) {
        at = now; n = 0;
        const text = JSON.stringify([0, t.pubkey, at, t.kind, [...t.tags, ['nonce', NONCE, String(need)]], t.content]), i = text.lastIndexOf(mark);
        head = text.slice(0, i); tail = text.slice(i + mark.length);
      }
      for (let i = 0; i < 64; i++) {
        tries++; n++;
        if (getPow(hex(sha256(utf8(`${head}"${n}"${tail}`)))) >= need) return { ...t, created_at: at, tags: [...t.tags, ['nonce', String(n), String(need)]] };
      }
    } while (Date.now() < until);
    onWork(tries / 2 ** need);
    await wait(new Promise((r) => setTimeout(r, 0)));
  }
}
// A RELAY'S OWN NO (NIP-01: OK false with a machine-readable reason). A timeout, a lost connection or anything else is no answer: it may have kept it
const saidNo = (r) => r.status === 'rejected' && r.reason instanceof Error && /^(pow|blocked|rate-limited|invalid|restricted|error|mute|auth-required): /.test(r.reason.message);
export async function publishWithPow(pool, relays, ev, signer, { onMining = () => {}, onWork = () => {}, mineFor = undefined, before = async () => {}, signal = undefined, onNo = () => {} } = {}) {
  const wait = held(signal);
  const send = async (to, e) => {
    // the relays are connected first, so that nothing is left waiting for a connection and goes out after the end
    if (signal && typeof pool.ensureRelay === 'function') await wait(Promise.allSettled(to.map((u) => pool.ensureRelay(u, { connectionTimeout: 4400 }))));
    await wait(before());
    return wait(Promise.allSettled(pool.publish([...to], e)));
  };
  const res = await send([...relays], ev);
  const took = [], asked = [];
  res.forEach((r, i) => {
    if (r.status === 'fulfilled') { took.push(relays[i]); return; }
    const m = /pow: difficulty (\d+) required/.exec(String((r.reason && r.reason.message) || r.reason || ''));
    if (m) asked.push([relays[i], Number(m[1])]);
  });
  // A CAPPED DIFFICULTY (kanban #3030, audit nostr r2-1): minePow is a synchronous loop on the page's one thread, and the highest difficulty any
  // relay of the list asked was mined - one public relay answering 'pow: difficulty 64 required' froze the first Nostr login for good. The game's
  // relay never asks more than POW_MINE_MAX (its POW_MAX, 28); a relay asking more is taken as refusing and is not mined for
  // ONLY FOR THE GAME'S OWN RELAY (kanban #4278, audit #4138 q92-outsider-client-2): any public relay of the list asking difficulty 28 froze the
  // first login ~10 min (2^28 hashes on the page thread), even after the game relay had kept the seed. Only the game's relay (`mineFor`, the
  // list's first; undefined: any relay, as before) is mined for; another relay asking for work is taken as refusing the event
  const fair = asked.filter(([u, n]) => Number.isInteger(n) && n >= 0 && n <= POW_MINE_MAX && (mineFor === undefined || u === mineFor));
  asked.length = 0; asked.push(...fair);
  res.forEach((r, i) => { if (saidNo(r) && !asked.some(([u]) => u === relays[i])) onNo(relays[i]); });
  if (!asked.length) return took;
  const need = Math.max(...asked.map(([, n]) => n));
  onMining(need);
  const mined = await mineInSteps({ kind: ev.kind, created_at: ev.created_at, tags: (ev.tags || []).filter((t) => t[0] !== 'nonce'), content: ev.content, pubkey: ev.pubkey }, need, wait, onWork);
  onWork(1);
  const asks = { kind: mined.kind, created_at: mined.created_at, tags: mined.tags, content: mined.content };
  const signed = signedAs(await wait(signer.signEvent({ ...asks })), ev.pubkey, asks);
  const again = await send(asked.map(([u]) => u), signed);
  again.forEach((r, i) => { if (r.status === 'fulfilled') took.push(asked[i][0]); else if (saidNo(r)) onNo(asked[i][0]); });
  return took;
}
import { sha256 } from '@noble/hashes/sha2.js';
import { ARENA_RELAY } from '../../arena-protocol/src/nostr-relays.js';
import { newShortWallet, wordsFor } from '../src/bip39.js';

export const SEED_KIND = 30078;
export const SEED_D = 'bitcoin-arena/seed';
// kanban #8435: the second relay of our own
export const ARENA_RELAY_2 = 'wss://relay2.bitcoinarena.io';
/** The relays of our own that keep the wallet seed (kanban #8435). */
export const SEED_KEEPERS = Object.freeze([ARENA_RELAY, ARENA_RELAY_2]);
// OURS FIRST, then three public relays that keep app data and pass NIP-46 messages (measured from the test host 2026-10-10; relay.damus.io answers 520/521 since, kanban #854)
export const NOSTR_RELAYS = Object.freeze([ARENA_RELAY, ARENA_RELAY_2, 'wss://relay.snort.social', 'wss://nos.lol', 'wss://relay.primal.net']);
// a remote signer listens on these unless its bunker:// link names its own (nsec.app's relay is where most bunkers sit)
export const SIGNER_RELAYS = Object.freeze([ARENA_RELAY, 'wss://relay.nsec.app', 'wss://relay.snort.social']);

const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (h) => Uint8Array.from(String(h).match(/../g) || [], (x) => parseInt(x, 16));
const utf8 = (s) => new TextEncoder().encode(s);
const TAG = sha256(utf8('arena/nostr-seed/v1'));
/** The seed an nsec gives: SHA-256(tag || tag || secret), BIP-340's tagged hash, so it is no other use of the key. */
export const derivedSeed = (secret) => { const b = new Uint8Array(96); b.set(TAG, 0); b.set(TAG, 32); b.set(secret, 64); return sha256(b); };

/** A signer from a secret key held here. */
export function localSigner(secret) {
  if (!(secret instanceof Uint8Array) || secret.length !== 32) throw new Error('a Nostr secret key is 32 bytes');
  const pubkey = getPublicKey(secret);
  const key = (peer) => nip44.getConversationKey(secret, peer);
  return { method: 'nsec', pubkey, secret,
    signEvent: async (t) => finalizeEvent({ ...t }, secret),
    encrypt: async (peer, text) => nip44.encrypt(text, key(peer)),
    decrypt: async (peer, text) => nip44.decrypt(text, key(peer)),
    close: async () => {} };
}
/** "nsec1..." or 64 hex: a signer, or why not. */
export function signerFromNsec(text) {
  const s = String(text || '').trim();
  if (/^[0-9a-f]{64}$/i.test(s)) return localSigner(unhex(s.toLowerCase()));
  let d; try { d = nip19.decode(s); } catch { throw new Error('that is not an nsec (nsec1...) or a 64-hex secret key'); }
  if (d.type !== 'nsec') throw new Error(d.type === 'npub' ? 'that is your public key (npub): log in with your secret key (nsec), a browser extension or a remote signer' : `that is a ${d.type}, not an nsec`);
  return localSigner(d.data);
}
/** A NEW NOSTR ACCOUNT made here: its signer and the nsec the player must write down (it IS the account). */
export function newAccount() {
  const secret = generateSecretKey();
  return { signer: localSigner(secret), nsec: nip19.nsecEncode(secret), npub: nip19.npubEncode(getPublicKey(secret)) };
}
/** How long a browser extension that is not there yet is waited for: some put window.nostr in place after the page has loaded. */
export const EXTENSION_WAIT_MS = 1500;
const accountOf = (pubkey, who) => { if (!/^[0-9a-f]{64}$/.test(String(pubkey))) throw new Error(`${who} did not say which Nostr account it holds: open it, choose an account and try again`); return pubkey; };
/**
 * NIP-07: a browser extension (Alby, nos2x, ...). It must speak NIP-44: the wallet is kept encrypted that way, and one with the older NIP-04 only
 * could not read a wallet made elsewhere. `current` asks it again which account is chosen (kanban #7191).
 */
export async function extensionSigner(nostr = undefined, { wait: ms = EXTENSION_WAIT_MS, signal } = {}) {
  const wait = held(signal);
  let ext = nostr ?? globalThis.nostr;
  for (const until = Date.now() + ms; !ext && Date.now() < until; ext = globalThis.nostr) await wait(new Promise((r) => setTimeout(r, 50)));
  wait.check();
  if (!ext || typeof ext.getPublicKey !== 'function') throw new Error('no Nostr extension in this browser (Alby, nos2x...): install one, or use a remote signer or your nsec');
  // there is no standard way to ask an extension its name; Alby is known by what it adds to the page
  const name = globalThis.alby && typeof ext.enable === 'function' ? 'your Nostr extension (Alby)' : 'this Nostr extension';
  const can = (o) => !!o && typeof o.encrypt === 'function' && typeof o.decrypt === 'function';
  if (!can(ext.nip44)) throw new Error(`${name} does not support NIP-44 encryption${can(ext.nip04) ? ' (only the older NIP-04)' : ''}: your wallet would not be safe with it - update it, or use a remote signer`);
  if (typeof ext.signEvent !== 'function') throw new Error(`${name} cannot sign events - update it, or use a remote signer`);
  const current = async () => accountOf(await ext.getPublicKey(), name);
  const pubkey = await wait(current());
  return { method: 'extension', pubkey, current, signEvent: (t) => ext.signEvent({ ...t, pubkey }),
    encrypt: (peer, text) => ext.nip44.encrypt(peer, text), decrypt: (peer, text) => ext.nip44.decrypt(peer, text), close: async () => {} };
}
const wrapBunker = (b, pubkey) => ({ method: 'bunker', pubkey: accountOf(pubkey, 'your signer'), bunker: b, signEvent: (t) => b.signEvent(t),
  encrypt: (peer, text) => b.nip44Encrypt(peer, text), decrypt: (peer, text) => b.nip44Decrypt(peer, text), close: () => b.close() });
/**
 * A bunker:// link written the one way the library reads it. Signer apps also write `key/?relay=`, a key in capitals or a
 * secret with other signs; the library then takes the link for a name, or loses its relays and secret. Anything else is a name.
 */
export function bunkerAddress(input) {
  const s = String(input || '').trim();
  if (!/^bunker:\/\//i.test(s)) return s;
  const m = /^bunker:\/\/([0-9a-f]{64})(?:\/?\?(\S*)|\/?)$/i.exec(s), q = new URLSearchParams(((m && m[2]) || '').replace(/\+/g, '%2B'));
  // a key like "amp;secret" (a link copied out of a web page) would lose the secret without a word
  if (!m || [...q.keys()].some((k) => !/^[\w-]+$/.test(k))) throw new Error('that is not a bunker:// link or a name with a bunker');
  const enc = (v) => encodeURIComponent(v).replace(/[!~*'()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const p = [...q].filter(([k]) => k === 'relay' || k === 'secret').map(([k, v]) => `${k}=${enc(v)}`);
  return `bunker://${m[1].toLowerCase()}${p.length ? `?${p.join('&')}` : ''}`;
}
/** NIP-46 from a bunker:// link (nsecBunker, nsec.app, Amber's "bunker" link) or a NIP-05 name that names one. */
export async function bunkerSigner(input, { pool, onauth, clientSecret = generateSecretKey(), signal } = {}) {
  const wait = held(signal);
  const bp = await wait(parseBunkerInput(bunkerAddress(input)));
  if (!bp) throw new Error('that is not a bunker:// link or a name with a bunker');
  if (!bp.relays || !bp.relays.length) bp.relays = [...SIGNER_RELAYS];
  const b = BunkerSigner.fromBunker(clientSecret, bp, { pool, onauth });
  // the library waits for a signer's answer without an end: `signal` is the only one (kanban #7855)
  try { await wait(b.connect()); return wrapBunker(b, await wait(b.getPublicKey())); }
  catch (e) { try { Promise.resolve(b.close()).catch(() => {}); } catch { /* closed already */ } throw e; }
}
/**
 * NIP-46 THE OTHER WAY (nostrconnect://, what Amber and most mobile signers scan): the page shows `uri` as a QR code and a
 * link; `signer` resolves once the player's signer answered on those relays (`signal` ends the wait, else `maxWait`). The signer cannot move the
 * page to other relays (skipSwitchRelays): it talks to the ones it chose.
 */
export function nostrConnect({ relays = SIGNER_RELAYS, name = 'Bitcoin Arena', url = 'https://bitcoinarena.io', pool, onauth, maxWait = 300000, clientSecret = generateSecretKey(), signal } = {}) {
  const secret = hex(generateSecretKey()).slice(0, 16);
  const uri = createNostrConnectURI({ clientPubkey: getPublicKey(clientSecret), relays: [...relays], secret, name, url,
    perms: [`sign_event:${SEED_KIND}`, 'sign_event:0', 'nip44_encrypt', 'nip44_decrypt'] });
  const wait = held(signal);
  const signer = (async () => {
    const b = await wait(BunkerSigner.fromURI(clientSecret, uri, { pool, onauth, skipSwitchRelays: true }, signal ?? maxWait));
    try { return wrapBunker(b, await wait(b.getPublicKey())); } catch (e) { try { Promise.resolve(b.close()).catch(() => {}); } catch { /* closed already */ } throw e; }
  })();
  return { uri, signer };
}

export const NOT_FOUND = 'Your wallet was not found on the Nostr relays. No new one was made. Try again later, or open your wallet with your words.';

/** The relays that answer, of `relays` (at most `ms` each): a seed is never made on a page no relay answered. */
async function reachable(pool, relays, ms) {
  const got = await Promise.all(relays.map((u) => Promise.race([pool.ensureRelay(u, { connectionTimeout: ms }).then(() => u, () => null), new Promise((r) => setTimeout(() => r(null), ms + 200))])));
  return got.filter(Boolean);
}

/**
 * Ask each relay of `up` (connected) for `filter` on its own: { events, unanswered: [relays that did not send EOSE within
 * `ms`, or closed the query] } (kanban #1574: querySync cannot tell "EOSE with nothing" from "no answer in time").
 */
async function askEach(pool, up, filter, ms) {
  const events = [], unanswered = [], by = new Map();   // by: what each relay sent
  await Promise.all(up.map(async (u) => {
    const sent = []; by.set(u, sent);
    let relay; try { relay = await pool.ensureRelay(u, { connectionTimeout: ms }); } catch { unanswered.push(u); return; }
    await new Promise((resolve) => {
      let done = false, sub = null;
      const end = (ok) => { if (done) return; done = true; clearTimeout(t); if (!ok) unanswered.push(u); try { sub?.close(); } catch {} resolve(); };
      const t = setTimeout(() => end(false), ms);
      // the library's own EOSE timeout would call oneose; set it past ours so only a real EOSE counts
      try { sub = relay.subscribe([filter], { onevent: (e) => { events.push(e); sent.push(e); }, oneose: () => end(true), onclose: () => end(false), eoseTimeout: ms * 4 + 1000 }); } catch { end(false); }
    });
  }));
  return { events, unanswered, by };
}

/** The seed event of `pubkey` among `events`: checked, newest first (of one second the lowest id); undefined when there is none. */
// ONLY A SEED EVENT IS A SEED EVENT (kanban #3301, audit nostr-a5-1-1): a relay answering the ask with any newer event the player signed (the
// kind 0 profile this page publishes, a note, another app's 30078) had it taken as the newest seed - it did not decrypt, and every login failed
// while the game's relay held the real one. The relay's answer is checked against the filter it was asked: kind 30078 and d = bitcoin-arena/seed
const isSeed = (e) => e && e.kind === SEED_KIND && Array.isArray(e.tags) && e.tags.some((t) => Array.isArray(t) && t[0] === 'd' && t[1] === SEED_D);
const seedEventOf = (events, pubkey) => events.filter((e) => isSeed(e) && verifyEvent(e) && e.pubkey === pubkey).sort(newestFirst)[0];
/** A NIP-44 (version 2) payload: base64 of a 2, a nonce, the text and its check - no shorter than NIP-44 allows. */
const isNip44 = (s) => typeof s === 'string' && s.length >= 132 && s.length % 4 === 0 && /^A[g-v][A-Za-z0-9+/]+={0,2}$/.test(s);

/** The seed was found made by somebody else before ours went out: carries its event out of publishWithPow. */
class SeedThere extends Error { constructor(event) { super('the account has a seed'); this.event = event; } }

/**
 * THE GAME SEED OF THIS NOSTR ACCOUNT: its seed event's, decrypted; else a new one - derived from an nsec, random for a
 * signer - encrypted to the account's own key, signed and published. Answers { seed (32 bytes), created, from ('relays' |
 * 'derived' | 'random'), relays: [those that took it], atHome: the game's relay holds it, `entropy` (32 hex or null: the 12 words) and `derived` (the nsec gives this seed) too (#8435), kept: how many of the `keepers` (a count, kanban
 * #8435) hold it }.
 *
 * TWO FIRST LOGINS AT ONCE END ON ONE SEED (kanban #6418): two devices both heard "nothing", both published, the relay kept the newer event and the
 * other device went on with - and was paid into - a wallet the account no longer led to. The game's relay (the list's first) decides now:
 *   1. right before our event goes out it is asked once more (`recheck` ms): a seed there now is taken, no answer publishes nothing;
 *   2. once it took ours, `settle` ms pass and it is asked again: the event it holds THEN is the wallet, ours or the other device's. `settle` is
 *      longer than recheck + the library's publish timeout (4400), so an event the other device sent off on an older "nothing" has arrived;
 *   3. only that event goes to the other relays.
 * It costs `settle` once per account, at its first login. `onStep` is told 'relays', 'read', 'signer', 'publish', 'settle', 'spread' as they begin.
 * `onSent` is told the seed this login made, right before its event goes out.
 * `signal` ends it all (kanban #6606).
 */
// FRESH: a key made on this page a moment ago (newAccount) has no seed event anywhere - the relays are not asked for one (kanban
//: the ask waited up to maxWait for every relay's answer before a new account's seed was made)
export async function seedFor(signer, { pool = new SimplePool(), relays = NOSTR_RELAYS, random = (n) => crypto.getRandomValues(new Uint8Array(n)), maxWait = 5000, fresh = false,
  signal = undefined, recheck = 3000, settle = 7500, onStep = () => {}, onSent = () => {}, onMining = undefined, onWork = undefined, keepers = undefined, hadWallet = false } = {}) {
  const wait = held(signal), home = relays[0], nsec = signer.method === 'nsec';
  const keep = [...new Set([home, ...(keepers ?? relays.filter((u) => SEED_KEEPERS.includes(u)))])];   // kanban #8435: home first
  const filter = { kinds: [SEED_KIND], authors: [signer.pubkey], '#d': [SEED_D] };
  // kanban #7191: an extension is asked again which account is chosen - encrypted for one and signed by the other, nobody could read the seed
  const sameAccount = async () => {
    if (typeof signer.current === 'function' && await wait(signer.current()) !== signer.pubkey)
      throw new Error('another account was chosen in your Nostr extension: nothing was published - log in again with the account you want');
  };
  const read = async (ev) => {
    await sameAccount();
    let plain;
    try { plain = await wait(signer.decrypt(signer.pubkey, ev.content)); } catch (e) { wait.check(); throw new Error(`your game seed is on the relays but did not decrypt (${why(e)}) - it is left as it is`); }
    let j; try { j = JSON.parse(plain); } catch { j = null; }
    if (!j || !/^[0-9a-f]{64}$/.test(j.seed || '')) throw new Error('your game seed event does not hold a seed - it is left as it is');
    const seed = unhex(j.seed);
    // THE 16 BYTES OF THE 12 WORDS (#8435): taken only when they give this very seed
    const entropy = wordsFor(seed, j.entropy) ? j.entropy : null;
    return { seed, entropy };
  };
  // what an answer says of the words: `entropy` (hex or null), and `derived` for the seed the nsec itself gives (its backup is the nsec: no words)
  const answer = ({ seed, entropy }, rest) => {
    const derived = nsec && hex(derivedSeed(signer.secret)) === hex(seed);
    return { seed, entropy: derived ? null : entropy, derived, ...rest };
  };
  onStep('relays');
  wait.check();
  const up = await wait(reachable(pool, relays, maxWait));
  if (!up.length) throw new Error('no Nostr relay answered: try again in a moment (your wallet is not made offline, so it cannot become a second one)');
  if (!fresh) {
    onStep('read');
    const asked = await wait(askEach(pool, up, filter, maxWait));
    const found = seedEventOf(asked.events, signer.pubkey);
    if (found) {
      const got = await read(found), holding = (u) => seedEventOf(asked.by.get(u) || [], signer.pubkey);
      const has = new Set(keep.filter((u) => holding(u)?.content === found.content));
      let atHome = holding(home)?.content === found.content;
      // A SEED ONLY ANOTHER RELAY HOLDS IS BROUGHT TO THE GAME'S RELAY (kanban #7855): public relays drop app data, and a signer's login that then
      // finds nothing makes a second wallet. Every keeper that finished its answer with none, or with an older one (kanban #8435), gets the very
      // event found, never signed anew (mineFor null: no proof of work, it would change the event). It refuses or is away: the login goes on
      const behind = keep.filter((u) => up.includes(u) && !asked.unanswered.includes(u) && (!holding(u) || newestFirst(found, holding(u)) < 0));
      if (behind.length) {
        onStep('spread');
        const { id, pubkey, created_at, kind, tags, content, sig } = found;
        const took = await publishWithPow(pool, behind, { id, pubkey, created_at, kind, tags, content, sig }, signer, { mineFor: null, signal });
        for (const u of took) has.add(u);
        if (behind.includes(home)) {
          atHome = took.includes(home);
          // HOME IS ASKED AGAIN (kanban #7855): another device may have made a wallet there while this login waited. Home then keeps that newer
          // event, also when it answers OK to the older one, and that one is the wallet. No answer, or none held: the found seed, not sure at home
          const now = await wait(askEach(pool, [home], filter, maxWait)), holds = seedEventOf(now.events, signer.pubkey);
          if (holds && holds.content !== found.content && newestFirst(holds, found) < 0) return answer(await read(holds), { created: false, from: 'relays', relays: up, atHome: true, kept: 1, keepers: keep.length });
          if (!holds || holds.content !== found.content || now.unanswered.length) { atHome = false; has.delete(home); }
        }
      }
      return answer(got, { created: false, from: 'relays', relays: up, atHome, kept: has.size, keepers: keep.length });
    }
    // kanban #1574: no seed event found is "a new account" only when EVERY relay reached finished its answer (EOSE) - one that
    // timed out or closed the query may hold the seed, and a new event would replace it (newest per author and d); and when
    // our relay is in the list it must be one of them (public relays prune NIP-78 app data, ours keeps it)
    if (asked.unanswered.length || (relays.includes(NOSTR_RELAYS[0]) && !up.includes(NOSTR_RELAYS[0])))
      throw new Error(`your Nostr relays did not answer in time (${(asked.unanswered.length ? asked.unanswered : [NOSTR_RELAYS[0]]).join(', ')}): try again in a moment (no new wallet is made, so it cannot replace yours)`);
    // A SIGNER'S SEED IS RANDOM, SO THE GAME'S OWN RELAY MUST HAVE SAID "NOTHING" (kanban #2713, #1489 r4-nostr-6): the check above held
    // only for our default list - a list (the account's own relays) whose first relay, the one the seed is kept on, did not even connect let
    // another relay's empty answer mint a second random seed, published and taken by every later login: the wallet funded under the first
    // was no longer the account's. The list's first relay is the game's own (NOSTR_RELAYS[0] by default); without its answer no random seed
    // is made.
    // EVERY KEEPER MUST HAVE SAID "NOTHING" (kanban #8435): one that is away may hold the wallet - for an nsec too: its account may have been
    // opened by a signer before, with a random seed, and the derived one would be a second, empty wallet written over it
    const silent = keep.filter((u) => !up.includes(u) || asked.unanswered.includes(u));
    if (silent.length)
      throw new Error(`your game's Nostr relay (${silent.join(', ')}) did not answer: try again in a moment (no new wallet is made, so it cannot replace yours)`);
    // AN ACCOUNT THAT HAD A WALLET GETS NO NEW ONE (kanban #8435), whatever its signer. `hadWallet` 'derived': the one seen was the nsec's own, which the
    // nsec gives again
    if (hadWallet && !(nsec && hadWallet === 'derived')) throw new Error(NOT_FOUND);
  }
  onStep('signer');
  // A SIGNER'S NEW WALLET IS 12 WORDS (#8435): the event holds their 16 bytes beside the seed; v, game and seed stay, so an older page opens it
  const short = nsec ? null : newShortWallet(random);
  const seed = short ? short.seed : derivedSeed(signer.secret), entropy = short ? hex(short.entropy) : null;
  const text = JSON.stringify({ v: 1, game: 'bitcoin-arena', seed: hex(seed), ...(entropy ? { entropy } : {}) });
  await sameAccount();
  // WHAT THE SIGNER CALLS ENCRYPTED IS READ BACK BEFORE ANYBODY SEES IT (kanban #7855): plain text would hand the wallet to every relay, and
  // something the account cannot read back would be a wallet nobody can open again
  const content = await wait(signer.encrypt(signer.pubkey, text));
  if (!isNip44(content)) throw new Error('your signer did not encrypt your wallet (NIP-44): nothing was published - update it, or use another way to log in');
  let back; try { back = await wait(signer.decrypt(signer.pubkey, content)); } catch { wait.check(); }
  if (back !== text) throw new Error('your signer could not read back the wallet it encrypted: nothing was published - try again, or use another way to log in');
  await sameAccount();
  const asks = { kind: SEED_KIND, created_at: Math.floor(Date.now() / 1000), tags: [['d', SEED_D]], content };
  let ev = signedAs(await wait(signer.signEvent({ ...asks })), signer.pubkey, asks);
  await sameAccount();

  // A SIGNER'S RANDOM SEED IS TAKEN INTO USE ONLY ONCE THE GAME'S OWN RELAY KEPT IT (kanban #3878, gap in #2713): #2713 made sure the list's first
  // relay ANSWERED the ask, not that it TOOK the new seed - with that relay answering 'rate-limited:' (its signature budget drained by a stranger)
  // or 'blocked: the relay is full' and one public relay taking it, the page showed and funded a wallet whose only copy sat on relays that prune
  // NIP-78 data, and the next login minted a second random seed. The game's relay is asked first and alone; only when it kept the event does it
  // go to the others, so a refused seed is spread nowhere and no relay can later hand it out. An nsec's seed is derived - any relay will do.
  const opts = { mineFor: home, signal, ...(onMining ? { onMining } : {}), ...(onWork ? { onWork } : {}) };   // kanban #2847: with proof of work where the game's relay asks for it, #4278: only there
  const keptBy = (took) => keep.filter((u) => took.includes(u)).length;   // kanban #8435: how many of our own hold it
  const made = (took) => {
    if (!took.length) throw new Error('no relay took your game seed: nothing was made, try again');
    return { seed, entropy, derived: nsec, created: true, from: nsec ? 'derived' : 'random', relays: took, atHome: took.includes(home), kept: keptBy(took), keepers: keep.length };
  };
  if (nsec && (fresh || !up.includes(home))) {   // nobody else has this key, or the list's first relay is out: the derived seed, any relay will do
    onStep('publish');
    onSent(seed);
    return made(await publishWithPow(pool, up, ev, signer, opts));
  }
  /** The seed event the game's relay holds now, or null; throws `silent` when it does not answer. */
  const atHome = async (ms, tries, silent) => {
    for (let i = 0; i < tries; i++) {
      const a = await wait(askEach(pool, [home], filter, ms));
      if (!a.unanswered.length) return seedEventOf(a.events, signer.pubkey) || null;
    }
    throw new Error(silent);
  };
  const before = async () => {
    for (;;) {
      const t0 = Date.now();
      const there = await atHome(recheck, 1, `your game's Nostr relay (${home}) did not answer: nothing was published, try again in a moment`);
      if (there) throw new SeedThere(there);
      if (Date.now() - t0 <= recheck + 1000) { onSent(seed); return; }   // a phone that slept meanwhile holds an old answer: asked again
    }
  };
  onStep('publish');
  let refused = false;
  try { await publishWithPow(pool, [home], ev, signer, { ...opts, before, onNo: () => { refused = true; } }); }
  catch (e) { if (e instanceof SeedThere) return answer(await read(e.event), { created: false, from: 'relays', relays: [home], atHome: true, kept: 1, keepers: keep.length }); throw e; }
  // the relay SAID no: a signer's seed is dropped and nothing has to settle. An OK that is lost or late is no no - the relay may hold ours, and another
  // device's may still arrive. An nsec goes on with its derived seed, so it must know what the relay ends on
  if (!refused || nsec) { onStep('settle'); await wait(new Promise((r) => setTimeout(r, settle))); }
  const holds = await atHome(maxWait, 3, `your game's Nostr relay (${home}) stopped answering before your wallet was sure: try again in a moment (your wallet is found again if it was kept)`);
  // ours by its content: proof of work gives the same event another id
  const ours = !!holds && holds.content === content;
  if (!holds && !nsec) throw new Error(`your game's Nostr relay (${home}) did not keep your new wallet seed: try again in a moment (no wallet was made)`);
  const other = holds && !ours ? await read(holds) : null;
  const rest = [...new Set([...keep, ...up])].filter((u) => u !== home && up.includes(u));   // the other keepers first
  if (holds) ev = holds;
  onStep('spread');
  const spread = rest.length ? await publishWithPow(pool, rest, ev, signer, opts) : [];
  const at = holds ? [home, ...spread] : spread;
  return other ? answer(other, { created: false, from: 'relays', relays: at, atHome: true, kept: keptBy(at), keepers: keep.length }) : made(at);
}

/** The account's profile (kind 0): { name, picture } or null. */
export async function profileOf(pubkey, { pool = new SimplePool(), relays = NOSTR_RELAYS, maxWait = 3000 } = {}) {
  const ev = (await pool.querySync([...relays], { kinds: [0], authors: [pubkey] }, { maxWait })).filter((e) => verifyEvent(e)).sort(newestFirst)[0];
  if (!ev) return null;
  try { const p = JSON.parse(ev.content); return { name: String(p.display_name || p.name || '').slice(0, 40), picture: /^https:\/\//.test(p.picture || '') ? p.picture : null }; } catch { return null; }
}
/** A new account's profile, so the lobby has a name to show: kind 0 { name }, published where the seed is. */
export async function publishProfile(signer, name, { pool = new SimplePool(), relays = NOSTR_RELAYS, signal } = {}) {
  const asks = { kind: 0, created_at: Math.floor(Date.now() / 1000), tags: [], content: JSON.stringify({ name: String(name).slice(0, 40) }) };
  const ev = signedAs(await held(signal)(signer.signEvent({ ...asks })), signer.pubkey, asks);   // kanban #7191: never another account's profile
  return (await publishWithPow(pool, [...relays], ev, signer, { mineFor: relays[0], signal })).length;   // kanban #2847, #4278: work for the game's relay only
}
export const npubOf = (pubkey) => nip19.npubEncode(pubkey);
export { SimplePool };
