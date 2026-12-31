// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6115, the second round (an independent review): what a failed try may leave, a wrong device clock, a creation gone on with, one
// creation at a time on the login page, and what is printed. Servers as testnet has them: 14 host names, one operator, `fewOk`. Real sync
// services behind a fetch. Every test has its own name: the page keeps in memory what a failed creation left.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as S from '../src/sync-crypto.js';
import * as W from '../src/sync-wallet.js';
import { createSyncService } from '../../arena-node/src/sync-service.js';
import { openStore } from '../../arena-node/src/store.js';

const toHex = (b) => Buffer.from(b).toString('hex');
const rnd = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
const PIN = 'open sesame 482913';
const TODAY = 'Your wallet could not be saved on enough nodes. Please try again.';
const SILENT_SAY = 'A backup node from your last try is not answering yet. Please try again in a few minutes.';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WRONG_CLOCK = { nowMs: () => Date.now() + 30 * 60e3 };

/**
 * `net.fault({ i, door, commit, body })` may answer 'cut' (the request never arrives), { status, why } (that answer, nothing done) or
 * nothing (the server answers). GET /release is a seat's own door: its time, over the asker's nonce (`time: false` leaves it out).
 */
function network({ n = 14, operator = () => '2of2', time = true } = {}) {
  const nodes = [...Array(n)].map((_, i) => {
    const secret = rnd(32), pubkey = schnorr.getPublicKey(secret), oprf = S.oprfKeyPair();
    const svc = createSyncService({ db: openStore(':memory:'), oprf, node: { pubkey, secret }, evalsPerAddressHour: 10000, createsPerAddressDay: 10000 });
    return { svc, pubkey, oprf, host: `s${i}.sync.example.org` };
  });
  const net = { nodes, calls: [], fault: null };
  net.fetcher = async (url, init = {}) => {
    const u = new URL(url), i = nodes.findIndex((x) => x.host === u.hostname), x = nodes[i];
    const body = init.body ? JSON.parse(init.body) : null;
    const door = `${init.method || 'GET'} ${u.pathname}`;
    const commit = door === 'PUT /sync/record' && S.decodeSyncRecord(new Uint8Array(Buffer.from(body.record, 'hex'))).rev >= 2n;
    net.calls.push({ i, door, commit });
    const f = net.fault && await net.fault({ i, door, commit, body });
    if (f === 'cut') throw new Error('fetch failed');
    const doors = { 'GET /sync/record': () => x.svc.record(u.searchParams.get('id')), 'POST /sync/eval': () => x.svc.evaluate(body, '203.0.113.9'),
      'POST /sync/open': () => x.svc.open(body), 'PUT /sync/record': () => x.svc.put(body, '203.0.113.9'), 'POST /sync/forget': () => x.svc.forget(body, '203.0.113.9'),
      ...(time ? { 'GET /release': () => ({ status: 200, body: { nonce: u.searchParams.get('nonce'), atMs: Date.now() } }) } : {}) };
    const r = f ? { status: f.status, body: { ok: false, why: f.why || 'no' } } : doors[door] ? doors[door]() : { status: 404, body: { why: 'no door' } };
    return { status: r.status, json: async () => r.body, headers: { get: (k) => (r.headers || {})[k] ?? null } };
  };
  net.servers = nodes.map((x) => ({ node: toHex(x.pubkey), nodeKey: x.pubkey, operatorId: operator(nodes.indexOf(x)), bondSats: 635000n, root: `https://${x.host}`, host: x.host, oprfPub: x.oprf.publicKey, atMs: 1 }));
  /** The real records held under `name`: [{ i, rev }] (a placeholder, rev 1, is none). */
  net.held = (name) => nodes.flatMap((x, i) => {
    const r = x.svc.record(toHex(S.lookupId(x.pubkey, name)));
    return r.status === 200 && Number(r.body.rev) > 1 ? [{ i, rev: Number(r.body.rev) }] : [];
  });
  net.count = (door) => net.calls.filter((c) => c.door === door).length;
  return net;
}

/** In every try the first write is taken and the server of the second refuses it, for good. */
function secondWriteFails() {
  let ok = 0; const bad = new Set();
  return ({ i, commit }) => {
    if (!commit) return null;
    if (bad.has(i)) return { status: 503 };
    if (ok++ % 2 === 0) return null;
    bad.add(i); return { status: 503 };
  };
}

