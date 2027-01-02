// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE NIGHTLY COMPATIBILITY RUN (kanban #2950): compat-check's real NIP-46 and NIP-47 calls against a fake bunker and a fake NWC wallet on a
// local relay, the version read from a Chrome Web Store package, and one night's decisions: a working product gets its row, a failing
// one gets its failing row at once (kanban #2971) and is reported, a manual product with a newer version is a reminder, nothing is written twice for the same result.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateRawSync } from 'node:zlib';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools/pure';
import * as nip44 from 'nostr-tools/nip44';
import { bytesToHex } from '@noble/hashes/utils.js';
import { checkSigner, checkNwc, resultRow } from '../tools/compat-check.mjs';
import { checkAmber } from '../tools/compat-amber.mjs';
import { checkExtension } from '../tools/compat-extension.mjs';
import { publishIssues } from '../tools/compat-publish.mjs';
import { run, plan, worthWriting, manifestFromCrx, reportMarkdown, secretsFrom, latestVersion } from '../tools/compat-run.mjs';

// --- a relay: EVENT, REQ (ids, kinds, authors, #e, #p), CLOSE ---
const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
await new Promise((ok) => wss.once('listening', ok));
const RELAY = `ws://127.0.0.1:${wss.address().port}`;
const stored = [], subs = new Set();
const matches = (f, e) => (!f.ids || f.ids.includes(e.id)) && (!f.kinds || f.kinds.includes(e.kind)) && (!f.authors || f.authors.includes(e.pubkey))
  && ['e', 'p'].every((t) => !f[`#${t}`] || e.tags.some((x) => x[0] === t && f[`#${t}`].includes(x[1])));
const listeners = [];
function deliver(e) {
  stored.push(e);
  for (const s of subs) if (s.filters.some((f) => matches(f, e))) s.ws.send(JSON.stringify(['EVENT', s.id, e]));
  for (const l of listeners) l(e);
}
wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw));
    if (m[0] === 'EVENT') { ws.send(JSON.stringify(['OK', m[1].id, true, ''])); deliver(m[1]); }
    else if (m[0] === 'REQ') {
      const s = { ws, id: m[1], filters: m.slice(2) };
      for (const e of stored) if (s.filters.some((f) => matches(f, e))) ws.send(JSON.stringify(['EVENT', s.id, e]));
      ws.send(JSON.stringify(['EOSE', s.id]));
      subs.add(s);
    } else if (m[0] === 'CLOSE') for (const s of subs) if (s.ws === ws && s.id === m[1]) subs.delete(s);
  });
  ws.on('close', () => { for (const s of subs) if (s.ws === ws) subs.delete(s); });
});
after(() => { for (const c of wss.clients) c.terminate(); wss.close(); });
const conv = (sk, pk) => nip44.getConversationKey(sk, pk);

// --- a bunker (NIP-46): the remote signer's key answers for the user's key ---
function fakeBunker({ refuse = [] } = {}) {
  const bk = generateSecretKey(), uk = generateSecretKey(), bkPub = getPublicKey(bk), ukPub = getPublicKey(uk);
  listeners.push((e) => {
    if (e.kind !== 24133 || !e.tags.some((t) => t[0] === 'p' && t[1] === bkPub)) return;
    const { id, method, params } = JSON.parse(nip44.decrypt(e.content, conv(bk, e.pubkey)));
    let answer;
    if (refuse.includes(method)) answer = { id, result: '', error: `${method} is not allowed` };
    else if (method === 'connect') answer = { id, result: 'ack' };
    else if (method === 'get_public_key') answer = { id, result: ukPub };
    else if (method === 'sign_event') answer = { id, result: JSON.stringify(finalizeEvent(JSON.parse(params[0]), uk)) };
    else if (method === 'nip44_encrypt') answer = { id, result: nip44.encrypt(params[1], conv(uk, params[0])) };
    else if (method === 'nip44_decrypt') answer = { id, result: nip44.decrypt(params[1], conv(uk, params[0])) };
    else answer = { id, result: '', error: 'unknown method' };
    deliver(finalizeEvent({ kind: 24133, created_at: Math.floor(Date.now() / 1000), tags: [['p', e.pubkey]], content: nip44.encrypt(JSON.stringify(answer), conv(bk, e.pubkey)) }, bk));
  });
  return `bunker://${bkPub}?relay=${encodeURIComponent(RELAY)}&secret=s3cret`;
}

