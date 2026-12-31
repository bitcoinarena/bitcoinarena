// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #3790: A round's other-tab claim expires when its holding tab stops answering.
//
// Previously `holdRound(id)` took a never-resolving Web Lock (`arena.round.<id>`) for the life of the tab.
// A frozen, suspended, or closed tab that left a claim behind locked every other tab out of the round for
// good: `lookRound` returned `held: false`, `window.ARENA_ELSEWHERE` stayed set, the lobby reported
// "Withdrawal available - open in another tab of this browser", the console repeated "This round's withdrawal
// is open in another tab of this browser - withdraw it there, or close that tab", and the payout could never
// be collected.
//
// Lifted directly from src/arena-ui/index.html: holdRound / roundWallet / lookRound, withdrawAvailable,
// lookThePayout, and ARENA_WITHDRAW, driven against shared storage, Web Locks, and a BroadcastChannel bus.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';
import * as PL from '../src/page-lock.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const HTML = readFileSync(PAGE, 'utf8');

const slice = (from, to) => {
  const a = HTML.indexOf(from);
  assert.ok(a > 0, `index.html holds ${from.trim()}`);
  const b = HTML.indexOf(to, a);
  assert.ok(b > a, `index.html closes ${from.trim()}`);
  return HTML.slice(a, b + to.length);
};

const HOLD_SRC = HTML.slice(
  HTML.indexOf('    const heldRounds = new Set();'),
  HTML.indexOf('\n    }\n', HTML.indexOf('async function lookRound')) + '\n    }\n'.length,
);
const AVAIL_SRC = slice('    function withdrawAvailable() {', '\n    }\n');
const PAYOUT_SRC = HTML.slice(
  HTML.indexOf('    const orderClear = async () =>'),
  HTML.indexOf('    // RESCAN FOR MISSING MONEY'),
);
// the page's own answer for a round of the wallet frame, asked before each collect (kanban #5845): null here, where no pocket stands
const FRAMED_SRC = slice('    window.ARENA_FRAMED_LOOK = async', '\n    };\n');
const WITHDRAW_SRC = slice('    window.ARENA_WITHDRAW = async function (invoice) {', '\n    };\n');

const FED = 'ab'.repeat(32);
const RID = '18b0a126' + '00'.repeat(28);
const SEED = new Uint8Array(32).fill(0x33);
const REC = { roundIdHex: RID, round: { federationId: FED }, invite: 'fed1x', nodes: [], seed: SEED, order: 0, own: true };