async function press(net, name, o = {}) {
  const seed = rnd(32), lines = [], was = console.warn;
  console.warn = (...a) => lines.push(a.join(' '));
  try { return { seed, lines, made: await W.createPortableWallet({ name, pin: PIN, seed, servers: net.servers, fetcher: net.fetcher, fewOk: true, ...o }) }; }
  catch (err) { return { seed, lines, err }; }
  finally { console.warn = was; }
}
/** Sign-in with the name and password, nothing failing -> the seed in hex. */
async function opens(net, name) {
  net.fault = null;
  return toHex((await W.signInPortableWallet({ name, pin: PIN, servers: net.servers, fetcher: net.fetcher })).seed);
}

test('#6115 device clock 30 minutes wrong, one server refuses every write: made, nothing of the failed try left', async () => {
  const net = network(), name = 'clock.one';
  let bad = null;
  net.fault = ({ i, commit }) => { if (commit) { bad ??= i; if (i === bad) return { status: 503 }; } return null; };
  const p = await press(net, name, WRONG_CLOCK);
  assert.ok(p.made, p.err && p.err.detail);
  assert.ok(net.count('GET /release') > 0, 'the server\'s time was asked');
  assert.deepEqual(net.held(name).map((h) => h.rev), [3, 3, 3]);
  assert.equal(await opens(net, name), toHex(p.seed));
});

for (const [n, name] of [[1, 'clock.second'], [2, 'clock.third']]) {
  test(`#6115 device clock wrong, write ${n + 1} of 3 fails after ${n} share(s): dropped with the server's time, made, the name not taken`, async () => {
    const net = network();
    const order = []; let bad = null;
    net.fault = ({ i, commit }) => { if (!commit) return null; if (!order.includes(i)) order.push(i); if (order.indexOf(i) === n) bad ??= i; return i === bad ? { status: 503 } : null; };
    const p = await press(net, name, WRONG_CLOCK);
    assert.ok(p.made, p.err && p.err.detail);
    assert.equal(net.held(name).length, 3, JSON.stringify(net.held(name)));
    assert.equal(await opens(net, name), toHex(p.seed));
  });
}

test('#6115 N1: device clock wrong, the second write of each try fails; the next press makes a wallet that opens', async () => {
  const net = network(), name = 'clock.every';
  net.fault = secondWriteFails();
  const p1 = await press(net, name, WRONG_CLOCK);
  assert.equal(p1.err && p1.err.message, TODAY);
  assert.deepEqual(net.held(name), [], 'every try was dropped');
  net.fault = null;
  const p2 = await press(net, name, WRONG_CLOCK);
  assert.ok(p2.made, p2.err && p2.err.message);
  assert.equal(await opens(net, name), toHex(p2.seed));
});

test('#6115 N1: the same against servers that do not say their time: one try, one share left, the next press is made and opens', async () => {
  const net = network({ time: false }), name = 'clock.old';
  net.fault = secondWriteFails();
  const p1 = await press(net, name, WRONG_CLOCK);
  assert.equal(p1.err && p1.err.message, TODAY);
  assert.equal(net.held(name).length, 1);
  net.fault = null;
  const p2 = await press(net, name, WRONG_CLOCK);
  assert.ok(p2.made, p2.err && p2.err.message);
  assert.equal(await opens(net, name), toHex(p2.seed));
});

test('#6115 N1b: the drop answered with 503: asked twice, then no further try; one share left, the next press is made and opens', async () => {
  const net = network(), name = 'drop.refused';
  const writes = secondWriteFails();
  net.fault = (c) => (c.door === 'POST /sync/forget' ? { status: 503 } : writes(c));
  const p1 = await press(net, name);
  assert.equal(p1.err && p1.err.message, TODAY);
  assert.equal(net.calls.filter((c) => c.commit).length, 3, 'one share, and the refused one asked twice');
  assert.equal(net.count('POST /sync/forget'), 6, 'each of the three drops asked twice');
  assert.equal(net.held(name).length, 1);
  net.fault = null;
  const p2 = await press(net, name);
  assert.ok(p2.made, p2.err && p2.err.message);
  assert.equal(await opens(net, name), toHex(p2.seed));
});