// --- an NWC wallet (NIP-47, NIP-44): its info event, then answers to 23194 ---
function fakeWallet({ fail = {} } = {}) {
  const wk = generateSecretKey(), wPub = getPublicKey(wk), client = generateSecretKey();
  const paid = [];
  deliver(finalizeEvent({ kind: 13194, created_at: Math.floor(Date.now() / 1000), tags: [['encryption', 'nip44_v2']], content: 'get_info get_balance make_invoice pay_invoice' }, wk));
  listeners.push((e) => {
    if (e.kind !== 23194 || !e.tags.some((t) => t[0] === 'p' && t[1] === wPub)) return;
    const { method, params } = JSON.parse(nip44.decrypt(e.content, conv(wk, e.pubkey)));
    let a;
    if (fail[method]) a = { result_type: method, error: { code: fail[method], message: 'no' } };
    else if (method === 'get_info') a = { result_type: method, result: { alias: 'fake wallet', methods: ['pay_invoice'] } };
    else if (method === 'get_balance') a = { result_type: method, result: { balance: 5000000 } };
    else if (method === 'make_invoice') a = { result_type: method, result: { invoice: `lnbc10n1fake${wPub.slice(0, 8)}` } };
    else if (method === 'pay_invoice') { paid.push(params.invoice); a = { result_type: method, result: { preimage: 'ab'.repeat(32) } }; }
    deliver(finalizeEvent({ kind: 23195, created_at: Math.floor(Date.now() / 1000), tags: [['p', e.pubkey], ['e', e.id]], content: nip44.encrypt(JSON.stringify(a), conv(wk, e.pubkey)) }, wk));
  });
  return { link: `nostr+walletconnect://${wPub}?relay=${encodeURIComponent(RELAY)}&secret=${bytesToHex(client)}`, paid };
}

test('a bunker that answers every call: connect, key, both kinds signed, NIP-44 to self - all ok', async () => {
  const checks = await checkSigner(fakeBunker(), { ms: 8000 });
  assert.deepEqual(checks, { connect: 'ok', get_public_key: 'ok', 'sign_event 27235': 'ok', 'sign_event 30078': 'ok', 'nip44 to self': 'ok' });
});

test('a bunker that refuses NIP-44: that check names the refusal, the rest pass', async () => {
  const checks = await checkSigner(fakeBunker({ refuse: ['nip44_encrypt'] }), { ms: 8000 });
  assert.equal(checks.connect, 'ok');
  assert.match(checks['nip44 to self'], /nip44_encrypt is not allowed/);
});

test('an NWC wallet: info, balance, invoice and a payment; its own invoice is kept for the payment back', async () => {
  const w = fakeWallet(), kept = {};
  const checks = await checkNwc(w.link, { pay: 'lnbc10n1ours', kept, ms: 8000 });
  assert.deepEqual(checks, { get_info: 'ok', get_balance: 'ok', make_invoice: 'ok', pay_invoice: 'ok' });
  assert.match(kept.invoice, /^lnbc10n1fake/);
  assert.deepEqual(w.paid, ['lnbc10n1ours']);
});

test('an NWC wallet that cannot make invoices: withdrawals would fail, and the check says so', async () => {
  const checks = await checkNwc(fakeWallet({ fail: { make_invoice: 'NOT_IMPLEMENTED' } }).link, { ms: 8000 });
  assert.equal(checks.get_balance, 'ok');
  assert.match(checks.make_invoice, /^NOT_IMPLEMENTED: no/);
});

test('the weekly payment is never sent when the wallet cannot make an invoice for its refund', async () => {
  const wallet = fakeWallet({ fail: { make_invoice: 'NOT_IMPLEMENTED' } });
  const checks = await checkNwc(wallet.link, { pay: 'lnbc10n1ours', requireReturnInvoice: true, ms: 8000 });
  assert.match(checks.pay_invoice, /^skipped: no valid invoice/);
  assert.deepEqual(wallet.paid, []);
});

// --- the version, from a Chrome Web Store package (CRX3 whose zip puts the sizes after the data, as the store's do) ---
function crx(files) {
  const locals = [], central = [];
  let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text), data = deflateRawSync(raw), n = Buffer.from(name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 6); lh.writeUInt16LE(8, 8); lh.writeUInt16LE(n.length, 26);
    const dd = Buffer.alloc(16); dd.writeUInt32LE(0x08074b50, 0); dd.writeUInt32LE(crc32(raw), 4); dd.writeUInt32LE(data.length, 8); dd.writeUInt32LE(raw.length, 12);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt32LE(crc32(raw), 16); ch.writeUInt16LE(8, 8); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, n, data, dd); central.push(ch, n);
    off += 30 + n.length + data.length + 16;
  }
  const cd = Buffer.concat(central), eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(Object.keys(files).length, 8); eocd.writeUInt16LE(Object.keys(files).length, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(off, 16);
  const head = Buffer.alloc(12); head.write('Cr24', 0, 'latin1'); head.writeUInt32LE(3, 4); head.writeUInt32LE(5, 8);
  return Buffer.concat([head, Buffer.from('hdr!!'), ...locals, cd, eocd]);
}

