// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE WALLET SEED OF A NOSTR LOGIN (kanban #7855), against a relay whose answers each case decides:
//   #6418  two first logins of one account at once end on ONE seed, the one the game's relay keeps;
//   #7191  an event the signer signed for ANOTHER account is never published (also the second signature, after proof of work);
//   #6606  a login that was ended (Back) publishes nothing more;
//   what a signer answers as "encrypted" is read back before it is published: plain text or something unreadable is refused;
//   a browser extension without NIP-44 is refused, one that appears late is waited for.
// And what must stay: a silent relay is never "no wallet" (#1574, #2713), a wallet made earlier is found.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools/pure';
import * as nip44 from 'nostr-tools/nip44';
import { SimplePool } from 'nostr-tools/pool';
import { wordsFor, seedFromPhrase } from '../src/bip39.js';
import { localSigner, extensionSigner, seedFor, publishProfile, derivedSeed, SEED_KIND, SEED_D } from '../nostr/nostr-login.js';

const hex = (b) => Buffer.from(b).toString('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FAST = { maxWait: 700, recheck: 500, settle: 600 };

/** A relay that keeps one event per author, kind and d (the newest; of one second the lowest id, NIP-01). `onEvent(ev, n)` and `onReq(n)` may
 *  answer false (no answer at all), a string (refused) or a promise; `got` holds every EVENT that reached it. */
async function miniRelay({ onEvent = () => true, onReq = () => true } = {}) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.on('listening', r));
  const r = { url: `ws://127.0.0.1:${wss.address().port}`, got: [], kept: new Map(), reqs: 0, onEvent, onReq };
  const keyOf = (e) => `${e.pubkey}:${e.kind}:${(e.tags.find((t) => t[0] === 'd') || [])[1] ?? ''}`;
  r.keep = (e) => { const c = r.kept.get(keyOf(e)); if (!c || c.created_at < e.created_at || (c.created_at === e.created_at && e.id < c.id)) r.kept.set(keyOf(e), e); };
  r.seeds = () => [...r.kept.values()].filter((e) => e.kind === SEED_KIND);
  wss.on('connection', (ws) => ws.on('message', async (m) => {
    const x = JSON.parse(String(m));
    if (x[0] === 'EVENT') {
      const e = x[1]; r.got.push(e);
      const a = await r.onEvent(e, r.got.length);
      if (a === false) return;
      if (typeof a === 'string') return ws.send(JSON.stringify(['OK', e.id, false, a]));
      r.keep(e); ws.send(JSON.stringify(['OK', e.id, true, '']));
    } else if (x[0] === 'REQ') {
      const f = x[2], hits = [...r.kept.values()].filter((e) => (!f.kinds || f.kinds.includes(e.kind)) && (!f.authors || f.authors.includes(e.pubkey)));
      if (await r.onReq(++r.reqs) === false) return;
      for (const e of hits) ws.send(JSON.stringify(['EVENT', x[1], e]));
      ws.send(JSON.stringify(['EOSE', x[1]]));
    }
  }));
  r.close = () => { for (const c of wss.clients) c.terminate(); return new Promise((ok) => wss.close(ok)); };
  return r;
}
/** `fn(relay, pool())` with everything closed afterwards. */
async function withRelay(opts, fn) {
  const r = await miniRelay(opts), pools = [];
  try { return await fn(r, () => { const p = new SimplePool(); pools.push(p); return p; }); }
  finally { for (const p of pools) p.close([r.url]); await r.close(); }
}
/** A signer that is not an nsec (its seed is random), with `over` in place of its own answers. */
const signerOf = (secret, over = {}) => { const s = localSigner(secret); return { ...s, secret: undefined, method: 'extension', ...over }; };
const outcome = (p) => p.then((v) => ({ v }), (e) => ({ e: String((e && e.message) || e) }));

