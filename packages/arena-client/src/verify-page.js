// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE VERIFY PAGE'S CODE (kanban #3930: #3998 (A) the checker, #3999 (B) the login page; spec §24C.3, §24C.4, §24C.5, §24C.6). Bundled by
// tools/bundle-verify.js into ONE inline script of src/arena-ui/verify.html (template src/verify-page.html): the page loads no file from
// anywhere; its code goes by hash under the bundle's strict policy.
//
// verify.html#check - (A) THE CHECKER: a node's page frames it and sends { t: "arena-check/1", node, running, files }; it fetches the node's
// signed release files, checks a trusted publisher's threshold signatures, hashes the bytes it was SENT and answers { t:
// "arena-check-result/1", result, release, newest, files }. It finds mistakes; it proves nothing against an operator who wants to deceive.
//
// verify.html - (B) THE LOGIN PAGE, the only place a sign-in name, a PIN or the 24 words are typed:
//   1. the first-run question: which release publisher(s) the player trusts (the built-in one, or one pasted as arena-publisher:...);
//   2. the node list, built here and nowhere else (§24C.6): the nodes the bootstrap hints and GET /bootstrap name, each one listed when it
//      answers at its address under its key (GET /identity), with its page state from the PAGE_CHECKs other nodes signed (verified here,
//      §24C.2), in a random order drawn at every visit - no ranking, no default; a node whose page does not match is listed apart;
//   3. a pick is checked (§24C.3 (B) 2-3): the release signed by a publisher in the list, PAGE-SHA256SUMS a line of the sums, every listed
//      file outside legacy/ fetched from the node and compared (a file verified under the same hash before is not fetched again); any
//      failure stops here, names the file and both hashes, and takes no name and no PIN;
//   4. the bar outside the app: node, operator_id, release, publisher, files verified, time;
//   5. name + PIN (or the 24 words) in this page's own fields, the sync protocol of §24C.1 run here (sync-wallet.js): the seed;
//   6. the app runs in a frame with sandbox="allow-scripts" and nothing else, loaded from this page's own directory (§24C.4), and the frame
//      interface arena-frame/1 (boot, store-get/put/del, open-round, sign-out) is all that crosses; the pick's /app-config.json is the app's
//      config, so the entries name that node's frontend_pk (§24C.6: the pick decides the payout key and nothing else).
// A page that is not the top document, or that runs on a path-style IPFS gateway (one origin for all content), shows no secret field.
import * as W from './sync-wallet.js';
import { decodePageCheck, pageStateOf, pageStateLine, STATE } from './page-check.js';
import { BOOTSTRAP_HINTS } from './bootstrap-hints-compiled.js';
import { setKnownSources, isKnownSource } from './headers.js';
import { gatherHints } from './bootstrap.js';
import { phraseFromSeed, seedFromPhrase, newShortWallet, wordsFor } from './bip39.js';
import { rememberLogin, recallLogin, forgetLogin, idbKv } from './remember-login.js';   // kanban #4887
import { logoutArrives } from './logout-arrives.js';   // kanban #8110
import { parseConnection } from './nwc.js';   // kanban #4887
import { nostrPanel } from './verify-nostr.js';   // kanban #7855
import { createStage } from './verify-stage.js';   // kanban #5414
import { stagePocketSeed, stagePocketPrint, stagePocketKeep, stagePocketBorn } from './stage-pocket-seed.js';   // kanban #8110
import { handoffCheck, handoffPlayUrl, handoffBackOf } from './handoff.js';
import { confirmOfSearch, confirmRelayIn, confirmRelayOut, returnedOfSearch } from './confirm-relay.js';   // kanban #4501, #4506
// kanban #4405 (ruling 12713 Q4 (a)): the census checked in the page, by the page's own round check (headers of two chain sources agreeing)
import { clientCommittee, checkedCensusFor } from './committee.js';
import { federationStatuses, pickFederation, depositFederation, federationIsKnown, inviteFederationId, createTrustedGuardianKeys, TRUSTED_KEYS_WAIT_MS } from './federations.js';   // kanban #4531, #7351
import { takesDeposits } from '../../arena-protocol/src/known-federations.js';   // kanban #7202
import { pageCurve } from './page-curve.js';
import { identitySecretFor } from '../../arena-protocol/src/player-key.js';   // kanban #8110
import { pocketWord } from './wallet-point.js';
import { provenKeyAt } from './seat-identity.js';   // kanban #4618
import { installPocket, pocketFlag, withoutPocket, handoverWallet, pocketForNode, pocketNodeElsewhere, POCKET_SWITCH, POCKET_PAUSED, POCKET_RUNS_KEY, pocketForWallet, runsOf, walletSays, isChromium, stageWay, stageNew, keptFederation, LAST_FEDERATION_KEY } from './verify-pocket.js';   // kanban #4895, #5086, #5412
import { pairedMessage, nodesForWallet } from './wallet-frame.js';
import { decodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { servedFileStands, SERVED_FILE_HEADER, SERVED_FILE_WINDOW_MS } from '../../arena-protocol/src/served-file.js';   // kanban #4894
import { NETWORK_ID_TESTNET4, NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';

// ---- constants ----
export const PUBLISHERS_FORMAT = 'arena-release-publishers/1';
export const PUBLISHER_DOMAIN = 'arena-release-publisher/1';
export const PUBLISHER_STRING_PREFIX = 'arena-publisher:';
export const LIST_KEY = 'arena.verify.publishers';
const NEWEST_KEY = 'arena.verify.newest';
/** kanban #4708: how long a sign-in may take before the page says it did not finish (the 60 s restart wait included). */
export const SIGNIN_LIMIT_MS = 120000;
// SIGN-IN SPEED (kanban #4531, the owner 2026-12-13: 10+ s on "finding the sync servers"): the seats' sync-server lists are asked at once,
// SYNC_SEATS_ASKED of them, each waited for SYNC_FIND_MS, read as soon as SYNC_SEATS_QUORUM answered; a kept seat not seen this visit is
// waited for at most SYNC_PRE_MS; each sync server's record SIGNIN_PROBE_MS
export const SYNC_FIND_MS = 2500, SYNC_SEATS_ASKED = 8, SYNC_SEATS_QUORUM = 3, SYNC_PRE_MS = 1200, SIGNIN_PROBE_MS = 4000;
// kanban #7431: with fewer than two sync servers found, the seats are asked again for this long, this often, before the player is told no
export const SYNC_WAIT_MS = 15000, SYNC_AGAIN_MS = 1000;
export const NO_CENSUS_WORDS = 'The nodes are not checked against the Bitcoin chain yet, so no wallet was made or opened. Please try again in a minute. Restoring with your 12 or 24 words always works.';
/** kanban #4531: each node's last light verdict, by the bundle it ran ({ node: { bundle, ok, line, at } }), shown at once on a repeat visit. */
/** kanban #4531: how long the login page reads the federation records for the handover. */
export const FED_PICK_MS = 5000;
/** kanban #5989: how old the federation read beside the sign-in may be at the move (the lobby's own rule for a status read before, two minutes). */
export const FED_AHEAD_MS = 120000;
// A FAILED CENSUS CHECK IS TRIED AGAIN (kanban #4901, the daily playtest #5112 2026-12-14 19:02Z): the check starts once two nodes answered, and
// one of them had no census for the round asked ("only 1 provider handed over the census ... seat6: 404") - the page left its automatic mode
// and listed the nodes again over the sign-in the player had already tapped. Up to CHAIN_TRIES checks, CHAIN_RETRY_MS apart, each with the
// nodes known by then; the list comes back only after the last, and never over a node tapped or picked.
export const CHAIN_TRIES = 3, CHAIN_RETRY_MS = 2000;
let checkedCensus = null;   // kanban #4531: the census this visit checked against the chain (entries), for the federation records
export const NO_KNOWN_WORDS = 'None of the nodes this page knows answers. Please try again in a minute.';   // kanban #7064
export const LIGHT_KEY = 'arena.verify.light';
export const LIGHT_KEPT_MS = 24 * 3600 * 1000;
const ownMemo = new Map();   // kanban #4531: this page's own-directory check, once per file set
const NODES_KEY = 'arena.verify.nodes.2';   // kanban #7064: the lists kept before the rule of the known nodes are not read
const LOGO_DATA = 'data:image/webp;base64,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';
const CHOSEN_KEY = 'arena.verify.chosen';
const FINGERPRINTS_GITHUB = 'https://github.com/arena-verify/arena-verify.github.io/blob/main/FINGERPRINTS.md';   // kanban #4531
const TRUSTED_KEY = 'arena.verify.trusted-page';   // kanban #4531: the SHA-256 of the login page the player said to trust
/** kanban #4531: how long a node is waited for in the list (then "offline"), and the ping over which it is marked "slow". */
const NODE_ASK_MS = 6000, SLOW_PING_MS = 2000;
// kanban #4531 (the owner 2026-12-13; no other service is named on the page): what a home base is, said as the code does it - the wallet's encrypted backup is held by several sync
// servers (two of them open it with the password), the money is the federation's ecash recovered from the seed on any node, and each
// round is run by its drawn nodes and hosted by one of them
export const HOME_BASE_TEXT = 'Your home base is where you open the arena: your lobby, your wallet and your balance. Your account is not tied to it: your wallet\'s encrypted backup is held by several nodes and your money by the federation, not by the node - switch your home base anytime with Change node, and your wallet is recovered there from its backup. Each round is run by a group of nodes and hosted by one of them, whatever your home base.';
const CENSUS_KEY = 'arena.verify.census.2';   // kanban #4531: the census this page last checked against the chain, { height, network, keys, atMs }
const CENSUS_KEPT_MS = 6 * 3600 * 1000;   // kanban #4530: the node the player chose on the testnet page, { node, endpoint }
const VERIFIED_KEY = 'arena.verify.files';
const MESSAGE_MOST = 64 * 1048576;
export const FRAME_PROTOCOL = 'arena-frame/1';
// THE FRAME'S LINE TO THIS PAGE, BOUND TO THE APP'S OWN DOCUMENT (kanban #4859, prepub K-02): `ev.source === frame.contentWindow` stays
// true after the frame navigates (a link in the app, a redirect), so whatever document then sat in the frame was handed the seed at its
// "ready" and the wallet's store at its store-get. Now: the boot (the seed) goes out ONCE per frame - a later "ready" is never answered; an
// app that says { t: 'ready', port: 1 } gets, with that one boot, a MessageChannel port and from then on only that port is heard (a document
// the frame navigates to has no port: nothing it posts on the window is taken, nothing is sent to it). An app of an older release (no port: 1)
// keeps the window line after its boot - backward compatible, the seed still one-shot. -> { fromWindow(ev) -> message|null, boot(o, ready),
// send(o), close(), booted, ported }; inbound port messages go to onMessage.
export function frameLink(win, { Channel = typeof MessageChannel === 'function' ? MessageChannel : null, onMessage = () => {} } = {}) {
  let booted = false, port = null, closed = false;
  const ok = (m) => !!m && typeof m === 'object' && m.proto === FRAME_PROTOCOL;
  const fromWindow = (ev) => {
    if (closed || !ev || !win || ev.source !== win || !ok(ev.data)) return null;
    const m = ev.data;
    if (port) return null;   // bound to the port: the window line carries nothing more
    if (m.t === 'ready') return booted ? null : m;   // one boot per frame
    return booted ? m : null;   // nothing but "ready" before the boot
  };
  const boot = (o, ready) => {
    if (booted || closed) return false;
    booted = true;
    const msg = { proto: FRAME_PROTOCOL, ...o };
    if (ready && ready.port === 1 && Channel) {
      const c = new Channel(); port = c.port1;
      port.onmessage = (e) => { if (!closed && ok(e.data) && e.data.t !== 'ready') onMessage(e.data); };
      win.postMessage(msg, '*', [c.port2]);
    } else win.postMessage(msg, '*');
    return true;
  };
  const send = (o) => { if (closed) return; const msg = { proto: FRAME_PROTOCOL, ...o }; if (port) port.postMessage(msg); else if (booted) win.postMessage(msg, '*'); };
  const close = () => { closed = true; if (port) { try { port.onmessage = null; port.close(); } catch { /* gone */ } port = null; } };
  return { fromWindow, boot, send, close, get booted() { return booted; }, get ported() { return !!port; } };
}
export const CHECKER_SENTENCE = 'This checked the code this page sent. It finds mistakes - an outdated or broken page, another publisher\'s build. It cannot detect an operator who wants to deceive you. To sign in, use Verify & sign in.';
export const TRUST_SENTENCE = 'You trust the place you got this page from, once. A content address (IPFS) or a local copy whose SHA-256 you checked trusts nobody.';
export const NODE_NEVER_ASKS = 'Sign in only on your verify page. No node ever asks for your name, PIN or words.';
export const PEERS_LIMIT = 'Other nodes check every node\'s page, but they cannot catch a page served differently to one player.';
// kanban #4396 ruling 12713 Q4 (a): until the page verifies the chain census itself, the list says what it is
export const NOT_CHAIN_CHECKED = 'Nodes as announced by nodes, not yet checked against the chain.';
// Bitcoin Arena's pinned 2-of-3 release key set (kanban #3920; release-publishers.js BITCOIN_ARENA - a test holds the two equal)
export const BUILT_IN = { name: 'Bitcoin Arena', genesis: { threshold: 2, keys: [
  'ce8d1ee7c371883e7c2e843f243ee6c648d3952a14f9e1eabf71e8cc5a90c892',
  '7ef3d6e6471b36e771da1e6e29432907ef22e35e422e8bf2893d55cec5c4c78e',
  '5fca22462162d1b75cea8cee12684243eac20ddaba11466c6dc392e5b6c7fe95'] }, sources: ['https://testnet.bitcoinarena.io/release/latest.json'] };
// A TESTNET TEST BUILD (owner decision 2026-12-10, kanban #4507): a git build on testnet seats, not a release. Taken only when the census the
// page checked against the chain is testnet4's, the node's sums carry the line "<mark>  TESTNET-DEV-BUILD" (a release's never do) and key 2
// of the release set signed them alone; the page names it "testnet test build, not a release". Never on another network: there the 2-of-3
// rule above is the only one.
export const TESTNET_DEV = Object.freeze({ keys: Object.freeze([BUILT_IN.genesis.keys[1]]), network: Array.from(NETWORK_ID_TESTNET4, (x) => x.toString(16).padStart(2, '0')).join(''),
  mark: '18cfd38c879ae352ceec8144e5c9afc26ce04427e223614b7922a42274314887',   // SHA-256 of 'arena-testnet-dev-build/1'
  line: 'TESTNET-DEV-BUILD', label: 'testnet test build, not a release' });

// ---- bytes ----
const enc = new TextEncoder();
const dec = new TextDecoder();
export const hex = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (s) => Uint8Array.from(String(s).match(/../g) || [], (x) => parseInt(x, 16));
export const sha256 = async (b) => hex(await crypto.subtle.digest('SHA-256', b));
const fromB64 = (s) => { const t = atob(String(s)); const out = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) out[i] = t.charCodeAt(i); return out; };
const toB64 = (b) => { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const HEX64 = /^[0-9a-f]{64}$/;
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* none */ } },
};
async function ed25519Ok(keyHex, sigB64, bytes) {
  try {
    const key = await crypto.subtle.importKey('raw', unhex(keyHex), { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, fromB64(String(sigB64).trim()), bytes);
  } catch { return false; }
}
/** A publisher's id: SHA-256 of its domain and its first key set, keys sorted (release-publishers.js publisherId). */
export async function publisherIdOf(genesis) {
  const keys = [...genesis.keys].map((k) => String(k).toLowerCase()).sort();
  return sha256(enc.encode(PUBLISHER_DOMAIN + JSON.stringify({ seq: 0, threshold: genesis.threshold, keys })));
}

// ---- the player's publisher list (§27A.10), kept at this page's origin ----
function storedList() {
  try { const j = JSON.parse(store.get(LIST_KEY) || 'null'); return j && j.format === PUBLISHERS_FORMAT && Array.isArray(j.publishers) ? j : null; } catch { return null; }
}
const validGenesis = (g) => g && Array.isArray(g.keys) && g.keys.length >= 2 && g.keys.length <= 16 && Number.isInteger(g.threshold) && g.threshold >= 2
  && g.threshold <= g.keys.length && g.keys.every((k) => HEX64.test(String(k).toLowerCase())) && new Set(g.keys.map((k) => String(k).toLowerCase())).size === g.keys.length;
/** A publisher string read (arena-publisher:<base64url of { name, genesis, sources }>): { ok, publisher } or { ok: false, why }. */
export async function parsePublisherString(text) {
  const s = String(text || '').trim();
  if (!s.startsWith(PUBLISHER_STRING_PREFIX)) return { ok: false, why: `a publisher is added from its string, which starts with ${PUBLISHER_STRING_PREFIX}` };
  let j;
  try { j = JSON.parse(dec.decode(fromB64(s.slice(PUBLISHER_STRING_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/')))); } catch { return { ok: false, why: 'that publisher string is not readable' }; }
  if (!j || !validGenesis(j.genesis)) return { ok: false, why: 'that publisher string names no valid key set' };
  const genesis = { threshold: j.genesis.threshold, keys: j.genesis.keys.map((k) => String(k).toLowerCase()) };
  const name = String(j.name ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 64) || 'Unnamed publisher';
  return { ok: true, publisher: { id: await publisherIdOf(genesis), name, genesis, sources: Array.isArray(j.sources) ? j.sources.filter((u) => /^https:\/\//.test(String(u))).slice(0, 8) : [] } };
}
/** The answer to the first-run question kept: the publishers trusted (entries of the release-publishers.js format). */
export async function trustPublishers(list) {
  const publishers = [];
  for (const p of list) publishers.push({ id: await publisherIdOf(p.genesis), name: p.name, genesis: p.genesis, sources: p.sources || [], keyset: { seq: 0, ...p.genesis }, added_ms: Date.now() });
  store.set(LIST_KEY, JSON.stringify({ format: PUBLISHERS_FORMAT, follow: null, auto_update: false, publishers }));
  return publishers;
}
/** The publishers checked against: the player's list, or - before the first-run question was answered - the built-in one. */
export async function publishers() {
  const list = storedList();
  const raw = list ? list.publishers : [{ name: BUILT_IN.name, genesis: BUILT_IN.genesis, keyset: { seq: 0, ...BUILT_IN.genesis } }];
  const out = [];
  for (const p of raw) {
    const ks = p && (p.keyset || (p.genesis && { seq: 0, ...p.genesis }));
    if (!ks || !validGenesis(ks) || !p.genesis || !validGenesis(p.genesis)) continue;
    const id = await publisherIdOf(p.genesis);
    if (p.id && p.id !== id) continue;   // an entry whose id is not its key set's hash is not taken
    out.push({ id, name: String(p.name || 'Unnamed publisher').slice(0, 64), keys: ks.keys.map((k) => String(k).toLowerCase()), threshold: ks.threshold });
  }
  return { list: out, confirmed: !!list };
}
/** The publisher whose threshold of distinct keys signed `bytes` (SHA256SUMS.sigs lines "<key hex> <signature base64>"), or null. */
export async function signedBy(bytes, sigsText, list) {
  const lines = String(sigsText || '').split('\n').map((l) => l.trim().split(/\s+/)).filter((p) => p.length === 2 && HEX64.test(p[0].toLowerCase()));
  for (const p of list) {
    const good = new Set();
    for (const [k, s] of lines) { const key = k.toLowerCase(); if (p.keys.includes(key) && !good.has(key) && await ed25519Ok(key, s, bytes)) good.add(key); }
    if (good.size >= p.threshold) return p;
  }
  return null;
}
async function newestOffer(base, p) {
  try {
    const [j, s] = await Promise.all([get(`${base}/release/latest.json`), get(`${base}/release/latest.json.sig`)]);
    if (!j || !s) return null;
    const sig = dec.decode(s).trim();
    for (const k of p.keys) if (await ed25519Ok(k, sig, j)) { const v = JSON.parse(dec.decode(j)).version; return typeof v === 'string' ? v : null; }
  } catch { /* none */ }
  return null;
}
/** Release versions compared part by part, numbers as numbers (2026.2.10 > 2026.2.9). */
export function versionCmp(a, b) {
  const pa = String(a).split(/[.+-]/), pb = String(b).split(/[.+-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '', y = pb[i] ?? '';
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny && Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1;
    if (!(nx && ny) && x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
export function sumsLine(sums, name) {
  for (const l of dec.decode(sums).split('\n')) { const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(l.replace(/\r$/, '')); if (m && m[2] === name) return m[1]; }
  return null;
}
export function parseList(bytes) {
  const lines = dec.decode(bytes).split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  if (lines[0] !== 'arena-page-hashes/1' || !(lines[1] || '').startsWith('csp ')) throw new Error('not a PAGE-SHA256SUMS');
  let first = (lines[2] || '').startsWith('csp-legacy ') ? 3 : 2;
  if ((lines[first] || '').startsWith('entry ')) first++;   // kanban #4394 ruling 12711 Q2: the entry document named on its own line
  const files = new Map();
  for (const l of lines.slice(first)) { const m = /^([0-9a-f]{64}) {2}(\d+) {2}(.+)$/.exec(l); if (!m) throw new Error('not a PAGE-SHA256SUMS line'); files.set(m[3], { sha256: m[1], size: Number(m[2]) }); }
  return files;
}
// kanban #4795: the version a pointer names is shown in the trusted bar - a short release word only, anything else is no version
const RELEASE_VERSION = /^[0-9A-Za-z.+-]{1,32}$/;
/** The version a node's PAGE-POINTER names, only when the pointer is a line of the signed sums and names this bundle; else null. */
async function signedVersion(ptr, sums, bundle) {
  if (!ptr || sumsLine(sums, 'PAGE-POINTER') !== await sha256(ptr)) return null;
  const q = parsePointer(ptr);
  return q && q.bundle === bundle && RELEASE_VERSION.test(q.version || '') ? q.version : null;
}
function parsePointer(bytes) {
  const lines = dec.decode(bytes).split('\n');
  if (lines[0] !== 'arena-page-pointer/1') return null;
  const get1 = (k) => { const l = lines.find((x) => x.startsWith(`${k} `)); return l ? l.slice(k.length + 1) : null; };
  return { publisher: get1('publisher'), version: get1('version'), bundle: get1('bundle') };
}
// A NODE'S ANSWER IS READ ONLY UP TO A BOUND (kanban #4568, audit wf20-d0-update-client-1): get() and getWithHeader() read every answer
// whole with arrayBuffer() - one node (a census seat, or any host a ?node= link or a hint names, checked before the census is) answering
// /release/sums or an app file with an endless body filled the tab, an app file even past the exact size its signed line names. Now a
// body is read up to `most` bytes (an app file: its signed size; the release's small files and JSON answers: READ_MOST); past it the
// stream is cancelled and the answer refused (null), as a missing one is.
const READ_MOST = 1048576;
async function bodyCapped(r, most) {
  const said = Number(r.headers && r.headers.get ? r.headers.get('content-length') : NaN);
  if (Number.isFinite(said) && said > most) { try { await r.body?.cancel(); } catch { /* gone */ } return null; }
  if (!r.body || typeof r.body.getReader !== 'function') { const b = new Uint8Array(await r.arrayBuffer()); return b.length > most ? null : b; }
  const reader = r.body.getReader(); const parts = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > most) { reader.cancel().catch(() => { /* gone */ }); return null; }
    parts.push(value);
  }
  const out = new Uint8Array(n); let at = 0; for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}
async function getWithHeader(url, name, { ms = 15000, most = READ_MOST } = {}) {
  try {
    const r = await fetch(url, { cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(ms) });
    return r.ok ? { bytes: await bodyCapped(r, most), header: r.headers.get(name), fileHeader: r.headers.get(SERVED_FILE_HEADER) } : { bytes: null, header: null, fileHeader: null };
  } catch { return { bytes: null, header: null }; }
}
// NO SIGNATURE, NO BYTES (kanban #4894, spec ruling 14786 points 1-2): every page file this page reads from a node must carry the node's
// x-arena-served-file signature - by the key of the node picked, over (its origin, the path, sha256 of the bytes, the release id this page
// checked, the time in ms), the time at most 5 minutes off this clock. An answer without it is refused like other bytes; a signed answer the
// release's list does not name is SERVED_FOREIGN_FILE, kept and reported to the census seats (createEvidenceBook, POST /served-file-proof).
const EVIDENCE_SLACK = 65536;
// kanban #4914 (coordinator 12-14): NOT YET REQUIRED - the refusal of an unsigned page file waits until every seat signs (7ac846ea30). Until then
// an unsigned answer is taken on its hash alone, as before #4894; a signed foreign answer is still kept and reported.
const SIGNED_FILES_REQUIRED = false;
const verifyBip340 = (sg, m, k) => pageCurve.verify(sg, m, k);
/** A page file read with its signature: { bytes, got, signed: { ok, tuple, why } }. */
async function signedFile(url, { base, path, node, most, ms = 60000 }) {
  const a = await getWithHeader(url, SERVED_FILE_HEADER, { ms, most });
  const got = a.bytes ? await sha256(a.bytes) : null;
  let origin = null; try { origin = new URL(base).origin; } catch { origin = null; }
  const signed = !a.bytes ? { ok: false, why: 'no answer' } : !/^[0-9a-f]{64}$/.test(String(node || '')) ? { ok: false, why: 'this page knows no key for that node' }
    : servedFileStands(a.header, { origin, path, bodyHash: got, node, nowMs: Date.now(), verify: verifyBip340 });
  return { bytes: a.bytes, got, signed };
}
// REPORTED AT ONCE, BY ITSELF, UNTIL A SEAT HOLDS IT (kanban #4894, owner: "slashing must happen actively ... no user action"): a signed foreign
// file goes to several census seats other than the accused (all others up to EVIDENCE_FANOUT, so at least 3 where there are 3), again with
// backoff until one confirms it holds the offence, and is kept in this origin's IndexedDB (survives reload and close) until its 30-day window
// ends; every visit resumes what no seat confirmed yet. No payout target travels: reporting earns nothing (owner decision 2026-12-14).
export const SERVED_FILE_NOTICE = 'This node sent a changed file. We stopped it and reported it. Please choose another node.';
export const EVIDENCE_FANOUT = 16;
export const EVIDENCE_BACKOFF_MS = [0, 1000, 2000, 4000, 8000, 16000, 32000, 60000];
const EVIDENCE_ID = 'served-evidence';
/** The evidence IndexedDB of this origin (its own database, beside the remembered login's). */
export const evidenceKv = () => idbKv({ db: 'arena-verify-evidence', store: 'evidence' });
/**
 * The book: `kv` { get, put } (IndexedDB), `fetcher`, `sleep(ms)`, `nowMs()`. add(item) keeps one entry per signed tuple; report(item, seats)
 * posts it to the seats ([https bases], the accused's origin left out) until one confirms; resume(seats) reports what is unconfirmed and in its
 * window and lets the rest go. -> report: { confirmed, by: [bases], proof }
 */
export function createEvidenceBook({ kv, fetcher = (...a) => fetch(...a), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), nowMs = () => Date.now(), backoff = EVIDENCE_BACKOFF_MS } = {}) {
  const load = async () => { try { const l = kv ? await kv.get(EVIDENCE_ID) : null; return Array.isArray(l) ? l : []; } catch { return []; } };
  const save = async (l) => { try { if (kv) await kv.put(EVIDENCE_ID, l.filter((x) => x && x.tuple && nowMs() - Number(x.tuple.timeMs) <= SERVED_FILE_WINDOW_MS).slice(-64)); } catch { /* reported all the same */ } };
  const keyOf = (item) => String(item.tuple.sig);
  const add = async (item) => {
    const l = await load();
    if (!l.some((x) => x && x.tuple && keyOf(x) === keyOf(item))) l.push({ tuple: item.tuple, sums: item.sums || null, sigs: item.sigs || null, pageHashes: item.pageHashes || null, keptMs: nowMs(), confirmedBy: [] });
    await save(l);
  };
  const mark = async (item, by, proof) => { const l = await load(); const x = l.find((y) => y && y.tuple && keyOf(y) === keyOf(item)); if (x) { x.confirmedBy = [...new Set([...(x.confirmedBy || []), ...by])]; if (proof) x.proof = proof; } await save(l); };
  const report = async (item, seats) => {
    let accusedOrigin = null; try { accusedOrigin = new URL(item.tuple.origin).origin; } catch { accusedOrigin = null; }
    const to = [...new Set((seats || []).map(String).filter((u) => /^https?:\/\//.test(u)).map((u) => u.replace(/\/+$/, '')))].filter((u) => { try { return new URL(u).origin !== accusedOrigin; } catch { return false; } }).slice(0, EVIDENCE_FANOUT);
    const body = JSON.stringify({ tuple: item.tuple, sums: item.sums, sigs: item.sigs, pageHashes: item.pageHashes });
    const by = []; let proof = null;
    for (const wait of backoff) {
      if (wait) await sleep(wait);
      await Promise.all(to.filter((u) => !by.includes(u)).map(async (u) => {
        try { const r = await fetcher(`${u}/served-file-proof`, { method: 'POST', body, credentials: 'omit', signal: AbortSignal.timeout(15000) }); const j = r.ok ? await r.json().catch(() => null) : null; if (j && j.ok) { by.push(u); proof = j.proof || proof; } } catch { /* the next try */ }
      }));
      if (by.length) break;
    }
    if (by.length) await mark(item, by, proof);
    return { confirmed: by.length > 0, by, proof, asked: to.length };
  };
  const resume = async (seats) => { const out = []; for (const x of await load()) if (x && x.tuple && !(x.confirmedBy || []).length) out.push(await report(x, seats)); return out; };
  return { add, report, resume, list: load };
}
/** The proof posted to the census seats (POST /served-proof); -> how many took it. */
export async function postProof(proof, seats) {
  let n = 0;
  await Promise.all(seats.slice(0, 64).map(async (s) => { try { const r = await fetch(`${s}/served-proof`, { method: 'POST', body: JSON.stringify(proof), credentials: 'omit', signal: AbortSignal.timeout(15000) }); if (r.ok) n++; } catch { /* the next */ } }));
  return n;
}
/**
 * THE APP FROM THIS PAGE'S OWN DIRECTORY, CHECKED BEFORE THE FRAME GETS ITS URL (ruling 12713 Q1): every listed file outside legacy/ read at
 * `base` (this page's directory) and held to its line of the picked release's list; this page itself among them (its own verify.html - a
 * directory of another release cannot run with this list). -> { ok, checked } or { ok: false, path, expected, got, why }.
 */
// THIS PAGE'S OWN FILES, READ ONCE PER PAGE LOAD (kanban #4531: a second candidate node of the same release does not read them again): url ->
// Promise<{ sha256, size } | null>, hashed when read; the app is later loaded from the same directory
const ownRead = new Map();
const ownFile = (url) => { if (!ownRead.has(url)) ownRead.set(url, get(url, { ms: 60000, most: MESSAGE_MOST }).then(async (b) => (b ? { sha256: await sha256(b), size: b.length } : null))); return ownRead.get(url); };
/** `fn` over `items`, `n` at a time; resolves to the results in item order. */
export async function inPool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}
export async function checkOwnDirectory(files, base) {
  const list = [...files].filter(([path]) => !path.startsWith('legacy/'));
  const got = await inPool(list, 8, ([path]) => ownFile(new URL(path.split('/').map(encodeURIComponent).join('/'), base).href));
  for (let k = 0; k < list.length; k++) {
    const [path, want] = list[k], g = got[k];
    if (!g || g.size !== want.size || g.sha256 !== want.sha256) return { ok: false, path, expected: want.sha256, got: g ? g.sha256 : null, why: g ? 'this page\'s own directory holds another file than the release the node runs' : 'this page\'s own directory does not hold a file of that release' };
  }
  return { ok: true, checked: list.length };
}
async function get(url, { ms = 15000, most = READ_MOST } = {}) {   // kanban #4568: bounded, see bodyCapped
  try {
    const r = await fetch(url, { cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(ms) });
    return r.ok ? await bodyCapped(r, most) : null;
  } catch { return null; }
}
const getJson = async (url, o) => { const b = await get(url, o); try { return b ? JSON.parse(dec.decode(b)) : null; } catch { return null; } };
/** The node's address as an https origin (a wss:// endpoint names the same host); anything else is refused (a local page: http too). */
export function nodeBase(node, { localOk = false } = {}) {
  const u = new URL(String(node).replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:'));
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
  if (!(u.protocol === 'https:' || (localOk && local && u.protocol === 'http:')) || u.username || u.password) throw new Error('a node is checked at its https address');
  return u.origin + u.pathname.replace(/\/+$/, '');
}

// ---- (A) the checker ----
/** The check of one message (§24C.3 (A)). -> the answer, { t: "arena-check-result/1", ... }. */
export async function check(msg) {
  const answer = (result, extra = {}) => ({ t: 'arena-check-result/1', result, release: null, newest: null, files: [], ...extra });
  let base; try { base = nodeBase(msg.node); } catch (e) { return answer('unknown-release', { why: e.message }); }
  const sent = Array.isArray(msg.files) ? msg.files : [];
  const [sums, sigs, hashes] = await Promise.all([get(`${base}/release/sums`), get(`${base}/release/sums.sigs`), get(`${base}/release/page-hashes`)]);
  const files = [];
  for (const f of sent) files.push({ path: String(f.path), got: await sha256(fromB64(f.bytes)), expected: null });
  if (!sums || !sigs || !hashes) return answer('unknown-release', { files, why: 'the node serves no signed release for its page' });
  const { list } = await publishers();
  const p = await signedBy(sums, dec.decode(sigs), list);
  const bundle = await sha256(hashes);
  let listed; try { listed = parseList(hashes); } catch { return answer('unknown-release', { files, why: 'the node\'s page hashes are not a list' }); }
  for (const f of files) { const l = listed.get(f.path); f.expected = l ? l.sha256 : null; }
  if (!p) return answer('foreign-publisher', { files, why: 'no publisher in your list signed this release' });
  if (sumsLine(sums, 'PAGE-SHA256SUMS') !== bundle) return answer('unknown-release', { files, why: 'the page hashes are not a line of the signed sums' });
  // kanban #4795: the version is the signed pointer's or none - the framing node's own msg.running.version is never taken (a rolled-back
  // node would name the newest version and its "outdated" would vanish)
  const version = await signedVersion(await get(`${base}/release/pointer?publisher=${p.id}`), sums, bundle);
  const release = { version, publisher: p.id, name: p.name };
  if (msg.running && msg.running.bundle && msg.running.bundle !== bundle) return answer('mismatch', { release, files, why: 'the page names another bundle than the node serves' });
  if (!files.length || files.some((f) => f.expected !== f.got)) return answer('mismatch', { release, files: files.filter((f) => f.expected !== f.got), why: files.length ? 'a file differs from its line in the signed list' : 'no file was sent' });
  let newest = await newestOffer(base, p);
  let kept = {}; try { kept = JSON.parse(store.get(NEWEST_KEY) || '{}') || {}; } catch { kept = {}; }
  if (kept[p.id] && (!newest || versionCmp(kept[p.id], newest) > 0)) newest = kept[p.id];
  if (newest) { kept[p.id] = newest; store.set(NEWEST_KEY, JSON.stringify(kept)); }
  if (version && newest && versionCmp(version, newest) < 0) return answer('outdated', { release, newest, files: [] });
  return answer('match', { release, newest: newest || version, files: [] });
}
/** Who runs a node, in words: a 64-hex operator key is shown short, any other operator id (a label such as "2of2") as "an independent operator". */
export const operatorLabel = (id) => (/^[0-9a-f]{64}$/i.test(String(id || '')) ? `operator ${String(id).slice(0, 8)}` : 'an independent operator');
const RESULT_LINE = {
  match: (a) => `Matches release ${a.release.version || '(version not named)'} of ${a.release.name}.`,
  outdated: (a) => `Outdated: release ${a.release.version} of ${a.release.name}; ${a.newest} is newer.`,
  'unknown-release': () => 'Unknown release: the node serves no signed release this page\'s files belong to.',
  'foreign-publisher': () => 'Another publisher\'s build: no publisher in your list signed this release.',
  mismatch: (a) => `Mismatch: ${a.files.length} file(s) differ from the signed list${a.release ? ` of release ${a.release.version || ''} of ${a.release.name}` : ''}.`,
};
const $ = (id) => document.getElementById(id);
/** An info sign: a button whose text opens on tap (see tipOpen). */
const infoButton = (tip) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'info'; b.setAttribute('aria-label', 'More information'); b.setAttribute('aria-expanded', 'false'); b.dataset.tip = tip; b.textContent = '\u24d8'; return b; };
const el = (tag, props = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'text') e.textContent = v; else if (k === 'cls') e.className = v; else e.setAttribute(k, v); } e.append(...kids); return e; };
function showCheck(a) {
  const st = $('check-state');
  st.textContent = RESULT_LINE[a.result](a);
  st.className = `result ${a.result}`;
  $('check-release').textContent = a.release ? `Publisher ${a.release.name} (${a.release.publisher.slice(0, 16)})` : '';
  $('check-newest').textContent = a.newest ? `Newest release seen: ${a.newest}` : '';
  const t = $('check-files'), body = t.tBodies[0];
  body.replaceChildren(...a.files.map((f) => el('tr', {}, ...[f.path, f.expected || '(not listed)', f.got].map((v) => el('td', {}, el('code', { text: v }))))));
  t.className = a.files.length ? '' : 'hidden';
}
function startChecker() {
  $('login').className = 'hidden';
  $('check').className = '';
  $('check-limit').textContent = CHECKER_SENTENCE;   // always, and no claim beyond it
  let busy = false, answered = false;
  addEventListener('message', async (ev) => {
    if (ev.source !== parent || parent === window || busy) return;
    const m = ev.data;
    if (!m || typeof m !== 'object' || m.t !== 'arena-check/1' || typeof m.node !== 'string' || !Array.isArray(m.files)) return;
    const size = m.files.reduce((s, f) => s + (typeof f.bytes === 'string' ? f.bytes.length * 3 / 4 : Infinity) + String(f.path || '').length, 0);
    busy = true;
    let a;
    try { a = size > MESSAGE_MOST ? { t: 'arena-check-result/1', result: 'mismatch', release: null, newest: null, files: [], why: 'over 64 MiB sent' } : await check(m); }
    catch (e) { a = { t: 'arena-check-result/1', result: 'unknown-release', release: null, newest: null, files: [], why: String((e && e.message) || e) }; }
    busy = false; answered = true;
    showCheck(a);
    ev.source.postMessage(a, ev.origin === 'null' ? '*' : ev.origin);
  });
  // said at load and again every half second until a message came (a page that listens late still hears it), at most 40 times
  let told = 0;
  const tell = () => { if (parent === window || busy || answered || told++ >= 40) return; parent.postMessage({ t: 'arena-check-ready/1' }, '*'); setTimeout(tell, 500); };
  tell();
}

// ---- (B) the login page ----
/** Where this page runs, and whether it may take a secret here (§24C.3 top document, §24C.4 path-style gateway). */
export function secretRefusal(loc, { top = true } = {}) {
  if (!top) return 'This page is inside another page. Open it on its own to sign in.';
  if (/^https?:$/.test(loc.protocol) && /^\/ipfs\/[a-z0-9]{20,}\//i.test(loc.pathname)) return 'This gateway serves every page on one origin, so a name or PIN typed here could be read by other pages. Open the page through a gateway that gives each content address its own origin, or in a browser that speaks IPFS.';
  return null;
}
/** The listing criteria of §24C.6 that the page can check here: an answer at its address under its key. A random order, drawn anew. */
export function shuffled(list, random = (n) => crypto.getRandomValues(new Uint32Array(n))) {
  const a = [...list]; const r = random(a.length);
  for (let i = a.length - 1; i > 0; i--) { const j = r[i] % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
/** One node, as the list shows it: { endpoint, node (verified at its address), operatorId, release (its word), config, games }. */
async function nodeFacts(h, { localOk, ms = 3000 }) {
  let base; try { base = nodeBase(h.endpoint, { localOk }); } catch { return null; }
  // A KEY IS AN ADDRESS'S ONLY WHERE THE ADDRESS PROVES IT (kanban #4618, audit wf20 d0-outsider-client #1): a bare GET /identity is an
  // unsigned 32-byte echo - a stranger named in a ?node= link answered an honest census node's public key, was listed as "key, verified at"
  // its own address, kept in arena.verify.nodes / arena.verify.chosen, and atVerifiedAddress moved that node's sync server (name probes, PIN
  // evaluations, share writes, opens) to it. Now the address must sign a fresh page-chosen nonce bound to the host asked (GET
  // /identity?nonce=, seat-identity.js provenKeyAt `bound`, kanban #2982/#3800): a box without the key cannot sign, and one that relays the
  // node's own /identity gets the node's host signed, not its own. No proof: not a node at that address (fail closed).
  // THE PING (kanban #4531, the owner 2026-12-13: the list sorted by ping, fastest first): the round trip of this first small request
  let pingMs = null;
  const node = await provenKeyAt(base, { verify: pageCurve.verify, bound: true, ms,
    fetcher: async (u, o = {}) => { const t0 = performance.now(); const r = await fetch(u, { ...o, cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
      if (pingMs === null) pingMs = Math.max(1, Math.round(performance.now() - t0)); return r; } });
  if (!node) return null;
  if (h.node && h.node !== node) return null;   // it does not answer under the key the census names for that address
  const [running, config] = await Promise.all([getJson(`${base}/release/running`, { ms }), getJson(`${base}/app-config.json`, { ms })]);
  return { endpoint: base, node, pingMs, operatorId: (config && typeof config.operator_id === 'string' && config.operator_id) || h.operator || null,
    release: running ? { version: running.version || null, publisher: running.publisher || null, bundle: running.bundle || null } : null, config: config || null };
}
/** The PAGE_CHECKs about `node` from up to three other nodes, each signature checked, its checker a node of the list. */
async function pageStateFrom(node, others, census, operatorOf) {
  const asked = others.filter((o) => o.node !== node.node).slice(0, 3);
  const seen = new Map();
  for (const a of await Promise.all(asked.map((o) => getJson(`${o.endpoint}/page-checks?node=${node.node}`, { ms: 3000 })))) {
    for (const w of (a && Array.isArray(a.checks) ? a.checks : []).slice(0, 500)) {
      try { const c = decodePageCheck(String(w.check)); if (c.valid && c.subject === node.node && census.has(c.checker) && !seen.has(c.hex)) seen.set(c.hex, c); } catch { /* not one */ }
    }
  }
  return pageStateOf([...seen.values()], { nowMs: Date.now(), operatorOf, selfOf: node.node });
}
/**
 * THE CENSUS, CHECKED HERE (kanban #4405, ruling 12713 Q4 (a), §25A.3, §24C.6): GET /bootstrap answers are hints; what decides is the chain.
 * A round any node lists is read by id (its bytes must hash to it), and the page's own round check (committee.js clientCommittee - the chain
 * from at least `least` sources that agree, every bond rebuilt against it) checks that round's census; its entries are the nodes. The newest
 * census a few nodes name; none checks: { ok: false } and the list says it is not checked. -> { ok, height, keys: Set(node hex), round }.
 */
// A REGTEST CENSUS IS NO CHAIN'S WORD (kanban #4527): anyone mines regtest blocks on its public genesis - a ?node= link to two stranger hosts made
// the page take their self-mined census as "checked" and hide every honest node. A regtest round counts only on a local page (`localOk`).
// The nodes of the bundle's hints and of an earlier checked census, by node key (kanban #7064)
export const knownNodeKeys = () => { let kept = []; try { kept = JSON.parse(store.get(NODES_KEY) || '[]') || []; } catch { kept = []; }
  return new Set([...BOOTSTRAP_HINTS, ...(Array.isArray(kept) ? kept : [])].map((n) => String((n && n.node) || '').toLowerCase()).filter((k) => /^[0-9a-f]{64}$/.test(k))); };
export const knownFirst = (facts, known = knownNodeKeys()) => [...facts.filter((f) => known.has(f.node)), ...facts.filter((f) => !known.has(f.node))];
export async function censusFromChain(nodes, { fetcher = fetch, check = clientCommittee, entriesOf = checkedCensusFor, least = 2, localOk = false } = {}) {
  // THE NEWEST CHECKED CENSUS WINS (kanban #4774): the first round that checked used to decide - one lagging or lying node asked first named an
  // old real round and its stale census (nodes long unbonded listed, every node bonded since gone) beat the newer one an honest node names.
  // Every listed round (still at most 4) is checked; of those whose census checks, the highest census height is taken.
  // EVERYTHING AT ONCE (kanban #5989, measured 4 to 11.5 s on the live page: four nodes' lists, then up to four rounds, each read and checked after
  // the one before): the lists of four nodes are read at once, and up to four of their rounds are read and checked at once - every one of them
  // before the highest is chosen; nothing waits for its neighbour. What is checked is the census (the chain, every bond, the root, an
  // absent claim); who a round SEATS says nothing about its census and never decided here, so no seating or committee is asked for
  // four at a time (kanban #7064), at most 16 nodes and 4 rounds of each four, each node's first round before any node's second
  const tried = []; let best = null, lastWhy = null;
  for (let at = 0; at < Math.min(nodes.length, 16) && !best; at += 4) {
    const four = nodes.slice(at, at + 4), now = [];
    const lists = await Promise.all(four.map(async (n) => {
      const listed = await getJson(`${n}/rounds?next=1&ahead=7200000`, { ms: 8000 });
      return ((listed && listed.rounds) || []).filter((r) => r && /^[0-9a-f]{64}$/.test(String(r.id))).slice(0, 3).map((r) => ({ id: r.id, n }));
    }));
    for (const r of [0, 1, 2].flatMap((k) => lists.map((l) => l[k])).filter(Boolean)) if (now.length < 4 && !tried.includes(r.id)) { tried.push(r.id); now.push(r); }
    const checked = await Promise.all(now.map(async ({ id, n }) => {
      const b = await get(`${n}/round?id=${id}`, { ms: 8000 });
      let c; try { c = b ? decodeRoundContract(b) : null; } catch { c = null; }
      if (!c || hex(roundIdOf(c)) !== id) return null;   // a contract that does not hash to its id is nobody's
      if (!localOk && hex(c.networkId) === hex(NETWORK_ID_REGTEST)) return null;   // kanban #4527
      let got; try { got = await check(id, c, nodes, { curve: pageCurve, fetcher, least, compare: false, roles: [] }); } catch (e) { got = { ok: false, why: e.message }; }
      return { id, c, got };
    }));
    for (const x of checked) {
      if (!x) continue;
      const { id, c, got } = x, entries = got && got.ok ? entriesOf(c) : null;
      if (entries && entries.length) {
        if (!best || Number(c.censusHeight) > best.height) best = { ok: true, height: Number(c.censusHeight), keys: new Set(entries.map((e) => hex(e.pubkey))), entries, round: id, network: hex(c.networkId) };   // kanban #4531: the entries, for the federation records
      } else lastWhy = (got && got.why) || 'no census checked';
    }
  }
  if (best) return best;   // kanban #4774
  return { ok: false, why: tried.length ? lastWhy || 'no round\'s census checked against the chain' : 'no node listed a round to check the census of' };
}

/** The node list (§24C.6). -> { listed: [...], apart: [...], asked, chain }. `censusCheck`: censusFromChain (a test hands its own). */
// ADDRESSES A PUBLIC PAGE CANNOT USE (kanban #4530, owner 2026-12-11): a tailnet name (*.ts.net) is refused by the browser's private-network
// check; `skipQuick` (the testnet page) also leaves out quick tunnels (*.trycloudflare.com), which change on every restart
export const unusableHere = (endpoint, { localOk = false, skipQuick = false } = {}) => {
  let h; try { h = new URL(String(endpoint).replace(/^wss?:/i, 'https:')).hostname.toLowerCase(); } catch { return true; }
  if (!localOk && /(^|\.)ts\.net$/.test(h)) return true;
  return skipQuick && /(^|\.)trycloudflare\.com$/.test(h);
};
export async function buildNodeList({ extra = [], localOk = false, censusCheck = censusFromChain, onStep = () => {}, budgetMs = 0, skipQuick = false } = {}) {
  let kept = []; try { kept = JSON.parse(store.get(NODES_KEY) || '[]'); } catch { kept = []; }
  onStep('asking nodes for other nodes', 5);
  // kanban #4735: the bundle's own hints are always asked - three self-declared operators behind a ?node= link do not stop the search
  const g = await gatherHints({ kept: [...extra, ...kept], compiled: BOOTSTRAP_HINTS, localOk, need: 3, budgetMs, compiledAlways: true, ...(budgetMs ? { askMs: 3000 } : {}) });
  const hints = new Map();
  for (const r of g.reached) hints.set(r.endpoint, r);
  for (const e of g.nodes) if (!hints.has(e)) hints.set(e, { endpoint: e });
  const all = [...hints.values()].filter((h) => !unusableHere(h.endpoint, { localOk, skipQuick })).slice(0, 64);
  // every address asked at once (kanban #4531: 8 at a time waited 8 s per batch on dead addresses)
  let answered = 0;
  onStep(`reading node keys (0/${all.length})`, 20);
  const facts = [];
  const asking = Promise.all(all.map(async (h) => { const f = await nodeFacts(h, { localOk }); answered++; if (f) facts.push(f); onStep(`reading node keys (${answered}/${all.length})`, 20 + Math.round(20 * answered / Math.max(1, all.length))); }));
  // with a budget (the testnet page): what answered by 1.5 s after the second answer - a dead address is not waited for
  if (budgetMs > 0) await Promise.race([asking, (async () => { while (facts.length < 2) await new Promise((r) => setTimeout(r, 100)); await new Promise((r) => setTimeout(r, 1500)); })(), new Promise((r) => setTimeout(r, 4000))]);
  else await asking;
  let nodes = [...new Map([...facts].filter(Boolean).map((f) => [f.node, f])).values()];
  // the chain decides who is a node (ruling 12713 Q4 (a)): with a checked census only its nodes are listed; without one the list is what nodes
  // announced, and says so
  onStep(`checking the ${nodes.length} nodes against the Bitcoin chain`, 45);
  let chain; try { chain = await censusCheck(knownFirst(nodes).map((n) => n.endpoint), { localOk }); } catch (e) { chain = { ok: false, why: e.message }; }
  onStep(chain && chain.ok ? `nodes checked against the Bitcoin chain (block ${chain.height})` : 'nodes not checked against the chain yet', 70);
  if (chain && chain.ok) nodes = nodes.filter((n) => chain.keys.has(n.node));
  const census = new Set(nodes.map((n) => n.node));
  const ops = new Map(nodes.map((n) => [n.node, n.operatorId]));
  onStep('reading what other nodes saw of each node\'s page', 72);
  const states = Promise.all(nodes.map(async (n) => { n.page = await pageStateFrom(n, shuffled(nodes), census, (k) => ops.get(k) || null); }));
  // with a budget: 1.5 s; a node whose checks did not come in by then shows "no answer" (pageStateOf of none), as one with none does
  if (budgetMs > 0) await Promise.race([states, new Promise((r) => setTimeout(r, 1500))]); else await states;
  for (const n of nodes) if (!n.page) n.page = pageStateOf([], { nowMs: Date.now(), operatorOf: (k) => ops.get(k) || null, selfOf: n.node });
  // kanban #4735: only a list the chain checked is kept for the next visit; an unchecked one (a stranger's ?node= hosts) leaves the last one
  if (chain && chain.ok) store.set(NODES_KEY, JSON.stringify(nodes.slice(0, 32).map((n) => ({ endpoint: n.endpoint, node: n.node, operator: n.operatorId }))));
  const order = shuffled(nodes);
  return { listed: order.filter((n) => n.page.state !== STATE.MISMATCH), apart: order.filter((n) => n.page.state === STATE.MISMATCH), asked: g.asked,
    chain: chain && chain.ok ? { ok: true, height: chain.height, round: chain.round, ...(chain.network ? { network: chain.network } : {}) } : { ok: false, why: (chain && chain.why) || null } };
}
/**
 * The check of a picked node (§24C.3 (B) 2-3): -> { ok, base, bundle, release, verified, list } or { ok: false, why, path?, expected?, got? }.
 * Files under legacy/ are the in-page clients of the frozen game ids, run by the app, not by this page: listed, not fetched here.
 */
export async function checkPick(node, { localOk = false, onStep = () => {}, network = null, devKeys = TESTNET_DEV.keys, light = false, lightMs = 8000 } = {}) {
  let base; try { base = nodeBase(node.endpoint, { localOk }); } catch (e) { return { ok: false, why: e.message }; }
  onStep('reading the node\'s signed release');
  const ms = light ? lightMs : 15000;
  const [sums, sigs, hashes] = await Promise.all([get(`${base}/release/sums`, { ms }), get(`${base}/release/sums.sigs`, { ms }), get(`${base}/release/page-hashes`, { ms })]);
  if (!sums || !sigs || !hashes) return { ok: false, why: 'the node serves no signed release' };
  const { list } = await publishers();
  let p = await signedBy(sums, dec.decode(sigs), list), testBuild = false;
  // kanban #4507: a testnet test build (TESTNET_DEV) - only on a checked testnet4 census, only sums marked as one, only the named key
  if (!p && network === TESTNET_DEV.network && sumsLine(sums, TESTNET_DEV.line) === TESTNET_DEV.mark) {
    const dev = await signedBy(sums, dec.decode(sigs), [{ id: 'testnet-test-build', name: `Bitcoin Arena ${TESTNET_DEV.label}`, keys: [...devKeys], threshold: 1 }]);
    if (dev) { p = dev; testBuild = true; }
  }
  if (!p) return { ok: false, why: 'no publisher in your list signed the release this node runs' };
  // kanban #5121b: the keys this release was taken under, handed to the node's guard - a newer release of that node is taken there only under them
  const trust = { keys: [...p.keys], threshold: p.threshold, ...(testBuild ? { devMark: TESTNET_DEV.mark } : {}) };
  const bundle = await sha256(hashes);
  const releaseId = await sha256(sums);   // kanban #4894: the release id a node signs its page files under
  if (sumsLine(sums, 'PAGE-SHA256SUMS') !== bundle) return { ok: false, why: 'the node\'s page hashes are not a line of the signed sums', path: 'PAGE-SHA256SUMS', expected: sumsLine(sums, 'PAGE-SHA256SUMS'), got: bundle };
  let files; try { files = parseList(hashes); } catch (e) { return { ok: false, why: e.message }; }
  // kanban #4795: the version the bar shows as verified is the signed pointer's (a line of the signed sums naming this bundle) or none -
  // never the node's unsigned /release/running word (a rolled-back node naming the newest version, or free text in the trusted bar); the
  // light path reads the pointer too
  const version = testBuild ? null : await signedVersion(await get(`${base}/release/pointer?publisher=${p.id}`, { ms }), sums, bundle);
  // `light` (kanban #4531, the testnet page's own pick): the signed release and its list only - the files are fetched for the one node chosen
  if (light) return { ok: true, light: true, base, bundle, files, testBuild, verified: 0, listText: dec.decode(hashes), releaseId, sumsText: dec.decode(sums), sigsText: dec.decode(sigs),
    release: { version, publisherId: p.id, publisherName: p.name, ...(testBuild ? { testBuild: true } : {}) }, trust };
  let done = new Set(); try { done = new Set(JSON.parse(store.get(VERIFIED_KEY) || '[]')); } catch { done = new Set(); }
  // THE FILES, 8 AT A TIME (kanban #4531: one by one took ~10 s for 50 files): each fetched from the node and hashed; a wrong one ends it
  const todo = [...files].filter(([path]) => !path.startsWith('legacy/'));
  let verified = 0, bad = null;
  onStep(`verifying release files 0/${todo.length}`, 0, todo.length);
  await inPool(todo, 8, async ([path, want]) => {
    if (bad) return;
    if (done.has(`${want.sha256}:${want.size}`)) { verified++; onStep(`verifying release files ${verified}/${todo.length} - ${path}`, verified, todo.length); return; }   // verified under the same hash before: not fetched again
    // kanban #4568: never far past its signed size - kanban #4894: up to 64 KiB past it, so a short foreign file is hashed and its signature kept
    const a = await getWithHeader(`${base}/app/${bundle}/${path.split('/').map(encodeURIComponent).join('/')}`, 'x-arena-served', { ms: 60000, most: want.size + EVIDENCE_SLACK });
    const b = a.bytes;
    const got = b ? await sha256(b) : null;
    // kanban #4894: the node's signature over this answer, by the key picked; none (or a bad one) and the file is refused
    let origin = null; try { origin = new URL(base).origin; } catch { origin = null; }
    const signed = !b ? { ok: false, why: 'no answer' } : !/^[0-9a-f]{64}$/.test(String(node.node || '')) ? { ok: false, why: 'this page knows no key for that node' }
      : servedFileStands(a.fileHeader, { origin, path: `/app/${bundle}/${path}`, bodyHash: got, node: node.node, nowMs: Date.now(), verify: verifyBip340 });
    if (b && !signed.ok && SIGNED_FILES_REQUIRED) { if (!bad) bad = { ok: false, why: `the node did not sign a file of its page (${signed.why})`, path, expected: want.sha256, got }; return; }
    // the release it signs under is the one it serves at /release/sums (read just now) - a node saying "another release" is refused here
    if (b && signed.ok && signed.tuple.releaseId !== releaseId && b.length === want.size && got === want.sha256) { if (!bad) bad = { ok: false, why: 'the node signed a file of its page under another release than the one it serves', path, expected: want.sha256, got }; return; }
    if (!b || b.length !== want.size || got !== want.sha256) {
      // SERVED_FOREIGN_FILE (kanban #4894): the signed tuple and the public release files, nothing else
      const servedFile = b && signed.ok ? { tuple: signed.tuple, sums: dec.decode(sums), sigs: dec.decode(sigs), pageHashes: dec.decode(hashes) } : null;
      // A SIGNED WRONG ANSWER IS EVIDENCE (ruling 12713 Q5, §25B.7): the node's own serving header over a body the release does not list, posted
      // to the census seats, who check it themselves; an answer without that header proves nothing and is not sent - the node is only skipped
      const proof = b && a.header ? { header: a.header, path, bodyHash: got, sums: dec.decode(sums), sigs: dec.decode(sigs), pageHashes: dec.decode(hashes) } : null;
      if (!bad) bad = { ok: false, why: b ? 'a file of the node\'s page is not the one the signed list names' : 'the node did not serve a file of its page', path, expected: want.sha256, got, proof, ...(servedFile ? { servedFile } : {}) };
      return;
    }
    done.add(`${want.sha256}:${want.size}`); verified++;
    onStep(`verifying release files ${verified}/${todo.length} - ${path}`, verified, todo.length);
  });
  if (bad) return bad;
  store.set(VERIFIED_KEY, JSON.stringify([...done].slice(-4096)));
  return { ok: true, base, bundle, release: { version, publisherId: p.id, publisherName: p.name, ...(testBuild ? { testBuild: true } : {}) }, trust, verified, files, listText: dec.decode(hashes),   // kanban #4708: the list the node's guard is given
    releaseId, sumsText: dec.decode(sums), sigsText: dec.decode(sigs) };   // kanban #4894: what the guard holds signatures to and keeps as evidence
}

// the wallet's data, kept at this page's origin, encrypted under a key from the seed, one namespace per wallet (§24C.3 (B) 7)
async function frameStore(seed) {
  const raw = await crypto.subtle.importKey('raw', seed, 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode('ARENA/v1/FrameStore') }, raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const ns = `arena.vault.${(await sha256(new Uint8Array([...enc.encode('ARENA/v1/FrameStoreId'), ...seed]))).slice(0, 16)}.`;
  const okKey = (k) => typeof k === 'string' && k.length > 0 && k.length <= 128;
  return {
    async get(k) { if (!okKey(k)) return null; const v = store.get(ns + k); if (!v) return null; try { const b = fromB64(v); return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12), additionalData: enc.encode(ns + k) }, key, b.subarray(12))); } catch { return null; } },
    async put(k, value) { if (!okKey(k) || typeof value !== 'string' || value.length > 1048576) return false; const iv = crypto.getRandomValues(new Uint8Array(12)); const c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(ns + k) }, key, enc.encode(value))); return store.set(ns + k, toB64(new Uint8Array([...iv, ...c]))); },
    del(k) { if (okKey(k)) store.del(ns + k); return true; },
  };
}

// ONE WALLET, ONE FRAMED APP (kanban #4415, follow-up of #4406): the app's frame has an opaque origin, so its own one-tab-per-phrase guard
// (#1164: navigator.locks + the arena.seed.held.* heartbeats) guards nothing across frames - two tabs of this page on one wallet would run
// two apps, each with the wallet's keys in its own memory, and could spend the same e-cash note twice. This page holds the wallet's lock at
// its own origin before it frames the app and for as long as the frame runs; a second tab of the same wallet is told so and waits (the
// lock comes free when the first tab signs out, leaves for a round or closes). Where Web Locks cannot be had (a local copy opened as a
// file), a heartbeat in this page's storage stands in: 'arena.wallet.held.<id>', refreshed every 4 s, another tab's under 12 s old holds.
export const WALLET_BUSY = 'This wallet is open in another tab. It opens here when that tab signs out or closes.';
export async function walletLockName(seed) {
  return `arena.wallet.${(await sha256(new Uint8Array([...enc.encode('ARENA/v1/WalletLockId'), ...seed]))).slice(0, 16)}`;
}
const HELD_FRESH_MS = 12000, HELD_BEAT_MS = 4000;
const navLocks = () => (typeof navigator !== 'undefined' && navigator && navigator.locks && typeof navigator.locks.request === 'function' ? navigator.locks : null);
// -> { ok: true, release(), waited } once this tab holds the wallet; { ok: false, why } when stopped (signal) before it did
export async function holdWallet(seed, { locks = navLocks(), kept = store, onBusy = () => {}, signal = null, now = () => Date.now(),
  timers = { setInterval: (f, ms) => setInterval(f, ms), clearInterval: (i) => clearInterval(i), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) },
  tab = hex(crypto.getRandomValues(new Uint8Array(8))) } = {}) {
  const name = await walletLockName(seed);
  if (signal && signal.aborted) return { ok: false, why: 'stopped' };
  if (locks) {
    let release; const held = new Promise((r) => { release = r; });
    let got;
    try {
      got = await new Promise((resolve, reject) => {
        locks.request(name, { mode: 'exclusive', ifAvailable: true }, (lock) => { resolve(!!lock); return lock ? held : null; }).catch(reject);
      });
    } catch { got = null; }   // no locks here (an opaque origin): the heartbeat below
    if (got === true) return { ok: true, name, release, waited: false };
    if (got === false) {
      onBusy();
      try {
        await new Promise((resolve, reject) => {
          locks.request(name, signal ? { mode: 'exclusive', signal } : { mode: 'exclusive' }, () => { resolve(); return held; }).catch(reject);
        });
      } catch { return { ok: false, why: 'stopped' }; }
      if (signal && signal.aborted) { release(); return { ok: false, why: 'stopped' }; }
      return { ok: true, name, release, waited: true };
    }
  }
  const key = `arena.wallet.held.${name.slice('arena.wallet.'.length)}`;
  const other = () => { let h = null; try { h = JSON.parse(kept.get(key) || 'null'); } catch { h = null; } return !!(h && h.tab !== tab && now() - Number(h.at) < HELD_FRESH_MS); };
  let waited = false;
  for (;;) {
    if (signal && signal.aborted) return { ok: false, why: 'stopped' };
    if (!other()) {
      kept.set(key, JSON.stringify({ tab, at: now() }));
      await timers.sleep(300);   // two tabs that wrote at once: the one whose word stands holds it
      if (!other()) break;
    }
    if (!waited) { waited = true; onBusy(); }
    await timers.sleep(2000);
  }
  const beat = timers.setInterval(() => kept.set(key, JSON.stringify({ tab, at: now() })), HELD_BEAT_MS);
  let done = false;
  const release = () => {
    if (done) return; done = true; timers.clearInterval(beat);
    let h = null; try { h = JSON.parse(kept.get(key) || 'null'); } catch { h = null; }
    if (h && h.tab === tab) kept.del(key);
  };
  if (typeof addEventListener === 'function') addEventListener('pagehide', release);
  return { ok: true, name, release, waited };
}

function startLogin() {
  const localOk = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) || location.protocol === 'file:';
  // kanban #7064: a chain counts only when a node this page knows holds it - its built-in nodes and those it kept after a checked census
  let keptNodes = []; try { keptNodes = JSON.parse(store.get(NODES_KEY) || '[]'); } catch { keptNodes = []; }
  setKnownSources(keptNodes, { local: localOk });
  $('trust').textContent = TRUST_SENTENCE;
  $('limit').textContent = PEERS_LIMIT;
  $('where').textContent = `This page: ${location.protocol === 'file:' ? 'a local file' : location.origin}`;
  const refusal = secretRefusal(location, { top: window.top === window });
  // kanban #4531 (the owner 2026-12-13): the node list's state line is behind an info sign
  const say = (id, t) => { $(id).textContent = t; if (id === 'nodes-state' && $('nodes-info')) $('nodes-info').dataset.tip = t; };
  // AN INFO SIGN IS A BUTTON (kanban #4531, the owner on a phone): a tap (or Enter / Space) opens its text in one small box under it; a tap
  // elsewhere or Escape closes it. A sign inside a tappable row does not pick the row.
  const tipBox = $('tip');
  let tipFor = null;
  const tipClose = () => { if (!tipBox) return; tipBox.className = 'hidden'; if (tipFor) tipFor.setAttribute('aria-expanded', 'false'); tipFor = null; };
  const tipOpen = (b) => {
    if (!tipBox) return;
    if (tipFor === b) { tipClose(); return; }
    tipClose(); tipFor = b; b.setAttribute('aria-expanded', 'true');
    tipBox.textContent = b.dataset.tip || ''; tipBox.className = '';
    const r = b.getBoundingClientRect(), w = Math.min(300, document.documentElement.clientWidth - 24);
    tipBox.style.width = `${w}px`;
    tipBox.style.left = `${Math.max(12, Math.min(r.left + window.scrollX - w / 2, document.documentElement.clientWidth - w - 12))}px`;
    tipBox.style.top = `${r.bottom + window.scrollY + 8}px`;
  };
  document.addEventListener('click', (e) => {
    const b = e.target && e.target.closest ? e.target.closest('button.info') : null;
    if (b) { e.preventDefault(); e.stopPropagation(); tipOpen(b); return; }
    if (tipFor && !(tipBox && tipBox.contains(e.target))) tipClose();
  }, true);
  // iOS Safari sends no click for a tap on text that is not a control: the outside tap is read as it starts
  document.addEventListener('pointerdown', (e) => { if (tipFor && !(e.target && e.target.closest && (e.target.closest('button.info') || (tipBox && tipBox.contains(e.target))))) tipClose(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') tipClose(); });
  let closeMyWords = () => {}; let paintMyWords = () => {};   // kanban #8435: set below; the words seen again never stay behind a step the player left
  const show = (id) => { if (id !== 'nodes-step') closeMyWords(); paintMyWords(); for (const s of ['publisher-step', 'nodes-step', 'signin-step', 'app-step']) $(s).className = s === id ? 'step card' : 'hidden'; if (id === 'app-step') $('app-step').className = 'step'; $('how-general').className = id === 'nodes-step' || id === 'signin-step' ? 'card how' : 'card how hidden'; };   // kanban #4531 (owner 2026-12-13): the general explainer only beside the node list and the sign-in
  // THE PROGRESS BAR (kanban #4531, owner: "mach eine progress bar und er soll sagen was er gerade macht")
  // THE BREADCRUMB (kanban #4531, owner: "ein Breadcrumb was gerade passiert"): Find node > Check software > Sign in > Lobby, the current one
  // highlighted, the ones before it checked
  // the Bitcoin Arena mark (arena-mark-80.webp), inside this file: the page loads nothing from anywhere (#3998)
  $('logo').src = LOGO_DATA;
  const crumb = (at) => { const order = ['trust', 'find', 'check', 'signin', 'lobby'], k = order.indexOf(at); order.forEach((x, i) => { $(`bc-${x}`).className = i < k ? 'done' : i === k ? 'now' : ''; }); };
  // a done step of the breadcrumb is a way back (owner 2026-12-14: "man kann auf den Breadcrumb klicken, z.B. auf Trust, dann komm ich zurück"):
  // Trust asks again (the kept trust is forgotten), Find node opens the node list, Check and Sign in start this node's check again
  const crumbBack = { trust: () => { store.del(TRUSTED_KEY); location.reload(); }, find: () => changeNode(), check: () => location.reload(), signin: () => location.reload() };
  for (const x of Object.keys(crumbBack)) {
    const el = $(`bc-${x}`); if (!el) continue;
    el.setAttribute('role', 'link'); el.tabIndex = 0;
    const go = () => { if (el.className === 'done') crumbBack[x](); };
    el.onclick = go; el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } };
  }
  const progress = (pct, text) => { if (pct === null) { $('progress').className = 'hidden'; return; } $('progress').className = 'progress card'; $('progress-fill').style.width = `${Math.max(3, Math.min(100, pct))}%`; say('progress-text', text); };
  let listNetwork = null;
  const verifiedAt = new Map();   // kanban #4532: node hex -> the https address its key was verified at, from the node list
  let federationAhead = () => {};   // kanban #5989: set below, called once the census is checked
  let censusKeys = null;   // kanban #4861 (prepub K-04): the node keys of the census this page checked against the chain - only they are sync servers
  const onTestnet = () => listNetwork === TESTNET_DEV.network;
  const choosing = new URLSearchParams(location.search).get('choose') === '1';
  const hostName = (e) => { try { return new URL(e).hostname; } catch { return String(e); } };
  // kanban #5186: what a player reads names a node by its short name (as the node bar does), never its full host
  const nodeName = (e) => hostName(e).split('.')[0];
  let picked = null, checked = null, seed = null, frame = null, link = null, fstore = null, held = null, waiting = null;
  // THE REMEMBERED LOGIN AND THE WALLET CONNECTION (kanban #4887): `nwc` the player's Nostr Wallet Connect link for this sign-in (typed, or
  // restored from the wallet backup on the nodes); the remembered login opened at once, unless this visit is a log out (?logout=1)
  let nwc = null;
  // THE START GRANT (kanban #4888, the owner 2026-12-13: "Prüfe auch den Faucet mit 3000 sats nach jedem neuen Wallet"): a wallet made here is new - the
  // lobby asks the faucet's welcome for it (arena.welcome.pending), which it did only for wallets made in the lobby itself
  let justCreated = false;
  // THE WALLET THIS PAGE HAS JUST MADE (kanban #6019), when: marked in the first hand-over, once - gone with a reload, and never for typed-in words or a wallet found again. A page left
  // open longer than a quarter of an hour marks nothing
  let newWalletMs = 0, seedMade = null, madeAgain = false;
  // the mark belongs to the wallet it was set for: a create of another one that ends while this one signs in says nothing about this one (kanban #5414)
  const madeNow = (w) => newWalletMs > 0 && !!seedMade && !!w && hex(seedMade) === hex(w);
  const takeNewWallet = (w) => { if (!madeNow(w)) return {}; const at = newWalletMs, now = Date.now(), again = madeAgain; newWalletMs = 0; return !again && now >= at && now - at < 900000 ? { made: now } : {}; };
  const rememberKv = (() => { try { return idbKv(); } catch { return null; } })();
  // kanban #4894: the evidence book - what this page or a node's guard caught, reported until a seat holds it, resumed at every visit
  const evidence = createEvidenceBook({ kv: (() => { try { return evidenceKv(); } catch { return null; } })() });
  const evidenceSeats = () => { try { return (JSON.parse(store.get(NODES_KEY) || '[]') || []).map((x) => { try { return nodeBase(x.endpoint); } catch { return null; } }).filter(Boolean); } catch { return []; } };
  const reportServed = (item) => evidence.add(item).then(() => evidence.report(item, evidenceSeats())).catch(() => null);
  // A GUARD'S CATCH, HANDED BACK (#arena-evidence=<json> on the guard's stop page link): kept and reported here, on the trusted origin
  if (location.hash.indexOf('#arena-evidence=') === 0) {
    try { const got = JSON.parse(decodeURIComponent(location.hash.slice('#arena-evidence='.length))); if (got && got.tuple && typeof got.tuple.sig === 'string') { reportServed(got); setTimeout(() => { try { say('notice', SERVED_FILE_NOTICE); $('notice').className = 'notice bad'; } catch { /* no notice line */ } }, 0); } } catch { /* not one */ }
    try { history.replaceState(null, '', location.pathname + location.search); } catch { /* kept in the address */ }
  }
  evidence.resume(evidenceSeats()).catch(() => null);
  const loggingOut = new URLSearchParams(location.search).get('logout') === '1';
  // kanban #8110: a log out forgets the remembered login AND the wallet page's kept one, then takes the word out of the address
  const rememberedP = loggingOut ? logoutArrives({ search: location.search, kvs: [() => rememberKv, () => idbKv({ db: 'arena-wallet-frame' })], forget: forgetLogin, history, location }).then(() => null) : !rememberKv ? Promise.resolve(null) : recallLogin(rememberKv);
  // THE WAY HOME (kanban #4887, the owner 2026-12-13): a return visit with a kept node and a remembered login checks that node (its ping and
  // release check) and goes straight to its /site/ - no list, no form; a node that does not answer within HOME_WAIT_MS gets a red card
  let homeRun = false;
  // kanban #8415: the node picked and checked goes to the wallet with the listed ones; one whose guard files failed (goNodeSite) does not
  const unsafe = new Set(), walletNodes = () => nodesForWallet(verifiedAt, checked && picked && !unsafe.has(picked.endpoint) ? picked : null);
  const HOME_WAIT_MS = 3000;
  // A CONFIRMATION WINDOW (kanban #4501, RULED comment 13888): opened by a hosted game as ?confirm=<round>; the PIN unlocks this window's wallet and is the
  // proof the player is here; with the game page gone nothing is asked (point 6)
  const confirmRound = confirmOfSearch(location.search), askers = new Set();
  // kanban #4530; #4813: the same page hosted elsewhere (arena-verify.github.io) is told it is the testnet page by ?net=testnet - still only a
  // census checked against the chain as testnet4's lets a testnet test build pass
  // the test network's page, asked once before `auto` changes: only there may a census kept from a visit of that page count (kanban #7431)
  const testnetPage = /(^|[.-])testnet[.-]/.test(location.hostname) || new URLSearchParams(location.search).get('net') === 'testnet';
  let auto = testnetPage && !confirmRound;
  // THE WALLET FRAME (kanban #4895, verify-pocket.js; on testnet only for ?pocket=1 - #7592): the wallet sealed into the hand-over under a key in this origin's
  // cookie, so the frame inside the node's page opens it in the same tab; ?pair=1 is the pairing popup where the browser refuses storage access
  let ownWallet = null;   // kanban #6019: the remembered login, for this origin's own wallet page alone (below)
  const pocketAsked = new URLSearchParams(location.search).get('pocket') === '1', pocketSaid = pocketWord({ curve: pageCurve });
  const stage = createStage({ win: window });   // the lobby in a frame of this page (kanban #5414)
  const pocket = installPocket(   // kanban #5090: imported, always a function; `pocket` is startLogin's own const
    { win: window, on: pocketFlag({ search: location.search, store, testnet: auto }),
    way: stageWay(window) ? 'stage' : 'move',   // kanban #5414: Safari and the like frame the lobby
    pairing: () => (seed || ownWallet ? { seedHex: hex(seed || ownWallet.seed), nwc, nodes: walletNodes(), ...(ownWallet ? { federation: ownWallet.federation, before: ownWallet.before } : {}) } : null) });
  if (/[?&]pocket=/.test(location.search)) { try { history.replaceState(null, '', location.pathname + withoutPocket(location.search) + location.hash); } catch { /* the address keeps it for this visit */ } }   // kanban #6937
  // THE ROOT IS THE LOGIN PAGE (kanban #4531, the owner 2026-12-13: arena-verify.github.io/ showed a white "Open your login page"): with no
  // frame (the redirect to the node's guarded /site/, the default here) the app never runs from this page's directory, so only arena-client.js
  // there - which this page itself loads - is held to the node's release; the directory's index.html may then forward to this page. Framed
  // (?redirect=0) both are checked, as before.
  const ownFiles = () => (auto && new URLSearchParams(location.search).get('redirect') !== '0' && typeof navigator !== 'undefined' && 'serviceWorker' in navigator ? ['arena-client.js'] : ['index.html', 'arena-client.js']);
  if (auto) for (const f of ownFiles()) ownFile(new URL(f, location.href).href);   // kanban #4531: read while the nodes are found
  const back = confirmRound ? null : returnedOfSearch(location.search);   // kanban #4506 (4): the way back, handed to the frame in the boot
  if (confirmRound && !window.opener) say('returned', 'The game page that asked for this confirmation is closed. Nothing is signed here: go back to the game and ask again.');
  else if (confirmRound) say('returned', 'Enter your PIN to confirm this stake.');

  // TRUST THIS LOGIN PAGE? (kanban #4531, the owner 2026-12-13): on a first visit, and again whenever this page's bytes change, a card shows
  // the page's own SHA-256 (the bytes this origin serves at this address), whether FINGERPRINTS.md beside it is signed by release key 2 and
  // names that checksum, and where to compare it on GitHub. A changed page could show any value here - the card says to compare on GitHub.
  const trustThisPage = async () => {
    const card = $('trust-step'); if (!card) return;
    let own = ''; try { const r = await fetch(location.pathname, { cache: 'no-store' }); own = r.ok ? await sha256(new Uint8Array(await r.arrayBuffer())) : ''; } catch { own = ''; }
    if (own) { say('foot-fp', `${own.slice(0, 16)}\u2026`); }
    let kept = ''; try { kept = store.get(TRUSTED_KEY) || ''; } catch { kept = ''; }
    if (!own || kept === own) return;
    say('trust-sum', own); crumb('trust');
    let signed = null;
    try {
      const [fp, sigs] = await Promise.all([fetch(new URL('FINGERPRINTS.md', location.href), { cache: 'no-store' }), fetch(new URL('FINGERPRINTS.md.sigs', location.href), { cache: 'no-store' })]);
      if (fp.ok && sigs.ok) {
        const bytes = new Uint8Array(await fp.arrayBuffer()), text = new TextDecoder().decode(bytes);
        const key = TESTNET_DEV.keys[0];
        const line = (await sigs.text()).split('\n').map((l) => l.trim().split(/\s+/)).find((x) => x.length === 2 && x[0].toLowerCase() === key);
        const ok = !!line && await ed25519Ok(key, line[1], bytes);
        const listed = new RegExp(`^${own}\\s+(login|verify)\\.html$`, 'm').test(text);
        signed = { ok, listed, key };
      }
    } catch { signed = null; }
    // kanban #4531 (owner 2026-12-13): "\u2713 Signed by Bitcoin Arena (release key 7ef3d6e6\u2026)", the key a link to its line in FINGERPRINTS.md on GitHub
    const keyLink = () => el('a', { href: `${FINGERPRINTS_GITHUB}#:~:text=${signed.key}`, target: '_blank', rel: 'noopener noreferrer', text: `release key ${signed.key.slice(0, 8)}\u2026` });
    $('trust-signer').replaceChildren(...(!signed || !signed.ok ? ['\u2717 Not signed - do not continue']
      : signed.listed ? ['\u2713 Signed by Bitcoin Arena (', keyLink(), ')'] : ['\u2717 Signed by Bitcoin Arena (', keyLink(), '), but this checksum is NOT listed - do not continue']));
    $('trust-signer').className = signed && signed.ok && signed.listed ? 'good' : 'bad';
    card.className = 'step card'; $('trust-explain').className = '';
    $('trust-copy').onclick = async () => { try { await navigator.clipboard.writeText(own); say('trust-copied', 'Copied.'); } catch { say('trust-copied', 'Select it and copy.'); } };
    await new Promise((res) => { $('trust-yes').onclick = () => { try { store.set(TRUSTED_KEY, own); } catch { /* asked again next time */ } card.className = 'hidden'; $('trust-explain').className = 'hidden'; res(); }; });
  };
  // 1. the first-run question
  const askPublisher = async () => {
    show('publisher-step');
    const id = await publisherIdOf(BUILT_IN.genesis);
    say('publisher-built-in', `${BUILT_IN.name} (${id.slice(0, 16)})`);
    $('publisher-yes').onclick = async () => { await trustPublishers([BUILT_IN]); listNodes(); };
    $('publisher-add').onclick = async () => {
      const r = await parsePublisherString($('publisher-string').value);
      if (!r.ok) { say('publisher-why', r.why); return; }
      await trustPublishers([r.publisher]); listNodes();
    };
  };
  // 2. the node list
  const listNodes = async () => {
    if (auto) show(null); else show('nodes-step');
    crumb('find');
    say('nodes-state', 'Finding nodes…');
    const extra = new URLSearchParams(location.search).getAll('node');
    const t0 = Date.now();
    progress(2, 'Finding nodes…');
    const r = await buildNodeList({ extra, localOk, budgetMs: auto ? 3000 : 0, skipQuick: auto, onStep: (t, p) => progress(auto ? Math.round(p * 0.75) : p, `${t[0].toUpperCase()}${t.slice(1)}…`) });
    console.log(`[arena] node list in ${Date.now() - t0} ms`);
    listNetwork = r.chain.ok && r.chain.network ? r.chain.network : null;   // kanban #4507: a testnet test build only on a checked testnet4 census
    if (r.chain.ok && r.chain.keys) censusKeys = r.chain.keys;   // kanban #4861
    for (const n of [...r.listed, ...r.apart]) if (n.node && n.endpoint && !verifiedAt.has(n.node)) verifiedAt.set(n.node, n.endpoint);
    const row = (n) => {
      const b = el('button', { type: 'button', cls: 'pick use', text: 'Use this server' });
      b.onclick = () => pick(n);
      return el('li', { cls: 'node', 'data-node': n.node }, el('div', { cls: 'sw mute', text: '' }),
        el('div', {}, el('strong', { text: n.node.slice(0, 8) }), el('span', { cls: 'mute', text: ' key, verified at ' }), el('code', { text: n.endpoint })),
        el('div', { cls: 'mute', text: `operator ${n.operatorId || '(none named)'} · release ${n.release && n.release.version ? n.release.version : '?'} (its word)` }),
        el('div', { cls: `page ${n.page.state.replace(/ /g, '-')}`, text: `${pageStateLine(n.page)} (verified from ${n.page.checkers || 0} checks)` }), b);
    };
    $('nodes').replaceChildren(...r.listed.map(row));
    $('nodes-apart').replaceChildren(...r.apart.map(row));
    $('apart-head').className = r.apart.length ? '' : 'hidden';
    say('nodes-state', r.listed.length + r.apart.length ? `${r.listed.length + r.apart.length} node(s), in a random order drawn for this visit. None is ranked or recommended. ${r.chain.ok ? `The list was checked against the Bitcoin chain at block ${r.chain.height}.` : NOT_CHAIN_CHECKED}` : 'No node answered. Enter a node\'s address.');
    // THE TESTNET PAGE (kanban #4530, owner 2026-12-11 "erst eine auswaehlen lassen und dann speichern und jederzeit die Moeglichkeit haben sie
    // zu wechseln"): the node the player chose before is gone to straight away - fully checked again, with the progress bar; without one, or
    // when it fails, the list, each node's software checked in the background and the first that passes marked as suggested
    if (auto && onTestnet() && r.chain.ok) {
      let chosen = null; try { chosen = JSON.parse(store.get(CHOSEN_KEY) || 'null'); } catch { chosen = null; }
      const n = chosen && !choosing ? [...r.listed, ...r.apart].find((x) => x.node === chosen.node) : null;
      if (n) { if (await goChosen(n)) return; say('auto-state', `Your node ${nodeName(n.endpoint)} did not pass the check just now - choose a node.`); }
      progress(null); show('nodes-step'); crumb('find');
      say('nodes-state', `${r.listed.length} node(s) checked against the chain at height ${r.chain.height}, in a random order drawn for this visit. Their software is checked now; the first that passes is marked as suggested. Your choice is kept in this browser; "Change node" is always at the top.`);
      softwareOf(r.listed);
      return;
    }
    progress(null); auto = false; show('nodes-step');
  };
  $('address-go').onclick = async () => { const a = $('address').value.trim(); if (!a) return; const f = await nodeFacts({ endpoint: a }, { localOk }); if (!f) { say('nodes-state', 'That address did not answer as a node.'); return; } pick({ ...f, page: { state: STATE.NOT_CHECKED, checkers: 0 } }); };
  // 3. the pick, checked
  const pick = async (n, { held: holdForm = false } = {}) => {
    picked = n; checked = null;
    show('signin-step'); crumb('check');
    say('signin-state', ''); $('signin-form').className = 'hidden'; $('bar').className = 'hidden';
    const c = await checkPick(n, { localOk, network: listNetwork, onStep: (s) => say('check-step', s) });
    say('check-step', '');
    if (!c.ok) {
      say('signin-state', `Stopped: ${c.why}${c.path ? ` - ${c.path}: expected ${String(c.expected).slice(0, 16)}…, got ${String(c.got || 'nothing').slice(0, 16)}…` : ''}. No name or PIN is taken. Choose another node.`);
      $('signin-state').className = 'bad';
      if (c.proof || c.servedFile) {
        let seats = []; try { seats = (JSON.parse(store.get(NODES_KEY) || '[]') || []).map((x) => x.endpoint).filter((e) => e && e !== n.endpoint); } catch { seats = []; }
        const took = c.proof ? await postProof(c.proof, seats) : 0;
        // kanban #4894: the signed tuple as SERVED_FOREIGN_FILE evidence - kept, reported at once to several seats, retried until one holds it
        if (c.servedFile) { reportServed(c.servedFile); say('check-step', SERVED_FILE_NOTICE); }
        else say('check-step', `The node's signed wrong answer was handed to ${took} other node(s) as a proof.`);
      }
      return false;
    }
    // ON THE TESTNET PAGE a node must also run THIS page's release before its sign-in (kanban #4531: a node marked "runs another release"
    // was still clickable, signed in, and failed only at the lobby)
    if (auto) {
      const own = await checkOwnDirectory(new Map(ownFiles().filter((f) => c.files.has(f)).map((f) => [f, c.files.get(f)])), location.href);
      if (!own.ok) { show('app-step'); launchError(n, own); return false; }
    }
    return applyPick(n, c, { holdForm });
  };
  const applyPick = (n, c, { holdForm = false } = {}) => {
    picked = n; checked = c; unsafe.delete(n.endpoint);
    { const h = $('home-offline'); if (h) h.className = 'hidden'; }   // kanban #4887: the offline card goes once another node is picked
    if (auto && onTestnet()) store.set(CHOSEN_KEY, JSON.stringify({ node: n.node, endpoint: n.endpoint }));   // kanban #4530: kept for the next visit
    show('signin-step'); say('check-step', ''); say('signin-state', '');
    crumb('signin');
    // 4. the bar, outside the app, for as long as it runs
    // IN PLAIN WORDS (kanban #4531, owner: "operator 2of2 versteht auch keiner"): the node's host, who runs it, what software it runs; the ids
    // under "details". The operator id is what the node's app-config names (our seats: "2of2", a label, not a name) - never shown as a name
    say('bar-node', hostName(n.endpoint).split('.')[0]);
    say('bar-operator', operatorLabel(n.operatorId));
    // kanban #4531 (the owner 2026-12-13: the old badge text read as a contradiction): what was checked, plainly
    say('bar-release', c.release.testBuild ? '\u2713 Test build, files verified' : `\u2713 Release ${c.release.version || ''}, files verified`.replace('  ', ' '));   // kanban #4795
    say('bar-files', `${c.verified} files verified`); $('bar-test').className = c.release.testBuild ? 'testb' : 'hidden';
    say('bar-detail', `${/^[0-9a-f]{64}$/i.test(String(n.operatorId || '')) ? `operator key ${String(n.operatorId).slice(0, 16)} · ` : ''}signed by ${c.release.publisherName} · page bundle ${String(c.bundle || '').slice(0, 16)} · ${n.endpoint}`);
    say('bar-time', new Date().toISOString().replace('T', ' ').slice(0, 19) + 'Z');
    $('bar').className = 'bar';
    if (refusal) { say('signin-state', refusal); $('signin-state').className = 'bad'; return true; }
    $('signin-state').className = '';
    if (!holdForm && !homeRun) $('signin-form').className = '';
    if (!confirmRound) rememberedSignIn(n);
    return true;
  };
  // SIGNED IN BEFORE ON THIS DEVICE (kanban #4887): the remembered login opens the wallet without asking - the node was checked as always
  const rememberedSignIn = async (n) => {
    const r = await rememberedP;
    if (!r || seed || picked !== n) return;
    nwc = r.nwc;
    signed(r.seed, 'Signed in - remembered on this device. Log out to forget it.');
  };
  // LOG OUT (kanban #4887): the remembered login forgotten here; the node's own copy (its /site/ keeps the wallet and the connection) is
  // cleared by its registrar, which comes back here with ?logout=1 - only a node whose registrar knows the log out is sent there
  let nostrIn = null;   // "Login with Nostr" (kanban #7855): ended by a log-out, a node change and any other login
  const logOut = async () => {
    if (nostrIn) nostrIn.close();
    if (rememberKv) await forgetLogin(rememberKv);
    try { await forgetLogin(idbKv({ db: 'arena-wallet-frame' })); } catch { /* the wallet page kept none here (kanban #5414) */ }
    seed = null; nwc = null; ownWallet = null;
    const q = new URLSearchParams(location.search); q.set('logout', '1'); q.delete('returned'); q.delete('via');
    const here = `${location.origin}${location.pathname}?${q.toString()}`;
    let n = picked; if (!n) { try { n = JSON.parse(store.get(CHOSEN_KEY) || 'null'); } catch { n = null; } }
    const base = n && n.endpoint ? String(n.endpoint).replace(/\/+$/, '') : null;
    if (base) {
      try { const r = await fetch(`${base}/site/verify-sw.html`, { cache: 'no-store', signal: AbortSignal.timeout(5000) }); const text = r.ok ? await r.text() : '';
        if (text.includes('#arena-logout=')) { toNode(`${base}/site/verify-sw.html#arena-logout=${encodeURIComponent(here)}`); return; } } catch { /* not reachable: this page only */ }
    }
    location.assign(here);
  };
  for (const id of ['bar-logout', 'nodes-logout']) { const b = $(id); if (b) b.onclick = logOut; }
  rememberedP.then((r) => { for (const id of ['bar-logout', 'nodes-logout']) { const b = $(id); if (b) b.className = r ? 'change' : 'hidden'; } });
  // MY WALLET (kanban #6019): this origin's own wallet page in a tab of its own - balance, withdraw, the full read. It asks this page for the login as the frames do;
  // the federation is picked after the tap, so it is handed over then. Nothing of it goes to a node
  const showMyWallet = (r) => {
    const b = $('my-wallet'); if (!b) return;
    b.className = 'hidden';
    b.onclick = async () => {
      const w = window.open(new URL('wallet.html', location.href).href, '_blank');
      if (!w) { say('my-wallet-state', 'Your browser blocked the new tab.'); return; }
      say('my-wallet-state', 'Opening\u2026');
      const federation = await federationForHandover([...verifiedAt.values()]).catch(() => null);
      const at = keptFederation({ store, print: (await sha256(r.seed)).slice(0, 16), pick: federation, open: fedsRead, idOf: inviteFederationId, takes: takesDeposits });   // kanban #7202: where his sats are
      const fed = at.federation || fedHeld;   // none named just now: the one this wallet had (kanban #7094)
      if (!fed) { w.close(); say('my-wallet-state', 'No node named the wallet\'s federation yet. Try again in a moment.'); return; }
      ownWallet = { seed: r.seed, federation: fed, before: at.before }; say('my-wallet-state', '');   // both: it opens in the old one and goes on once that is empty
      try { w.postMessage(pairedMessage({ seedHex: hex(r.seed), nwc: r.nwc || null, nodes: walletNodes(), federation: ownWallet.federation, before: ownWallet.before }), location.origin); } catch { /* it asks by itself once it has loaded */ }
    };
    // only for a wallet that runs on a pocket: another one's sats are moved by the copy at its node, which tells nobody (kanban #5414)
    if (r && pocket && pocket.on) sha256(r.seed).then((h) => { if (pocketForWallet({ asked: pocketAsked, runs: runsOf(store.get(POCKET_RUNS_KEY + h.slice(0, 16))), relay: 'none' })) { b.className = 'link'; if (!pocketAsked) pocketSaid.tell(r.seed).catch(() => { /* at the next load */ }); } }).catch(() => { /* not shown */ });
  };
  rememberedP.then(showMyWallet, () => {});
  // WHAT IS KNOWN OF A WALLET'S WORDS (#8435), seed hex -> { entropy (32 hex or null), derived }: from a wallet made, 12 words typed, the Nostr
  // answer, the sign-in by name and the remembered record. In memory only; the entropy is as secret as the seed
  const wordsKnown = new Map();
  const knowWords = (s, { entropy = null, derived = false } = {}) => { const had = wordsKnown.get(hex(s)) || {}; wordsKnown.set(hex(s), { entropy: wordsFor(s, entropy) ? entropy : had.entropy || null, derived: !!(derived || had.derived) }); };
  // what is known of `s`, with the entropy of 12 words made in this visit
  const knownOf = (s) => {
    const k = wordsKnown.get(hex(s)) || {}, made = wordsMade.get(hex(s));
    const p = !k.entropy && made ? seedFromPhrase(made) : null;
    return p && p.ok && p.entropy && hex(p.seed) === hex(s) ? { ...k, entropy: hex(p.entropy) } : k;
  };
  // the words to show: the 12 of its entropy; none for the seed an nsec gives; else the 24
  const theWords = (s) => {
    const k = knownOf(s), twelve = k.entropy ? wordsFor(s, k.entropy) : null;
    if (twelve) return { words: twelve, note: '' };
    if (k.derived) return { words: null, note: 'You open this wallet with your Nostr secret key (nsec). That key is your backup: keep it safe.' };
    return { words: phraseFromSeed(s).phrase.split(' '), note: 'This wallet was made with an older version. If you wrote down 12 words, they still open it. These 24 words open the same wallet.' };
  };
  // THE WORDS, SEEN AGAIN (kanban #8435): those of the wallet signed in on this page, else of the login remembered on this device; asked
  // first, never in a frame. What is remembered is read at the tap, shown in the words' box moved here, and out of the document when closed, left, or hidden for more than 60 s. Nothing is signed in,
  // sent or kept
  const WORDS_AWAY_MS = 60000;
  let wordsTap = 0, wordsOpen = false, wordsAway = 0, wordsTimer = null, wordsOnce = '', wordsKept = false;   // wordsKept: a login is remembered here
  paintMyWords = () => { const b = $('my-words'); if (b) b.className = (seed || wordsKept) && window.top === window ? 'link' : 'hidden'; };
  const whose = (t) => { const l = $('words-whose'); if (l) { l.textContent = t; l.className = t ? 'note' : 'hidden'; } };
  closeMyWords = () => {
    wordsTap++; clearTimeout(wordsTimer); wordsAway = 0;
    const ask = $('my-words-ask'); if (ask) ask.className = 'hidden';
    if (!wordsOpen) return;
    wordsOpen = false;
    whose('');
    $('words-box').className = 'hidden'; $('words').replaceChildren(); $('words-ask').replaceChildren(); say('words-copied', ''); say('words-why', '');
    for (const id of ['words-copy', 'words-done', 'words-check', 'words-later', 'words-later2']) $(id).onclick = null;
    say('words-later', 'Verify later'); say('words-later2', 'Verify later'); say('words-sub', wordsOnce);
    $('signin-form').appendChild($('words-box'));
  };
  const openMyWords = async () => {
    const tap = ++wordsTap;
    let r = null; try { r = await recallLogin(rememberKv); } catch { /* none to show */ }
    if (tap !== wordsTap) return;   // closed or left meanwhile
    $('my-words-ask').className = 'hidden';
    wordsKept = !!(r && r.seed);   // false: forgotten meanwhile (a log out in another tab)
    paintMyWords();
    if (wordsKept) knowWords(r.seed, r);
    // the wallet the player is in goes before the remembered one: with "Keep me signed in" off the record here is an older wallet's
    const mine = seed, s = mine || (wordsKept ? r.seed : null);
    if (!s) return;
    const shown = theWords(s);
    whose(!mine ? 'The wallet remembered on this device. If you signed in without \'Keep me signed in\', your words are others: they were shown when you made that wallet.' : 'The wallet you are signed in to.' + (wordsKept && hex(r.seed) !== hex(mine) ? ' Another wallet is remembered on this device.' : ''));
    wordsOpen = true; wordsOnce = $('words-sub').textContent;
    $('my-words-at').appendChild($('words-box'));
    $('words-note').className = 'hidden';
    say('words-later', 'Close'); say('words-later2', 'Close'); say('words-sub', shown.note || 'Write them down, in order. They open your wallet even without any server.');
    fillWords(shown.words, closeMyWords);
  };
  if ($('my-words')) {
    $('my-words').onclick = () => { closeMyWords(); $('my-words-ask').className = ''; };
    $('my-words-no').onclick = () => closeMyWords();
    $('my-words-yes').onclick = openMyWords;
    rememberedP.then((r) => { wordsKept = !!(r && r.seed); paintMyWords(); }, () => {});
    document.addEventListener('visibilitychange', () => {
      clearTimeout(wordsTimer);
      if (document.hidden) { if (wordsOpen) { wordsAway = Date.now(); wordsTimer = setTimeout(() => closeMyWords(), WORDS_AWAY_MS); } return; }
      if (wordsAway && Date.now() - wordsAway > WORDS_AWAY_MS) closeMyWords();
      wordsAway = 0;
    });
    window.addEventListener('pagehide', () => closeMyWords());
    for (const id of ['bar-logout', 'nodes-logout', 'home-logout']) { const b = $(id); if (b) b.addEventListener('click', () => { closeMyWords(); wordsKept = false; const w = $('my-words'); if (w) w.className = 'hidden'; }); }
  }
  // "Change node" (kanban #4530), in the node bar on every step and below the sign-in: the page again, with the list - the frame and the
  // wallet this tab holds go with the old page
  const changeNode = () => { if (nostrIn) nostrIn.close(); const q = new URLSearchParams(location.search); q.set('choose', '1'); q.delete('returned'); q.delete('via'); location.assign(`${location.pathname}?${q.toString()}`); };
  $('back-to-list').onclick = () => { if (nostrIn) nostrIn.close(); if (auto) changeNode(); else listNodes(); };
  $('bar-change').onclick = changeNode;
  // THE TESTNET PAGE PICKS BY ITSELF (kanban #4530, owner 2026-12-11 "Die testnet url soll automatisch unseren signierten releases trusten, soll
  // also automatisch auf die Node seite uebergehen"): on a testnet host, once the census is checked against the chain and is testnet4's, the
  // listed nodes are tried in this visit's random order (those that name a release first) with the same check a click runs; the first that
  // passes goes to its sign-in, a refusal is said and the next is tried. "Choose another node" goes back to the list and stops it. Elsewhere
  // (mainnet) nothing changes: the player picks.
  // the chosen node, gone to straight away: the same full check a click runs, then its sign-in; false when it does not pass
  const goChosen = async (n) => {
    crumb('check'); progress(78, `Checking your node ${nodeName(n.endpoint)}…`);
    const c = await checkPick(n, { localOk, network: listNetwork, onStep: (t, k, of) => { if (of) progress(78 + Math.round(20 * k / of), `Your node ${nodeName(n.endpoint)}: ${t}`); } });
    if (!c.ok) { if (c.servedFile) { reportServed(c.servedFile); say('notice', SERVED_FILE_NOTICE); $('notice').className = 'notice bad'; } say('signin-state', `Stopped: ${c.why}`); return false; }
    const own = await checkOwnDirectory(new Map(ownFiles().filter((f) => c.files.has(f)).map((f) => [f, c.files.get(f)])), location.href);
    if (!own.ok) { say('signin-state', 'Stopped: it runs another release than this page'); return false; }
    progress(100, `Node ${nodeName(n.endpoint)} verified - connecting…`); applyPick(n, c); setTimeout(() => progress(null), 600);
    return true;
  };
  // each listed node's software, checked in the background (its signed release and list - small - and this page's release): the row says it
  const softwareOf = async (listed) => {
    let suggested = false;
    await Promise.all(listed.map(async (n) => {
      const li = $('nodes').querySelector(`li[data-node="${n.node}"]`); const sw = li && li.querySelector('.sw');
      if (sw) { sw.textContent = 'checking its software…'; sw.className = 'sw mute'; }
      const c = await checkPick(n, { localOk, network: listNetwork, light: true });
      let line, ok = false;
      if (!c.ok) line = /serves no signed release/.test(c.why) ? 'not reachable or no signed release' : c.why;
      else {
        const own = await checkOwnDirectory(new Map(ownFiles().filter((f) => c.files.has(f)).map((f) => [f, c.files.get(f)])), location.href);
        ok = own.ok; line = own.ok ? `\u2713 ${c.testBuild ? 'Bitcoin Arena test build' : 'official Bitcoin Arena software'} - signature verified` : 'runs another release than this page';
      }
      if (!sw) return;
      sw.textContent = line; sw.className = ok ? 'sw good' : 'sw bad';
      if (ok && !suggested) { suggested = true; li.classList.add('suggested'); sw.textContent = `Suggested - ${line}`; $('nodes').prepend(li); }
    }));
  };
  // THE FAST TESTNET START (kanban #4531, owner: "Node suchen und verifizieren ist viel zu langsam"): the last known nodes and census from this
  // browser at once; every address asked in parallel and each node shown as it answers; its signed release (small) checked at once with a short
  // wait; the census checked against the chain beside it (kept 6 h: a repeat visit does not wait for it); the chosen node gone to as soon as its
  // signed release passed - its files are fetched and hashed in the background while the player signs in, and the app waits for them
  let fullCheck = null;
  const ms = () => Math.round(performance.now());
  const T0 = ms(); const T = (m) => console.log(`[arena] #4531 ${ms() - T0} ms ${m}`);
  const goFast = async (n, light) => {
    if (picked && picked.node === n.node) return;
    applyPick(n, light);
    // only where the app runs from this directory (runApp, which checks every one of them and then has them read already): a player who goes on to the node's own /site/ uses none of
    // them but arena-client.js, held to the node's release before the sign-in (ownFiles) - some 11 MB of his line beside the sign-in, for one line of the log (kanban #6928)
    if (!redirectMode) checkOwnDirectory(light.files, location.href).then((o) => T(`this page's own files ${o.ok ? 'match' : 'differ'}`));
    // NO 52-FILE DOWNLOAD BEFORE THE MOVE (kanban #4531, the owner 2026-12-12: "verifying files 23/52" too slow): on the node's own /site/ its
    // guard (verify-sw.js) holds every file to the signed list as the browser loads it, so the page checks no file here; framed (?redirect=0,
    // no service workers) the node's files are checked in the background as before
    if (redirectMode) { fullCheck = null; say('bar-files', `${light.files.size} files, each checked by the guard as it loads`); return; }
    $('bar-files').textContent = 'verifying files…';
    fullCheck = checkPick(n, { localOk, network: listNetwork, onStep: (t, k, of) => { if (of) say('bar-files', `verifying files ${k}/${of}`); } })
      .then((f) => { T(`files of ${hostName(n.endpoint)} ${f.ok ? 'verified' : 'refused: ' + f.why}`); say('bar-files', f.ok ? `${f.verified} files verified` : `files refused: ${f.why}`); return f; });
  };
  const fastStart = async () => {
    // the node whose lobby this tab showed comes first (kanban #5414): a round's records in this browser lie at that node's origin. Checked like a chosen one
    let chosen = null; try { chosen = choosing ? null : (pocket && pocket.way === 'stage' && stage.nodeKept()) || JSON.parse(store.get(CHOSEN_KEY) || 'null'); } catch { chosen = null; }
    homeRun = !!(chosen && chosen.endpoint && !confirmRound && await rememberedP);
    if (homeRun) { show(null); crumb('check'); progress(15, `Opening your node ${nodeName(chosen.endpoint)}…`); }
    else { show('nodes-step'); crumb('find'); progress(10, 'Finding nodes…'); }
    // the kept node did not answer, or did not pass: its red card and, right below it, the node list (by ping, the suggested node marked);
    // a node picked there goes on as a sign-in always does (the remembered login stays). Log out stays on the card (the owner's correction)
    const homeFailed = (why) => {
      if (!homeRun || picked) return;
      homeRun = false; progress(null);
      say('home-offline-title', why); $('home-offline').className = 'card errcard';
      $('home-logout').onclick = logOut;
      show('nodes-step'); crumb('find'); shown();
    };
    if (homeRun) setTimeout(() => { if (!facts.has(chosen.node)) homeFailed(`Node ${nodeName(chosen.endpoint)} is offline`); }, HOME_WAIT_MS);
    let census = null; try { census = JSON.parse(store.get(CENSUS_KEY) || 'null'); } catch { census = null; }
    if (census && !(Date.now() - census.atMs < CENSUS_KEPT_MS && census.network === TESTNET_DEV.network)) census = null;
    let keys = census ? new Set(census.keys) : null;
    if (keys) censusKeys = keys;   // kanban #4861
    if (census) { listNetwork = census.network; T(`census from this browser (height ${census.height})`); }
    let kept = []; try { kept = JSON.parse(store.get(NODES_KEY) || '[]'); } catch { kept = []; }
    const extra = new URLSearchParams(location.search).getAll('node');
    const seen = new Set(), rows = new Map(), facts = new Map(), lights = new Map();
    let suggested = false, chainDone = !!census, waitingChosen = null;
    // FASTEST FIRST (kanban #4531, the owner 2026-12-13): the cards in the order of their ping, the suggested node the fastest that passed the
    // release check, re-sorted as answers come in - until 2 s after the first card or the player's first touch of the list, then nothing moves
    // (a card is never jumped away from under a finger; a suggestion not made yet is still marked, in place)
    let frozen = false;
    const freeze = () => { frozen = true; };
    for (const ev of ['pointerdown', 'touchstart', 'focusin']) $('nodes').addEventListener(ev, freeze, { once: true, passive: true });
    const pingOf = (n) => (Number.isFinite(n.pingMs) ? n.pingMs : Infinity);
    const passed = (n) => { const l = lights.get(n.node); return !!(l && l.ok && l.c && keys && keys.has(n.node)); };
    // THE FIVE FASTEST, THEN "MORE…" (the owner 2026-12-13): the rows past the fifth and the address field open with More…
    const SHOWN_FIRST = 5;
    const limitRows = () => {
      const lis = [...$('nodes').children];
      lis.forEach((li, i) => li.classList.toggle('extra', i >= SHOWN_FIRST));
      const all = $('nodes').classList.contains('all');
      $('nodes-more').className = all ? 'hidden' : 'link';
      $('nodes-more').textContent = lis.length > SHOWN_FIRST ? `More\u2026 (${lis.length - SHOWN_FIRST})` : 'More\u2026';
    };
    $('nodes-more').onclick = () => { $('nodes').classList.add('all'); $('more-box').className = ''; limitRows(); };
    const arrange = () => {
      if (frozen) { limitRows(); return; }
      const list = [...rows.values()].sort((a, b) => (Number(b.li.classList.contains('suggested')) - Number(a.li.classList.contains('suggested'))) || (pingOf(a.n) - pingOf(b.n)));
      for (const r of list) $('nodes').append(r.li);
      limitRows();
    };
    // THE HOME BASE (kanban #4531, the owner 2026-12-13): on the suggested card only
    // the owner 2026-12-13: "selected home base" - the suggested row says it is picked for you; the node chosen before says so on a later visit
    const homeTag = () => el('span', { cls: 'tag', title: `The fastest node for your connection - selected as your home base. ${HOME_BASE_TEXT}` },
      chosen ? 'Fastest ' : 'Fastest \u00b7 selected home base ', infoButton(`The fastest node for your connection - selected as your home base. ${HOME_BASE_TEXT}`));
    const chosenTag = () => el('span', { cls: 'tag', title: `The node you chose before. ${HOME_BASE_TEXT}` }, 'Selected home base ', infoButton(`The node you chose before. ${HOME_BASE_TEXT}`));
    const suggest = () => {
      if (frozen && suggested) return;
      const best = [...rows.values()].filter((r) => passed(r.n)).sort((a, b) => pingOf(a.n) - pingOf(b.n))[0];
      if (!best) return;
      for (const r of rows.values()) if (r !== best && r.li.classList.contains('suggested')) { r.li.classList.remove('suggested'); statusOf(r.n); const h = r.li.querySelector('.tag'); if (h) h.remove(); }
      if (!best.li.classList.contains('suggested')) { best.li.classList.add('suggested'); statusOf(best.n); best.li.insertBefore(homeTag(), best.li.querySelector('.ping')); }
      suggested = true; arrange();
    };
    const shown = () => {
      const none = waited && !keys && !known();   // kanban #7064: these words are read, not behind the info sign
      say('nodes-state', none ? NO_KNOWN_WORDS : `${rows.size} node(s)${keys ? ', checked against the Bitcoin chain' : ', checking them against the Bitcoin chain…'}. Your choice is kept in this browser; "Change node" is always at the top.`);
      $('nodes-state').className = none ? 'mute' : 'mute hidden';
    };
    const statusOf = (n) => {
      const r = rows.get(n.node); if (!r) return;
      const l = lights.get(n.node);
      // kanban #4531 (the owner 2026-12-13: "Mach es kompakter"): one sign per row - the words are its title and in its details
      if (!l) { r.sw.textContent = '\u2026'; r.sw.title = 'checking its software'; r.sw.className = 'sw mute'; return; }
      // a node restarting or running another release (a roll) is "updating", grey - not a failed check (the owner 2026-12-13)
      // PLAIN WORDS ON THE ROW (the owner 2026-12-13: "Runs another release than this page - sagt auch kein Mensch"): a grey chip right of the
      // name - Updating… / Slow - and the technical words only under its details
      const chipSay = (w) => { if (!r.chip) return; r.chip.textContent = w || ''; r.chip.className = w ? 'chip' : 'chip hidden'; };
      const slow = Number.isFinite(r.n.pingMs) && r.n.pingMs > SLOW_PING_MS;
      if (!l.ok && /not reachable|another release/.test(l.line)) { r.sw.textContent = '\u21bb'; r.sw.title = 'Updating'; r.sw.className = 'sw upd'; chipSay('Updating\u2026');
        if (r.why) r.why.textContent = 'This node runs a different software version right now; it will be back when its update finishes.'; return; }
      if (!l.ok) { r.sw.textContent = '\u2715'; r.sw.title = l.line; r.sw.className = 'sw bad'; chipSay('Not usable'); if (r.why) r.why.textContent = l.line; return; }
      chipSay(slow ? 'Slow' : ''); r.sw.textContent = '\u2713'; r.sw.title = 'Checked'; r.sw.className = 'sw good'; if (r.why) r.why.textContent = l.line;
    };
    const decide = (n) => {
      const l = lights.get(n.node);
      if (!l || !l.ok || !l.c || !keys || !keys.has(n.node)) return;
      suggest();
      if (chosen && chosen.node === n.node && !picked) { T(`chosen node ${hostName(n.endpoint)} passed - sign-in`); progress(null); goFast(n, l.c); }
    };
    const render = (n) => {
      if (rows.has(n.node) || (keys && !keys.has(n.node))) return;
      // ONE ROW PER NODE, THE WHOLE ROW TAPPABLE (kanban #4531, the owner 2026-12-13 "Mach es kompakter"): its sign, its short name, its ping;
      // who runs it, its release and its key under "details"
      const sw = el('span', { cls: 'sw mute', text: '' });
      const why = el('span', { cls: 'mute', text: '' });
      const more = el('details', { cls: 'more' }, el('summary', { text: 'details' }),
        el('div', { cls: 'mute', text: `${hostName(n.endpoint)} · node ${n.node.slice(0, 8)} · run by ${operatorLabel(n.operatorId)} · release ${n.release && n.release.version ? n.release.version : '?'}` }), why);
      more.addEventListener('click', (e) => e.stopPropagation());
      const chip = el('span', { cls: 'chip hidden', text: '' });
      // A BUTTON ON EVERY ROW (the owner 2026-12-13): "Use this server", always shown at the right - the suggested row's filled; the row
      // itself stays tappable
      const use = el('button', { type: 'button', cls: 'use', text: 'Use this server', title: `Use ${hostName(n.endpoint)}` });
      const li = el('li', { cls: 'node pickrow', 'data-node': n.node, role: 'button', tabindex: '0' }, sw, el('span', { cls: 'host', text: hostName(n.endpoint).split('.')[0] }), chip,
        el('span', { cls: 'ping', text: Number.isFinite(n.pingMs) ? `${n.pingMs} ms` : '' }), use, more);
      let busy = false;
      const choose = async () => {
        if (busy) return; busy = true; tapped = true;   // kanban #4901
        // a tap before the census was checked against the chain waits for it, and for this node's verdict (kanban #4531: tapped early, the
        // full check ran with no network named and refused a testnet test build - "no publisher in your list signed the release")
        if (!keys && facts.size) { sw.textContent = '\u2026'; try { await checkChain(); } catch { /* the list says it */ } }
        let l = lights.get(n.node);
        if (!l || l.kept) { sw.textContent = '\u2026'; l = await lightOf(n); }
        busy = false;
        if (l && l.ok && l.c && keys && keys.has(n.node)) goFast(n, l.c); else pick(n);
      };
      li.addEventListener('click', choose);
      use.addEventListener('click', (e) => { e.stopPropagation(); choose(); });
      use.addEventListener('keydown', (e) => e.stopPropagation());
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } });
      rows.set(n.node, { li, sw, n, why, chip });
      if (chosen && chosen.node === n.node) li.insertBefore(chosenTag(), li.querySelector('.ping')); $('nodes').append(li);
      if (rows.size === 1) setTimeout(freeze, 2000);
      arrange();
      if (!lights.has(n.node)) { const k = keptLight(n); if (k) lights.set(n.node, k); }
      statusOf(n); shown();
      if (rows.size === 1) { progress(null); T('first node shown'); }
    };
    // THE CARDS IN UNDER A SECOND ON A REPEAT VISIT (kanban #4531, the owner 2026-12-12: "checking its software…" 5 s+ per node; measured on
    // arena-verify.github.io: every card's verdict at 6.5 s first visit, 3.2 s repeat - each node's check fetched and hashed this page's own
    // 3.5 MB arena-client.js again): this page's own files are checked once for all nodes, and a node's last verdict for the bundle it runs now
    // is shown at once from this browser, checked again behind it (a changed verdict flips the card; Choose waits for the fresh one)
    const ownOnce = (files) => { const k = [...files].map(([f, w]) => `${f}:${w.sha256}`).sort().join('|'); if (!ownMemo.has(k)) ownMemo.set(k, checkOwnDirectory(files, location.href)); return ownMemo.get(k); };
    let lightKept = {}; try { lightKept = JSON.parse(store.get(LIGHT_KEY) || '{}') || {}; } catch { lightKept = {}; }
    const lightPs = new Map();
    const keptLight = (n) => { const k = lightKept[n.node]; return k && n.release && n.release.bundle && k.bundle === n.release.bundle && Date.now() - k.at < LIGHT_KEPT_MS ? { ok: !!k.ok, line: String(k.line || ''), kept: true } : null; };
    const lightOf = (n) => { if (!lightPs.has(n.node)) lightPs.set(n.node, lightFresh(n)); return lightPs.get(n.node); };
    const lightFresh = async (n) => {
      const c = await checkPick(n, { localOk, network: TESTNET_DEV.network, light: true, lightMs: 2500 });
      let l;
      if (!c.ok) l = { ok: false, line: /serves no signed release/.test(c.why) ? 'not reachable just now' : c.why };
      else {
        const own = await ownOnce(new Map(ownFiles().filter((f) => c.files.has(f)).map((f) => [f, c.files.get(f)])));
        l = own.ok ? { ok: true, c, line: `\u2713 ${c.testBuild ? 'Bitcoin Arena test build' : 'official Bitcoin Arena software'} - signature verified` } : { ok: false, line: 'runs another release than this page' };
      }
      lights.set(n.node, l); T(`software of ${hostName(n.endpoint)}: ${l.line}`); statusOf(n); decide(n);
      if (!l.ok && chosen && chosen.node === n.node) homeFailed(/not reachable/.test(l.line) ? `Node ${nodeName(n.endpoint)} is offline` : `Node ${nodeName(n.endpoint)} did not pass the release check (${l.line})`);
      if (n.release && n.release.bundle && (l.ok || !/not reachable/.test(l.line))) {
        lightKept[n.node] = { bundle: n.release.bundle, ok: l.ok, line: l.line, at: Date.now() };
        try { store.set(LIGHT_KEY, JSON.stringify(lightKept)); } catch { /* not kept */ }
      }
      return l;
    };
    // THE CHECK WAITS FOR A NODE THIS PAGE KNOWS (kanban #7064): the hosts a link names are asked and listed, but alone they start nothing
    let due = false, waited = false;
    const known = () => localOk || [...facts.values()].some((f) => isKnownSource(f.endpoint));
    const ask = (endpoint) => {
      if (seen.has(endpoint) || unusableHere(endpoint, { localOk, skipQuick: true })) return;
      seen.add(endpoint);
      // kanban #4531 (the owner 2026-12-13 on 5G: "warum nur 3 Nodes"): a slow node is kept, not dropped after 2 s - it is listed by its ping
      // (over 2 s marked "slow"); one that does not answer within 6 s and that this browser knew is listed as "offline"
      nodeFacts({ endpoint }, { localOk, ms: NODE_ASK_MS }).then((f) => {
        if (!f) { offlineRow(endpoint); return; }
        // a known address's answer replaces another host's that named the same node key
        if (facts.has(f.node) && (isKnownSource(facts.get(f.node).endpoint) || !isKnownSource(f.endpoint))) return;
        facts.set(f.node, f); verifiedAt.set(f.node, f.endpoint); T(`node ${hostName(f.endpoint)} answered`);
        render(f); lightOf(f);
        if (!chainDone && known() && (facts.size >= 2 || due)) checkChain();
      });
    };
    const offlineRow = (endpoint) => {
      const k = kept.find((x) => x && x.endpoint === endpoint && /^[0-9a-f]{64}$/.test(String(x.node || '')));
      if (!k || rows.has(k.node) || facts.has(k.node) || (keys && !keys.has(k.node))) return;
      const sw = el('span', { cls: 'sw upd', text: '\u2013', title: 'offline' });
      const li = el('li', { cls: 'node offline', 'data-node': k.node }, sw, el('span', { cls: 'host', text: hostName(endpoint).split('.')[0] }), el('span', { cls: 'chip', text: 'Offline' }));
      rows.set(k.node, { li, sw, n: { node: k.node, endpoint, pingMs: Infinity }, offline: true }); $('nodes').append(li); arrange(); shown();
    };
    let chainP = null, chainTries = 0, tapped = false;   // kanban #4901
    const checkChain = () => {
      if (chainP) return chainP;
      chainP = censusFromChain(knownFirst([...facts.values()]).map((f) => f.endpoint), { localOk }).then((ch) => {
        // kanban #4774: a census older than the one this browser kept never replaces it (the kept one was checked against the chain too)
        if (ch && ch.ok && census && census.network === ch.network && Number(census.height) > ch.height) { T(`census at height ${ch.height} is older than the kept one (${census.height}): kept`); chainDone = true; return; }
        if (ch && ch.ok && ch.entries) checkedCensus = ch;   // kanban #4531
        T(`census checked against the chain: ${ch.ok ? 'height ' + ch.height : ch.why}`);
        if (!ch.ok || ch.network !== TESTNET_DEV.network) {
          if (keys) return;
          if (!ch.ok && !known()) { chainP = null; return; }   // kanban #7064: a tap before a known node answered - its answer starts the check
          // kanban #4901: tried again with the nodes known by then; the list never comes back over a node tapped or picked
          if (!ch.ok && ++chainTries < CHAIN_TRIES) return new Promise((r) => setTimeout(r, CHAIN_RETRY_MS)).then(() => { chainP = null; return checkChain(); });
          if (picked || tapped) return;
          auto = false; progress(null); listNodes(); return;
        }
        listNetwork = ch.network; keys = ch.keys; censusKeys = keys; chainDone = true;
        federationAhead();   // kanban #5989
        store.set(CENSUS_KEY, JSON.stringify({ height: ch.height, network: ch.network, keys: [...ch.keys], atMs: Date.now() }));
        for (const [k, r] of rows) if (!keys.has(k)) { r.li.remove(); rows.delete(k); }
        for (const f of facts.values()) { render(f); decide(f); }
        shown();
      });
      return chainP;
    };
    shown();
    for (const e of [...(chosen ? [chosen.endpoint] : []), ...extra, ...kept.map((k) => k.endpoint)]) ask(e);
    // more nodes from what the asked ones know (bootstrap answers), in the background
    gatherHints({ kept: [...seen], compiled: BOOTSTRAP_HINTS, localOk, need: 3, budgetMs: 2000, askMs: 1500, compiledAlways: true }).then((g) => { for (const e of g.nodes) ask(e); });
    for (const h of BOOTSTRAP_HINTS) ask(h.endpoint);   // kanban #7064: the known nodes are asked at once
    setTimeout(() => { due = true; if (!chainDone && facts.size && known()) checkChain(); }, 1500);
    setTimeout(() => {   // kanban #7064: the asking time is over and no known node answered
      waited = true;
      if (keys || known()) return;
      if (homeRun) { show('nodes-step'); crumb('find'); }
      shown(); progress(null);
    }, NODE_ASK_MS);
    // the census in the background when it came from this browser: a node no longer in it disappears
    if (census) setTimeout(() => { chainDone = false; chainP = null; if (facts.size && known()) checkChain(); }, 2500);
    // kanban #4735: kept only once the census was checked (keys), and only its nodes - never the unchecked hosts of a ?node= link
    setTimeout(() => { if (keys) store.set(NODES_KEY, JSON.stringify([...facts.values()].filter((f) => keys.has(f.node)).slice(0, 32).map((n) => ({ endpoint: n.endpoint, node: n.node, operator: n.operatorId })))); }, 8000);
  };
  const autoPick = async (listed) => {
    const t0 = Date.now();
    const order = [...listed.filter((n) => n.release && n.release.version), ...listed.filter((n) => !(n.release && n.release.version))];
    const failed = []; let won = null;
    crumb('check');
    progress(76, `Checking the signed release of ${order.length} nodes…`);
    // EVERY CANDIDATE'S SIGNED RELEASE AT ONCE, THEN THE FILES OF ONE (kanban #4531): a node's page is ~30 MB (the lock wasm 20 MB); three
    // nodes' files at once tripled the download from the seats' uplink. So the signatures and lists of all are read together (small), those
    // that pass and run this page's release are kept in this visit's random order, and the files are fetched from the first; a refusal moves on
    const host = (n) => nodeName(n.endpoint);   // kanban #5186: said to the player - the short name
    const passed = [], waiters = []; let left = order.length;
    const next = () => new Promise((r) => { if (passed.length) r(passed.shift()); else if (!left) r(null); else waiters.push(r); });
    for (const n of order) {
      (async () => {
        const c = await checkPick(n, { localOk, network: listNetwork, light: true });
        let l;
        if (!c.ok) l = { n, why: c.why };
        else {
          const own = await checkOwnDirectory(new Map(ownFiles().filter((f) => c.files.has(f)).map((f) => [f, c.files.get(f)])), location.href);
          l = own.ok ? { n, ok: true } : { n, why: 'runs another release than this page' };
        }
        left--;
        if (l.ok) { if (waiters.length) waiters.shift()(l); else passed.push(l); }
        else { failed.push(`${host(l.n)}: ${l.why}`); say('auto-state', ''); if (!left) while (waiters.length) waiters.shift()(null); }
      })();
    }
    for (let l = await next(); l && auto; l = await next()) {
      const n = l.n;
      progress(80, `Node ${host(n)}: signed release checked - verifying its files…`);
      const c = await checkPick(n, { localOk, network: listNetwork, onStep: (t, k, of) => { if (of) progress(80 + Math.round(18 * k / of), `Node ${host(n)}: ${t}`); } });
      if (!auto) return;
      if (c.ok) { won = { n, c }; break; }
      failed.push(`${host(n)}: ${c.why}, trying next`); say('auto-state', '');
      if (c.proof) { let seats = []; try { seats = (JSON.parse(store.get(NODES_KEY) || '[]') || []).map((x) => x.endpoint).filter((e) => e && e !== n.endpoint); } catch { seats = []; } postProof(c.proof, seats); }
      if (c.servedFile) reportServed(c.servedFile);   // kanban #4894
    }
    if (!auto) return;
    if (won) {
      console.log(`[arena] node picked in ${Date.now() - t0} ms`);
      progress(100, `Node ${nodeName(won.n.endpoint)} verified - connecting…`);
      applyPick(won.n, won.c);
      setTimeout(() => progress(null), 600); say('auto-state', '');
      return;
    }
    auto = false; progress(null); await listNodes();
    say('nodes-state', `No node passed the check by itself (${failed.join('; ')}). Choose one.`);
  };

  // who may hold a wallet's shares (kanban #7064); null: no limit
  const mayHoldShares = () => censusKeys || (localOk ? null : knownNodeKeys());
  // 5. name + PIN, or the 24 words
  const servers = async ({ wait = true } = {}) => {
    // (kanban #4531, playtest 07:56 local: "fewer sync servers than the threshold opened a share" - the account's two seats answered, but one
    // had not answered the node list within its 2 s, so its key was never verified and its sync server left out) the seats this page was
    // pointed at and kept are asked again, with time, before the sync servers are read
    // kanban #4531 (the owner 2026-12-13, 10+ s on this step; seat1/seat2 answered nothing): that ask runs beside the seats' lists and is
    // waited for at most SYNC_PRE_MS - an answer after that still lands in verifiedAt for the next try
    const t0 = Date.now();
    let pre = Promise.resolve();
    if (onTestnet()) {
      const known = new Set(verifiedAt.values());
      const ask = [...new Set([...new URLSearchParams(location.search).getAll('node'), ...((JSON.parse(store.get(NODES_KEY) || '[]') || []).map((x) => x.endpoint))])]
        .filter((e) => e && !known.has(e) && !unusableHere(e, { localOk, skipQuick: true })).slice(0, 16);
      pre = Promise.all(ask.map(async (e) => { const f = await nodeFacts({ endpoint: e }, { localOk, ms: 6000 }); if (f && !verifiedAt.has(f.node)) verifiedAt.set(f.node, f.endpoint); }));
    }
    // kanban #4888 (playtest 2026-12-13: "the census has 0 sync servers ... 3 are needed" on a first visit): a sync server counts only when two seats
    // name it (#4861), and the seats asked were the picked one and those kept in this browser - kept only once the census check finished, which a
    // fast first visit had not: one seat asked, every server named once, none taken. Now the nodes this visit verified are asked too.
    // kanban #4531: those that answered this visit first (a kept seat may be down), all asked at once, read when a quorum answered
    const until = t0 + SYNC_WAIT_MS, sleep = (ms) => new Promise((res) => setTimeout(res, ms));
    // one address per node key, the picked one first: a node known under two addresses is asked once (kanban #7431)
    const seatsNow = () => {
      let kept = []; try { kept = JSON.parse(store.get(NODES_KEY) || '[]') || []; } catch { kept = []; }
      const by = new Map(), add = (node, e) => { const k = String(node || '').toLowerCase(), a = String(e || '').replace(/\/+$/, ''); if (k && a && !by.has(k)) by.set(k, a); };
      // kanban #7064
      const may = mayHoldShares(), adds = (node, e) => { if (!may || may.has(String(node || '').toLowerCase())) add(node, e); };
      adds(picked.node, picked.endpoint);
      for (const [node, e] of verifiedAt) adds(node, e);
      for (const x of kept) add(x && x.node, x && x.endpoint);
      return [...new Set(by.values())];
    };
    const found = async (how) => {
      const others = seatsNow();
      const list = await W.syncServersFrom({ seats: others, localOk, census: mayHoldShares(), ...how });
      await Promise.race([pre, new Promise((res) => setTimeout(res, Math.max(0, t0 + SYNC_PRE_MS - Date.now())))]);
      const all = W.atVerifiedAddress(list, verifiedAt, { localOk });
      // kanban #4532: on testnet only the servers at an address this page verified - the others announce an address a public page cannot
      // reach (a tailnet name) and each held creation and sign-in for the whole 10 s door wait
      if (onTestnet()) { const at = new Set([...verifiedAt.values()].map((e) => { try { return new URL(e).hostname; } catch { return ''; } })); const ok = all.filter((x) => at.has(x.host)); if (ok.length >= 2) return ok; }
      return all;
    };
    // the seats' lists are read under the census this page checked (kanban #7431): one kept from this browser's last visit counts at once, taken as
    // the page takes it when it opens the node kept from then; else the page's own running check is waited for
    if (!censusKeys && testnetPage) {
      let k = null; try { k = JSON.parse(store.get(CENSUS_KEY) || 'null'); } catch { k = null; }
      if (k && Date.now() - k.atMs < CENSUS_KEPT_MS && k.network === TESTNET_DEV.network && Array.isArray(k.keys)) { censusKeys = new Set(k.keys); listNetwork = k.network; }
    }
    const censusThere = async () => { while (!censusKeys && Date.now() < until) await sleep(100); return !!censusKeys; };
    // #7431 (live 12-24: a new player was told "Not enough backup nodes are online right now" 2 s after his click): with fewer than two, every seat
    // known by then is asked again, all of them waited for, up to SYNC_WAIT_MS from the start, with the bar running. A wallet that is open already
    // and only refreshes its backups (`wait` false) is not held
    const bar = $('steps-fill'), running = () => { if (bar.className !== 'bad') bar.classList.add('wait'); };
    let got = [];
    try {
      if (!censusKeys) { if (!wait) return got; running(); if (!(await censusThere())) throw new Error(NO_CENSUS_WORDS); }
      got = await found({ ms: SYNC_FIND_MS, most: SYNC_SEATS_ASKED, quorum: SYNC_SEATS_QUORUM });
      if (wait && got.length < 2) {
        running();
        while (got.length < 2 && Date.now() < until) {
          await sleep(SYNC_AGAIN_MS);
          got = await found({ ms: Math.max(1000, Math.min(6000, until - Date.now())), most: 16 });
        }
      }
    } finally { bar.classList.remove('wait'); }
    console.log(`[arena] sync servers found in ${Date.now() - t0} ms`);
    return got;
  };
  // ONE THING AT A TIME (kanban #4531, owner 2026-12-11: "create a new wallet oder sign in, aber nicht beides gleichzeitig"): a choice first -
  // "New here? Create your new wallet" or "Existing users: Sign in" - then only that form; the last choice is kept, so a returning player
  // lands on Sign in
  const MODE_KEY = 'arena.verify.mode';
  // (kanban #4531, owner 2026-12-12: "Existing users - direkt darunter das Login-Feld und kein Link"): the create card on top, the sign-in form
  // right below it with nothing to click first; "Create your new wallet" turns the form into the create form, "Back" returns
  const setMode = (m) => {
    if (m === 'choice') m = 'signin';
    $('signin-choice').className = m === 'signin' ? '' : 'hidden';
    $('signin-main').className = ''; $('signin-fields').className = ''; $('nostr-box').className = 'hidden';
    $('signin').className = m === 'signin' ? 'primary' : 'hidden';
    $('create').className = m === 'create' ? 'primary' : 'hidden';
    $('restore').className = m === 'signin' ? '' : 'hidden';
    $('signin-back').className = m === 'create' ? 'link' : 'hidden';
    say('signin-title', m === 'create' ? 'Create your new wallet' : 'Existing users');
    $('pin').setAttribute('autocomplete', m === 'create' ? 'new-password' : 'current-password');
    store.set(MODE_KEY, m);
  };
  $('choose-create').onclick = () => setMode('create');
  $('choose-signin').onclick = () => setMode('signin');
  $('signin-back').onclick = () => { say('signin-state', ''); setMode('signin'); };
  setMode(store.get(MODE_KEY) === 'signin' ? 'signin' : 'choice');
  // NO FRAME (kanban #4531; the default on the testnet page since kanban #4708, owner 2026-12-12: "hidden iframe verifies everything, then a
  // top-level redirect to https://seatN.testnet.bitcoinarena.io/site/ with NO visible iframe", the wallet handed to the node's origin): the
  // guard and its registrar are held to the signed list first, at the node's /app/ and at /site/ where the browser will load them; then the
  // page moves to the registrar itself with the list, the guard's sha256, the seed and the verified node addresses in the fragment (never sent
  // to the node). A browser keeps a framed page's storage and service worker apart per top site, so the node's own origin is set up only by
  // a page opened as itself. ?redirect=0 keeps the framed lobby; a browser without service workers gets it too.
  const redirectMode = auto && new URLSearchParams(location.search).get('redirect') !== '0' && typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
  let fedsRead = [];   // the federations of the last reading, on the reviewed list (kanban #7202)
  // HELD TO THE GUARDIANS' OWN KEYS (kanban #7094): read without them, one seat's unsigned record saying HALTED took a federation out of the pick, and a wallet was handed over without one.
  // The keys come from the guardians' own configs, which the federation id commits to; where they do not answer in time, a federation whose record STANDS as OPEN and that only another,
  // unproven record speaks against is kept as `fedHeld`: named when there is nothing else to name (naming is no deposit - the lobby and the wallet frame judge that by themselves)
  const fedKeys = createTrustedGuardianKeys(); let fedHeld = null;
  const readFederation = async (nodes) => {
    const ch = checkedCensus; if (!ch || !ch.entries || !nodes.length) return null;
    try {
      const all = await Promise.race([federationStatuses({ nodes, census: ch.entries, verify: pageCurve.verify, censusHeight: ch.height, guardianKeysOf: fedKeys.guardianKeysOf }), new Promise((res) => setTimeout(() => res(null), FED_PICK_MS + TRUSTED_KEYS_WAIT_MS))]);
      // THE FEDERATION OF THE MAIN WALLET (kanban #7351): on the reviewed list and at least drain_blocks old; a page on this device (a devnet's) takes the lowest load
      const statuses = all ? [...all.values()].filter((f) => f && f.invite) : [];
      if (all) fedsRead = statuses.filter((f) => localOk || federationIsKnown(f.federation));   // kanban #7202
      const pickOf = (statuses) => (localOk ? pickFederation(statuses, { need: 'deposit' }) : depositFederation({ lobbyInvite: null, statuses, known: federationIsKnown }));
      const pick = pickOf(statuses), held = pick && pick.invite ? null : pickOf(statuses.map((f) => (f.heldBy && !f.loadRefusesDeposit ? { ...f, allows: { ...f.allows, deposit: true } } : f)));
      if (all) fedHeld = held && typeof held.invite === 'string' ? held.invite : null;
      if (pick && typeof pick.invite === 'string') T(`the wallet's federation for the handover: ${String(pick.federation || '').slice(0, 16)}`);
      return pick && typeof pick.invite === 'string' ? pick.invite : null;
    } catch { return null; }
  };
  // READ WHILE THE PLAYER TYPES (kanban #5989, measured: the census checked at 4 to 11.5 s, the federation named only at 11 to 18 s): begun once the
  // census this page checked names the guardians, the same records under the same check; at the move an answer at most FED_AHEAD_MS old is
  // taken, else (none found, too old, or the census replaced by a newer one) the records are read again, as before
  let fedAhead = null;
  const fedNodes = () => [...verifiedAt].filter(([k]) => censusKeys && censusKeys.has(k)).map(([, e]) => e);
  federationAhead = () => { fedAhead = { at: Date.now(), of: checkedCensus, p: readFederation(fedNodes()) }; };
  const federationForHandover = async (nodes) => {
    const a = fedAhead;
    if (a && a.of === checkedCensus && Date.now() - a.at < FED_AHEAD_MS) { const invite = await a.p; if (invite) return invite; }
    return readFederation(nodes);
  };
  // THE WAY TO A NODE (kanban #6937): this page names itself to nobody (no-referrer), but on this one move the browser tells the node's page the origin it comes
  // from - this login page's public one, no path, no search - so that page takes a hand-over or a log out only from here
  const toNode = (url) => { const a = document.createElement('a'); a.href = url; a.referrerPolicy = 'strict-origin'; document.body.appendChild(a); a.click(); a.remove(); };
  const stagedPockets = new Map();   // kanban #8110: the pocket seeds this page holds
  const goNodeSite = async ({ skipped = false } = {}) => {
    const c = checked, n = picked, base = c.base;
    crumb('lobby'); stateOk(`Checking that ${nodeName(n.endpoint)} is safe…`); progress(15, `Checking that ${nodeName(n.endpoint)} is safe…`);
    // kanban #4894: each signed by the node picked, or refused
    const fileOk = async (url, path, at) => {
      const want = c.files.get(path); if (!want) return false;
      const f = await signedFile(url, { base, path: at, node: n.node, most: want.size + EVIDENCE_SLACK, ms: 15000 });
      // kanban #4894: a signed guard file the list does not name is reported like any other
      if (f.bytes && f.signed.ok && (f.bytes.length !== want.size || f.got !== want.sha256)) { reportServed({ tuple: f.signed.tuple, sums: c.sumsText, sigs: c.sigsText, pageHashes: c.listText }); say('notice', SERVED_FILE_NOTICE); $('notice').className = 'notice bad'; }
      return !!(f.bytes && (f.signed.ok || !SIGNED_FILES_REQUIRED) && f.bytes.length === want.size && f.got === want.sha256);
    };
    // ALL OF IT AT ONCE (kanban #5989: four files one after another, then the routes, the federation and the node's rounds, each waiting for the one
    // before). The page still moves only when all four files are the signed ones, and nothing of the wallet is sealed or handed over before
    // that is known; what runs beside the check only reads. The bar counts the steps that are done
    const steps = []; let done = 0, stopped = false;
    const step = (p) => { steps.push(p); p.catch(() => {}).then(() => { done++; if (!stopped && seed === who) progress(Math.round(100 * done / (steps.length + 1)), `Checking that ${nodeName(n.endpoint)} is safe (${done} of ${steps.length} done)…`); }); return p; };
    const guardP = Promise.all(['verify-sw.js', 'verify-sw.html'].flatMap((path) => [`/app/${c.bundle}/${path}`, `/site/${path}`].map((at) => step(fileOk(`${base}${at}`, path, at)))));
    // kanban #4708: this page's own public routes (daily.json testnet.alt: a seat the census names by a tailnet path -> its public host), for the lobby there
    const altP = step((async () => { try { const r = await fetch('daily.json', { cache: 'no-store' }); const d = r.ok ? await r.json() : null; return d && d.testnet && d.testnet.alt && typeof d.testnet.alt === 'object' ? d.testnet.alt : {}; } catch { return {}; } })());
    // THE WALLET'S FEDERATION, AS THE APP WOULD PICK IT (kanban #4531, measured: the first visit's balance came ~45 s after the move - the app
    // first drew a paid round's committee to read the federation records): the census this page checked against the chain names the
    // guardians; their signed records are read from the verified nodes and the OPEN one of lowest load is handed over (an invite only - the
    // app reads the records again and checks the invite names that federation). At most FED_PICK_MS a read; none found, none handed
    const fedP = step(federationForHandover([...verifiedAt.values()]));
    // this run is for the wallet signed in now (kanban #5414): the form stays open while it checks, and a second sign-in replaces `seed`. After every wait a run for a wallet no longer signed in
    // ends, saying nothing (the other sign-in's own run speaks), so nothing of one wallet goes anywhere on what was answered about another
    const who = seed, print = (await sha256(who)).slice(0, 16);
    if (seed !== who) return;
    // a wallet this browser does not know may run on a pocket elsewhere (kanban #5414): where it matters, the relay is asked before its seed goes anywhere; no answer, and he stays here
    const note = store.get(POCKET_RUNS_KEY + print);   // a wallet this browser notes as running elsewhere (old) is never "made now": it is asked for like any other
    const runs = pocket && pocket.on ? await step(walletSays({ asked: pocketAsked, made: madeNow(who) && note !== 'old', note, chromium: isChromium(), stage: pocket.way === 'stage', stageNew: pocket.way === 'stage' && stageNew(window), says: (ms) => pocketSaid.says(who, ms), tell: () => pocketSaid.tell(who) })) : { on: false };
    if (seed !== who) return;
    if (runs.note) store.set(POCKET_RUNS_KEY + print, runs.note);
    if (runs.stop) { stopped = true; progress(null); stateBad(runs.stop); return; }
    const pocketOn = runs.on;
    const pocketP = pocketOn ? step(pocketForNode({ base, readJson: (u) => getJson(u, { ms: 8000 }), readBytes: (u) => get(u, { ms: 8000 }) })) : null;
    if (!(await guardP).every(Boolean)) {
      unsafe.add(n.endpoint);
      if (seed !== who) return;
      stopped = true; progress(null); stateBad(`${nodeName(n.endpoint)} did not pass the safety check, so we stopped. Please choose another node.`); return;
    }
    unsafe.delete(n.endpoint);   // kanban #8415: a check that failed on one read and passes now: the node goes to the wallet again
    if (seed !== who) return;
    const [alt, federation] = await Promise.all([altP, fedP]);
    if (seed !== who) return;
    // kanban #4895: with the pocket flag the node gets NO seed and NO wallet connection (handoverWallet; kanban #5086 / ruling 16263: the ticket's
    // player key - the claim key - never reaches the hoster) - the wallet goes sealed, now with its federation, for the wallet frame of this origin.
    // The faucet welcome still comes (kanban #4895 part 4): the lobby receives it into the tab's pocket wallet and hands it at once to the main
    // wallet (ARENA_POCKET_SWEEP), so it lands at the login page's origin
    // kanban #5412 (decision (a1)): a pocket pays only rounds of protocol 42+. A node without them is skipped for one that has them; none has, and the player plays free games: the seed
    // goes to no node (kanban #6586)
    let free = pocketOn && POCKET_PAUSED.includes(POCKET_SWITCH.testnet4) ? 'paused' : null;
    if (pocketOn && !free) {
      const pf = await pocketP;
      if (seed !== who) return;
      T(`#5412 ${pf.on ? `the pocket: round ${pf.round.slice(0, 8)} runs protocol ${pf.protocol}` : `no pocket at this node: ${pf.why}`}`);
      if (!pf.on) {
        // kanban #8110: in the stage the node this tab showed last is not left, also when its list did not read - the pocket's seed, its locks and
        // the running round's records lie at that node's address, and no other node's lobby opens them
        const stays = pocket.way === 'stage' && (stage.nodeKept() || {}).node === n.node;
        if (stays) T(`#8110 the kept node stays: ${hostName(n.endpoint)}`);
        const other = skipped || stays ? null : await pocketNodeElsewhere({ nodes: [...verifiedAt].filter(([k]) => k !== n.node && (!censusKeys || censusKeys.has(k))).map(([node, endpoint]) => ({ node, endpoint })),
          check: async (x) => { const l = await checkPick(x, { localOk, network: listNetwork, light: true }); if (!l.ok) return l; const own = await checkOwnDirectory(new Map(ownFiles().filter((f) => l.files.has(f)).map((f) => [f, l.files.get(f)])), location.href); return own.ok ? l : own; }, fits: (b) => pocketForNode({ base: b, readJson: (u) => getJson(u, { ms: 8000 }), readBytes: (u) => get(u, { ms: 8000 }) }) });
        if (seed !== who) return;
        if (other) { stopped = true; T(`#6586 on to ${hostName(other.n.endpoint)}, whose rounds a pocket can pay`); picked = other.n; checked = other.c; return goNodeSite({ skipped: true }); }
        free = 'norounds';
      }
    }
    const fresh = takeNewWallet(who);
    // none named just now: the one this wallet was last handed over with, else the one only an unproven record speaks against (kanban #7094)
    if (federation) store.set(LAST_FEDERATION_KEY + print, federation);
    let walletFed = federation || store.get(LAST_FEDERATION_KEY + print) || fedHeld;
    if (pocketOn) {
      // kanban #7202: the wallet stays in the federation it began with; this page remembers which, for the frame at a node he was not at yet
      const mainFed = keptFederation({ store, print, pick: federation, open: fedsRead, idOf: inviteFederationId, takes: takesDeposits });
      const at = mainFed.federation || walletFed; walletFed = mainFed.before || at;
      const pr = await pocket.prepare({ federation: at, before: mainFed.before, elsewhere: !!mainFed.elsewhere && !fresh.made, ...fresh }); if (!pr || !pr.ok) T(`#4895 the wallet was not sealed for the frame: ${(pr && pr.why) || 'no answer'}`);
      if (seed !== who) return;
    }
    // only a pocket's hand-over goes into a frame; a wallet that still hands its seed over moves as before (kanban #5414)
    const staged = pocketOn && pocket.way === 'stage', place = staged ? stage.placeAt(base) : '';
    const unreadId = W.walletMarkOf(who).slice(0, 16);
    // kanban #8110: what a frame keeps at the node's address is gone when the browser is quit, so the staged pocket's seed is made and kept here
    let staging = {}, pocketTaken = null, pocketBorn = null;
    if (staged) {
      const TAB_KEY = 'arena.login.stage.pocket.tab';
      let prefer = null; try { prefer = sessionStorage.getItem(TAB_KEY); } catch { /* none noted */ }
      const ps = await stagePocketSeed({ store, locks: navLocks(), player: W.walletMarkOf(who), origin: new URL(base).origin, random: (len) => crypto.getRandomValues(new Uint8Array(len)), held: () => new Promise(() => {}), prefer, page: stagedPockets });
      if (seed !== who) return;
      if (ps.stop) { T(`#8110 no pocket for the frame: ${ps.stop}`); progress(null); stateBad('Your wallet could not be opened here. Your sats are safe. Try again in a moment.'); return; }
      const tabPrint = await stagePocketPrint(ps.seed);
      // with others handed, the note waits for the frame's word that it kept them (pocketTaken): a reload before that is handed them again
      // an older note is taken away then: it names a pocket this tab does not hold, and a reload that gets that one is handed no others
      if (!ps.more) try { sessionStorage.setItem(TAB_KEY, tabPrint); } catch { /* a reload takes the first free one */ }
      else try { sessionStorage.removeItem(TAB_KEY); } catch { /* the old note stays: a reload may be handed no others */ }
      if (seed !== who) return;
      // the other pockets of this wallet here, for the lobby to collect, with the player key the wallet frame says too (wallet-page.js start): public, and what the lobby compares
      staging = { pocketSeed: ps.seed, ...(ps.again ? { pocketAgain: true, ...(ps.born ? { pocketBorn: ps.born } : {}) } : {}), ...(ps.more ? { pocketMore: ps.more } : {}) };
      pocketBorn = (b) => stagePocketBorn({ ...b, store, locks: navLocks(), player: W.walletMarkOf(who), origin: new URL(base).origin, drew: !ps.again && b.print === tabPrint, page: stagedPockets });   // kanban #8375
      // a pocket the lobby took back is this tab's from now on: its lock is kept for the page's life and the next load hands it. Only one kept here for this player at
      // this node, and none another tab has
      pocketTaken = async (print) => {
        const kept = await stagePocketKeep({ store, locks: navLocks(), player: W.walletMarkOf(who), origin: new URL(base).origin, print, held: () => new Promise(() => {}), page: stagedPockets });
        if (kept && seed === who) try { sessionStorage.setItem(TAB_KEY, print); } catch { /* a reload takes the first free one */ }
      };
    }
    const handover = { alt, ...(store.get(`arena.sync.unread.${unreadId}`) ? { unread: unreadId } : {}), ...(walletFed ? { federation: walletFed } : {}), ...handoverWallet({ on: pocketOn, seedHex: hex(who), nwc, free }),
      // kanban #8379: whose the pocket is, so that it is kept under his name from the moment it is made: the public key the wallet frame says at its hello
      ...(pocketOn ? { pocketPlayer: hex(pageCurve.pointX(identitySecretFor(who))) } : {}), ...(justCreated ? { welcome: true } : {}), list: c.listText, release: c.release.version || '', bundle: c.bundle, selfHash: c.files.get('verify-sw.js').sha256,
      // kanban #4894: the node's key (the guard serves only what it signed), the release id and files (kept with any evidence), the submitter's payout script
      node: n.node, releaseId: c.releaseId, sums: c.sumsText, sigs: c.sigsText, ...(c.trust ? { trust: c.trust } : {}),
      nodes: walletNodes(), back: `${location.origin}${location.pathname}${location.search}`, ...(pocket && pocketOn ? pocket.handover() : {}), ...(place ? { search: place } : {}), ...staging };
    stateOk(`All good - opening ${nodeName(n.endpoint)}…`); progress(100, `All good - opening ${nodeName(n.endpoint)}…`);
    T(`guard checked at ${hostName(n.endpoint)} - to its /site/`);
    // the sha256 of the fragment goes with it (?h=): the node's page takes the fragment this page made and no other. The node learns nothing by it: with a seed
    // in it nobody can guess it, without one it holds only what the node may know
    const made = encodeURIComponent(JSON.stringify(handover)), h = await sha256(new TextEncoder().encode(made));
    if (seed !== who) return;
    if (staged) { if (!stage.show({ url: `${base}/site/verify-sw.html?h=${h}#arena-handover=${made}`, handover, node: n, pocketTaken, pocketBorn })) { progress(null); stateBad('Your wallet could not be opened here. Your sats are safe. Try again in a moment.'); } return; }
    toNode(`${base}/site/verify-sw.html?h=${h}#arena-handover=${made}`);
  };
  const signed = async (s, how, unlocking = null, listed = null) => {
    if (nostrIn) nostrIn.close();
    if (!(seedMade && hex(seedMade) === hex(s))) newWalletMs = 0;   // signed in to another wallet than the one just made
    seed = s; say('signin-state', how);
    // kanban #4887: kept on this device (the box is ticked by default), sealed under a key this browser cannot hand out
    if (rememberKv && (!$('remember') || $('remember').checked)) { try { await rememberLogin(rememberKv, { seed: s, nwc, ...knownOf(s) }); } catch (e) { console.log(`[arena] #4887 login not remembered: ${e.message}`); } }
    // kanban #6131: the unlock after the words would be lost with the page - waited for 4 s from when the server list is there, at most 8 s in
    // all (not after a log out meanwhile)
    if (unlocking) { const after = (ms) => new Promise((res) => setTimeout(res, ms)); await Promise.race([unlocking, Promise.resolve(listed).then(() => after(4000), () => {}), after(8000)]); if (seed !== s) return; }
    // kanban #4895: the pairing popup hands the wallet to its opener's wallet frame and closes
    if (pocket && pocket.pairOnly) { pocket.pairOpener(); return; }
    // kanban #4895: the wallet sealed for the hand-over, its key in this origin's cookie (sealed again with the federation before the move)
    if (pocket && pocket.on) { const pr = await pocket.prepare(); if (!pr || !pr.ok) console.log(`[arena] #5095 ${(pr && pr.why) || 'the wallet was not sealed for the node'}`); }
    if (redirectMode && checked && checked.listText) goNodeSite(); else runApp();
  };
  // EVERY STEP OF A SIGN-IN OR A NEW ACCOUNT SHOWN, AN ERROR AS A RED CARD (kanban #4708, the owner 2026-12-12 on his phone: "Signing in..."
  // and then nothing for a while; errors must be clearly red): the steps go to the list under the form, done ones checked; a failure marks
  // its step and the state line becomes the error card. A sign-in that has not finished after SIGNIN_LIMIT_MS says so instead of waiting on.
  // THE WALLET CONNECTION TYPED (kanban #4887, "Connect with Nostr Wallet Connect"): optional; checked by its shape here (a pubkey, a relay,
  // a secret), refused by name when it is not one
  const typedNwc = () => { const v = String(($('nwc-in') && $('nwc-in').value) || '').trim(); if (!v) return { uri: null }; const c = parseConnection(v); return c.ok ? { uri: v } : { why: `Nostr Wallet Connect: ${c.why}` }; };
  // THE STEPS IN A MODAL (kanban #4531, the owner 2026-12-13 on his phone: the "Signing in…" steps inline above the New-here card were easy
  // to miss): Sign in and Create open a small centered card on a dimmed backdrop with the step list and a progress bar - done steps green
  // with a check, the current one with a dot, a failure red with its reason and Close / Try again; the form stays underneath
  let stepsAgain = null;
  const stepsOpen = () => $('steps-modal').className === 'modal';
  const openSteps = (title, again) => {
    stepsAgain = again; say('steps-title', title); say('steps-state', ''); $('steps-state').className = 'mute';
    $('steps-fill').style.width = '4%'; $('steps-fill').className = ''; $('steps-actions').className = 'hidden';
    $('steps-modal').className = 'modal';
  };
  const closeSteps = () => { $('steps-modal').className = 'hidden'; };
  const stepsProgress = () => { const n = $('create-steps').querySelectorAll('li').length; $('steps-fill').style.width = `${Math.min(92, 8 + n * 12)}%`; };
  const stepsFail = (why) => {
    say('steps-state', why); $('steps-state').className = 'bad'; $('steps-fill').className = 'bad';
    $('steps-actions').className = 'row';
    $('steps-close').onclick = closeSteps;
    $('steps-again').onclick = () => { closeSteps(); if (stepsAgain) stepsAgain(); };
  };
  const stateOk = (t) => { say('signin-state', t); $('signin-state').className = ''; if (stepsOpen()) { say('steps-state', t); $('steps-state').className = 'mute'; } };
  const stateBad = (t) => { say('signin-state', t); $('signin-state').className = 'errcard'; if (stepsOpen()) stepsFail(t); };
  const stepsList = (title = null, again = null) => {
    const list = $('create-steps'); list.replaceChildren(); list.className = '';
    if (title) openSteps(title, again); else openSteps('Signing in', () => $('signin').click());
    // kanban #5186: the player reads `x` (plain words); `detail` (servers, hosts) goes to the console only
    const step = (x, detail) => { if (detail) console.log(`[arena] #5186 ${detail}`); for (const li of list.querySelectorAll('li.now')) li.className = 'done'; list.append(el('li', { cls: 'now', text: x })); stepsProgress(); };
    const fail = (why) => { for (const li of list.querySelectorAll('li.now')) { li.className = 'fail'; li.textContent += ` - ${why}`; } };
    const done = (x) => { for (const li of list.querySelectorAll('li.now')) li.className = 'done'; if (x) list.append(el('li', { cls: 'done', text: x })); };
    return { step, fail, done };
  };
  $('signin').onclick = async () => {
    if (refusal) return;
    const tn = typedNwc(); if (tn.why) { stateBad(tn.why); return; }
    stateOk('Signing in…');
    const st = stepsList();
    try {
      const name = $('name').value.trim().toLowerCase(), pin = $('pin').value;
      const work = (async () => {
        // A SEAT THAT IS RESTARTING (kanban #4531): when too few of the account's servers answered, asked again for up to 60 s, said as such
        // A REPEAT SIGN-IN ASKS NO SEAT (kanban #4531, the owner 2026-12-13): the servers this account's wallet named at its last sign-in on
        // this device are tried first; too few of them answering, or the name not found there, falls back to the seats at once
        let r = null, set = null, fromKept = false;
        let kept = W.keptAccountServers({ name, store, census: mayHoldShares(), localOk });
        const t1 = Date.now();
        for (const t0 = Date.now(); ;) {
          if (kept) { fromKept = true; set = kept; kept = null; st.step('Connecting to your wallet backups…', `using the ${set.length} sync servers this device keeps for this account`); }
          else { fromKept = false; st.step('Finding your wallet backups…', 'finding the sync servers of this account'); set = await servers(); }
          try { r = await W.signInPortableWallet({ name, pin, servers: set, ms: SIGNIN_PROBE_MS, mark: W.keptWalletMark({ name, store }), onStep: (x, d) => st.step(x, d) }); break; }
          catch (e) {
            // kanban #5186: by the error's code, not its words (the words are for the player)
            const code = e && e.code, again = code === W.SIGNIN_CODE.TOO_FEW || code === W.SIGNIN_CODE.SILENT;
            if (e && e.detail) console.log(`[arena] #5186 sign-in: ${e.detail}`);
            // kanban #6131: kept servers can hold another wallet's records only - all servers are asked, once (where silent nodes leave it open:
            // only at the player's next sign-in, no try is spent again by itself)
            if (fromKept && (again || code === W.SIGNIN_CODE.NO_WALLET || code === W.SIGNIN_CODE.UNREAD)) { W.forgetAccountServers({ name, store }); if (!e.unheard) continue; }
            // a wallet that moved left its old records there, with an old password or locked: the player's next sign-in asks all servers
            else if (fromKept && [W.SIGNIN_CODE.LOCKED, W.SIGNIN_CODE.WAIT, W.SIGNIN_CODE.WRONG].includes(code)) W.forgetAccountServers({ name, store });
            if (!again || Date.now() - t0 > 60000) throw e;
            st.step(`Some of your wallet backups did not answer yet (a node may be restarting). Trying again in 5 seconds… (${Math.round((Date.now() - t0) / 1000)} s)`);
            await new Promise((res) => setTimeout(res, 5000));
          }
        }
        // A SET FOUND SHORT IS RE-SHARED NOW (kanban #4465, spec §24C.1: "a wallet that finds fewer than all its servers re-shares with a new key
        // to a full set at the next sign-in"): a re-share that fails is said and tried again at the next sign-in; the app runs either way.
        let how = 'Signed in.';
        // kanban #4887: a wallet connection typed now that the backup does not hold yet is sealed into it (one setup ever); one kept is restored
        const newNwc = tn.uri && tn.uri !== r.nwc ? tn.uri : null;
        console.log(`[arena] wallet opened in ${Date.now() - t1} ms (${fromKept ? 'servers kept on this device' : 'servers found'})`);
        // a wallet of 2 of 2 is never written anew (kanban #7982): no attempt, and no later try is promised (kanban #6131)
        const write = r.needsReshare || newNwc, twoOnly = r.threshold === 2 && r.count === 2;
        if (write && twoOnly) how = `Signed in. This wallet is kept on two nodes only, so ${newNwc ? 'your wallet connection was not saved in it' : 'its backup cannot be changed'}.`;
        // a re-share draws from the whole census: the seats are asked for it when the kept servers were used
        if (write && !twoOnly && fromKept) { st.step('Finding your wallet backups…', 'finding the sync servers of this account'); set = await servers({ wait: false }); }
        let keepSet = r.set;
        if (write && !twoOnly) {
          st.step(newNwc ? 'Saving your wallet connection in your encrypted backup…' : 'Refreshing your wallet backups…', newNwc ? 'saving the NWC link into the backup' : 're-sharing to a full set of sync servers');
          try { const rs = await W.resharePortableWallet({ name, pin, signedIn: r, servers: set, onStep: (x, d) => st.step(x, d), ...(newNwc ? { nwc: newNwc } : {}) });
            if (rs && Array.isArray(rs.set)) keepSet = rs.set;
            if (rs && rs.failed) {
              console.log(`[arena] #5186 re-share stopped: the share at ${String(rs.failed.server).slice(0, 16)} was not written (${rs.failed.why})`);
              how = `Signed in. ${newNwc ? 'Your wallet connection could not be saved' : 'Your wallet backups could not be refreshed'} this time - it is tried again at your next sign-in.`;
            } else how = newNwc ? 'Signed in. Your wallet connection is saved in your encrypted backup.' : 'Signed in. Your wallet backups were refreshed.'; }
          catch (e) {
            console.log(`[arena] #5186 ${newNwc ? 'saving the wallet connection' : 're-share'} failed: ${(e && (e.detail || e.message)) || e}`);
            how = `Signed in. ${newNwc ? 'Your wallet connection could not be saved' : 'Your wallet backups could not be refreshed'} this time - it is tried again at your next sign-in.`;
          }
        }
        nwc = newNwc || r.nwc || null;
        W.keepAccountServers({ name, store, servers: set, set: keepSet });
        return { r, how };
      })();
      let t; const late = new Promise((_, no) => { t = setTimeout(() => no(new Error(`Signing in took too long (${SIGNIN_LIMIT_MS / 1000} seconds): your wallet backups did not answer. Please try again in a minute, or choose another node.`)), SIGNIN_LIMIT_MS); });
      const { r, how } = await Promise.race([work, late]).finally(() => clearTimeout(t));
      st.done('Signed in');
      // kanban #6131: records under the name that could not all be read - kept for this wallet until a sign-in reads them or its words are typed
      const unreadKey = `arena.sync.unread.${W.walletMarkOf(r.seed).slice(0, 16)}`;
      if (r.unread) store.set(unreadKey, '1'); else store.del(unreadKey);
      if (r.entropy) knowWords(r.seed, { entropy: r.entropy });   // #8435
      signed(r.seed, how);
    }
    catch (e) { const m = String((e && e.message) || e); st.fail(m); stateBad(m); }
  };
  // ONE CREATION AT A TIME (kanban #6115): Enter pressed twice on the button clicks it twice, and two creations under one name and password
  // leave two wallets no sign-in can tell apart. The words of each press are kept in memory: a creation may go on with an earlier press's wallet
  let creating = false;
  const wordsMade = new Map();   // seed hex -> the 12 words made in this visit
  $('create').onclick = async () => {
    if (refusal || creating) return;
    const name = $('name').value.trim().toLowerCase(), pin = $('pin').value;
    const tn = typedNwc();
    const why = W.signInNameRefusal(name) || W.portableSecretRefusal(pin) || tn.why;
    if (why) { stateBad(why); return; }
    nwc = tn.uri;
    // kanban #4889: a new wallet is 12 words; its seed is what those words open
    const w = newShortWallet();
    const s = w.seed, madeMs = Date.now();
    newWalletMs = 0;
    wordsMade.set(hex(s), w.words);
    creating = true;
    stateOk('Creating your wallet…');
    try {
      // THE ACCOUNT STATUS (kanban #4532): every step a line, done ones checked, a failing one red with its reason
      const list = $('create-steps'); list.replaceChildren(); list.className = '';
      openSteps('Creating your wallet', () => $('create').click());
      const step = (x, detail) => { if (detail) console.log(`[arena] #5186 ${detail}`); for (const li of list.querySelectorAll('li.now')) li.className = 'done'; list.append(el('li', { cls: 'now', text: x })); stepsProgress(); };
      step('Finding nodes to keep your wallet backup…', 'finding the sync servers');
      let made, found;
      try { found = await servers(); made = await W.createPortableWallet({ name, pin, seed: s, servers: found, fewOk: onTestnet(), onStep: step, nwc, entropy: w.entropy ? hex(w.entropy) : null });
        W.keepAccountServers({ name, store, servers: found, set: made.set });
        W.forgetWalletMark({ name, store }); }   // kanban #6131: a new wallet under this name - an old mark would refuse it
      catch (e) { if (e && e.detail) console.log(`[arena] #5186 create: ${e.detail}`); for (const li of list.querySelectorAll('li.now')) { li.className = 'fail'; li.textContent += ` - ${String(e.message || e)}`; } throw e; }
      for (const li of list.querySelectorAll('li.now')) li.className = 'done';
      list.append(el('li', { cls: 'done', text: 'Account created' }));
      say('signin-state', 'Account created.'); closeSteps();
      say('words-note', made.count < 3 ? `Test network: your wallet backup is kept on ${made.count} nodes, and ${made.threshold} of them are needed to open it. On the main network it is kept on at least 3 independent nodes.` : '');
      $('words-note').className = made.count < 3 ? 'note warn' : 'hidden';
      // kanban #6115: the wallet of an earlier press, found again - its seed, words and wallet connection, not this press's
      madeAgain = !!made.seed;   // found again, it may have been used elsewhere since the failed press: not sealed as new (kanban #5414)
      if (!made.seed) { newWalletMs = madeMs; seedMade = w.seed; } else if (wordsMade.has(hex(made.seed))) { newWalletMs = madeMs; seedMade = made.seed; }
      if (made.seed) { nwc = made.nwc; if (made.entropy) knowWords(made.seed, made); showWords(made.seed, wordsMade.get(hex(made.seed)) || null); }
      else showWords(w.seed, w.words);
    } catch (e) { stateBad(String(e.message || e)); }
    finally { creating = false; }
  };
  // THE 24 WORDS, SHOWN ONCE, THEN ASKED BACK (kanban #4532): a numbered grid with a copy button; "I wrote them down" asks three of them at
  // random; "Verify later" goes on without
  const showWords = (s, words = null, { created = true, taken = () => {} } = {}) => {
    const shown = words ? { words, note: '' } : theWords(s);
    $('signin-main').className = 'hidden';
    const done = () => { $('words-box').className = 'hidden'; $('words').replaceChildren(); setMode('signin'); if (created) justCreated = true; taken(); signed(s, created ? 'Account created.' : 'Opened with your Nostr account.'); };
    fillWords(shown.words, done);
    if (shown.note) say('words-sub', shown.note);
  };
  // THE WORDS' BOX (kanban #4532, #8435): a numbered grid with a copy button; "I wrote them down" asks three of them at random; `done` by a
  // right check or by the link beside
  function fillWords(words, done) {
    say('words-title', words ? `Your ${words.length} words` : 'Your backup');
    $('words-done').className = $('words-copy').className = words ? '' : 'hidden';
    $('words').replaceChildren(...(words || []).map((w, i) => el('li', {}, el('span', { cls: 'n', text: String(i + 1) }), el('span', { text: w }))));
    $('words-box').className = 'words'; $('words-shown').className = ''; $('words-verify').className = 'hidden';
    $('words-copy').onclick = async () => { try { await navigator.clipboard.writeText(words.join(' ')); say('words-copied', 'Copied.'); } catch { say('words-copied', 'Copy is not allowed here - write them down.'); } };
    $('words-later').onclick = done;
    $('words-done').onclick = () => {
      const ask = [...crypto.getRandomValues(new Uint32Array(words.length))].map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]).slice(0, 3).map(([, i]) => i).sort((a, b) => a - b);
      $('words').replaceChildren(); $('words-shown').className = 'hidden'; $('words-verify').className = '';
      $('words-ask').replaceChildren(...ask.map((i) => el('label', {}, el('span', { text: `Word ${i + 1}` }), el('input', { 'data-i': String(i), autocomplete: 'off', spellcheck: 'false' }))));
      $('words-check').onclick = () => {
        const bad = [...$('words-ask').querySelectorAll('input')].filter((x) => x.value.trim().toLowerCase() !== words[Number(x.dataset.i)]);
        if (bad.length) { say('words-why', `Word ${bad.map((x) => Number(x.dataset.i) + 1).join(', ')} does not match. Check what you wrote down.`); return; }
        say('words-why', ''); done();
      };
      $('words-later2').onclick = done;
    };
  }
  for (const id of ['name', 'pin']) $(id).addEventListener('input', () => { if ($('signin-state').className !== 'bad') say('signin-state', ''); });
  $('words-go').onclick = () => {
    if (refusal) return;
    const r = seedFromPhrase($('words-in').value); $('words-in').value = '';
    if (!r || !r.ok) { say('signin-state', (r && r.why) || 'those are not the 12 or 24 words of a wallet'); return; }
    const tn = typedNwc(); if (tn.why) { stateBad(tn.why); return; }
    nwc = tn.uri;
    if (r.entropy) knowWords(r.seed, { entropy: hex(r.entropy) });
    // kanban #6131: with a name typed, the owner key asks every record under it to unlock (those wrong passwords locked open again; signed()
    // waits for that a moment before the page moves on). Only a server that takes it shows that this wallet has a record under this name -
    // the browser fills the name in - and only then this device keeps which wallet it is; the next sign-in then asks all servers
    const name = $('name').value.trim().toLowerCase(), named = !W.signInNameRefusal(name);
    const onOwner = () => { W.keepWalletMark({ name, store, seed: r.seed }); W.forgetAccountServers({ name, store }); };
    store.del(`arena.sync.unread.${W.walletMarkOf(r.seed).slice(0, 16)}`);
    const listed = named ? servers() : null;
    signed(r.seed, 'Opened with your words.', !named ? null : (async () => W.unlockPortableWallet({ name, seed: r.seed, servers: await listed, every: true, onOwner }))().catch((e) => console.log(`[arena] #6131 unlock after the words: ${(e && e.message) || e}`)), listed);
  };
  // LOGIN WITH NOSTR (kanban #7855, verify-nostr.js): it ends in a seed, which goes the way the words' seed goes; a new wallet's words are offered
  let nostrSteps = null, linked = null;   // the wallet link this device remembers for the very wallet the Nostr login gives
  nostrIn = nostrPanel({ $, store,
    ready: () => { if (refusal) return false; const tn = typedNwc(); if (tn.why) stateBad(tn.why); return !tn.why; },
    opened: () => { say('signin-state', ''); $('signin-state').className = ''; for (const id of ['signin-choice', 'signin-fields', 'restore', 'signin-back']) $(id).className = 'hidden'; say('signin-title', 'Login with Nostr'); },
    closed: () => setMode(store.get(MODE_KEY) || 'choice'),
    bar: { open: (title, again) => { say('signin-state', ''); nostrSteps = stepsList(title, again); return { step: nostrSteps.step, fill: (p) => { $('steps-fill').style.width = `${p}%`; $('steps-fill').className = 'wait'; } }; },
      fail: (why) => { nostrSteps.fail(why); stateBad(why); }, close: closeSteps },
    known: async (s) => { linked = null; const r = seed ? { seed, nwc } : ownWallet || (rememberKv ? await recallLogin(rememberKv) : null); if (r && hex(r.seed) === hex(s)) linked = r.nwc || null; return !!r && hex(r.seed) !== hex(s); },
    // #8435: a new wallet whose words are not shown is created all the same
    finish: (s, made, more) => { nwc = typedNwc().uri || linked; knowWords(s, more || {}); const created = !!(more && more.created); if (more && more.unused) { newWalletMs = Date.now(); seedMade = s; madeAgain = false; } if (!made && created) justCreated = true; if (made) { $('words-note').className = 'hidden'; showWords(s, null, more); } else signed(s, created ? 'Account created.' : 'Opened with your Nostr account.'); },
  });
  // 6. the app, in a frame of its own origin, from this page's own directory; 7. what crosses
  // A LOBBY THAT CANNOT START HERE (kanban #4531, owner 2026-12-12 07:53 local on seat2: "Not started: this page's own directory holds another
  // file than the release the node runs - arena-client.js: expected dfe4031e…, got 3ce2319a…"): its own card - which node, which file, what
  // was expected and found - and one way on; the node is not kept as the player's choice
  const launchError = (n, own) => {
    if (n) { try { const c = JSON.parse(store.get(CHOSEN_KEY) || 'null'); if (c && c.node === n.node) store.del(CHOSEN_KEY); } catch { /* none kept */ } }
    say('launch-error-title', `Could not launch Lobby on ${n ? nodeName(n.endpoint) : 'this node'}`);
    say('launch-error-why', 'This node runs another release than this page, so the lobby is not started here.');
    const row = el('tr', {}, el('td', { text: String(own.path || '?') }), el('td', { text: String(own.expected || '?').slice(0, 16) + '…' }), el('td', { text: String(own.got || 'nothing').slice(0, 16) + '…' }));
    $('launch-error-files').querySelector('tbody').replaceChildren(row);
    $('launch-error').className = '';
    $('launch-error-try').onclick = changeNode;
    $('notice').className = 'hidden';
  };
  const runApp = async () => {
    const who = seed;   // kanban #5414: this run's wallet, as in goNodeSite - a run for a wallet no longer signed in ends after its next wait
    // kanban #5414: the framed lobby hands the seed to its own frame, so a wallet that may run on a pocket is asked about first, as before the move to a node. chromium false: a framed lobby cannot
    // run a pocket, whatever the browser is, so ?pocket=1 asks for nothing here
    if (pocket && pocket.on && seed) {
      const print = (await sha256(who)).slice(0, 16);
      if (seed !== who) return;
      const note = store.get(POCKET_RUNS_KEY + print);
      const runs = await walletSays({ asked: false, made: madeNow(who) && note !== 'old', note, chromium: false, says: (ms) => pocketSaid.says(who, ms), tell: () => pocketSaid.tell(who) })
        .catch(() => ({ stop: 'Your wallet cannot be checked right now. Your sats are safe. Try again in a moment.' }));
      if (seed !== who) return;   // another sign-in began while the relay was asked: this one does not go on with a wallet nobody asked about
      if (runs.note) store.set(POCKET_RUNS_KEY + print, runs.note);
      const stop = runs.stop || (runs.on ? 'This wallet lives in this browser, but this window cannot open it. Open your login page in a normal browser window.' : null);
      if (stop) { progress(null); stateBad(stop); return; }
    }
    show('app-step');
    crumb('lobby'); $('create-steps').className = 'hidden';
    $('pin').value = '';
    // THE NODE'S FILES, CHECKED IN THE BACKGROUND (kanban #4531): the app runs from this page's own directory, held below to the signed list of
    // the picked release - that is what makes it safe to start. Whether the node itself serves those files (~30 MB) is checked beside it; a
    // node found serving other bytes is named at once and the player is told to change node
    if (fullCheck) fullCheck.then((f) => { if (!f.ok) { if (f.servedFile) reportServed(f.servedFile); say('notice', f.servedFile ? SERVED_FILE_NOTICE : `This node serves a file that is not in its signed release (${f.path || f.why}). Change node.`); $('notice').className = 'notice bad'; } });
    // the app's files, from this page's own directory, each held to the picked release's list before the frame gets its URL (ruling 12713 Q1)
    const own = await checkOwnDirectory(checked.files, location.href);
    if (seed !== who) return;
    if (!own.ok) { launchError(picked, own); return; }
    say('bar-files', `${checked.verified} files verified at the node, ${own.checked} here`);
    // one wallet, one framed app (kanban #4415): this tab holds the wallet before the app gets its keys
    if (waiting) waiting.abort();
    if (held) { held.release(); held = null; }
    const stop = new AbortController(); waiting = stop;
    const mine = who;
    const h = await holdWallet(mine, { signal: stop.signal, onBusy: () => { say('notice', WALLET_BUSY); $('notice').className = 'notice bad'; } });
    if (waiting === stop) waiting = null;
    if (!h.ok) return;
    if (seed !== mine || stop.signal.aborted) { h.release(); return; }
    held = h;
    if (h.waited) { say('notice', ''); $('notice').className = 'hidden'; }
    const kept = await frameStore(who);
    if (seed !== who) { h.release(); if (held === h) held = null; return; }
    fstore = kept;
    frame = el('iframe', { sandbox: 'allow-scripts', title: 'Bitcoin Arena', referrerpolicy: 'no-referrer' });
    frame.src = new URL('index.html', location.href).href;
    $('app').replaceChildren(frame);
    // kanban #4859 (prepub K-02): this frame's line, bound to the app's own document (frameLink)
    if (link) link.close();
    link = frameLink(frame.contentWindow, { onMessage: (m) => fromFrame(m, link) });
    link.wallet = who;   // kanban #5414: the one wallet this frame may be booted with
  };
  addEventListener('message', async (ev) => {
    // kanban #4501: the opener's confirm requests, handed to the frame as confirm-in with the browser's origin - nothing else of anyone else's
    { const inMsg = confirmRelayIn({ event: ev, opener: window.opener, confirm: confirmRound, askers });
      if (inMsg) { if (link) link.send(inMsg); return; } }
    if (!frame || !link) return;
    const m = link.fromWindow(ev);   // the page answers only its own frame's app (kanban #4859)
    if (m) fromFrame(m, link);
  });
  const fromFrame = async (m, l) => {
    if (l !== link || !frame) return;
    const reply = (o) => l.send(o);
    const who = l.wallet;
    if (m.t === 'ready' && who && seed === who) l.boot({ t: 'boot', config: picked.config || {}, wallet: { seed: hex(who) },   /* kanban #5414: runApp starts no frame for a wallet that runs on a pocket */ ...(confirmRound && window.opener ? { confirm: confirmRound } : {}), ...(back ? { returned: back.returned, via: back.via } : {}) }, m);   // ruling 12713 Q1: config and wallet only; #4501: the confirmation's round
    else if (m.t === 'confirm-out') { const o = confirmRelayOut({ message: m, opener: window.opener, askers }); if (o) { try { window.opener.postMessage(o.data, o.origin); } catch { /* that window is gone */ } } }   // kanban #4501
    else if (m.t === 'store-get') reply({ t: 'store-value', key: m.key, value: await fstore.get(m.key), id: m.id ?? null });
    else if (m.t === 'store-put') reply({ t: 'store-done', key: m.key, ok: await fstore.put(m.key, m.value), id: m.id ?? null });
    else if (m.t === 'store-del') reply({ t: 'store-done', key: m.key, ok: fstore.del(m.key), id: m.id ?? null });
    else if (m.t === 'open-round') {
      // the notice is this page's own, and the way back is this page (§24C.4: never a link the node chose)
      const h = m.handoff && typeof m.handoff === 'object' ? { ...m.handoff, back: handoffBackOf(location) } : null;
      const c = h ? handoffCheck(h) : { ok: false, why: 'no handoff' };
      if (!c.ok) { reply({ t: 'open-round-refused', why: c.why }); return; }
      let url; try { url = handoffPlayUrl(m.hoster, h); } catch (e) { reply({ t: 'open-round-refused', why: e.message }); return; }
      say('notice', `This round is operated by its drawn nodes and hosted by node ${String(h.hoster).slice(0, 8)} at ${new URL(url).host}. You are leaving this page for it; a node never asks for your name, PIN or words.`);
      $('notice').className = 'notice';
      setTimeout(() => location.assign(url), 2000);
    } else if (m.t === 'sign-out') { seed = null; fstore = null; l.close(); link = null; frame.remove(); frame = null; if (held) { held.release(); held = null; } show('signin-step'); say('signin-state', 'Signed out.'); }
  };
  const returned = new URLSearchParams(location.search).get('returned');
  if (returned && /^[0-9a-f]{64}$/.test(returned)) say('returned', `Back from round ${returned.slice(0, 16)}. Sign in again to see your result.`);
  if (auto) trustThisPage().then(() => (storedList() ? Promise.resolve() : trustPublishers([BUILT_IN]))).then(() => fastStart());
  else if (storedList()) listNodes();   // kanban #4530: the testnet page trusts the built-in publisher by itself
  else askPublisher();
}

// ---- start ----
if (typeof document !== 'undefined') {
  if (location.hash === '#check') startChecker(); else startLogin();
}