test('the version of an extension is its store package\'s manifest; a page that is not a package is refused', async () => {
  const pkg = crx({ 'background.js': 'x'.repeat(500), 'manifest.json': '{"name":"nos2x","version":"2.5.2"}' });
  assert.equal(manifestFromCrx(pkg).version, '2.5.2');
  assert.throws(() => manifestFromCrx(Buffer.from('<html>')), /not a Chrome extension package/);
  const fetcher = async (u) => ({ ok: true, arrayBuffer: async () => pkg, url: u });
  assert.equal(await latestVersion({ versionFrom: { chrome: 'kpgefcfmnafjgpblomihpgmejjdanjjp' } }, { fetcher }), '2.5.2');
  const gh = async () => ({ ok: true, json: async () => ({ tag_name: 'v6.6.9' }) });
  assert.equal(await latestVersion({ versionFrom: { github: 'greenart7c3/Amber' } }, { fetcher: gh }), '6.6.9');
  assert.equal(await latestVersion({ version: 'hosted' }), 'hosted');
  await assert.rejects(latestVersion({ versionFrom: { github: 'a/b' } }, { fetcher: async () => ({ ok: false, status: 403 }) }), /api\.github\.com answered 403/);
});

test('what a night does with each kind of product', () => {
  const secrets = { COMPAT_X: 'bunker://...' };
  assert.equal(plan({ check: 'signer', secret: 'COMPAT_X' }, null, '1', { secrets }).act, 'run');
  assert.match(plan({ check: 'nwc', secret: 'COMPAT_Y' }, null, null, { secrets }).why, /COMPAT_Y is not set/);
  assert.match(plan({ check: 'manual' }, { version: '6.6.9', date: '2026-11-17' }, '6.7.0', { secrets }).why, /6\.7\.0 is out; 6\.6\.9 was tested by hand/);
  assert.equal(plan({ check: 'manual' }, { version: '6.6.9', date: '2026-11-17' }, '6.6.9', { secrets }).act, 'skip');
  assert.equal(plan({ check: 'extension', adapter: 'nos2x' }, null, '2.5.2', { secrets }).act, 'skip');
  assert.equal(plan({ check: 'extension', adapter: 'nos2x' }, null, '2.5.2', { secrets, extension: true }).act, 'run');
});

test('a working row is written once, not every night: again after a version change, a manual or failing row, or 30 days', () => {
  const old = { result: 'works', how: 'automatic', version: '1', date: '2026-11-01', checks: { a: 'ok' } };
  const row = { result: 'works', how: 'automatic', version: '1', date: '2026-11-17', checks: { a: 'ok' } };
  assert.equal(worthWriting(old, row, '2026-11-17'), false);
  assert.equal(worthWriting({ ...old, version: '0.9' }, row, '2026-11-17'), true);
  assert.equal(worthWriting({ ...old, how: 'manual' }, row, '2026-11-17'), true);
  assert.equal(worthWriting({ ...old, result: 'problems' }, row, '2026-11-17'), true);
  assert.equal(worthWriting(old, row, '2026-12-01'), true);
  assert.equal(worthWriting(null, row, '2026-11-17'), true);
});