// ---- #6418: one seed ----
test('#6418: two devices log in for the first time at once: both end on the seed the relay keeps', async () => {
  // both have asked (and heard "nothing") before either publishes
  let ids = 0, open; const both = new Promise((r) => { open = r; });
  await withRelay({}, async (r, pool) => {
    const secret = generateSecretKey();
    const dev = () => signerOf(secret, { encrypt: async (p, t) => { if (++ids === 2) open(); await both; return localSigner(secret).encrypt(p, t); } });
    const [a, b] = await Promise.all([seedFor(dev(), { pool: pool(), relays: [r.url], ...FAST }), seedFor(dev(), { pool: pool(), relays: [r.url], ...FAST })]);
    assert.equal(hex(a.seed), hex(b.seed), 'two devices of one account hold two wallets');
    const kept = JSON.parse(await localSigner(secret).decrypt(getPublicKey(secret), r.seeds()[0].content)).seed;
    assert.equal(hex(a.seed), kept, 'the wallet in use is not the one the relay keeps');
    const later = await seedFor(signerOf(secret), { pool: pool(), relays: [r.url], ...FAST });
    assert.equal(hex(later.seed), kept);
  });
});

test('#6418: the other device\'s publish lands after ours was taken: the login goes on with the seed that won', async () => {
  await withRelay({}, async (r, pool) => {
    const secret = generateSecretKey(), me = localSigner(secret), theirs = 'ab'.repeat(32);
    const other = await me.signEvent({ kind: SEED_KIND, created_at: Math.floor(Date.now() / 1000) + 5, tags: [['d', SEED_D]], content: await me.encrypt(me.pubkey, JSON.stringify({ v: 1, seed: theirs })) });
    r.onEvent = (e, n) => { if (n === 1) setTimeout(() => r.keep(other), 250); return true; };
    const got = await seedFor(signerOf(secret), { pool: pool(), relays: [r.url], ...FAST });
    assert.deepEqual([hex(got.seed), got.created], [theirs, false]);
  });
});

test('#6418: an nsec and a signer of one account at once end on one seed', async () => {
  let n = 0, open; const both = new Promise((r) => { open = r; });
  await withRelay({}, async (r, pool) => {
    const secret = generateSecretKey(), hold = async (p, t) => { if (++n === 2) open(); await both; return localSigner(secret).encrypt(p, t); };
    const [a, b] = await Promise.all([seedFor(signerOf(secret, { encrypt: hold }), { pool: pool(), relays: [r.url], ...FAST }),
      seedFor({ ...localSigner(secret), encrypt: hold }, { pool: pool(), relays: [r.url], ...FAST })]);
    assert.equal(hex(a.seed), hex(b.seed));
  });
});

test('#6418: a seed made by the other device while our signer was asking the player is adopted, ours is not published', async () => {
  await withRelay({}, async (r, pool) => {
    const secret = generateSecretKey(), me = localSigner(secret), theirs = 'cd'.repeat(32);
    const slow = signerOf(secret, { signEvent: async (t) => {   // the player looks at the signer app; meanwhile the other device finishes
      r.keep(await me.signEvent({ kind: SEED_KIND, created_at: t.created_at - 1, tags: [['d', SEED_D]], content: await me.encrypt(me.pubkey, JSON.stringify({ v: 1, seed: theirs })) }));
      return me.signEvent(t); } });
    const got = await seedFor(slow, { pool: pool(), relays: [r.url], ...FAST });
    assert.equal(hex(got.seed), theirs, 'the seed of the first device was replaced');
    assert.equal(r.got.length, 0, 'nothing was published over it');
  });
});

test('#6418: two seed events of one second: the lowest id is the seed, whichever relay answers first', async () => {
  await withRelay({}, async (r1, pool) => withRelay({}, async (r2) => {
    const secret = generateSecretKey(), me = localSigner(secret), at = Math.floor(Date.now() / 1000);
    const evs = [];
    for (const s of ['11'.repeat(32), '22'.repeat(32)]) evs.push([await me.signEvent({ kind: SEED_KIND, created_at: at, tags: [['d', SEED_D]], content: await me.encrypt(me.pubkey, JSON.stringify({ seed: s })) }), s]);
    evs.sort((a, b) => (a[0].id < b[0].id ? -1 : 1));
    r1.keep(evs[0][0]); r2.keep(evs[1][0]);
    const p = pool();
    try {
      for (const slow of [r1, r2]) {
        for (const r of [r1, r2]) r.onReq = r === slow ? () => sleep(120) : () => true;
        assert.equal(hex((await seedFor(signerOf(secret), { pool: p, relays: [r1.url, r2.url], ...FAST })).seed), evs[0][1]);
      }
    } finally { p.close([r2.url]); }
  }));
});

