// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// "LOGIN WITH NOSTR" ON THE LOGIN PAGE (kanban #7855). Five ways to a signer - a signer app (QR code or link), a bunker address, the secret key
// (nsec), a new account, a browser extension - and from the signer to the wallet's seed (nostr/nostr-login.js seedFor). Then the page takes the
// seed exactly as it takes one opened with the 12 or 24 words.
//   nostrFlow   the logic: ONE state at a time, handed to `show`; every wait has a bar that only moves forward and says what is going on (owner
//               2026-12-28), and where the player has to act, what to do and how long is left. Back ends it by its signal: nothing is published after.
//   nostrPanel  the same states in the page's elements and its own progress window.
// The secret key is never stored, never logged and never in a message; a signer's or relay's own words are not shown.
import { qrcode } from './vendor-qrcode.js';
import * as nostrLib from '../nostr/nostr-login.js';

/** How long one login may take while it waits for the player or the network. Proof of work stops this clock. */
export const NOSTR_LIMIT_MS = 300000;
const SETTLE_MS = 7500, SPREAD_MS = 4400;

/** A bunker address as this page takes it: the signer's key and one to four wss relays. No names: a name asks a foreign server for the address. */
export function bunkerRefusal(text) {
  const m = /^bunker:\/\/([0-9a-f]{64})\/?\?(\S+)$/i.exec(String(text || '').trim());
  const plain = 'This is not a bunker address. It starts with bunker:// and names at least one relay. Copy it again from your signer app.';
  if (!m) return plain;
  try { nostrLib.bunkerAddress(text); } catch { return plain; }
  const relays = new URLSearchParams(m[2]).getAll('relay');
  if (!relays.length) return plain;
  if (relays.length > 4) return 'This bunker address names more than 4 relays. Choose fewer in your signer app and copy it again.';
  for (const r of relays) { let u; try { u = new URL(r); } catch { return plain; } if (u.protocol !== 'wss:' || u.username || u.password) return 'This bunker address names a relay without a secure connection (wss://). Choose another relay in your signer app.'; }
  return null;
}

// what the page says for what the login module (or a signer, a relay) threw: the module's sentences by their meaning, anything else by the step
const WORDS = [
  [/^Your wallet was not found on the Nostr relays/, 'Your wallet was not found on the Nostr relays. No new one was made. Try again later, or open your wallet with your words.'],   // kanban #8435: the module's own sentence
  [/^no Nostr extension/, 'No Nostr extension was found in this browser (Alby, nos2x, …). Install one and reload this page, or choose another way.'],
  [/does not support NIP-44/, 'Your Nostr extension cannot encrypt your wallet safely (it has no NIP-44). Update it, or choose another way.'],
  [/cannot sign events/, 'Your Nostr extension cannot sign. Update it, or choose another way.'],
  [/did not say which Nostr account/, 'Your signer did not say which account it holds. Open it, choose an account and try again.'],
  [/npub/, 'This is your public key (npub). Your secret key starts with nsec1.'],
  [/not an nsec/, 'This is not a Nostr secret key. It starts with nsec1.'],
  [/another account/, 'Another account was chosen in your signer meanwhile. Nothing was changed. Choose the account you want and try again.'],
  [/did not decrypt|does not hold a seed/, 'Your wallet was found on Nostr, but your signer could not open it. It is left as it is. Allow decrypting in your signer and try again.'],
  [/stopped answering before your wallet was sure/, 'The Nostr relay stopped answering before your wallet was safe. Try again in a moment: if it was kept, it is found again.'],
  [/no Nostr relay answered|did not answer/, 'The Nostr relays did not answer. Your wallet is safe and no second one was made. Try again in a moment.'],
  [/did not keep your new wallet|no relay took/, 'The Nostr relay did not keep your new wallet, so none was made. Try again in a moment.'],
  [/did not encrypt|could not read back|did not sign|something else than it was asked/, 'Your signer did not answer as it should. No wallet was made. Update it, or choose another way.'],
];
/** The plain words for `e`; `remote`: a signer was asked, so an unknown text is most likely its "no". */
export function nostrWords(e, remote = false) {
  const m = String((e && e.message) || e || '');
  for (const [re, words] of WORDS) if (re.test(m)) return words;
  return remote ? 'Your signer said no, or the connection to it was lost. Try again and confirm in your signer.' : 'That did not work. Try again in a moment.';
}

