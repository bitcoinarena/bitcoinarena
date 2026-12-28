// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// What the made-up seats answer for a round, from the made-up network: the chain, the draw, the entry with its locks, and the game page.
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex } from '../../../arena-protocol/src/hash.js';
import { signHostingReady } from '../../../arena-protocol/src/hosting.js';
import { encodeDonationSet } from '../../../arena-protocol/src/donation.js';
import { FEES_TODAY } from '../../../arena-protocol/src/fee-proposal.js';
import { DELIVERED } from '../../../arena-protocol/src/payout.js';
import { encodePlayerResult, resultId, joinSignedResult } from '../../../arena-protocol/src/result.js';
import { encodeClaimKeyAttestation, claimKeyAttestationId } from '../../../arena-protocol/src/claim-key.js';
import { decodeEntryContract, entryId } from '../../../arena-protocol/src/contracts.js';

/** The game's page of a seat, as small as the page's messages allow: one move asks for the stake, the seats' answer ends the game. */
const gamePage = (round, stake) => `<!doctype html><meta charset="utf-8"><title>Rock Paper Scissors</title><h1 id="state">Pick your move</h1><button id="rock">Rock</button><button id="back" hidden>Back to the lobby</button><script>
const h = JSON.parse(atob(location.hash.slice(1).replace(/^.*arena-handoff=/, '').replace(/-/g, '+').replace(/_/g, '/')));
const say = (t) => { document.getElementById('state').textContent = t; };
const publicKey = async (hex) => { const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(hex.match(/../g), (x) => parseInt(x, 16)), { name: 'Ed25519' }, true, ['sign']);
  const x = (await crypto.subtle.exportKey('jwk', key)).x; return [...atob(x.replace(/-/g, '+').replace(/_/g, '/'))].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join(''); };
document.getElementById('rock').onclick = async () => { say('Entering'); parent.postMessage({ type: 'arena-confirm-request', v: 1, id: '${'a1'.repeat(16)}', round: '${round}', kind: 'stake', game: h.game, stake: ${stake}, session: await publicKey(h.session), commit: '${'5c'.repeat(32)}' }, '*'); };
addEventListener('message', (e) => { if (!e.data || e.data.type !== 'arena-confirm-answer') return; window.ANSWER = e.data; say(e.data.ok ? 'You win' : 'Not entered: ' + e.data.why); document.getElementById('back').hidden = false; });
document.getElementById('back').onclick = () => parent.postMessage({ type: 'arena-hosted-back', v: 1, round: '${round}', url: h.back + '?returned=${round}' }, '*');
</script>`;

const secretOfClaims = new Uint8Array(32).fill(0x77);

export function doorsOf(world) {
  const roundOf = (u) => world.rounds.find((r) => r.id === (u.searchParams.get('round') || u.searchParams.get('id')));
  const entries = new Map();
  const client = toHex(world.games[0].manifest.clients[0]);
  const took = ({ method }) => (method === 'POST' ? { status: 201, bytes: Buffer.from('ok') } : undefined);
  const answers = {
    '/headers': () => world.headers,
    '/census': () => world.evidence,
    '/bond': ({ node }) => world.bondOf.get(node),
    '/committee': ({ url }) => { const r = roundOf(url); return r && Buffer.concat((r.committees[url.searchParams.get('role')] || []).map((k) => Buffer.from(k))); },
    '/hosting/ready': ({ url, node, secret }) => { const r = roundOf(url);
      return r && signHostingReady({ node, round: r.id, game: toHex(r.contract.gameId), client, nonce: url.searchParams.get('nonce'), time: Math.floor(Date.now() / 1000) }, (d) => schnorr.sign(d, secret)); },
    '/federations': ({ node }) => ({ node, federations: [{ federation: world.federation.id, record: world.federation.record, status: 'OPEN' }], drainPools: {} }),
    '/donation-set': () => new Uint8Array(world.donationSet),
    '/game-donation-set': () => new Uint8Array(encodeDonationSet(world.games[0].donationSet)),
    '/fees': ({ url }) => ({ tip: 90, inForce: FEES_TODAY, today: FEES_TODAY, height: Number(url.searchParams.get('height')), atHeight: FEES_TODAY, schedule: null, proposals: [] }),
    '/results': ({ url, node, secret }) => { const e = entries.get(url.searchParams.get('entry')); if (!e) return undefined;
      const result = { roundId: e.roundId, playerPubkey: e.playerPubkey, outcome: DELIVERED, score: 1, transcriptHash: e.roundId, simCoreHash: e.roundId, nodePubkey: fromHex(node) };
      return joinSignedResult(encodePlayerResult(result), schnorr.sign(resultId(result), secret)); },
    '/claim-key': ({ url, node, secret }) => { const r = roundOf(url); if (!r) return undefined;
      const said = { roundId: fromHex(r.id), claimPk: Uint8Array.from([2, ...schnorr.getPublicKey(secretOfClaims)]), signerNodePubkey: fromHex(node) };
      return Buffer.concat([encodeClaimKeyAttestation(said), schnorr.sign(claimKeyAttestationId(said), secret)]); },
    '/entry': ({ method, body }) => { if (method !== 'POST') return undefined; const e = decodeEntryContract(new Uint8Array(body)), id = entryId(e); entries.set(toHex(id), e); return { status: 201, bytes: id }; },
    '/handout': took, '/lock': took, '/fee-lock': took, '/lock-claim': took,
  };
  for (const r of world.rounds) answers[`/play/${r.id}`] = () => ({ status: 200, html: gamePage(r.id, Number(r.contract.stakeMsat / 1000n)) });
  return { answers, entries };
}