test('a relay that goes silent after the first answer: before the publish nothing is sent, after it no wallet is taken into use', async () => {
  for (const [from, sent] of [[2, 0], [3, 1]]) {
    await withRelay({ onReq: (n) => n < from }, async (r, pool) => {
      const got = await outcome(seedFor(signerOf(generateSecretKey()), { pool: pool(), relays: [r.url], ...FAST }));
      assert.match(got.e || `a wallet was made (${from})`, /try again/);
      assert.equal(r.got.length, sent);
    });
  }
});

// ---- #7191: the account that logged in ----
test('#7191: a signer that signs for another account: nothing is published, the login is refused', async () => {
  await withRelay({}, async (r, pool) => {
    const a = generateSecretKey(), b = generateSecretKey();
    const got = await outcome(seedFor(signerOf(a, { signEvent: (t) => localSigner(b).signEvent(t) }), { pool: pool(), relays: [r.url], ...FAST }));
    assert.match(got.e || 'a wallet was made', /another account/);
    assert.equal(r.got.length, 0, 'the other account\'s seed event was replaced');
    const name = await outcome(publishProfile(signerOf(a, { signEvent: (t) => localSigner(b).signEvent(t) }), 'me', { pool: pool(), relays: [r.url] }));
    assert.match(name.e || 'published', /another account/);
    assert.equal(r.got.length, 0);
  });
});

test('#7191: the account is switched while the proof of work runs: the second signature is refused too', async () => {
  await withRelay({ onEvent: () => 'pow: difficulty 4 required' }, async (r, pool) => {
    const a = generateSecretKey(), b = generateSecretKey(); let n = 0;
    const got = await outcome(seedFor(signerOf(a, { signEvent: (t) => localSigner(n++ ? b : a).signEvent(t) }), { pool: pool(), relays: [r.url], ...FAST }));
    assert.equal(n, 2, 'the event was signed again after the work');
    assert.match(got.e || 'a wallet was made', /another account/);
    assert.deepEqual(r.got.map((e) => e.pubkey), [getPublicKey(a)]);
  });
});

test('#7191: an event with a changed content, or a signature that does not hold, is not published', async () => {
  for (const bad of [async (s, t) => s.signEvent({ ...t, content: 'something else' }), async (s, t) => ({ ...await s.signEvent(t), sig: '00'.repeat(64) }), async () => null]) {
    await withRelay({}, async (r, pool) => {
      const k = generateSecretKey(), s = localSigner(k);
      const got = await outcome(seedFor(signerOf(k, { signEvent: (t) => bad(s, t) }), { pool: pool(), relays: [r.url], ...FAST }));
      assert.match(got.e || 'a wallet was made', /signer/);
      assert.equal(r.got.length, 0);
    });
  }
});

test('#7191: an extension whose account changed before the seed was made says so and publishes nothing', async () => {
  await withRelay({}, async (r, pool) => {
    const a = generateSecretKey(), b = generateSecretKey(); let now = a;
    const ext = { getPublicKey: async () => getPublicKey(now), signEvent: async (t) => finalizeEvent({ ...t }, now),
      nip44: { encrypt: async (p, t) => nip44.encrypt(t, nip44.getConversationKey(now, p)), decrypt: async (p, t) => nip44.decrypt(t, nip44.getConversationKey(now, p)) } };
    // encrypted and read back by B, signed by A again: nobody could ever read that seed
    const s = await extensionSigner(ext), enc = s.encrypt;
    const got = await outcome(seedFor({ ...s, encrypt: (p, t) => { now = b; return enc(p, t); }, signEvent: (t) => { now = a; return s.signEvent(t); } }, { pool: pool(), relays: [r.url], ...FAST }));
    assert.match(got.e || 'a wallet was made', /another account/);
    assert.equal(r.got.length, 0);
  });
});

// ---- #6606: ended means ended ----
test('#6606: Back while the signer asks: nothing is published, also when the signer answers later', async () => {
  for (const step of ['encrypt', 'decrypt', 'signEvent']) {
    await withRelay({}, async (r, pool) => {
      const k = generateSecretKey(), s = localSigner(k), stop = new AbortController(); let done;
      const answered = new Promise((ok) => { done = ok; });
      const late = signerOf(k, { [step]: async (...a) => { setTimeout(() => stop.abort(), 50); await sleep(200); const v = await s[step](...a); setTimeout(done, 300); return v; } });
      const t0 = Date.now(), got = await outcome(seedFor(late, { pool: pool(), relays: [r.url], ...FAST, signal: stop.signal }));
      assert.match(got.e || 'a wallet was made', /ended/);
      assert.ok(Date.now() - t0 < 5000);
      await answered;
      assert.equal(r.got.length, 0, `published after Back (${step})`);
    });
  }
});