/** Shared browser localStorage stub. */
function makeStorage() {
  const map = new Map();
  return {
    map,
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

/** Shared browser Web Locks stub (same semantics as navigator.locks across tabs of one origin). */
function makeLocks() {
  const held = new Map();
  return {
    held,
    request(name, opts, cb) {
      if (typeof opts === 'function') { cb = opts; opts = {}; }
      return new Promise((done, fail) => {
        if (held.has(name)) {
          if (opts.ifAvailable) { Promise.resolve().then(() => cb(null)).then(done, fail); return; }
          fail(new Error('unexpected blocking lock'));
          return;
        }
        held.set(name, true);
        Promise.resolve().then(() => cb({ name })).then(
          (v) => { held.delete(name); done(v); },
          (e) => { held.delete(name); fail(e); },
        );
      });
    },
  };
}

/** Shared in-process BroadcastChannel bus where individual tabs can be frozen (drop all messages). */
function makeBus() {
  const channels = new Set();
  function makeChannelFor(tabState) {
    return class TabBroadcastChannel {
      constructor(name) {
        this.name = name;
        this.closed = false;
        this.listeners = new Set();
        channels.add(this);
      }
      addEventListener(type, fn) { if (type === 'message') this.listeners.add(fn); }
      removeEventListener(type, fn) { if (type === 'message') this.listeners.delete(fn); }
      postMessage(data) {
        if (this.closed || tabState.frozen) return;
        const payload = structuredClone(data);
        for (const ch of [...channels]) {
          if (ch === this || ch.closed || ch.name !== this.name || ch._tab.frozen) continue;
          queueMicrotask(() => {
            if (ch.closed || ch._tab.frozen) return;
            for (const fn of [...ch.listeners]) fn({ data: structuredClone(payload) });
          });
        }
      }
      close() { this.closed = true; channels.delete(this); }
      unref() {}
      get _tab() { return tabState; }
    };
  }
  return { makeChannelFor, openCount: () => channels.size };
}

/** Build one isolated browser tab sharing storage, locks, and BroadcastChannel bus. */
function makeTab({ storage, locks, bus, clock, owedMsat = 10890n, inTabMsat = 0n, records = [REC], ttlMs = 15000, beatMs = 4000, pingMs = 40, tabId }) {
  const state = { frozen: false };
  const winListeners = new Map();
  const docListeners = new Map();
  const openedWallets = [];
  const collected = [];
  const notes = [];
  const roundWallets = new Map();

  const window = {
    ARENA_ORDER_AT: 0,
    ARENA_FRAMED_LOOK: async () => null,   // kanban #5845: asked before the tab's own collect; null = not a framed round
    ARENA_TRACK: () => {},
    ARENA_LOCK_WASM: async () => ({ LockClient: 'LC', default: async () => {} }),
    ARENA_ROUND_CLAIM_CFG: { ttlMs, beatMs, pingMs, now: () => clock.now, tabId },
    addEventListener: (ev, fn) => {
      if (!winListeners.has(ev)) winListeners.set(ev, new Set());
      winListeners.get(ev).add(fn);
    },
    removeEventListener: (ev, fn) => { const s = winListeners.get(ev); if (s) s.delete(fn); },
  };
  const document = {
    addEventListener: (ev, fn) => {
      if (!docListeners.has(ev)) docListeners.set(ev, new Set());
      docListeners.get(ev).add(fn);
    },
    removeEventListener: (ev, fn) => { const s = docListeners.get(ev); if (s) s.delete(fn); },
  };

  let clientSeq = 0;
  const ARENACLIENT = {
    toHex: (x) => (typeof x === 'string' ? x : Buffer.from(x).toString('hex')),
    savedCollects: true,
    roundLocks: () => true,
    reopenUncheckedDone: null,
    collectWithin: PL.collectWithin,
    COLLECT_RECORD_MS: 5000,
    collectState: () => ({ why: '' }),
    owedToLine: () => 'payout owed',
    withdrawLine: () => '',
    makeInvoice: async () => ({ ok: true, invoice: 'lnbcrt1' }),
    tabLockWallet: async (ask) => {
      const id = ++clientSeq;
      openedWallets.push({ id, roundId: ask.roundId });
      return { id, lockStatus: async () => '{"stored":null}', withdrawableMsat: async () => String(inTabMsat) };
    },
    lookOwed: async () => ({
      payout: { state: owedMsat > 0n ? 'owed' : 'none', msat: owedMsat },
      stake: { state: 'none', msat: 0n },
      payoutMsat: owedMsat,
      stakeMsat: 0n,
      refundMsat: 0n,
      owedMsat,
      inTabMsat,
      final: owedMsat === 0n,
      settled: true,
    }),
    collectIntoPlayerWallet: async ({ look }) => {
      if (look.owedMsat > 0n) {
        collected.push(look.owedMsat);
        return { collected: true, creditedMsat: look.owedMsat };
      }
      return { collected: false, creditedMsat: 0n };
    },
    collectAndWithdraw: async () => ({ withdraw: { ok: true, invoiceMsat: inTabMsat } }),
    withdrawPlayerWallet: async () => ({ ok: true, from: 'the player wallet' }),
    markCollectDone: () => true,
  };

  const vault = () => storage;
  const roundAsk = (r, LockClient) => ({ round: r.round, roundId: r.roundIdHex, seed: r.seed, LockClient });
  const navigator = locks ? { locks } : {};
  const BroadcastChannelCtor = bus ? bus.makeChannelFor(state) : undefined;

  const { holdRound, roundWallet, lookRound, withdrawAvailable } = pageFunction(
    PAGE,
    ['navigator', 'window', 'document', 'ARENACLIENT', 'roundAsk', 'roundWallets', 'vault', 'performance', 'BroadcastChannel'],
    [HOLD_SRC, AVAIL_SRC],
    'return { holdRound, roundWallet, lookRound, withdrawAvailable };',
  )(navigator, window, document, ARENACLIENT, roundAsk, roundWallets, vault, { now: () => 60000 }, BroadcastChannelCtor);

  const { lookThePayout } = pageFunction(
    PAGE,
    ['ARENACLIENT', 'window', 'performance', 'keptRecords', 'newestKept', 'backKey', 'withRecordPhrase', 'lookRound',
      'collectHeld', 'collectFailed', 'collectNote', 'lookSaid', 'noteStakeBack', 'roundAsk', 'stakeBack', 'vault',
      'paintHistory', 'paintWallet', 'roundFeedbackOnce', 'rescanWanted', 'unfilledPickKeys', 'closeRefundOnly'],
    [FRAMED_SRC, PAYOUT_SRC],
    'return { lookThePayout };',
    'let payoutAsking = false, payoutAskingSince = 0;',
  )(
    ARENACLIENT, window, { now: () => 60000 },
    () => ({ collectable: records, uncollectable: [] }),
    (ownOnly) => {
      const kept = records.filter((r) => !ownOnly || r.own);
      const open = kept.filter((r) => !r.done);
      return open.length ? open[open.length - 1] : (kept.length ? kept[kept.length - 1] : null);
    },
    (r) => r.roundIdHex + ':' + (Number(r.order) || 0),
    (r, fn) => fn(), lookRound, new Set(), new Map(),
    (k, t) => notes.push(`${k}: ${t}`), () => 'look', () => {}, roundAsk, new Map(), vault,
    () => {}, () => {}, () => {}, false, () => [], () => false,
  );

  const withdraw = pageFunction(
    PAGE,
    ['window', 'ARENACLIENT', 'newestKept', 'wallet', 'roundWallet', 'roundAsk', 'dropTabEmpty', 'paintWallet', 'vault', 'payoutAsking', 'console', 'sessionStorage'],
    [WITHDRAW_SRC],
    'return window.ARENA_WITHDRAW;',
  )(window, ARENACLIENT, () => records[records.length - 1], { connected: false }, roundWallet, roundAsk, () => {}, () => {}, vault, false, { log: () => {} }, { getItem: () => null }); // no pocket mark: a plain wallet tab

  const fire = (target, ev) => { for (const fn of [...(target.get(ev) || [])]) fn(); };
  return {
    state, window, roundWallets, openedWallets, collected, notes,
    holdRound, roundWallet, lookRound, lookThePayout, withdrawAvailable, withdraw,
    freezeSilent: () => { state.frozen = true; },
    unfreeze: () => { state.frozen = false; },
    pagehide: () => fire(winListeners, 'pagehide'),
    freezeEvent: () => fire(docListeners, 'freeze'),
  };
}

test('#3790 frozen/closed tab claim expires once it stops answering: active tab reclaims, collects payout, and clears ARENA_ELSEWHERE', async () => {
  const storage = makeStorage();
  const locks = makeLocks();
  const bus = makeBus();
  const clock = { now: 1_000_000 };

  const tabA = makeTab({ storage, locks, bus, clock, tabId: 'tab-a' });
  const tabB = makeTab({ storage, locks, bus, clock, tabId: 'tab-b' });

  // Tab A claims the round and opens its wallet, then freezes silently (no pagehide, no responses).
  assert.equal(await tabA.holdRound(RID), true, 'tab A acquires the round initially');
  tabA.freezeSilent();

  // Immediately after (within lease TTL): tab B sees the round held elsewhere.
  await tabB.lookThePayout();
  assert.equal(tabB.window.ARENA_ELSEWHERE, RID, 'within lease TTL, tab B treats the round as held elsewhere');
  assert.equal(tabB.withdrawAvailable().elsewhere, true);
  assert.equal(tabB.collected.length, 0, 'tab B does not collect while lease is fresh');

  // Past lease TTL: tab A is frozen and does not answer the liveness ping -> tab B expires the stale claim and collects!
  clock.now += 20_000;
  await tabB.lookThePayout();
  assert.equal(tabB.window.ARENA_ELSEWHERE, null, 'after stale claim expires with no answer, ARENA_ELSEWHERE clears');
  assert.equal(tabB.withdrawAvailable().elsewhere, false, 'withdrawAvailable no longer reports elsewhere');
  assert.deepEqual(tabB.collected, [10890n], 'tab B collects the round payout once the stale claim expires');
});

test('#3790 live tab preserves cross-tab exclusion (even when background-throttled past TTL) and releases immediately on pagehide/freeze', async () => {
  const storage = makeStorage();
  const locks = makeLocks();
  const bus = makeBus();
  const clock = { now: 2_000_000 };

  const tabA = makeTab({ storage, locks, bus, clock, tabId: 'tab-a' });
  const tabB = makeTab({ storage, locks, bus, clock, tabId: 'tab-b' });

  assert.equal(await tabA.holdRound(RID), true);

  // Advance clock past TTL without beating, while tab A is STILL ALIVE (e.g. background-throttled tab):
  // tab A answers BroadcastChannel ping -> tab B must NOT take over!
  clock.now += 20_000;
  assert.equal(await tabB.holdRound(RID), false, 'live tab answering liveness ping keeps cross-tab exclusion');
  const refused = await tabB.withdraw('lnbcrt10890');
  assert.equal(refused.ok, false);
  assert.match(refused.why, /open in another tab of this browser/);

  // Once tab A closes cleanly (pagehide), tab B acquires immediately without waiting for TTL.
  tabA.pagehide();
  assert.equal(await tabB.holdRound(RID), true, 'pagehide releases the claim immediately for tab B');

  // Same for Page Lifecycle freeze event.
  tabB.freezeEvent();
  assert.equal(await tabA.holdRound(RID), true, 'freeze event releases the claim immediately for tab A');
});

test('#3790 frozen tab that wakes up after another tab reclaimed the round evicts its stale cached roundWallet and never double-uses it', async () => {
  const storage = makeStorage();
  const locks = makeLocks();
  const bus = makeBus();
  const clock = { now: 3_000_000 };

  const tabA = makeTab({ storage, locks, bus, clock, tabId: 'tab-a' });
  const tabB = makeTab({ storage, locks, bus, clock, tabId: 'tab-b' });

  const wA1 = await tabA.roundWallet(REC);
  assert.ok(wA1 && wA1.client.id === 1);

  // Tab A freezes silently; after TTL, tab B reclaims the round.
  tabA.freezeSilent();
  clock.now += 20_000;
  const wB = await tabB.roundWallet(REC);
  assert.ok(wB, 'tab B reclaims and opens its own round wallet');

  // Tab A wakes up while tab B is alive: tab A must detect claim loss, evict its stale cached wallet, and return null.
  tabA.unfreeze();
  const wA2 = await tabA.roundWallet(REC);
  assert.equal(wA2, null, 'woken tab A does not use its stale wallet while tab B holds the round');
  assert.equal(tabA.roundWallets.size, 0, 'woken tab A evicted its stale cached roundWallet');

  // After tab B closes, tab A re-acquires and opens a fresh tabLockWallet from storage (not id 1).
  tabB.pagehide();
  const wA3 = await tabA.roundWallet(REC);
  assert.ok(wA3 && wA3.client.id === 2, 'tab A opens a fresh round wallet after reclaiming from closed tab B');
});

test('#3790 concurrent holdRound calls in the same tab coalesce, and lookThePayout clears stale ARENA_ELSEWHERE once newest is done', async () => {
  const storage = makeStorage();
  const locks = makeLocks();
  const bus = makeBus();
  const clock = { now: 4_000_000 };

  const doneRec = { ...REC, done: { payout: 'collected', stake: null, tabMsat: '0' } };
  const tab = makeTab({ storage, locks, bus, clock, records: [doneRec], tabId: 'tab-only' });

  // Concurrent calls in the same tab never self-block.
  const [r1, r2] = await Promise.all([tab.holdRound(RID), tab.holdRound(RID)]);
  assert.deepEqual([r1, r2], [true, true], 'same-tab concurrent holdRound calls both succeed');

  // Stale ARENA_ELSEWHERE clears when newest is already done.
  tab.window.ARENA_ELSEWHERE = RID;
  tab.window.ARENA_WITHDRAWABLE = 0n;
  await tab.lookThePayout();
  assert.equal(tab.window.ARENA_ELSEWHERE, null, 'done round clears stale ARENA_ELSEWHERE');
  assert.equal(tab.withdrawAvailable().elsewhere, false);
});

test('#3790 without BroadcastChannel, stale storage claim still expires past TTL while fresh claim excludes', async () => {
  const storage = makeStorage();
  const locks = makeLocks();
  const clock = { now: 5_000_000 };

  const tabA = makeTab({ storage, locks, bus: null, clock, tabId: 'tab-a' });
  const tabB = makeTab({ storage, locks, bus: null, clock, tabId: 'tab-b' });

  assert.equal(await tabA.holdRound(RID), true);
  assert.equal(await tabB.holdRound(RID), false, 'fresh claim excludes even without BroadcastChannel');

  clock.now += 20_000;
  assert.equal(await tabB.holdRound(RID), true, 'stale claim expires past TTL without BroadcastChannel');
});
