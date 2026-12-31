// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6131: A RE-SHARE THAT BREAKS OFF NEVER COSTS THE OWNER HIS WALLET - every member of the set in every state, every write failing,
// against real sync services (as in sync-wallet-3995.test.js). Its own file so that both files end in time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as S from '../../arena-client/src/sync-crypto.js';
import * as W from '../../arena-client/src/sync-wallet.js';
import { createSyncService, SYNC_TRY_SPACING_MS } from '../src/sync-service.js';
import { openStore } from '../src/store.js';

const toHex = (b) => Buffer.from(b).toString('hex');
const fill = (n, v) => new Uint8Array(n).fill(v);
const PIN = '482913';
const SEED = fill(32, 0x5a);
let counter = 1;
const rng = (n) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) { counter = (counter * 1103515245 + 12345) >>> 0; b[i] = counter >>> 24; } return b; };

const rnd = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

/** `n` sync servers, each its own operator and host (or as given), behind one fetch; `down` names hosts that do not answer. */
function network(n, { operators = null, bonds = null, hosts = null, clock = null } = {}) {
  const now = clock || { t: 1_800_000_000_000 };
  const down = new Set(), failPut = new Set(), calls = [];
  const nodes = [];
  for (let i = 0; i < n; i++) {
    const secret = fill(32, 60 + i);
    const node = { pubkey: schnorr.getPublicKey(secret), secret };
    const oprf = S.oprfKeyPair({ seed: fill(32, 120 + i) });
    const svc = createSyncService({ db: openStore(':memory:'), oprf, node, nowMs: () => now.t, evalsPerAddressHour: 10000, createsPerAddressDay: 10000 });
    const host = hosts ? hosts[i] : `s${i}.sync.example.org`;
    nodes.push({ svc, oprf, node, host, root: `https://${host}`, i });
  }
  const byHost = new Map(nodes.map((x) => [x.host, x]));
  const fetcher = async (url, init = {}) => {
    const u = new URL(url), x = byHost.get(u.hostname), method = init.method || 'GET';
    calls.push(`${method} ${u.hostname}${u.pathname}`);
    if (!x || down.has(u.hostname)) throw new Error('fetch failed');
    if (method === 'PUT' && failPut.has(u.hostname)) throw new Error('fetch failed');
    const body = init.body ? JSON.parse(init.body) : null;
    let r;
    if (method === 'GET' && u.pathname === '/sync/record') r = x.svc.record(u.searchParams.get('id'));
    else if (method === 'POST' && u.pathname === '/sync/eval') r = x.svc.evaluate(body, '203.0.113.9');
    else if (method === 'POST' && u.pathname === '/sync/open') r = x.svc.open(body);
    else if (method === 'PUT' && u.pathname === '/sync/record') r = x.svc.put(body, '203.0.113.9');
    else if (method === 'POST' && u.pathname === '/sync/unlock') r = x.svc.unlock(body);
    else if (method === 'GET' && u.pathname === '/sync/info') r = x.svc.info();
    else r = { status: 404, body: { why: 'no door' } };
    const h = new Map(Object.entries(r.headers || {}));
    return { status: r.status, json: async () => r.body, headers: { get: (k) => h.get(k) ?? null } };
  };
  const rows = nodes.map((x) => ({ node: toHex(x.node.pubkey), operatorId: operators ? operators[x.i] : `op${x.i}`, bondSats: String(bonds ? bonds[x.i] : 100000),
    endpoint: `wss://${x.host}`, oprfPub: toHex(x.oprf.publicKey), announce: x.svc.info().body.announce }));
  const servers = rows.map((r) => W.serverOfRow(r));
  return { nodes, servers, fetcher, down, failPut, calls, now, rows, evals: () => calls.filter((c) => c.endsWith('/sync/eval')).length };
}

function lockAt(net, i, name) {
  const x = net.nodes[i], id = S.lookupId(x.node.pubkey, name);
  for (let k = 0; k < 10; k++) {
    if (k >= 5) net.now.t += SYNC_TRY_SPACING_MS[k - 5];
    assert.equal(x.svc.evaluate({ id: toHex(id), blinded: toHex(S.blindPin('000000', id, x.oprf.publicKey).blinded) }, '8.8.8.8').status, 200);
  }
  net.now.t += 61_000;
  assert.equal(x.svc.record(toHex(id)).body.locked, true);
}