test('#6115 the drop answered with 503 once: asked again, the next try runs, nothing left of the failed one', async () => {
  const net = network(), name = 'drop.once';
  let bad = null; const refused = new Set();
  net.fault = ({ i, door, commit }) => {
    if (commit) { bad ??= i; if (i === bad) return { status: 503 }; }
    if (door === 'POST /sync/forget' && !refused.has(i)) { refused.add(i); return { status: 503 }; }
    return null;
  };
  const p = await press(net, name);
  assert.ok(p.made, p.err && p.err.detail);
  assert.equal(net.held(name).length, 3, JSON.stringify(net.held(name)));
});

test('#6115 the failed server does not answer the drop either: no further try; the next press is made and opens', async () => {
  const net = network(), name = 'server.gone';
  let bad = null;
  net.fault = ({ i, door, commit }) => { if (commit) bad ??= i; return i === bad && (commit || door === 'POST /sync/forget') ? 'cut' : null; };
  const p1 = await press(net, name);
  assert.equal(p1.err && p1.err.message, TODAY);
  assert.deepEqual(net.held(name), []);
  const p2 = await press(net, name);
  assert.ok(p2.made, p2.err && p2.err.message);
  assert.equal(await opens(net, name), toHex(p2.seed));
});

test('#6115 the failed server refused the write outright and does not answer the drop: no share is there, the next try runs', async () => {
  const net = network(), name = 'server.refuses';
  let bad = null;
  net.fault = ({ i, door, commit }) => { if (commit) bad ??= i; if (i !== bad) return null; return commit ? { status: 400 } : door === 'POST /sync/forget' ? 'cut' : null; };
  const p = await press(net, name);
  assert.ok(p.made, p.err && p.err.detail);
  assert.equal(await opens(net, name), toHex(p.seed));
});

test('#6115 N5: what is left of a failed press, one of its servers silent at the next press: no new wallet until it answers, then it opens', async () => {
  const net = network({ time: false }), name = 'silent.left';
  net.fault = secondWriteFails();
  await press(net, name, WRONG_CLOCK);
  const left = net.held(name).map((h) => h.i);
  net.fault = ({ i }) => (left.includes(i) ? 'cut' : null);
  net.calls.length = 0;
  const p2 = await press(net, name, WRONG_CLOCK);
  assert.equal(p2.err && p2.err.message, SILENT_SAY);
  assert.equal(net.count('PUT /sync/record'), 0, 'nothing written');
  net.fault = null;
  const p3 = await press(net, name, WRONG_CLOCK);
  assert.ok(p3.made, p3.err && p3.err.message);
  assert.equal(await opens(net, name), toHex(p3.seed), `${left.length} share(s) were left`);
});

// N2 / T1: the player's own line is gone after two shares. The next press goes on with the wallet, it does not say "taken"
for (const lossMs of [500, 1500, 3000, 6000]) {
  test(`#6115 N2: the player's line is gone for ${lossMs} ms after two shares: the name opens the wallet of the first press`, async () => {
    const net = network(), name = `line.${lossMs}`;
    let writes = 0, until = 0;
    net.fault = ({ commit }) => { if (Date.now() < until) return 'cut'; if (commit && ++writes === 3) { until = Date.now() + lossMs; return 'cut'; } return null; };
    const p1 = await press(net, name);
    if (Date.now() < until) await sleep(until - Date.now() + 20);
    net.fault = null;
    const p2 = p1.made ? null : await press(net, name);
    if (p2) {
      assert.ok(p2.made, p2.err && p2.err.message);
      if (p2.made.seed) assert.deepEqual(p2.made.seed, p1.seed);
    }
    const seed = p1.made ? p1.seed : p2.made.seed || p2.seed;
    assert.equal(await opens(net, name), toHex(seed));
  });
}

/** A failed creation under `name` that left two shares: the line to every server is gone from the third write on. */
async function leftTwo(net, name) {
  let writes = 0, gone = false;
  net.fault = ({ commit }) => { if (commit && ++writes === 3) gone = true; return gone ? 'cut' : null; };
  const p = await press(net, name);
  assert.equal(p.err && p.err.message, TODAY);
  net.fault = null;
  net.calls.length = 0;
  assert.equal(net.held(name).length, 2);
  return p;
}