test('#6606: Back during the last question before the publish, and while waiting after it', async () => {
  const stop = new AbortController();
  await withRelay({ onReq: (n) => { if (n === 2) { setTimeout(() => stop.abort(), 30); return sleep(150); } return true; } }, async (r, pool) => {
    const got = await outcome(seedFor(signerOf(generateSecretKey()), { pool: pool(), relays: [r.url], ...FAST, signal: stop.signal }));
    assert.match(got.e || 'a wallet was made', /ended/);
    await sleep(300);
    assert.equal(r.got.length, 0);
  });
  const stop2 = new AbortController();
  await withRelay({ onEvent: () => { setTimeout(() => stop2.abort(), 100); return true; } }, async (r, pool) => withRelay({}, async (other) => {
    const p = pool();
    try {
      const got = await outcome(seedFor(signerOf(generateSecretKey()), { pool: p, relays: [r.url, other.url], ...FAST, signal: stop2.signal }));
      assert.match(got.e || 'a wallet was made', /ended/);
      await sleep(700);
      assert.equal(other.got.length, 0, 'spread to the other relays after Back');
    } finally { p.close([other.url]); }
  }));
});

test('#6606: a login ended before it began asks nothing', async () => {
  await withRelay({}, async (r, pool) => {
    const got = await outcome(seedFor(signerOf(generateSecretKey()), { pool: pool(), relays: [r.url], ...FAST, signal: AbortSignal.abort() }));
    assert.match(got.e || 'a wallet was made', /ended/);
    assert.deepEqual([r.reqs, r.got.length], [0, 0]);
  });
});

// ---- what goes out is encrypted, and readable ----
test('a signer that answers plain text, or something it cannot read back: nothing is published', async () => {
  const k = generateSecretKey(), s = localSigner(k);
  const cases = {
    'plain text': { encrypt: async (p, t) => t, decrypt: async (p, t) => t },
    'plain text as base64': { encrypt: async (p, t) => Buffer.from(t).toString('base64'), decrypt: async (p, t) => Buffer.from(t, 'base64').toString() },
    'unreadable': { encrypt: async (p) => nip44.encrypt('{}', nip44.getConversationKey(generateSecretKey(), p)) },
    'another text': { encrypt: async (p) => s.encrypt(p, JSON.stringify({ seed: '00'.repeat(32) })) },
    'nothing': { encrypt: async () => undefined },
  };
  for (const [name, over] of Object.entries(cases)) {
    await withRelay({}, async (r, pool) => {
      const got = await outcome(seedFor(signerOf(k, over), { pool: pool(), relays: [r.url], ...FAST }));
      assert.match(got.e || `a wallet was made (${name})`, /encrypt/, name);
      assert.equal(r.got.length, 0, `${name} was published`);
      assert.ok(!/[0-9a-f]{64}/.test(got.e), 'the error holds no key');
    });
  }
});

// ---- the extension ----
test('an extension without NIP-44 is refused by name, also when it has NIP-04 or only half of NIP-44; without signEvent too', async () => {
  const pk = getPublicKey(generateSecretKey()), f = async () => '';
  await assert.rejects(extensionSigner({ getPublicKey: async () => pk, signEvent: f }), /NIP-44/);
  await assert.rejects(extensionSigner({ getPublicKey: async () => pk, signEvent: f, nip04: { encrypt: f, decrypt: f } }), /NIP-44.*NIP-04/);
  await assert.rejects(extensionSigner({ getPublicKey: async () => pk, signEvent: f, nip44: { encrypt: f } }), /NIP-44/);
  await assert.rejects(extensionSigner({ getPublicKey: async () => pk, nip44: { encrypt: f, decrypt: f } }), /sign/);
  await assert.rejects(extensionSigner({ getPublicKey: async () => 'npub1xyz', signEvent: f, nip44: { encrypt: f, decrypt: f } }), /account/);
  globalThis.alby = {};
  try { await assert.rejects(extensionSigner({ enable: f, getPublicKey: async () => pk, signEvent: f }), /Alby/); } finally { globalThis.alby = undefined; }
});