test('one night, end to end: a signer and a wallet that work get rows, a wallet that fails gets its failing row (#2971), a manual product with a newer version is a reminder, the 1 sat is paid back', async () => {
  const good = fakeWallet(), bad = fakeWallet({ fail: { pay_invoice: 'INSUFFICIENT_BALANCE' } });
  const products = [
    { name: 'Bunk', kind: 'Remote signer', check: 'signer', secret: 'COMPAT_BUNK', url: 'https://bunk.example/', platform: 'Server', version: 'self-hosted' },
    { name: 'GoodW', kind: 'NWC wallet', check: 'nwc', secret: 'COMPAT_GOOD', version: 'hosted' },
    { name: 'BadW', kind: 'NWC wallet', check: 'nwc', secret: 'COMPAT_BAD', version: 'hosted' },
    { name: 'Amber', kind: 'Remote signer', check: 'manual', versionFrom: { github: 'greenart7c3/Amber' } },
    { name: 'NoPair', kind: 'NWC wallet', check: 'nwc', secret: 'COMPAT_NONE', version: 'hosted' },
    { name: 'nos2x', kind: 'Browser extension', check: 'extension', versionFrom: { chrome: 'x' } },
  ];
  const results = [
    { name: 'BadW', kind: 'NWC wallet', version: 'hosted', date: '2026-10-01', how: 'automatic', checks: { get_info: 'ok' }, result: 'works' },
    { name: 'Amber', kind: 'Remote signer', version: '6.6.9', date: '2026-11-17', how: 'manual', checks: { login: 'ok' }, result: 'works' },
  ];
  const secrets = { COMPAT_BUNK: fakeBunker(), COMPAT_GOOD: good.link, COMPAT_BAD: bad.link };
  const payBacks = [];
  const night = () => run({
    products, results: nightResults, secrets, today: '2026-11-18', pay: true,
    checkers: { signer: (l) => checkSigner(l, { ms: 8000 }), nwc: (l, o) => checkNwc(l, { ...o, ms: 8000 }) },
    versionOf: async (p) => (p.versionFrom && p.versionFrom.github ? '6.7.0' : p.versionFrom ? '2.5.2' : p.version),
    payWallet: async () => ({ invoice: 'lnbc10n1ours', payBack: async (inv) => { payBacks.push(inv); } }),
  });
  let nightResults = results;
  const { results: out, report } = await night();
  assert.deepEqual(report.works.map((w) => [w.name, w.written]), [['Bunk', true], ['GoodW', true]]);
  assert.deepEqual(report.failed.map((f) => [f.name, Object.keys(f.failing), f.written, f.hadRow]), [['BadW', ['pay_invoice'], true, true]]);
  assert.deepEqual(report.reminders.map((r) => [r.name, r.latest, r.tested]), [['Amber', '6.7.0', '6.6.9']]);
  assert.deepEqual(report.skipped.map((s) => s.name), ['NoPair', 'nos2x']);
  const bunk = out.find((r) => r.name === 'Bunk');
  assert.deepEqual([bunk.how, bunk.version, bunk.date, bunk.result, bunk.url, bunk.platform], ['automatic', 'self-hosted', '2026-11-18', 'works', 'https://bunk.example/', 'Server']);
  const badW = out.find((r) => r.name === 'BadW');
  assert.deepEqual([badW.result, badW.how, badW.date, Object.keys(badW.checks).filter((k) => badW.checks[k] !== 'ok')], ['problems', 'automatic', '2026-11-18', ['pay_invoice']],
    'a failing product loses its "works" at once: the page follows the check (kanban #2971)');
  assert.deepEqual(out.find((r) => r.name === 'Amber'), results[1], 'a manual row is not touched');
  assert.deepEqual(payBacks, [`lnbc10n1fake${new URL(good.link).hostname.slice(0, 8)}`], 'our wallet pays the working wallet\'s own invoice back');
  // the next night, the same results: nothing new to write
  nightResults = out;
  const again = await night();
  assert.deepEqual(again.report.works.map((w) => w.written), [false, false]);
  assert.deepEqual(again.report.failed.map((f) => f.written), [false], 'the same failure is not written again every night');
  assert.deepEqual(again.results, out);
  // the report: failures first, pipes in an answer do not break the table, no secret in it
  const md = reportMarkdown(report);
  assert.ok(md.indexOf('### Fails') < md.indexOf('### Re-test by hand') && md.indexOf('### Re-test by hand') < md.indexOf('### Works'));
  assert.match(md, /\| BadW \| NWC wallet \| hosted \| pay_invoice: INSUFFICIENT_BALANCE: no \|/);
  for (const s of Object.values(secrets)) assert.ok(!md.includes(s) && !JSON.stringify(report).includes(s));
});

test('the secrets: the workflow\'s JSON and COMPAT_* variables, nothing else', () => {
  const s = secretsFrom({ COMPAT_SECRETS: JSON.stringify({ COMPAT_A: 'a', GITHUB_TOKEN: 'no', COMPAT_EMPTY: '' }), COMPAT_B: 'b', HOME: '/x' });
  assert.deepEqual(s, { COMPAT_A: 'a', COMPAT_B: 'b' });
  assert.deepEqual(secretsFrom({ COMPAT_SECRETS: 'not json' }), {});
});

test('remote versions describe the paired installation, not the newest downloadable release', async () => {
  const product = { name: 'Hub', kind: 'NWC wallet', check: 'nwc', secret: 'COMPAT_HUB', versionFrom: { github: 'a/b' } };
  const opts = { products: [product], results: [], secrets: { COMPAT_HUB: 'pairing', COMPAT_HUB_VERSION: '1' }, versionOf: async () => '2', checkers: { nwc: async () => ({ get_info: 'ok' }) } };
  assert.equal((await run(opts)).results[0].version, '1');
  assert.equal((await run({ ...opts, secrets: { COMPAT_HUB: 'pairing' } })).results[0].version, 'unknown');
});

test('a failed return payment or missing receiving wallet is reported, and secrets in errors are removed', async () => {
  const opts = { products: [{ name: 'W', kind: 'NWC wallet', check: 'nwc', secret: 'COMPAT_W' }], results: [], secrets: { COMPAT_W: 'private-pairing' }, pay: true,
    versionOf: async () => null, checkers: { nwc: async (link, { kept, asked }) => { asked(); kept.invoice = 'invoice'; return { pay_invoice: 'ok' }; } } };
  const missing = await run(opts);
  assert.deepEqual([missing.results, missing.report.failed], [[], []]);
  assert.match(missing.report.ours[0].why, /COMPAT_PAY_WALLET/);
});