test('#6115 gone on with: the seed of the first press, only for the same password, only for 10 minutes', async () => {
  const net = network(), name = 'resume.guard';
  const p1 = await leftTwo(net, name);
  const other = await press(net, name, { pin: 'another password 7' });
  assert.equal(other.err && other.err.code, W.SAVE_CODE.TAKEN);
  const late = await press(net, name, { nowMs: () => Date.now() + W.CREATE_RESUME_MS + 1000 });
  assert.equal(late.err && late.err.code, W.SAVE_CODE.TAKEN);
  assert.equal(net.count('POST /sync/eval'), 0, 'no password was tried for either');
  const again = await press(net, name);
  assert.deepEqual(again.made && again.made.seed, p1.seed);
  assert.equal(again.made.nwc, null);
});

test('#6115 gone on with: another wallet under the same name and password is not taken over', async () => {
  const first = network(), second = network(), name = 'resume.other';
  const theirs = await press(second, name);   // other servers, where the name is free: a wallet with another seed
  assert.ok(theirs.made);
  await leftTwo(first, name);
  const again = await press(second, name);
  assert.equal(again.err && again.err.code, W.SAVE_CODE.TAKEN);
});

test('#6115 gone on with: where another operator can be drawn the wallet is made whole, a wallet connection typed now is kept', async () => {
  const net = network({ n: 7, operator: (i) => `op-${i}` }), name = 'resume.whole';
  const p1 = await leftTwo(net, name);
  const nwc = `nostr+walletconnect://${'ab'.repeat(32)}?relay=wss%3A%2F%2Frelay.example&secret=${'cd'.repeat(32)}`;
  const p2 = await press(net, name, { nwc });
  assert.deepEqual(p2.made && p2.made.seed, p1.seed, p2.err && p2.err.message);
  const got = await W.signInPortableWallet({ name, pin: PIN, servers: net.servers, fetcher: net.fetcher });
  assert.equal(got.needsReshare, false);
  assert.equal(got.nwc, nwc);
  assert.deepEqual(got.set, p2.made.set);
});

test('#6115 T10: what a server puts in its refusal is cut in the detail and in the console line', async () => {
  const net = network(), name = 'long.why';
  net.fault = ({ commit, body }) => (commit ? { status: 400, why: `no: ${body.record}` } : null);
  const p = await press(net, name);
  assert.equal(p.err && p.err.message, TODAY);
  assert.doesNotMatch(p.err.detail, /[0-9a-f]{32}/i);
  assert.equal(p.lines.length, 1);
  assert.doesNotMatch(p.lines[0], /[0-9a-f]{32}/i);
});

test('#6115 one of the two holders of a failed press silent at the next one: no second wallet; once it answers the first one goes on', async () => {
  const net = network(), name = 'holder.silent';
  const p1 = await leftTwo(net, name);
  const silent = net.held(name)[1].i;
  net.fault = ({ i }) => (i === silent ? 'cut' : null);
  const p2 = await press(net, name);
  assert.equal(p2.err && p2.err.message, SILENT_SAY);
  assert.equal(net.count('PUT /sync/record'), 0, 'nothing written');
  net.fault = null;
  const p3 = await press(net, name);
  assert.deepEqual(p3.made && p3.made.seed, p1.seed, p3.err && p3.err.message);
  assert.equal(await opens(net, name), toHex(p1.seed));
});

// a drop without a clear answer arrives after the winning try: it names no rev, so that server must not hold a share of the winning try
for (const [n, late, enough] of [[4, 1, true], [4, 2, false], [3, 1, false]]) {
  test(`#6115 ${n} servers, ${late} unanswered first drop(s) arriving late: ${enough ? 'made without those servers, and it opens afterwards' : 'too few left, today\'s message'}`, async () => {
    const net = network({ n }), name = `late.n${n}l${late}`, real = net.fetcher, lateOnes = [], lost = new Set();
    let bad = null, writes = 0;
    net.fault = ({ i, commit }) => { if (commit && ++writes === 3) bad = i; return commit && i === bad ? { status: 503 } : null; };
    net.fetcher = async (url, init) => {
      const i = net.nodes.findIndex((x) => x.host === new URL(url).hostname);
      if (url.endsWith('/sync/forget') && i !== bad && !lost.has(i) && lost.size < late) { lost.add(i); lateOnes.push(() => real(url, init)); throw new Error('timeout'); }
      return real(url, init);
    };
    const p = await press(net, name);
    for (const go of lateOnes) await go();
    assert.equal(lateOnes.length, late);
    net.fetcher = real;
    if (!enough) { assert.equal(p.err && p.err.message, TODAY); return; }
    assert.ok(p.made, p.err && p.err.detail);
    assert.equal(await opens(net, name), toHex(p.seed));
  });
}