test('an extension that puts window.nostr in place late is waited for; none at all is said after the wait; Back ends the wait', async () => {
  const pk = getPublicKey(generateSecretKey()), f = async () => '';
  const ext = { getPublicKey: async () => pk, signEvent: f, nip44: { encrypt: f, decrypt: f } };
  setTimeout(() => { globalThis.nostr = ext; }, 200);
  try { assert.equal((await extensionSigner(undefined)).pubkey, pk); } finally { globalThis.nostr = undefined; }
  await assert.rejects(extensionSigner(undefined, { wait: 100 }), /no Nostr extension/);
  await assert.rejects(extensionSigner(undefined, { wait: 60000, signal: AbortSignal.timeout(50) }), /ended/);
});

// ---- what stays ----
test('stays: a wallet made earlier is found without a wait; a refused seed makes no wallet; an nsec keeps its derived seed on the others', async () => {
  await withRelay({}, async (r, pool) => {
    const k = generateSecretKey(), s = localSigner(k), seed = '77'.repeat(32);
    r.keep(await s.signEvent({ kind: SEED_KIND, created_at: 1700000000, tags: [['d', SEED_D]], content: await s.encrypt(s.pubkey, JSON.stringify({ v: 1, seed })) }));
    const got = await seedFor(signerOf(k), { pool: pool(), relays: [r.url], settle: 60000, recheck: 60000 });
    assert.deepEqual([hex(got.seed), got.created, r.got.length], [seed, false, 0]);
  });
  await withRelay({ onEvent: () => 'blocked: full' }, async (r, pool) => withRelay({}, async (other) => {
    const p = pool(), k = generateSecretKey();
    try {
      const no = await outcome(seedFor(signerOf(generateSecretKey()), { pool: p, relays: [r.url, other.url], ...FAST }));
      assert.match(no.e || 'a wallet was made', /did not keep/);
      assert.equal(other.got.length, 0);
      const yes = await seedFor(localSigner(k), { pool: p, relays: [r.url, other.url], ...FAST });
      assert.deepEqual([hex(yes.seed), yes.created, yes.relays], [hex(derivedSeed(k)), true, [other.url]]);
    } finally { p.close([other.url]); }
  }));
});