test('our return payment that fails says nothing about the wallet that had answered; its own failures still count', async () => {
  const old = resultRow({ name: 'W', version: 'hosted', kind: 'NWC wallet', checks: { pay_invoice: 'ok' }, date: '2026-01-01' });
  const night = (checks) => run({ products: [{ name: 'W', kind: 'NWC wallet', check: 'nwc', secret: 'COMPAT_W', version: 'hosted' }], results: [old],
    secrets: { COMPAT_W: 'private-pairing' }, pay: true, versionOf: async () => null,
    checkers: { nwc: async (link, { kept, asked }) => { asked(); kept.invoice = 'invoice'; return checks; } },
    payWallet: async () => ({ invoice: 'ours', payBack: async () => { throw 'failed private-pairing'; } }) });
  const ours = await night({ pay_invoice: 'ok' });
  assert.deepEqual([ours.results, ours.report.failed, ours.report.works], [[old], [], []]);
  assert.equal(ours.report.ours[0].why, 'pay_back: failed [redacted]');
  const theirs = await night({ pay_invoice: 'ok', get_balance: 'odd answer' });
  assert.deepEqual(theirs.results[0].checks, { pay_invoice: 'ok', get_balance: 'odd answer' });
  assert.deepEqual(theirs.report.failed[0].failing, { get_balance: 'odd answer' });
});

// --- the real extension check over a stand-in browser: the page's steps are given, nothing else is faked (kanban #7827) ---
const PACKAGE = join(mkdtempSync(join(tmpdir(), 'compat-package-')), 'extension.crx');
writeFileSync(PACKAGE, crx({ 'manifest.json': '{"version":"2"}' }));

// kanban #7854: the walk below is played with made-up steps, so the button's name is read from the page itself. The tool waited 90 s for
// "button.pick", a class the rows of the node list do not have: every extension read as "our side failed".
test('#7854 the button the tool presses in the node list is the one the page puts on its rows', () => {
  const page = readFileSync(new URL('../../arena-client/src/verify-page.js', import.meta.url), 'utf8');
  const tool = readFileSync(new URL('../tools/compat-extension.mjs', import.meta.url), 'utf8');
  const wanted = /'li\.suggested button\.([a-z-]+)'/.exec(tool);
  assert.ok(wanted, 'the tool names the button of the suggested row');
  const row = /const use = el\('button', \{ type: 'button', cls: '([^']+)'[^\n]*\n\s*const li = el\('li', \{ cls: 'node pickrow'/.exec(page);
  assert.ok(row, 'the page builds a row of the node list with its button');
  assert.ok(row[1].split(' ').includes(wanted[1]), `the row's button has the classes "${row[1]}", the tool presses "${wanted[1]}"`);
});

// The login page as the tool walks it (kanban #7854): trust this page, the suggested home base, "Login with Nostr", "Browser
// extension", then the words of the new wallet. The page asks the extension after that last button, unless `notAsked` says why not.
function stubBrowser({ noButton = null, notAsked = null, afterClick = null, noClose = false }) {
  const steps = ['#trust-yes', 'li.suggested button.use', '#nostr-go'];
  const clicked = [];
  let asked = false, at = null;
  const page = {
    goto: async (u) => { at = u; }, url: () => at, close: async () => {},
    locator: (selector) => {
      const button = { first: () => button, click: async () => {
        if (selector === '#nostr-ext') {
          assert.deepEqual(clicked, steps, 'the extension button shows only after the steps before it');
          if (noButton) throw new Error(noButton);
          asked = !notAsked;
        }
        clicked.push(selector);
      } };
      return button;
    },
    waitForFunction: async () => {
      if (!clicked.includes('#nostr-go')) { const next = steps[clicked.length]; return { jsonValue: async () => next }; }
      assert.ok(clicked.includes('#nostr-ext'), 'no words without the extension button');
      const why = notAsked || afterClick;
      if (why) throw new Error(why);
      return { jsonValue: async () => 'the words of a new wallet' };
    },
    // the tool's watch on the page's "confirm in your extension" words, and its read of what that saw
    evaluate: async () => asked,
  };
  const context = { setDefaultTimeout() {}, serviceWorkers: () => [{ evaluate: async () => {} }], newPage: async () => page, close: async () => { if (noClose) throw new Error('context would not close'); } };
  return { launchPersistentContext: async () => context };
}

async function extensionNight(steps, relay = RELAY) {
  const old = resultRow({ name: 'nos2x', version: '1', kind: 'Browser extension', checks: { login: 'ok' }, date: '2026-01-01' });
  const out = await run({ products: [{ name: 'nos2x', kind: 'Browser extension', check: 'extension', adapter: 'nos2x' }], results: [old], versionOf: async () => '2',
    checkers: { extension: (p, o) => checkExtension(p, { ...o, relay, packageFile: PACKAGE, browser: stubBrowser(steps) }) } });
  const issues = [];
  await publishIssues(out.report, { list: async () => [], create: async (i) => issues.push(i), update: async (n, body) => issues.push(body) });
  return { ...out, old, issues };
}

