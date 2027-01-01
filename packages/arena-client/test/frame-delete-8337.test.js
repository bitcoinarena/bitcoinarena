// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8337: the lobby in the login page's frame (staged: window.ARENA_TO_LOGIN exists) makes no wallet of its own - after a delete the login
// page is asked, and the start screen's ways to a seed make nothing. Reuses the helpers of frame-mint-8306.test.js; every line of the page is lifted.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const src = readFileSync(new URL('./frame-mint-8306.test.js', import.meta.url), 'utf8');
const helpers = src.replace(/^test\('[\s\S]*?^\}\);\n/gm, '');
const cases = `
import { tabSeed } from '../src/join.js';
import { newShortWallet, wordsFor } from '../src/bip39.js';
const SIGN_IN = 'Sign in on the login page.';
const keeperRun = (d) => vm.runInNewContext(KEEPER + '; arenaSeedKeeper({ L, T, now: () => Date.now(), every: () => 0, on: () => {}, random: () => "ab12" })', { L: d.kept.local, T: d.kept.session, console, setTimeout });
const all = (d) => JSON.stringify([[...d.kept.session.m], [...d.kept.local.m]]);
// the lobby's page: staged (the login page's frame), the sandboxed frame, or top-level
function page(d, mode) {
  const asks = [], did = { reload: 0, signOut: 0 };
  const window = { ARENA_BROWSER_STORE: () => d.kept.local, ARENA_WALLET_SCREEN: { done: true }, ARENA_TRACK: () => {}, sessionStorage: d.kept.session,
    ...(mode === 'staged' ? { ARENA_TO_LOGIN: (why, href) => { asks.push([why, href]); } } : {}),
    ...(mode === 'sandbox' ? { ARENA_FRAME: { signOut: () => { did.signOut++; } } } : {}) };
  const ctx = { window, location: { reload: () => { did.reload++; } }, vault: () => d.kept.local, sessionStorage: d.kept.session, console, crypto, Uint8Array,
    setTimeout: () => 0, done: () => {}, ARENACLIENT: { tabSeed, newShortWallet, wordsFor, toHex: (b) => Buffer.from(b).toString('hex'), forgetPhrase: () => 0, shutWalletStores: () => {} } };
  vm.createContext(ctx);
  const run = (code) => vm.runInContext(code, ctx);
  // the account card's two functions, as the page hands them to the card
  const card = () => { run(lifted('window.ARENA_DELETE_ACCOUNT = () => {', '\\n    };'));
    return run('({ ' + lifted('onDelete: () => window.ARENA_DELETE_ACCOUNT()', '\\n    })();').replace(/\\);\\s*\\}\\)\\(\\);$/, '') + ')'); };
  const create = () => run('{ ' + lifted('const create = () => {', 'return { ok: true };\\n      };') + ' create(); }');
  return { window, ctx, run, asks, did, card, create };
}
const deleted = async (mode) => {
  const d = device(); await d.signIn(PA); await d.lobby(PA);
  const p = page(d, mode), c = p.card(); p.window.ARENA_WALLET_SCREEN.done = true; assert.equal(c.onDelete().ok, true); p.window.ARENA_WALLET_SCREEN.done = true;
  p.window.ARENA_NO_SEED_AT_START = false; c.onDeleted(); keeperRun(d);
  assert.equal(d.seed(), null, 'the tab holds no seed');
  return { d, p };
};
test('C3 Delete account in the frame, then Create on the start screen: no wallet is made that only the frame holds', async () => {
  const { d, p } = await deleted('staged');
  p.create();
  console.log('C3', JSON.stringify({ made: !!d.seed(), from: d.kept.session.getItem('arena.player.seed.from'), loginKeeps: d.listed().includes(d.seed()) }));
  assert.ok(!d.seed() || d.listed().includes(d.seed()));
});
test('staged: delete asks the login page with logout, once, and does not reload', async () => {
  const { d, p } = await deleted('staged'), back = d.kept.local.getItem('arena.login.back');
  assert.ok(back, 'the hand-over kept the way back');
  assert.deepEqual(p.asks, [['logout', back]]); assert.equal(p.did.reload, 0);
  assert.equal(p.window.ARENA_NO_SEED_AT_START, true); assert.equal(p.window.ARENA_WALLET_SCREEN.done, false);
});
test('staged: Create makes nothing and asks the login page with again', async () => {
  const d = device(), p = page(d, 'staged'), before = all(d);
  assert.equal(JSON.stringify(p.create()), JSON.stringify({ ok: false, why: SIGN_IN }));
  assert.equal(d.seed(), null); assert.equal(all(d), before, 'nothing written'); assert.deepEqual(p.asks, [['again', undefined]]);
});
test('staged: a restore makes nothing and asks the login page with again', async () => {
  const d = device(), p = page(d, 'staged'), before = all(d); let restored = 0;
  p.window.ARENA_RESTORE_SEED = () => { restored++; return { ok: true }; };
  const h = p.run('({ ' + lifted('restore: (text) => {', 'return r;\\n        },') + ' })');
  assert.equal(JSON.stringify(h.restore('words')), JSON.stringify({ ok: false, why: SIGN_IN }));
  assert.equal(restored, 0); assert.equal(all(d), before, 'nothing written'); assert.deepEqual(p.asks, [['again', undefined]]);
});
const nostrLogin = async (mode) => {
  const d = device(), p = page(d, mode), before = all(d), did = { seedFor: 0, busy: 0, restored: [] };
  p.window.ARENA_RESTORE_SEED = (hex) => { did.restored.push(hex); return { ok: true }; };
  p.ctx.N = { seedFor: async () => { did.seedFor++; return { seed: new Uint8Array(32).fill(7), created: true }; }, npubOf: () => 'npub1x', profileOf: async () => null };
  p.run(lifted('async function login(signer, how, made, busy) {', '// THE PANES IN REACT'));
  let why = null;
  try { await p.ctx.login({ pubkey: 'aa', close: async () => {} }, 'nsec', { name: 'n' }, () => { did.busy++; }); } catch (e) { why = e.message; }
  return { d, p, before, did, why };
};
test('staged: the Nostr login makes nothing and asks the login page with again', async () => {
  const { d, p, before, did, why } = await nostrLogin('staged');
  assert.equal(why, SIGN_IN); assert.deepEqual([did.seedFor, did.busy, did.restored.length], [0, 0, 0]);
  assert.equal(all(d), before, 'nothing written'); assert.deepEqual(p.asks, [['again', undefined]]);
});
test('control, not staged: Create makes a seed, the Nostr login restores its seed, delete reloads', async () => {
  const d = device(), p = page(d, 'top');
  assert.equal(p.create().ok, true); assert.match(d.seed(), /^[0-9a-f]{64}$/); assert.equal(d.kept.session.getItem('arena.player.seed.from'), 'minted');
  const n = await nostrLogin('top'); assert.equal(n.why, null); assert.deepEqual(n.did.restored, ['07'.repeat(32)]);
  // delete of THAT tab (its seed is its own words' or made here, not a pocket's) reloads as before
  const c = p.card(); assert.equal(c.onDelete().ok, true); c.onDeleted(); assert.deepEqual(p.did, { reload: 1, signOut: 0 }); assert.equal(d.seed(), null);
});
test('control, the sandboxed frame: delete of a tab made there signs out as before', async () => {
  const d = device(), p = page(d, 'sandbox'); assert.equal(p.create().ok, true);
  const c = p.card(); assert.equal(c.onDelete().ok, true); c.onDeleted(); assert.deepEqual(p.did, { reload: 0, signOut: 1 }); assert.equal(d.seed(), null);
});
// kanban #8355: outside the login page's frame nothing but this store keeps a pocket's seed, so a pocket tab is not deleted there (the two controls
// above deleted one until then)
for (const mode of ['top', 'sandbox']) test('a pocket tab, ' + mode + ': delete is refused and nothing goes', async () => {
  const d = device(); await d.signIn(PA); await d.lobby(PA);
  const p = page(d, mode), c = p.card(), seed = d.seed(), rows = d.kept.local.getItem('arena.seeds');
  assert.equal(d.kept.session.getItem('arena.player.seed.from'), 'pocket');
  const said = c.onDelete(); assert.equal(said.ok, false); assert.match(said.why, /Log out instead: your sats stay/);
  assert.equal(d.seed(), seed); assert.equal(d.kept.local.getItem('arena.seeds'), rows); assert.deepEqual(p.did, { reload: 0, signOut: 0 });
});
`;
const out = new URL('./frame-delete-8337.gen.mjs', import.meta.url);
writeFileSync(out, helpers + cases);
await import(pathToFileURL(out.pathname).href);

// kanban #8337, second part: in the login page's frame no restore puts another seed into the tab, and a lobby there that holds no seed opens no
// start screen. A file of its own beside the cases above (their helpers, not their tests).
const more = `
import { restoreSeed } from '../src/join.js';
const RESTORE_WHY = 'Your 12 or 24 words are typed on your login page only: log out here and open them there.';
const APP_WHY = 'In this app your 12 or 24 words are typed on your login page only: sign out there and open them.';
const WORDS = 'zoo '.repeat(23) + 'vote', HEX = 'ee'.repeat(32), OWN = '11'.repeat(32);
// the page's own restore, with the real restoreSeed; the tab holds a seed of the login page's
function withRestore(mode) {
  const d = device(), p = page(d, mode);
  d.kept.session.setItem('arena.player.seed', OWN); d.kept.session.setItem('arena.player.seed.from', 'pocket');
  Object.assign(p.ctx.ARENACLIENT, { restoreSeed, markSeedRecover, toHex: (b) => Buffer.from(b).toString('hex') });
  p.run(lifted('window.ARENA_RESTORE_SEED = (text) => {', 'return got;\\n    };'));
  return { d, p, before: all(d) };
}
const WAYS = {
  'the function itself': (p, typed) => p.window.ARENA_RESTORE_SEED(typed),
  'the Settings card onRestore': (p, typed) => p.run('({ ' + lifted('onRestore: (t) => window.ARENA_RESTORE_SEED(t)', 'ARENA_RESTORE_SEED(t)') + ' })').onRestore(typed),
  'the private key backup prompt': (p, typed) => {
    const alerts = []; p.window.prompt = () => typed; p.window.alert = (why) => { alerts.push(why); };
    p.ctx.tabRandom = () => { throw new Error('a seed was to be minted'); };
    p.run('({ ' + lifted('keyBackup() {', 'window.alert(got.why);\\n          }\\n        },') + ' })').keyBackup();
    return alerts.length ? { ok: false, why: alerts[0] } : { ok: true };
  },
};
for (const [name, way] of Object.entries(WAYS)) {
  for (const [kind, typed] of [['24 words', WORDS], ['64 hex', HEX]]) {
    test('R staged, ' + name + ', ' + kind + ' of another wallet: refused, the seed stays, the login page is not asked', () => {
      const { d, p, before } = withRestore('staged'), r = way(p, typed);
      assert.equal(JSON.stringify([r.ok, r.why]), JSON.stringify([false, RESTORE_WHY]));
      assert.equal(d.seed(), OWN); assert.equal(d.kept.session.getItem('arena.player.seed.from'), 'pocket');
      assert.equal(all(d), before, 'nothing written'); assert.equal(p.did.reload, 0); assert.deepEqual(p.asks, []);
    });
    test('R control, not staged, ' + name + ', ' + kind + ': restores as before', () => {
      const { d, p } = withRestore('top'), r = way(p, typed);
      assert.equal(r.ok, true, r.why); assert.equal(d.seed(), typed === WORDS ? 'ff'.repeat(32) : HEX); assert.equal(p.did.reload, 1);
    });
  }
}
test('R control, the sandboxed frame keeps its own words', () => {
  const { d, p, before } = withRestore('sandbox');
  assert.equal(JSON.stringify(p.window.ARENA_RESTORE_SEED(WORDS)), JSON.stringify({ ok: false, why: APP_WHY }));
  assert.equal(all(d), before); assert.equal(p.did.reload, 0);
});
// the lobby loads: the page's own two lines of the start, then the start screen's opening; a clock of our own
function opening(mode, held) {
  const d = device(), p = page(d, mode), els = {}, timers = []; let now = 0;
  if (held) d.kept.session.setItem('arena.player.seed', held);
  const el = () => ({ style: {}, textContent: '', querySelector: () => null });
  p.ctx.document = { getElementById: (id) => els[id] || (els[id] = el()), body: { children: [] } };
  p.ctx.URLSearchParams = URLSearchParams; p.ctx.location.search = '';
  p.ctx.setTimeout = (fn, ms) => { timers.push({ at: now + (ms || 0), fn }); return timers.length; };
  const pass = (ms) => { const end = now + ms; for (;;) { timers.sort((a, b) => a.at - b.at); if (!timers.length || timers[0].at > end) break; const t = timers.shift(); now = t.at; t.fn(); } now = end; };
  p.window.ARENA_WALLET_SCREEN = undefined;
  p.run(lifted("try { window.ARENA_NO_SEED_AT_START = !/^[0-9a-f]{64}$/i.test(", 'window.ARENA_WALLET_SCREEN && window.ARENA_WALLET_SCREEN.done);'));
  p.run(lifted("(function () {\\n      const $ = (id) => document.getElementById(id);\\n      const box = $('arena-wallet-start');", 'behind.forEach((e) => { e.inert = false; }); };') + '\\n    })();');
  return { d, p, pass, box: () => els['arena-wallet-start'] };
}
test('S staged, no seed at the start: no start screen, the login page is asked once, no seed 10 s later', () => {
  const { d, p, pass, box } = opening('staged');
  pass(10000);
  assert.equal(p.window.ARENA_WALLET_SCREEN.shown, false, 'the start screen is not shown'); assert.notEqual(box().style.display, 'flex');
  assert.deepEqual(p.asks, [['again', undefined]]); assert.equal(d.seed(), null);
  assert.equal(p.window.ARENA_NO_SEED_AT_START, true); assert.equal(p.window.ARENA_START_PENDING(), true, 'nothing mints while the tab leaves');
});
test('S control, staged with a seed: no start screen, nothing asked', () => {
  const { d, p, pass } = opening('staged', OWN);
  pass(10000);
  assert.equal(p.window.ARENA_WALLET_SCREEN.shown, false); assert.deepEqual(p.asks, []); assert.equal(d.seed(), OWN);
});
test('S control, not staged, no seed: the start screen shows', () => {
  const { d, p, pass, box } = opening('top');
  pass(10000);
  assert.equal(p.window.ARENA_WALLET_SCREEN.shown, true); assert.equal(box().style.display, 'flex'); assert.deepEqual(p.asks, []); assert.equal(d.seed(), null);
});
// the page's readers of the name: the lobby is built (who() runs) and Settings asks for the current name
import { tabIdentity } from '../src/identity.js';
import { feldmanGroup } from '../../arena-node/src/curve.js';
const NO_WALLET = 'this tab has no wallet yet';
function readers(p) {
  Object.assign(p.ctx.ARENACLIENT, { tabIdentity }); p.window.ARENA_CURVE = feldmanGroup;
  const build = () => p.run('{ ' + lifted('const tabRandom = (n) =>', '\\n') + lifted('let me = null;\\n      const who = () => {', '\\n      };\\n      who();') + ' }');
  const currentName = () => p.run('{ ' + lifted('const currentName = () => {', "} catch { return ''; }\\n    };") + ' currentName(); }');
  return { build, currentName };
}
test('W staged, no seed: the lobby is built and the frame loads again - no seed is made, the identity has no name', () => {
  const first = opening('staged'), d = first.d;
  for (const load of [first.p, page(d, 'staged')]) {
    const r = readers(load); r.build();
    assert.equal(d.seed(), null, 'who() made no seed');
    assert.equal(JSON.stringify(load.window.ARENA_IDENTITY), JSON.stringify({ error: NO_WALLET }));
    assert.equal(r.currentName(), ''); assert.equal(d.seed(), null);
  }
  first.pass(10000); assert.deepEqual(first.p.asks, [['again', undefined]]); assert.equal(d.seed(), null);
});
test('W staged, no seed: currentName() alone makes no seed', () => {
  const { d, p } = opening('staged'), r = readers(p);
  assert.equal(r.currentName(), ''); assert.equal(d.seed(), null);
});
test('W control, staged with a seed: the name and identity are read as before', () => {
  const { d, p } = opening('staged', OWN), r = readers(p);
  const want = tabIdentity({ storage: d.kept.session, random: () => { throw new Error('minted'); }, curve: feldmanGroup }).name;
  assert.equal(r.currentName(), want); r.build();
  assert.ok(want); assert.equal(p.window.ARENA_IDENTITY.name, want); assert.equal(d.seed(), OWN);
});
test('W control, not staged, no seed: a seed is made as before', () => {
  for (const act of ['build', 'currentName']) {
    const { d, p } = opening('top'), r = readers(p); r[act]();
    assert.match(String(d.seed()), /^[0-9a-f]{64}$/, act);
  }
});
// THE BAR (kanban #8337): the page's own ask of the login page, which stays silent; a clock of our own
function bar(why, held, broken) {
  const d = device(), els = {}, timers = []; let now = 0;
  if (held) d.kept.session.setItem('arena.player.seed', held);
  const node = () => ({ style: {}, setAttribute: () => {}, appendChild: () => {}, remove() { delete els[this.id]; } });
  const doc = { getElementById: (id) => els[id] || null, createElement: node, body: { appendChild: (e) => { els[e.id] = e; } } };
  const window = { sessionStorage: broken ? { getItem: () => { throw new Error('SecurityError'); } } : d.kept.session,
    addEventListener: () => {}, removeEventListener: () => {}, ARENA_OUR_LOGIN: () => false };
  const ctx = vm.createContext({ window, d: doc, page: { postMessage: () => {} }, asked: {}, from: 'https://login.example', URL,
    location: { hostname: 'node.example' }, clearTimeout: () => {}, setTimeout: (fn, ms) => { timers.push({ at: now + ms, fn }); return timers.length; } });
  vm.runInContext(lifted('window.ARENA_TO_LOGIN = function (why, href) {', 'catch (e) { over(false); }\\n      };'), ctx);
  const pass = (ms) => { const end = now + ms; for (;;) { timers.sort((a, b) => a.at - b.at); if (!timers.length || timers[0].at > end) break; const t = timers.shift(); now = t.at; t.fn(); } now = end; };
  window.ARENA_TO_LOGIN(why); pass(1999); assert.equal(els['arena-to-login'], undefined, 'nothing before 2 s'); pass(1);
  return els['arena-to-login'].style.cssText;
}
const COVERS = /;bottom:0(;|$)/;
test('B staged, no seed, the login page silent for 2 s: the bar covers the page', () => { assert.match(bar('again'), COVERS); });
test('B staged with a seed and silent: the bar stays at the top', () => { assert.doesNotMatch(bar('again', OWN), COVERS); });
test('B staged, a storage that throws counts as holding a seed: the bar stays at the top', () => { assert.doesNotMatch(bar('again', null, true), COVERS); });
test('B logout: covered as before, with and without a seed', () => { assert.match(bar('logout'), COVERS); assert.match(bar('logout', OWN), COVERS); });
test('B another reason without a seed: the bar stays at the top', () => { assert.doesNotMatch(bar('sats'), COVERS); });
// THE KEY BACKUP (kanban #8337): the page's own tabRandom and keyBackup in a staged tab
function backup(held) {
  const d = device(), p = page(d, 'staged'), prompts = [];
  if (held) d.kept.session.setItem('arena.player.seed', held);
  p.ctx.ARENACLIENT.toHex = (b) => Buffer.from(b).toString('hex');
  p.window.prompt = (words, mine) => { prompts.push(mine); return null; };
  const press = () => p.run('{ ' + lifted('const tabRandom = (n) =>', '\\n') + ' ({ ' + lifted('keyBackup() {', 'window.alert(got.why);\\n          }\\n        },') + ' }).keyBackup(); }');
  return { d, p, prompts, press };
}
test('K staged, no seed: the key backup shows nothing, no throw, no seed', () => {
  const { d, p, prompts, press } = backup();
  press();
  assert.deepEqual(prompts, []); assert.equal(d.seed(), null); assert.deepEqual(p.asks, []);
});
test('K control, staged with a seed: the key backup shows it', () => {
  const { prompts, press } = backup('11'.repeat(32));
  press();
  assert.deepEqual(prompts, ['11'.repeat(32)]);
});
`;
const out2 = new URL('./frame-restore-8337.gen.mjs', import.meta.url);
writeFileSync(out2, helpers + cases.replace(/^test\('[\s\S]*?^\}\);\n/gm, '') + more);
await import(pathToFileURL(out2.pathname).href);