// ---- a seed only another relay holds; an OK that never came ----
/** A new nsec account whose home relay said no, so only the public relay holds its seed; then `fn` with the home relay answering again. */
async function onlyPublic(fn) {
  await withRelay({ onEvent: () => 'rate-limited: later' }, async (home, pool) => withRelay({}, async (pub) => {
    const k = generateSecretKey(), p = pool(), o = { pool: p, relays: [home.url, pub.url], ...FAST };
    try {
      const first = await seedFor(localSigner(k), { ...o, fresh: true });
      assert.equal(home.seeds().length, 0);
      home.onEvent = () => true; home.got.length = 0;
      await fn({ home, pub, k, o, first });
    } finally { p.close([pub.url]); }
  }));
}
test('a seed found only on another relay is put on the home relay, the very event, and stays the wallet when that relay drops it', async () => {
  await onlyPublic(async ({ home, pub, k, o, first }) => {
    const again = await seedFor(localSigner(k), o);
    // what the home relay was sent comes first: it is the behaviour, the fields only say it
    assert.deepEqual(home.got.map((e) => [e.id, e.sig]), pub.seeds().map((e) => [e.id, e.sig]));
    assert.deepEqual([hex(again.seed), again.created, again.atHome], [hex(first.seed), false, true]);
    home.got.length = 0;
    assert.equal((await seedFor(localSigner(k), o)).atHome, true);
    assert.equal(home.got.length, 0, 'the home relay holds it: nothing is sent');
    pub.kept.clear();
    assert.equal(hex((await seedFor(signerOf(k), o)).seed), hex(first.seed), 'second wallet for one account');
  });
});
test('the home relay refuses the copy, stays silent on it, or does not answer the ask: the found seed, atHome false', async () => {
  for (const [onEvent, onReq, sent] of [[() => 'blocked: the relay is full', () => true, 1], [() => false, () => true, 1], [() => true, () => false, 0]]) {
    await onlyPublic(async ({ home, k, o, first }) => {
      home.onEvent = onEvent; home.onReq = onReq;
      const got = await seedFor(localSigner(k), o);
      assert.deepEqual([hex(got.seed), got.atHome, home.got.length], [hex(first.seed), false, sent]);
    });
  }
  await onlyPublic(async ({ pub, k, o }) => assert.equal((await seedFor(localSigner(k), { ...o, relays: ['ws://127.0.0.1:1', pub.url] })).atHome, false));
});
/** A found seed on the public relay only, the home relay empty; then `fn` with a second, newer seed of the account at hand. */
async function broughtHome(fn) {
  await withRelay({}, async (home, pool) => withRelay({}, async (pub) => {
    const k = generateSecretKey(), me = localSigner(k), p = pool(), at = Math.floor(Date.now() / 1000);
    const ev = async (seed, t) => me.signEvent({ kind: SEED_KIND, created_at: t, tags: [['d', SEED_D]], content: await me.encrypt(me.pubkey, JSON.stringify({ v: 1, seed })) });
    pub.keep(await ev('aa'.repeat(32), at - 9000));
    try { await fn({ home, k, other: await ev('bb'.repeat(32), at), o: { pool: p, relays: [home.url, pub.url], ...FAST } }); }
    finally { p.close([pub.url]); }
  }));
}
test('a wallet another device made at home while the signer was asked is the wallet, and the next login opens the same', async () => {
  await broughtHome(async ({ home, k, other, o }) => {
    const slow = signerOf(k, { decrypt: async (a, c) => { home.keep(other); return localSigner(k).decrypt(a, c); } });
    const got = await seedFor(slow, o);
    assert.deepEqual([hex(got.seed), got.created, got.atHome], ['bb'.repeat(32), false, true]);
    assert.equal(hex((await seedFor(signerOf(k), o)).seed), hex(got.seed), 'the next login opens another wallet');
  });
});
test('the home relay takes the copy and then does not answer: the found seed, atHome false; a login ended meanwhile is over', async () => {
  await broughtHome(async ({ home, k, o }) => {
    home.onReq = (n) => n < 2;
    const got = await seedFor(signerOf(k), o);
    assert.deepEqual([hex(got.seed), got.atHome, home.got.length], ['aa'.repeat(32), false, 1]);
  });
  await broughtHome(async ({ home, k, o }) => {
    const stop = new AbortController(); home.onReq = (n) => { if (n < 2) return true; stop.abort(); return false; };
    const got = await outcome(seedFor(signerOf(k), { ...o, signal: stop.signal }));
    assert.ok(got.e && home.reqs === 2, `${home.reqs} asks, ${got.e}`);
  });
});
test('a login ended before the copy sends nothing', async () => {
  await onlyPublic(async ({ home, k, o }) => {
    const stop = new AbortController();
    await assert.rejects(seedFor(localSigner(k), { ...o, signal: stop.signal, onStep: (s) => { if (s === 'spread') stop.abort(); } }), /login was ended/);
    await sleep(200);
    assert.equal(home.got.length, 0);
  });
});
test('the home relay kept our seed but its OK is lost, the other device arrives within the settle time: its seed is taken', async () => {
  await withRelay({}, async (r, pool) => {
    const k = generateSecretKey(), me = localSigner(k), theirs = 'ab'.repeat(32);
    const other = await me.signEvent({ kind: SEED_KIND, created_at: Math.floor(Date.now() / 1000) + 5, tags: [['d', SEED_D]], content: await me.encrypt(me.pubkey, JSON.stringify({ v: 1, seed: theirs })) });
    r.onEvent = (e, n) => { if (n === 1) { r.keep(e); setTimeout(() => r.keep(other), 4900); } return false; };
    const got = await seedFor(signerOf(k), { pool: pool(), relays: [r.url], ...FAST, settle: 1500 });
    assert.equal(hex(got.seed), theirs, 'the wallet in use is not the one the relay keeps');
  });
});
test('the home relay says no: a signer\'s login does not wait for the settle time', async () => {
  await withRelay({ onEvent: () => 'rate-limited: later' }, async (r, pool) => {
    const steps = [];
    await assert.rejects(seedFor(signerOf(generateSecretKey()), { pool: pool(), relays: [r.url], ...FAST, onStep: (s) => steps.push(s) }), /did not keep your new wallet/);
    assert.ok(steps.includes('publish') && !steps.includes('settle'), steps.join(' '));
  });
});