test('our page without the login button: the row stays, no issue, the report names our step', async () => {
  const night = await extensionNight({ noButton: 'locator.click: Timeout 90000ms exceeded' });
  assert.deepEqual([night.results, night.issues, night.report.failed], [[night.old], [], []]);
  assert.equal(night.report.ours[0].why, 'browser: open login: locator.click: Timeout 90000ms exceeded');
  assert.match(reportMarkdown(night.report), /### Our side failed \(row unchanged\)[^]*open login/);
});

test('our page whose own module does not load after the button never asked the extension', async () => {
  const night = await extensionNight({ notAsked: 'the Nostr login did not load' });
  assert.deepEqual([night.results, night.issues, night.report.failed], [[night.old], [], []]);
  assert.equal(night.report.ours[0].why, 'browser: log in: the Nostr login did not load');
});

test('a browser that does not close leaves what was measured', async () => {
  const night = await extensionNight({ afterClick: 'no answer', noClose: true });
  assert.equal(night.results[0].checks.browser, 'log in: no answer');
});

test('an extension that does not answer after the login button is "problems" with an issue', async () => {
  const night = await extensionNight({ afterClick: 'page.waitForFunction: Timeout 90000ms exceeded' });
  assert.equal(night.results[0].result, 'problems');
  assert.deepEqual([night.report.failed.map((f) => f.name), night.report.ours, night.issues.length], [['nos2x'], [], 1]);
});

test('a login that needs our relay while it takes no connection is our failure', async () => {
  for (const steps of [{ afterClick: 'page.waitForFunction: Timeout 90000ms exceeded' }, {}]) { // at the login, and at the read-back
    const night = await extensionNight(steps, 'ws://127.0.0.1:1');
    assert.deepEqual([night.results, night.issues, night.report.ours.length], [[night.old], [], 1]);
  }
});

test('an Android app that cannot be erased is our failure, not the signer\'s', async () => {
  const adb = join(mkdtempSync(join(tmpdir(), 'compat-adb-')), 'adb');
  writeFileSync(adb, '#!/bin/sh\n[ "$3" != emu ] || echo arena-compat-amber\n', { mode: 0o755 });
  const out = await checkAmber({ serial: 'emulator-5554', adb });
  assert.deepEqual([Object.keys(out.checks), out.ours], [['emulator', 'cleanup'], ['cleanup']]);
});

test('signers and wallets: a failure before the first call is ours, a refusal of a call is theirs', async () => {
  const night = (check, checkers, secret) => run({ products: [{ name: 'P', kind: 'Remote signer', check, secret: 'COMPAT_P' }], results: [],
    secrets: { COMPAT_P: secret }, versionOf: async () => '1', checkers });
  const signer = { signer: (l, o) => checkSigner(l, { ...o, ms: 8000 }) };
  const nwc = { nwc: (l, o) => checkNwc(l, { ...o, ms: 8000 }) };
  for (const out of [
    await night('signer', signer, 'not a pairing'),
    await night('nwc', nwc, 'not a pairing'),
    await night('android', { amber: (p, o) => checkAmber({ ...o, serial: 'physical-device' }) }, 'unused'),
  ]) assert.deepEqual([out.results, out.report.failed, out.report.ours.length], [[], [], 1]);
  const refused = await night('signer', signer, fakeBunker({ refuse: ['sign_event'] }));
  assert.deepEqual([refused.results[0].result, refused.report.ours], ['problems', []]);
});

test('Amber requires an explicitly selected local adapter and records installed version', async () => {
  const product = { name: 'Amber', kind: 'Remote signer', platform: 'Android', check: 'android' };
  assert.equal(plan(product, null, '99', { secrets: {} }).act, 'skip');
  const out = await run({ products: [product], results: [], versionOf: async () => '99',
    checkers: { amber: async () => ({ version: '6.6.9', checks: { connect: 'ok' } }) } });
  assert.equal(out.report.works[0].version, '6.6.9');
  assert.equal(out.results[0].how, 'automatic');
});

test('the published catalog sends Amber to the emulator check (#4897: a merge had set it back to manual)', async () => {
  const products = JSON.parse(readFileSync(new URL('../../../src/website/www/compatibility/planned.json', import.meta.url), 'utf8'));
  let asked = 0;
  const out = await run({ products, results: [], only: 'Amber', versionOf: async () => '99',
    checkers: { amber: async () => { asked++; return { version: '6.6.9', checks: { connect: 'ok' } }; } } });
  assert.equal(asked, 1, JSON.stringify(out.report));
  assert.equal(out.report.works[0].name, 'Amber');
});

test('a signer answering for a different disposable key fails the identity check', async () => {
  const checks = await checkSigner(fakeBunker(), { ms: 8000, expectedPubkey: getPublicKey(generateSecretKey()) });
  assert.equal(checks.get_public_key, 'odd answer');
});

test('release-triggered runs skip unchanged and unversioned products, but manual runs can retest', async () => {
  const base = { name: 'Test', kind: 'Remote signer', check: 'signer', secret: 'COMPAT_TEST', versionFrom: { github: 'test/test' } };
  const old = resultRow({ name: 'Test', version: '1', kind: 'Remote signer', checks: { connect: 'ok' } });
  let calls = 0;
  const options = { products: [base], results: [old], secrets: { COMPAT_TEST: 'paired', COMPAT_TEST_VERSION: '2' },
    versionOf: async () => '2', releasesOnly: true, checkers: { signer: async () => { calls++; return { connect: 'ok' }; } } };
  const fresh = await run(options);
  assert.equal(calls, 1);
  assert.equal(fresh.results[0].version, '2');
  const unchanged = await run({ ...options, results: fresh.results });
  assert.equal(calls, 1);
  assert.match(unchanged.report.skipped[0].why, /already checked/);
  const hosted = await run({ ...options, products: [{ ...base, versionFrom: undefined, version: 'hosted' }] });
  assert.match(hosted.report.skipped[0].why, /manual checks only/);
  const stale = await run({ ...options, secrets: { COMPAT_TEST: 'paired', COMPAT_TEST_VERSION: '1' } });
  assert.match(stale.report.skipped[0].why, /upgrade/);
  await run({ ...options, results: fresh.results, releasesOnly: false });
  assert.equal(calls, 2);
});

// kanban #7854: the test site answers 302 to the login page on another host. A stand-in browser shows the order, no Chromium needed.
test('the extension is allowed for the host the address ends on; a failure at "open login" leaves the wallet\'s row alone', async () => {
  const packageFile = join(mkdtempSync(join(tmpdir(), 'compat-pkg-')), 'x.crx');
  writeFileSync(packageFile, crx({ 'manifest.json': '{"name":"nos2x","version":"2.5.2"}' }));
  const allowed = [];
  let at = null;
  const page = {
    goto: async (u) => { at = u === 'https://site.test/' ? 'https://login.test/verify.html' : u; if (allowed.length) throw new Error('no login page'); },
    url: () => at, close: async () => {},
  };
  const worker = { evaluate: async (_f, a) => { allowed.push(a.host); } };
  const browser = { launchPersistentContext: async () => ({ setDefaultTimeout: () => {}, serviceWorkers: () => [worker], newPage: async () => page, close: async () => {} }) };
  const old = resultRow({ name: 'nos2x', version: '2.5.1', kind: 'Browser extension', checks: { login: 'ok' }, date: '2026-12-01' });
  const { results, report } = await run({
    products: [{ name: 'nos2x', kind: 'Browser extension', check: 'extension', adapter: 'nos2x', versionFrom: { chrome: 'x' } }],
    results: [old], secrets: {}, versionOf: async () => '2.5.2',
    checkers: { extension: (p, o) => checkExtension(p, { ...o, site: 'https://site.test/', packageFile, browser }) },
  });
  assert.deepEqual(allowed, ['login.test']);
  assert.deepEqual(results, [old]);
  assert.deepEqual(report.ours.map((x) => x.why), ['browser: open login: no login page']);
});

// kanban #7854: since #8435 a new wallet that our own relays hold goes on without showing its words. The stand-in below runs the tool's own
// functions against a made-up document; the relay is a real socket, and the stand-in extension signs with the test key the tool handed it.
// `page`: what the stand-in login does. words: the page offers a new wallet's words; says: its line after the login; wrong: its error card;
// event: 'none' | 'other' (another key) | 'empty' (holds no wallet); second: 'new' (the second login writes another event).
async function standIn({ words = false, says = 'Account created.', wrong = null, event = null, second = null, left = false } = {}) {
  const stored = [];
  const relayServer = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((res) => relayServer.on('listening', res));
  relayServer.on('connection', (ws) => ws.on('message', (raw) => {
    const [type, id] = JSON.parse(raw);
    if (type !== 'REQ') return;
    if (stored.length) ws.send(JSON.stringify(['EVENT', id, stored.at(-1)]));
    ws.send(JSON.stringify(['EOSE', id]));
  }));
  after(() => { for (const c of relayServer.clients) c.terminate(); relayServer.close(); });
  const { shortWalletOf } = await import('../../arena-client/src/bip39.js');
  let secret, pubkey, logins = 0, tabs = 0;
  const log = [];
  const publish = (byte) => {
    const made = shortWalletOf(new Uint8Array(16).fill(byte));
    const text = JSON.stringify(event === 'empty' ? { v: 1 } : { v: 1, game: 'bitcoin-arena', seed: bytesToHex(made.seed), entropy: bytesToHex(new Uint8Array(16).fill(byte)) });
    const by = event === 'other' ? generateSecretKey() : secret;
    stored.push(finalizeEvent({ kind: 30078, created_at: 1000 + byte, tags: [['d', 'bitcoin-arena/seed']], content: nip44.encrypt(text, nip44.getConversationKey(secret, pubkey)) }, by));
  };
  const login = () => {
    logins++;
    if (event === 'none' || wrong) return;
    if (logins === 1) publish(1); else if (second === 'new') publish(2);
  };
  const newPage = async () => {
    const tab = ++tabs;
    const clicked = [];
    let at = null;
    const line = () => (clicked.includes('#nostr-ext') && !(words && !clicked.includes('#words-later')) && !wrong ? says : '');
    const inPage = async (fn, arg) => {
      const had = { document: globalThis.document, location: globalThis.location, window: globalThis.window, MutationObserver: globalThis.MutationObserver };
      globalThis.location = { host: left && clicked.includes('#nostr-ext') ? 'node.test' : 'login.test', origin: 'https://login.test' };
      globalThis.document = {
        getElementById: (id) => ({ textContent: id === 'signin-state' ? line() : '' }),
        querySelector: (s) => {
          if (s === '#words li') return words && clicked.includes('#nostr-ext') && !clicked.includes('#words-later') ? {} : null;
          if (s === '#signin-state.errcard, #signin-state.bad') return wrong && clicked.includes('#nostr-ext') ? { textContent: wrong } : null;
          const next = ['#trust-yes', 'li.suggested button.use', '#nostr-go'][clicked.length];
          return s === next ? { checkVisibility: () => true } : null;
        },
      };
      globalThis.MutationObserver = class { observe() {} };
      globalThis.window = { nostr: {
        nip44: { decrypt: async (pk, content) => nip44.decrypt(content, nip44.getConversationKey(secret, pk)) },
        signEvent: async (e) => finalizeEvent(e, secret),
      } };
      try { return await fn(arg); } finally { Object.assign(globalThis, had); }
    };
    return {
      goto: async (u) => { at = u === 'https://site.test/' ? 'https://login.test/verify.html' : u; },
      url: () => at, close: async () => { log.push(`close ${tab}`); },
      locator: (selector) => { const b = { first: () => b, click: async () => { clicked.push(selector); log.push(`click ${tab} ${selector}`); if (selector === '#nostr-ext') login(); } }; return b; },
      waitForFunction: async (fn, arg) => { const v = await inPage(fn, arg); if (!v) throw new Error('page.waitForFunction: Timeout 90000ms exceeded'); return { jsonValue: async () => v }; },
      evaluate: inPage,
    };
  };
  const worker = { evaluate: async (_f, a) => { secret = Uint8Array.from(Buffer.from(a.secret, 'hex')); pubkey = a.pubkey; } };
  const context = { setDefaultTimeout() {}, serviceWorkers: () => [worker], newPage, close: async () => {},
    clearCookies: async () => { log.push('cookies'); }, newCDPSession: async () => ({ send: async (m, p) => { log.push(`${m} ${p.origin}`); } }) };
  let asked = 0;
  const out = await checkExtension({ adapter: 'nos2x' }, { site: 'https://site.test/', relay: `ws://127.0.0.1:${relayServer.address().port}`,
    packageFile: PACKAGE, browser: { launchPersistentContext: async () => context }, asked: () => { asked++; } });
  return { ...out, log, asked, logins };
}

const ALL_OK = { login: 'ok', seed: 'ok', decrypt: 'ok', sign: 'ok' };

test('#7854 a login that shows no words is green, and a second one with a cleared site comes to the same wallet', async () => {
  for (const says of ['Account created.', 'Opened with your Nostr account.', 'Signed in.']) {
    const out = await standIn({ says });
    assert.deepEqual([out.checks, out.logins], [ALL_OK, 2], says);
  }
  const { log, asked } = await standIn();
  assert.ok(asked >= 1);
  assert.ok(!log.some((l) => l.includes('#words-later')), 'no words, no button of theirs');
  assert.ok(log.indexOf('close 2') < log.indexOf('cookies') && log.includes('Storage.clearDataForOrigin https://login.test'), log.join('; '));
  assert.ok(log.includes('click 3 #nostr-ext'), 'the second login runs in the fresh tab');
});

test('#7854 words still offered are put off, and a page that left for the node is signed in', async () => {
  const offered = await standIn({ words: true });
  assert.deepEqual(offered.checks, ALL_OK);
  assert.ok(offered.log.includes('click 2 #words-later'));
  assert.deepEqual((await standIn({ left: true, says: '' })).checks, ALL_OK);
});

test('#7854 an error of the page ends the check with the page\'s words', async () => {
  const out = await standIn({ wrong: 'Your signer said no.' });
  assert.deepEqual([out.checks, out.ours], [{ browser: 'log in: Your signer said no.' }, []]);
});

test('#7854 a seed event that is missing, by another key or without a wallet is red', async () => {
  for (const event of ['none', 'other']) {
    const out = await standIn({ event });
    assert.deepEqual(out.checks, { login: 'ok', browser: 'read seed from relay: our relay did not return the signed seed event' }, event);
  }
  const empty = await standIn({ event: 'empty' });
  assert.deepEqual(empty.checks, { login: 'ok', browser: 'read seed from relay: the published seed event does not hold a 12-word wallet' });
});

test('#7854 a second login that leaves another event is red', async () => {
  const out = await standIn({ second: 'new' });
  assert.deepEqual([out.checks.browser, out.ours], ['second login: the second login left another seed event: not the same wallet', ['browser']]);
});
