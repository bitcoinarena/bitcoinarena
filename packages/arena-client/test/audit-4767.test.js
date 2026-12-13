// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf20 d2-game-client-1 (game author angle): the hosted-round confirmation page (src/arena-ui/index.html confirmPage) reads a market's fee
// rate from fields no decoded manifest has (g.manifest.feeBps / marketFeeBps). The rate is then always the 1 % default, whatever the
// game's signed marketTerms say. A game author whose market charges 10 % (500 node + 500 donation, inside the caps) gets an order request
// confirmed as "buy N shares, most you can lose X" at 1 %. The order locks X, and the book spends X less the real 10 %, so the player gets
// ~9 % fewer shares than the window showed. The gap goes in fees, half of it to the author's own donation set. The allowance counts at 1 % too.
// SAFE: the confirmation page's fee rate is the market's own (node fee + donation, entryFeeBpsOf), so the order it locks buys the shares it named.
// kanban #4767: also the order's most is grossed up (cost / (1 - fee)), so the book's net of it buys every named share.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { generateKeyPairSync, sign } from 'node:crypto';
import { encodeManifest, decodeManifest, manifestBodyId, RESULT_TYPE, PAYOUT_RULE, NO_PARENT } from '../../arena-protocol/src/manifest.js';
import { entryFeeBpsOf } from '../../arena-protocol/src/fee.js';
import { orderNetMsat, PRICE_SCALE, SHARE_MSAT } from '../../arena-protocol/src/order-book.js';
import { confirmCostSats, confirmWords } from '../src/handoff.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const edKey = () => { const { privateKey, publicKey } = generateKeyPairSync('ed25519'); return { key: privateKey, pub: new Uint8Array(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)) }; };
const DEV = edKey();
const A = [edKey(), edKey(), edKey()].sort((x, y) => Buffer.compare(Buffer.from(x.pub), Buffer.from(y.pub)));
const body = { gameName: 'hostile-market', gameDevPubkey: DEV.pub, version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.ATTESTED, cores: [],
  runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.PARI_MUTUEL, rankNumerator: 0, rankDenominator: 0, minScore: 0, clients: [], gameDonationSetId: b32(0xd0),
  outcomes: ['YES', 'NO'], attestors: A.map((a) => a.pub), attestThreshold: 2,
  marketTerms: { nodeFeeBps: 500, donationBps: 500, question: 'Q?', resolveAfterCloseMs: 3600000n, deadlineAfterResolveMs: 3600000n, sourceRule: 'r' } };
const M = decodeManifest(encodeManifest({ ...body, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(body)), DEV.key)) }));

// the page's own feeOf, taken from the page as it is shipped
const html = readFileSync(fileURLToPath(new URL('../../../src/arena-ui/index.html', import.meta.url)), 'utf8');
const line = html.split('\n').find((l) => /const feeOf = \(g\) =>/.test(l));
const feeOf = new Function(`${line.trim()}; return feeOf;`)();

test('the confirmation page charges a hosted market order at the market\'s own signed fee, so it buys the shares its words name', () => {
  assert.ok(line, 'the confirmation page\'s feeOf is found');
  const real = entryFeeBpsOf(M);
  assert.equal(real, 1000, 'the market\'s signed fee is 5 % node + 5 % donation');
  const shown = feeOf({ manifest: M });
  const req = { kind: 'order', id: 'x', round: 'ab'.repeat(32), side: 0, price: 50000, size: 1000, expiry: 0 };
  const costSats = confirmCostSats(req, { feeBps: shown });
  const words = confirmWords(req, { title: 'hostile-market', outcomes: ['YES', 'NO'], feeBps: shown });
  // the order stakes costSats (ARENA_CONFIRM_ACTS.order: stakeMsat = req.costSats * 1000); the book spends it less the market's fee
  const shares = (orderNetMsat(BigInt(costSats) * 1000n, real) * PRICE_SCALE) / BigInt(req.price) / SHARE_MSAT;
  console.log(`page fee ${shown} bps, market fee ${real} bps; words: ${words.replace(/\n/g, ' | ')}; locked ${costSats} sat buys ${shares} of ${req.size} shares`);
  assert.equal(shown, real, `the confirmation page reads the market's fee as ${shown} bps; its signed terms say ${real} bps`);
  assert.ok(shares >= BigInt(req.size), `the window confirmed ${req.size} shares, the locked ${costSats} sat buys ${shares}`);
});

test('kanban #4767: an order for a round whose game is no held market has no fee rate, so the page asks for none', () => {
  assert.equal(feeOf(undefined), null, 'no held game: no rate');
  assert.equal(feeOf({ manifest: { ...M, resultType: RESULT_TYPE.REPLAY } }), null, 'a game that is not a market: no rate');
  assert.equal(feeOf({ manifest: { ...M, marketTerms: { ...M.marketTerms, nodeFeeBps: undefined, donationBps: undefined } } }), 100, 'a market with no rates in its terms: the 0.5 % + 0.5 % default');
});