// ---- #8435: one account, one wallet: two relays of our own keep the seed ----
/** Home and a second keeper; `ev(seed, t)` is a seed event of the account, `o` the options of a login with both as keepers. */
async function twoKeepers(fn) {
  await withRelay({}, async (home, pool) => withRelay({}, async (second) => {
    const k = generateSecretKey(), me = localSigner(k), p = pool(), at = Math.floor(Date.now() / 1000);
    const ev = async (seed, t = at) => me.signEvent({ kind: SEED_KIND, created_at: t, tags: [['d', SEED_D]], content: await me.encrypt(me.pubkey, JSON.stringify({ v: 1, seed })) });
    try { await fn({ home, second, k, ev, at, o: { pool: p, relays: [home.url, second.url], keepers: [home.url, second.url], ...FAST } }); }
    finally { p.close([second.url]); }
  }));
}
const idsOf = (r) => r.seeds().map((e) => [e.id, e.sig]);

test('#8435: home lost the entry, the second keeper has it: the same wallet, and home holds it again', async () => {
  await twoKeepers(async ({ home, second, k, ev, o }) => {
    const e = await ev('aa'.repeat(32)); second.keep(e);
    const got = await seedFor(signerOf(k), o);
    assert.deepEqual([hex(got.seed), got.created, got.atHome, got.kept], ['aa'.repeat(32), false, true, 2]);
    assert.deepEqual(idsOf(home), [[e.id, e.sig]]);
    assert.equal(second.got.length, 0, 'the keeper that holds it is sent nothing');
  });
});

test('#8435: home holds an older entry, the second keeper a newer one: the newer wallet, and home holds it afterwards', async () => {
  await twoKeepers(async ({ home, second, k, ev, at, o }) => {
    home.keep(await ev('aa'.repeat(32), at - 9000));
    const e = await ev('bb'.repeat(32), at); second.keep(e);
    const got = await seedFor(signerOf(k), o);
    assert.deepEqual([hex(got.seed), got.atHome, got.kept], ['bb'.repeat(32), true, 2]);
    assert.deepEqual(idsOf(home), [[e.id, e.sig]]);
  });
});

test('#8435: home holds an older entry and refuses the newer one: the newer wallet all the same', async () => {
  await twoKeepers(async ({ home, second, k, ev, at, o }) => {
    home.keep(await ev('aa'.repeat(32), at - 9000)); second.keep(await ev('bb'.repeat(32), at));
    home.onEvent = () => 'blocked: the relay is full';
    const got = await seedFor(signerOf(k), o);
    assert.deepEqual([hex(got.seed), got.atHome, got.kept], ['bb'.repeat(32), false, 1]);
  });
});

test('#8435: a second keeper that holds none or an older entry is given the entry found; one that refuses or is away changes nothing', async () => {
  for (const old of [false, true]) {
    await twoKeepers(async ({ home, second, k, ev, at, o }) => {
      const e = await ev('bb'.repeat(32), at); home.keep(e); if (old) second.keep(await ev('aa'.repeat(32), at - 9000));
      const got = await seedFor(signerOf(k), o);
      assert.deepEqual([hex(got.seed), got.atHome, got.kept], ['bb'.repeat(32), true, 2]);
      assert.deepEqual([idsOf(second), home.got.length], [[[e.id, e.sig]], 0]);
    });
  }
  await twoKeepers(async ({ home, second, k, ev, o }) => {
    home.keep(await ev('bb'.repeat(32))); second.onEvent = () => 'blocked: no';
    for (const relays of [o.relays, [home.url, 'ws://127.0.0.1:1']]) {
      const got = await seedFor(signerOf(k), { ...o, relays, keepers: relays });
      assert.deepEqual([hex(got.seed), got.atHome, got.kept], ['bb'.repeat(32), true, 1]);
    }
  });
});