// ---- the login page's Create button: its own handler, run with a page of stubs

const VP = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8');
const SIGNIN_END = "    catch (e) { const m = String((e && e.message) || e); st.fail(m); stateBad(m); }\n  };\n";
function createButton(wallet, { name, net }) {
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, { value: { name, pin: PIN }[id] || '', className: '', replaceChildren() {}, append() {}, querySelectorAll: () => [] });
    return elements.get(id);
  };
  const shown = [], refused = [];
  let words = 0;
  const hex = (b) => toHex(b);
  const env = {
    $, W: wallet, hex, refusal: null, typedNwc: () => ({ uri: null }), nwc: null, store: { get: () => null, set: () => {} },
    newShortWallet: () => { words++; return { seed: rnd(32), words: [`words of press ${words}`] }; },
    stateOk: () => {}, stateBad: (t) => refused.push(t), say: () => {}, openSteps: () => {}, closeSteps: () => {}, stepsProgress: () => {}, el: () => ({}),
    servers: async () => net.servers, onTestnet: () => true, showWords: (seed, w) => shown.push({ seed: toHex(seed), words: w }),
  };
  const from = VP.indexOf(SIGNIN_END) + SIGNIN_END.length, to = VP.indexOf('  // THE 24 WORDS, SHOWN ONCE');
  assert.ok(from > SIGNIN_END.length && to > from, 'the handler found');
  new Function(...Object.keys(env), VP.slice(from, to))(...Object.values(env));
  return { click: () => $('create').onclick(), shown, refused };
}
const real = (net) => ({ ...W, createPortableWallet: (o) => W.createPortableWallet({ ...o, fetcher: net.fetcher }) });

test('#6115 N3: Enter twice on Create makes one wallet, and it opens', async () => {
  const net = network(), name = 'enter.twice';
  let made = 0;
  const wallet = real(net), one = wallet.createPortableWallet;
  wallet.createPortableWallet = (o) => { made++; return one(o); };
  const page = createButton(wallet, { name, net });
  await Promise.all([page.click(), page.click()]);
  assert.equal(made, 1);
  assert.equal(page.shown.length, 1);
  assert.equal(await opens(net, name), page.shown[0].seed);
});

test('#6115 Create is free again after an error, and a wallet gone on with shows the words of the press that made it', async () => {
  const net = network(), name = 'press.again';
  const page = createButton(real(net), { name, net });
  let writes = 0, gone = false;
  net.fault = ({ commit }) => { if (commit && ++writes === 3) gone = true; return gone ? 'cut' : null; };
  const was = console.warn; console.warn = () => {};
  try { await page.click(); } finally { console.warn = was; }
  assert.deepEqual(page.refused, [TODAY]);
  net.fault = null;
  await page.click();
  assert.equal(page.shown.length, 1, page.refused.join(' | '));
  assert.deepEqual(page.shown[0].words, ['words of press 1']);
  assert.equal(await opens(net, name), page.shown[0].seed);
});

// ---- records under the name that could not be read (kanban #6131): the Sign in button, the words and signed(), each run with a page of stubs

const slice = (from, to) => { const a = VP.indexOf(from), b = VP.indexOf(to, a); assert.ok(a > 0 && b > a, `found: ${from.trim()}`); return VP.slice(a, b); };
const run = (env, body) => new Function(...Object.keys(env), body)(...Object.values(env));
const memStore = (m = new Map()) => ({ m, get: (k) => m.get(k) ?? null, set: (k, v) => { m.set(k, String(v)); return true; }, del: (k) => { m.delete(k); } });
const unreadKeyOf = (seed) => `arena.sync.unread.${W.walletMarkOf(seed).slice(0, 16)}`;
const inputs = (values) => { const els = new Map(); return (id) => { if (!els.has(id)) els.set(id, { value: values[id] || '', className: '' }); return els.get(id); }; };