function junk(net, at, name, { rev = 1000, threshold = 2, count = 3 } = {}) {
  const owner = S.ownerKeyOf(rnd(32));
  for (const [k, i] of at.entries()) {
    const x = net.nodes[i], id = S.lookupId(x.node.pubkey, name);
    const record = S.encodeSyncRecord({ version: S.SYNC_RECORD_VERSION, id, rev, threshold, count, index: (k % count) + 1,
      authPub: S.recordAuthKeyOf(rnd(32), id).pub, ownerPub: owner.pub, encShare: S.maskShare(rnd(64), id, rnd(32)), blob: fill(300, 7) }, { signer: S.SIGNER_OWNER, secret: owner.secret });
    assert.equal(x.svc.put({ record: toHex(record) }, 'stranger').status, 201);
  }
}
const recordAt = (net, i, name) => net.nodes[i].svc.record(toHex(S.lookupId(net.nodes[i].node.pubkey, name))).body;
const revsOf = (net, name) => net.servers.map((_, i) => { const r = recordAt(net, i, name); return r.exists ? r.rev + (r.locked ? 'L' : '') : '-'; }).join(' ');
const indexOfNode = (net, node) => net.servers.findIndex((s) => s.node === node);
const later = async (net, name, pin = PIN) => { net.now.t += 86400000; try { return await W.signInPortableWallet({ name, pin, servers: net.servers, fetcher: net.fetcher }); } catch (e) { return { code: e.code }; } };
const again = (net, name, r, more = {}) => W.resharePortableWallet({ name, pin: PIN, signedIn: r, servers: net.servers, fetcher: net.fetcher, random: rng, nowMs: () => net.now.t, ...more });
const makeOn = (net, name, count = 3, threshold = 2) => W.createPortableWallet({ name, pin: PIN, seed: SEED, servers: net.servers.slice(0, count), count, threshold, fetcher: net.fetcher, random: rng });
/** The write of a real record (rev >= 2; placeholders are not counted) `hit` says so about fails: 'silent', 'refused' or 'lost' (it arrives, its answer does not). */
function failingWrites(real, hit, mode = 'silent') {
  let n = 0;
  return async (url, init = {}) => {
    if (init.method !== 'PUT' || S.decodeSyncRecord(Buffer.from(JSON.parse(init.body).record, 'hex')).rev < 2n || !hit(++n, new URL(url).hostname)) return real(url, init);
    if (mode === 'refused') return { status: 403, json: async () => ({ why: 'no' }), headers: { get: () => null } };
    if (mode === 'lost') await real(url, init);
    throw new Error('fetch failed');
  };
}
async function cutReshare(net, name, r, hit, mode, more) {
  const real = net.fetcher;
  net.fetcher = failingWrites(real, hit, mode);
  try { return await again(net, name, r, more); } catch (e) { return { threw: e.code }; } finally { net.fetcher = real; }
}
/** A stranger's record under the name at server `i`, which lost what it held. */
function strangerAt(net, i, name, rev = 1000, threshold = 2, count = 3, blank = network(i + 1, { clock: net.now })) {
  net.nodes[i].svc = blank.nodes[i].svc;
  junk(net, [i], name, { rev, threshold, count });
}

// every member of the set in every state, every write of the re-share failing in every way. 2 of 3 with the same password also with a lost
// answer and once more on what was left; the other two take the two plain failures once. 3 of 5 takes the bad state at the first and the
// last member only, not at the second to fourth: the order of the writes goes by the kind of a record, so those are the same kind of case
// The first and the last set take longest, so there each way of failing is a test of its own.
for (const [threshold, count, newPin, modes, rounds] of [[2, 3, null, ['silent'], 2], [2, 3, null, ['refused'], 2], [2, 3, null, ['lost'], 2], [2, 3, '739154', ['silent', 'refused'], 1], [3, 5, null, ['silent'], 1], [3, 5, null, ['refused'], 1]]) {
    test(`#6131 ${threshold} of ${count}${newPin ? ', a new PIN' : ''}: any one server bad, any one write failing (${modes.join(', ')}): the old or the new password opens`, async () => {
      const lost = [];
      let cases = 0;
      // one set of servers for all cases (a name each); `blank`: the same servers having lost their data
      const net = network(count + 3), blank = network(count + 3, { clock: net.now });
      const services = net.nodes.map((x) => x.svc);
      for (const state of ['good', 'stale', 'locked', 'gone', 'stranger ahead', 'stranger at the same rev']) {
        for (const m of state === 'good' ? [0] : count === 3 ? [0, 1, 2] : [0, count - 1]) {
          for (let w = 1; w <= count; w++) {
            for (const mode of modes) {
              net.nodes.forEach((x, i) => { x.svc = services[i]; });
              net.down.clear();
              const name = `dina${cases}-${state.length}-${m}-${w}-${mode}`;
              const made = await makeOn(net, name, count, threshold);
              const at = indexOfNode(net, made.set[m]);
              if (state === 'stale') {
                const x = net.nodes[at], id = S.lookupId(x.node.pubkey, name);
                const old = x.svc.evaluate({ id: toHex(id), blinded: toHex(S.blindPin(PIN, id, x.oprf.publicKey).blinded) }, '7.7.7.7').body.record;
                assert.equal((await again(net, name, await later(net, name))).failed, null);
                x.svc = blank.nodes[at].svc;
                assert.equal(x.svc.put({ record: old }, 'x').status, 201);
              }
              if (state === 'locked') lockAt(net, at, name);
              if (state === 'gone') net.down.add(net.nodes[at].host);
              if (state === 'stranger ahead') strangerAt(net, at, name, 1000, threshold, count, blank);
              if (state === 'stranger at the same rev') strangerAt(net, at, name, 2, threshold, count, blank);
              const what = `${state} at ${m}, write ${w} ${mode}`;
              let got = await later(net, name), pin = PIN;
              assert.deepEqual(got.seed, SEED, `${what}: opened before`);
              for (let go = 1; go <= rounds; go++) {
                await cutReshare(net, name, got, (n) => n === w, mode, { pin, newPin: pin === PIN ? newPin : null });
                got = await later(net, name, pin);
                if (!got.seed && newPin) { pin = pin === PIN ? newPin : PIN; got = await later(net, name, pin); }
                cases++;
                if (!got.seed || toHex(got.seed) !== toHex(SEED)) { lost.push(`${what}, re-share ${go}: ${got.code} [${revsOf(net, name)}]`); break; }
              }
            }
          }
        }
      }
      console.log(`  MEASURED #6131 ${threshold} of ${count} (${modes.join(', ')}): ${cases} broken re-shares, ${lost.length} without a wallet`);
      assert.deepEqual(lost.slice(0, 8), [], `${lost.length} of ${cases} lost the wallet`);
    });
}