// each wait: its words, the part of the bar it runs through and how long that takes (null: up to the time limit)
const STEPS = {
  signer: ['Asking your signer…', 4, 40, null],
  relays: ['Connecting to Nostr…', 40, 50, 5000],
  read: ['Reading your wallet from Nostr…', 50, 60, 5000],
  make: ['Making your wallet…', 60, 68, 2000],
  publish: ['Saving your encrypted wallet on Nostr…', 68, 75, 7400],
  work: ['Computing the proof of work the relay asks of new accounts. This can take some minutes…', 75, 80, null],
  settle: ['Making sure your account has only one wallet…', 80, 93, SETTLE_MS],
  spread: ['Saving copies on more relays…', 93, 96, SPREAD_MS],
  open: ['Opening your wallet…', 96, 99, 3000],
};
const OF_SEED = { relays: 'relays', read: 'read', signer: 'make', publish: 'publish', settle: 'settle', spread: 'spread' };
const ASK = { app: 'Confirm in your signer app if it asks you.', bunker: 'Confirm in your signer app if it asks you.', extension: 'Confirm in your browser extension if it asks you.' };

/**
 * The login's states: { at: 'closed' | 'choose' | 'key' | 'wait' | 'ask' | 'failed' } with
 *   key     nsec: the new account's key, shown once
 *   wait    way, step (words), pct (0-100, never less than before), act (what the player has to do) + left (ms), uri (QR code and link), auth (a
 *           page of the signer to open), open (true for the last step)
 *   ask     another wallet is open or remembered on this device: replace it?
 *   failed  why
 * `known(seed)` answers whether ANOTHER wallet is open or remembered; `finish(seed, made)` takes the wallet (made: its words are offered).
 */