function signInButton(wallet, { name = 'some.name', store = memStore(), uri = null } = {}) {
  const done = [], refused = [];
  const env = {
    $: inputs({ name, pin: PIN }), W: wallet, store, refusal: null, typedNwc: () => ({ uri }), nwc: null, stateOk: () => {}, stateBad: (t) => refused.push(t),
    stepsList: () => ({ step: () => {}, fail: () => {}, done: () => {} }), servers: async () => ['census'], signed: (seed, how) => done.push({ seed, how }),
    SIGNIN_PROBE_MS: 1, SIGNIN_LIMIT_MS: 60000, mayHoldShares: () => null, localOk: true,
  };
  run(env, VP.slice(VP.indexOf("  $('signin').onclick = async () => {"), VP.indexOf(SIGNIN_END) + SIGNIN_END.length));
  return { click: () => env.$('signin').onclick(), done, refused, store };
}
const answered = (seed, extra = {}) => ({ seed, set: [], needsReshare: false, nwc: null, ...extra });

test('#6131 a password sign-in keeps that records could not be read, and takes it away again once they could', async () => {
  const seed = rnd(32), other = unreadKeyOf(rnd(32)), store = memStore(new Map([[other, '1']]));
  let r = answered(seed, { unread: true });
  const wallet = { ...W, keptAccountServers: () => null, keepAccountServers: () => {}, signInPortableWallet: async () => r };
  const page = signInButton(wallet, { store });
  await page.click();
  assert.equal(page.done.length, 1, page.refused.join(' | '));
  assert.equal(store.get(unreadKeyOf(seed)), '1');
  r = answered(seed);
  await page.click();
  assert.equal(page.done.length, 2);
  assert.equal(store.get(unreadKeyOf(seed)), null);
  assert.equal(store.get(other), '1', 'another wallet\'s stays');
});

test('#6131 kept servers that answer records-unread are forgotten and all servers asked, once', async () => {
  const seed = rnd(32), asked = [], forgot = [];
  const unread = () => Object.assign(new Error('unread'), { code: W.SIGNIN_CODE.UNREAD });
  let right = true;
  const wallet = { ...W, keptAccountServers: () => ['kept'], keepAccountServers: () => {}, forgetAccountServers: ({ name }) => forgot.push(name),
    signInPortableWallet: async ({ servers }) => { asked.push(servers[0]); if (right && servers[0] === 'census') return answered(seed); throw unread(); } };
  const page = signInButton(wallet);
  await page.click();
  assert.deepEqual(asked, ['kept', 'census']);
  assert.deepEqual(forgot, ['some.name']);
  assert.equal(page.done.length, 1, page.refused.join(' | '));
  right = false; asked.length = 0;
  await page.click();
  assert.deepEqual(asked, ['kept', 'census']);
  assert.deepEqual(page.refused, ['unread']);
});

// a wallet of 2 of 2 is never written anew (#7982): nothing is tried, and the words promise no later try
test('#6131 a wallet kept on two nodes is not re-shared and says why; three nodes are re-shared as before', async () => {
  const tried = [];
  const press = async (signedIn, uri = null) => {
    const wallet = { ...W, keptAccountServers: () => null, keepAccountServers: () => {}, signInPortableWallet: async () => answered(rnd(32), signedIn),
      resharePortableWallet: async (o) => { tried.push(o.signedIn.count); return { set: [] }; } };
    const page = signInButton(wallet, { uri });
    await page.click();
    assert.equal(page.done.length, 1, page.refused.join(' | '));
    return page.done[0].how;
  };
  const two = { threshold: 2, count: 2 };
  assert.equal(await press({ ...two, needsReshare: true }), 'Signed in. This wallet is kept on two nodes only, so its backup cannot be changed.');
  assert.equal(await press(two, 'nostr+walletconnect://new'), 'Signed in. This wallet is kept on two nodes only, so your wallet connection was not saved in it.');
  assert.equal(await press({ ...two, needsReshare: true }, 'nostr+walletconnect://new'), 'Signed in. This wallet is kept on two nodes only, so your wallet connection was not saved in it.');
  assert.equal(await press(two), 'Signed in.');
  assert.equal(await press({ ...two, nwc: 'nostr+walletconnect://kept' }, 'nostr+walletconnect://kept'), 'Signed in.');
  assert.deepEqual(tried, []);
  assert.equal(await press({ threshold: 2, count: 3, needsReshare: true }), 'Signed in. Your wallet backups were refreshed.');
  assert.deepEqual(tried, [3]);
});