test('#8435: no entry and the second keeper does not answer: no new wallet, for a signer and an nsec', async () => {
  await twoKeepers(async ({ home, k, o }) => {
    for (const away of ['ws://127.0.0.1:1']) {
      for (const s of [signerOf(k), localSigner(k)]) {
        const got = await outcome(seedFor(s, { ...o, relays: [home.url, away], keepers: [home.url, away] }));
        assert.match(got.e || `a wallet was made (${s.method})`, /did not answer: try again in a moment \(no new wallet is made/);
        assert.equal(home.got.length, 0);
      }
    }
  });
});

test('#8435: no entry anywhere, but the account had a wallet before: nothing is made or published, for a signer and an nsec', async () => {
  await twoKeepers(async ({ home, second, k, o }) => {
    for (const s of [signerOf(k), localSigner(k)]) {
      const got = await outcome(seedFor(s, { ...o, hadWallet: true }));
      assert.match(got.e || `a wallet was made (${s.method})`, /^Your wallet was not found on the Nostr relays\. No new one was made\./);
      assert.deepEqual([home.got.length, second.got.length], [0, 0]);
    }
  });
});

test('#8435: a new wallet is kept by both keepers of our own, and the answer says by how many', async () => {
  for (const refuses of [false, true]) {
    await twoKeepers(async ({ home, second, k, o }) => {
      if (refuses) second.onEvent = () => 'blocked: no';
      const got = await seedFor(signerOf(k), o);
      assert.deepEqual([got.created, got.kept, got.keepers], [true, refuses ? 1 : 2, 2]);
      assert.equal(home.seeds().length, 1);
      assert.equal(second.seeds().length, refuses ? 0 : 1);
    });
  }
});

// ---- #8435: twelve words ----
test('#8435: a signer\'s new wallet is 12 words: the event holds seed and entropy, the words open that seed, a second device reads the same 12', async () => {
  await withRelay({}, async (r, pool) => {
    const secret = generateSecretKey();
    const a = await seedFor(signerOf(secret), { pool: pool(), relays: [r.url], ...FAST });
    const j = JSON.parse(await localSigner(secret).decrypt(getPublicKey(secret), r.seeds()[0].content));
    assert.deepEqual([j.v, j.game, j.seed], [1, 'bitcoin-arena', hex(a.seed)], 'an older page reads v, game and seed');
    assert.match(String(j.entropy), /^[0-9a-f]{32}$/);
    assert.deepEqual([a.entropy, a.derived], [j.entropy, false]);
    const words = wordsFor(a.seed, a.entropy);
    assert.equal(words.length, 12);
    assert.equal(hex(seedFromPhrase(words.join(' ')).seed), hex(a.seed), 'the 12 words open another wallet');
    const b = await seedFor(signerOf(secret), { pool: pool(), relays: [r.url], ...FAST });
    assert.deepEqual([b.created, hex(b.seed), b.entropy, wordsFor(b.seed, b.entropy)], [false, hex(a.seed), a.entropy, words]);
  });
});

test('#8435: an older event without entropy, or with one that gives another seed, is the same seed and no 12 words', async () => {
  for (const extra of [{}, { entropy: '11'.repeat(16) }, { entropy: 'no' }]) {
    await withRelay({}, async (r, pool) => {
      const secret = generateSecretKey(), me = localSigner(secret), seed = 'ab'.repeat(32);
      r.keep(await me.signEvent({ kind: SEED_KIND, created_at: Math.floor(Date.now() / 1000), tags: [['d', SEED_D]], content: await me.encrypt(me.pubkey, JSON.stringify({ v: 1, game: 'bitcoin-arena', seed, ...extra })) }));
      const got = await seedFor(signerOf(secret), { pool: pool(), relays: [r.url], ...FAST });
      assert.deepEqual([hex(got.seed), got.entropy, got.derived], [seed, null, false], JSON.stringify(extra));
    });
  }
});

test('#8435: an nsec\'s wallet has no words: derived, when made and when found on the relay', async () => {
  await withRelay({}, async (r, pool) => {
    const secret = generateSecretKey(), nsec = () => ({ ...localSigner(secret), method: 'nsec', secret });
    const a = await seedFor(nsec(), { pool: pool(), relays: [r.url], ...FAST });
    assert.deepEqual([a.created, a.derived, a.entropy, hex(a.seed)], [true, true, null, hex(derivedSeed(secret))]);
    const b = await seedFor(nsec(), { pool: pool(), relays: [r.url], ...FAST });
    assert.deepEqual([b.created, b.derived, b.entropy], [false, true, null]);
    const c = await seedFor(signerOf(secret), { pool: pool(), relays: [r.url], ...FAST });
    assert.equal(c.derived, false, 'a signer cannot tell that the nsec gives this seed');
  });
});