export function nostrFlow({ show, finish, known = async () => false, lib = nostrLib, relays = undefined, signerRelays = undefined, limitMs = NOSTR_LIMIT_MS, seedOptions = {},
  pool = () => new lib.SimplePool(), tickMs = 200, store = { get: () => null, set() {}, del() {} } }) {
  let run = null, state = { at: 'closed' }, account = null, last = null;
  // accounts whose words are still to be shown (a new wallet, or one that went out without the relay's last word): public keys only, kept in the
  // browser so that a reload does not lose it, and in memory where the storage is blocked
  const unsure = new Set(), had = new Set(), sent = new Map(), KEY = 'arena.verify.nostr-words', HAD = 'arena.verify.nostr-words-taken';
  // the accounts this browser saw a wallet of (kanban #8435): public keys only
  const seen = new Set(), SEEN = 'arena.verify.nostr-had';
  const list = (key) => { try { const l = JSON.parse(store.get(key) || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } };
  const kept = () => list(KEY);
  const owed = (k) => unsure.has(k) || kept().includes(k);
  // the seeds this page sent out itself, per account, until the words are taken; never stored (kanban #7855)
  const mark = (seed) => Array.from(seed).join();
  const hadOne = (k) => seen.has(k) || list(SEEN).includes(k) || was(k);
  const keepSeen = (k) => { seen.add(k); try { const l = list(SEEN); if (!l.includes(k)) store.set(SEEN, JSON.stringify([...l, k])); } catch { /* blocked: memory only */ } };
  // of those, the ones whose wallet was the seed their nsec gives: the nsec opens that one again when no relay holds it any more
  const own = new Map(), OWN = 'arena.verify.nostr-own', ownSeed = (k) => (own.has(k) ? own.get(k) : list(OWN).includes(k));
  const keepOwn = (k, yes) => { own.set(k, yes); try { const l = list(OWN).filter((x) => x !== k); if (yes) l.push(k); if (l.length) store.set(OWN, JSON.stringify(l)); else store.del(OWN); } catch { /* blocked: memory only */ } };
  // the accounts whose words the player has taken once: a wallet that is only not sure to be on the game's relay does not offer them again (kanban #7855)
  const was = (k) => had.has(k) || list(HAD).includes(k);
  const took = (k) => { had.add(k); try { const l = list(HAD); if (!l.includes(k)) store.set(HAD, JSON.stringify([...l, k])); } catch { /* blocked: memory only */ } };
  const owe = (k, yes) => {
    if (yes) unsure.add(k); else unsure.delete(k);
    try { const l = kept().filter((x) => x !== k); if (yes) l.push(k); if (l.length) store.set(KEY, JSON.stringify(l)); else store.del(KEY); } catch { /* blocked: memory only */ }
  };
  const to = (s) => { state = s; show(s); };
  /** Ends the running login: its signal, clocks, signer and connections. */
  const end = (why) => {
    const r = run; run = null; if (!r) return;
    clearInterval(r.tick); clearTimeout(r.limit); r.stop.abort(why);
    if (r.signer) { try { Promise.resolve(r.signer.close()).catch(() => {}); } catch { /* closed already */ } }
    try { r.pool.destroy(); } catch { /* closed already */ }
  };
  const fail = (r, why) => { if (run !== r) return; end(why); to({ at: 'failed', why }); };
  /** The time limit runs anew from here; `off`: it stands still. */
  const clock = (r, off = false) => { clearTimeout(r.limit); r.until = off ? null : Date.now() + limitMs; if (!off) r.limit = setTimeout(() => fail(r, r.act ? 'Time is up: your signer did not confirm within 5 minutes. Try again.' : 'This took longer than 5 minutes. Try again in a moment.'), limitMs); };
  const paint = (r) => {
    if (run !== r || !r.step) return;
    const [step, from, till, ms] = STEPS[r.step], part = r.part !== null ? r.part : Math.min(1, (Date.now() - r.since) / (ms || limitMs));
    r.pct = Math.max(r.pct, Math.min(till, from + (till - from) * part));
    to({ at: 'wait', way: r.way, step, pct: r.pct, act: r.act, left: r.act && r.until ? Math.max(0, r.until - Date.now()) : null, uri: r.uri, auth: r.auth, open: r.step === 'open' });
  };
  const step = (r, name, act = null) => { if (run !== r) return; r.step = name; r.act = act; r.uri = null; r.part = null; r.since = Date.now(); paint(r); };

  const signerFor = async (r, text) => {
    const { signal } = r.stop, onauth = (u) => { let l; try { l = new URL(u); } catch { return; } if (l.protocol !== 'https:' || run !== r) return; r.auth = l.href; r.act = 'Your signer wants you to allow this login on its own page.'; paint(r); };
    if (r.way === 'nsec') return lib.signerFromNsec(text);
    if (r.way === 'new') return account.signer;
    if (r.way === 'extension') { step(r, 'signer', 'Confirm in your browser extension.'); return lib.extensionSigner(undefined, { signal }); }
    if (r.way === 'bunker') { step(r, 'signer', 'Open your signer app and confirm this login.'); return lib.bunkerSigner(text, { pool: r.pool, onauth, signal }); }
    const c = lib.nostrConnect({ pool: r.pool, onauth, signal, ...(signerRelays ? { relays: signerRelays } : {}) });
    step(r, 'signer', 'Scan this code with your signer app, or open the app on this device. Then confirm there.');
    r.uri = c.uri; paint(r);
    return c.signer;
  };
  const go = async (way, text) => {
    end('another way was chosen');
    const r = run = { way, stop: new AbortController(), pool: pool(), pct: 0, part: null, act: null, uri: null, auth: null, step: null, signer: null };
    clock(r); r.tick = setInterval(() => paint(r), tickMs);
    try {
      if (way === 'nsec' || way === 'new') step(r, 'relays');
      const signer = await signerFor(r, text);
      if (run !== r) { try { Promise.resolve(signer.close()).catch(() => {}); } catch { /* closed already */ } return; }
      r.signer = signer; r.auth = null;
      const act = ASK[way] || null, again = owed(signer.pubkey);
      const got = await lib.seedFor(signer, { pool: r.pool, signal: r.stop.signal, fresh: way === 'new', hadWallet: hadOne(signer.pubkey) && (ownSeed(signer.pubkey) ? 'derived' : true), settle: SETTLE_MS, ...(relays ? { relays } : {}), ...seedOptions,
        onSent: (seed) => sent.set(signer.pubkey, (sent.get(signer.pubkey) || new Set()).add(mark(seed))),
        onStep: (s) => { if (s === 'publish') owe(signer.pubkey, true); step(r, OF_SEED[s], s === 'read' || s === 'signer' ? act : null); },
        onMining: () => { clock(r, true); step(r, 'work'); r.part = 0; },
        onWork: (f) => { if (run !== r) return; if (f < 1 || r.step !== 'work') { r.part = 1 - Math.exp(-f); return; } if (r.until === null) clock(r); r.act = act; } });
      if (run !== r) return;
      const pk = signer.pubkey;
      keepSeen(pk); if (way === 'nsec' || way === 'new') keepOwn(pk, !!(got.derived || got.from === 'derived'));   // a signer cannot tell
      const created = got.created || !!sent.get(pk)?.has(mark(got.seed));   // also a wallet an earlier try here sent out before it broke off
      const made = got.created || again || (got.atHome === false && !was(pk));   // found only elsewhere: its words may never have been shown
      owe(pk, made);
      // THE WORDS ONLY WHERE THE WALLET HAS TOO FEW KEEPERS (kanban #8435): not when two relays of our own hold it (the only one of a list of one),
      // not for a seed the nsec gives again. The mark above stays
      const show = made && got.from !== 'derived' && !got.derived && !(got.kept >= Math.min(2, got.keepers));
      step(r, 'open');
      const other = await known(got.seed).catch(() => true);   // not known: asked
      if (run !== r) return;
      if (other) {
        clearInterval(r.tick); clearTimeout(r.limit);
        const yes = await new Promise((res) => { r.answer = res; r.stop.signal.addEventListener('abort', () => res(false), { once: true }); to({ at: 'ask' }); });
        if (run !== r) return;
        if (!yes) { end('the open wallet stays'); to({ at: 'choose' }); return; }
        step(r, 'open');
      }
      account = null; last = null;
      end('done'); state = { at: 'closed' };
      // no note of this wallet can be older than now: drawn here, or given by an account made here. Not what an nsec gives: it may have been used elsewhere
      const unused = !!got.created && (way === 'new' || (!got.derived && got.from !== 'derived'));
      finish(got.seed, show, { created, unused, entropy: got.entropy, derived: got.derived, taken: () => { owe(pk, false); took(pk); sent.delete(pk); } });
    } catch (e) { fail(r, nostrWords(e, way !== 'nsec' && way !== 'new')); }
  };
  return {
    get state() { return state; },
    open() { end('opened again'); to({ at: 'choose' }); },
    /** Back, a node change, a log-out, another login: the running login ends here and publishes nothing more. */
    close() { const was = state.at; end('ended'); account = null; last = null; if (was !== 'closed') to({ at: 'closed' }); },
    /** Back from a wait to the five ways. */
    back() { end('ended'); account = null; to({ at: 'choose' }); },
    start(way, text = '') {
      text = String(text).trim();
      const why = way === 'bunker' ? bunkerRefusal(text) : null;
      if (why) { end(why); last = null; to({ at: 'failed', why }); return; }
      // the nsec is not kept for "Try again": it is typed again
      last = way === 'nsec' ? null : { way, text };
      if (way === 'new' && !(account && account.saved)) { end('a new account'); account = lib.newAccount(); to({ at: 'key', nsec: account.nsec }); return; }
      return go(way, text);
    },
    saved() { if (state.at !== 'key' || !account) return; account.saved = true; return go('new', ''); },
    answer(yes) { if (run && run.answer) run.answer(yes === true); },
    again() { const l = last; if (l) return this.start(l.way, l.text); to({ at: 'choose' }); },
  };
}

/** `uri` as the address of an SVG picture of its QR code. */
export function qrPicture(uri) {
  const q = qrcode(0, 'L'); q.addData(uri); q.make();
  return `data:image/svg+xml,${encodeURIComponent(q.createSvgTag({ cellSize: 4, margin: 16, scalable: true }))}`;
}
const clockText = (ms) => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} left`; };

/**
 * The panel in the page. `bar` is the page's progress window: open(title, again) -> { step(words), fill(pct), done() }, fail(why), close().
 * `ready()` answers false (and says why) when no login may start; `opened()` / `closed()` tell the page's form. Answers the flow.
 */
export function nostrPanel({ $, ready = () => true, opened = () => {}, closed = () => {}, bar, copy = (t) => navigator.clipboard.writeText(t), ...rest }) {
  let st = null, step = null, uri = null, failed = false;
  const vis = (id, on, cls = '') => { $(id).className = on ? cls : 'hidden'; };
  const wipe = () => { for (const id of ['nostr-nsec', 'nostr-bunker']) $(id).value = ''; };
  const show = (s) => {
    vis('nostr-box', s.at !== 'closed'); vis('nostr-ways', s.at !== 'key' && s.at !== 'ask'); vis('nostr-key', s.at === 'key'); vis('nostr-ask', s.at === 'ask'); vis('nostr-back', s.at !== 'ask', 'link');
    $('nostr-newkey').textContent = s.at === 'key' ? s.nsec : ''; if (s.at !== 'key') $('nostr-copied').textContent = '';
    vis('nostr-act', s.at === 'wait');
    if (s.at !== 'wait') { uri = null; $('nostr-qr').removeAttribute('src'); $('nostr-open').removeAttribute('href'); $('nostr-auth').removeAttribute('href'); }
    if (s.at === 'failed') { if (!st) st = bar.open('Login with Nostr', again); st = null; step = null; failed = true; bar.fail(s.why); return; }
    if (s.at === 'wait') failed = false;
    if (s.at !== 'wait') { if (st || failed) bar.close(); failed = false; st = null; step = null; if (s.at === 'closed') closed(); return; }
    if (!st) st = bar.open('Login with Nostr', again);
    if (s.step !== step) { step = s.step; st.step(step); }
    st.fill(s.pct);
    vis('nostr-act-text', !!s.act); if ($('nostr-act-text').textContent !== (s.act || '')) $('nostr-act-text').textContent = s.act || '';
    vis('nostr-left', s.left !== null, 'mute small'); $('nostr-left').textContent = s.left === null ? '' : clockText(s.left);
    vis('nostr-app-row', !!s.uri, 'row'); vis('nostr-qr', !!s.uri);
    if (s.uri && s.uri !== uri) { uri = s.uri; $('nostr-qr').setAttribute('src', qrPicture(uri)); $('nostr-open').setAttribute('href', uri); $('nostr-link-copied').textContent = ''; }
    vis('nostr-auth', !!s.auth, 'btn'); if (s.auth) $('nostr-auth').setAttribute('href', s.auth);
    vis('nostr-stop', !s.open, 'link');
  };
  // the window of the last step stays open for the page's own way on, as at a sign-in with a name
  const flow = nostrFlow({ ...rest, show, finish: (seed, made, more) => { wipe(); vis('nostr-act', false); vis('nostr-box', false); st = null; step = null; closed(); if (made) bar.close(); rest.finish(seed, made, more); } });
  const again = () => { opened(); flow.again(); };
  const start = (way, text) => { if (ready()) flow.start(way, text); };
  const copied = async (text, id) => { try { await copy(text); $(id).textContent = 'Copied.'; } catch { $(id).textContent = 'Copy is not allowed here.'; } };
  $('nostr-go').onclick = () => { if (!ready()) return; wipe(); opened(); flow.open(); };
  $('nostr-back').onclick = () => { wipe(); if (flow.state.at === 'key') flow.back(); else flow.close(); };
  $('nostr-app').onclick = () => start('app');
  $('nostr-ext').onclick = () => start('extension');
  $('nostr-bunker-go').onclick = () => { const v = $('nostr-bunker').value; start('bunker', v); };
  $('nostr-nsec-go').onclick = () => { const v = $('nostr-nsec').value; $('nostr-nsec').value = ''; start('nsec', v); };
  $('nostr-new').onclick = () => start('new');
  $('nostr-key-copy').onclick = () => copied($('nostr-newkey').textContent, 'nostr-copied');
  $('nostr-key-saved').onclick = () => flow.saved();
  $('nostr-link-copy').onclick = () => copied(uri, 'nostr-link-copied');
  $('nostr-stop').onclick = () => flow.back();
  $('nostr-ask-yes').onclick = () => flow.answer(true);
  $('nostr-ask-no').onclick = () => flow.answer(false);
  return flow;
}