function wordsButton({ name = 'some.name', store = memStore(), seed = rnd(32), unlock = async () => {} } = {}) {
  const calls = [], forgot = [];
  const env = {
    $: inputs({ name }), refusal: null, seedFromPhrase: () => ({ ok: true, seed }), typedNwc: () => ({ uri: null }), nwc: null, stateBad: () => {}, say: () => {}, store,
    W: { ...W, keepWalletMark: () => true, forgetAccountServers: (o) => forgot.push(o.name), unlockPortableWallet: unlock },
    servers: async () => [], signed: (s, how, wait) => calls.push({ how, wait }),
  };
  run(env, slice("  $('words-go').onclick = () => {", '  // LOGIN WITH NOSTR'));
  return { click: () => env.$('words-go').onclick(), calls, forgot, store, seed };
}

test('#6131 a sign-in by words takes the unread notice away and, with a name typed, hands the unlock to signed() and forgets the kept servers once a server took it', async () => {
  let unlocked = false;
  const page = wordsButton({ unlock: async (o) => { await 0; unlocked = true; o.onOwner(); } });
  page.store.set(unreadKeyOf(page.seed), '1');
  page.click();
  assert.equal(page.store.get(unreadKeyOf(page.seed)), null);
  assert.equal(page.calls.length, 1);
  await page.calls[0].wait;
  assert.equal(unlocked, true, 'what signed() gets ends when the unlock ends');
  assert.deepEqual(page.forgot, ['some.name']);
  const bare = wordsButton({ name: '' });
  bare.store.set(unreadKeyOf(bare.seed), '1');
  bare.click();
  assert.equal(bare.store.get(unreadKeyOf(bare.seed)), null);
  assert.deepEqual(bare.forgot, []);
  assert.equal(bare.calls[0].wait, null, 'without a name nothing is waited for');
});

function signedPage() {
  const moves = [], timers = [];
  const env = {
    nostrIn: null, seedMade: null, newWalletMs: 0, hex: (b) => toHex(b), say: () => {}, rememberKv: null, $: inputs({}), pocket: null,
    redirectMode: true, checked: { listText: 'x' }, goNodeSite: () => moves.push('node'), runApp: () => moves.push('app'), setTimeout: (f, ms) => timers.push({ f, ms }),
  };
  const page = run(env, `let seed = null;\n${slice('  const signed = async (', '  // EVERY STEP OF A SIGN-IN')}\nreturn { signed, out: () => { seed = null; } };`);
  return { ...page, moves, timers };
}
const turn = () => new Promise((r) => setImmediate(r));

test('#6131 signed() waits for the unlock before the page moves on, 4 seconds from the server list and at most 8, and only when there is one', async () => {
  let end;
  const quick = signedPage(), going = quick.signed(rnd(32), 'how', new Promise((r) => { end = r; }));
  await turn();
  assert.deepEqual(quick.moves, [], 'not before the unlock ended');
  end(); await going;
  assert.deepEqual(quick.moves, ['node']);

  const slow = signedPage(), waiting = slow.signed(rnd(32), 'how', new Promise(() => {}));
  await turn();
  assert.deepEqual(slow.timers.map((t) => t.ms).sort(), [4000, 8000]);
  slow.timers.find((t) => t.ms === 4000).f(); await waiting;
  assert.deepEqual(slow.moves, ['node']);

  const left = signedPage(), going2 = left.signed(rnd(32), 'how', new Promise((r) => { end = r; }));
  await turn(); left.out(); end(); await going2;
  assert.deepEqual(left.moves, [], 'logged out meanwhile: no move');

  const plain = signedPage();
  await plain.signed(rnd(32), 'how');
  assert.deepEqual(plain.moves, ['node']);
  assert.deepEqual(plain.timers, []);
});
