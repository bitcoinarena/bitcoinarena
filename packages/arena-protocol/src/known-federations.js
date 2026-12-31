// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE FEDERATIONS THIS CLIENT LETS A PLAYER DEPOSIT AND STAKE INTO WITHOUT ASKING (spec §23.6): "federation_id
// is on the client's known-good list, or the client shows it and its guardians and requires an explicit confirmation -
// the same rule as sim_wasm_hash (§5)". By federation id (the hash of its configuration). Adding one is a reviewed code
// change, like adding a game core to known-games.js - never a setting, a query parameter or a seat's word.
import { toHex } from './hash.js';
import { TEST_FEDERATION_ID } from './test-federation.js';

export const KNOWN_GOOD_FEDERATIONS = Object.freeze({
  // Bitcoin Arena testnet4: seven guardians, one per seat, 5 of 7 (§23A.1, RULED 2026-09-27); its record 
  '337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e': Object.freeze({ name: 'Arena testnet4', network: 'testnet4', nominal: 7, threshold: 5,
    guardianNodes: Object.freeze([
      '2fca10904ca38498e45f073f7d7d8bbcfe8d75ba797fdf381cd6ca9b49e0c528',
      '438af56fb35ea4b0509ebd24359c647762cb263f2e99adf6afd3b65e1a1eb0fa',
      '5549ca259d4cc2cfa758d37ac422195b722b99d6e18f038274c2b0824e410618',
      'a63a3cd4fdfcd4766aafac59051c789081735f6dfc93e9dca7b0a46fb751a510',
      'ba8f85d114b78e907e72f9379b49af8b841771723d849eccc33b7a0f40cf3827',
      'f4bfe620527f1b8da832e9ec2ef8cafa2bee6742a6e1189559c7f8db0bcbe17c',
      'fefa194553c5ccbd851be273a407bfd2d9d11655539f1c2c6d10c88e960be391',
    ]) }),
  // Bitcoin Arena testnet4 B: the second federation, seven guardians on the test host, 5 of 7 (2026-10-13: "2
  // federations", "always take the federation with less funds"); its record signed by all 7, measured on the live page 22:45Z
  // NO NEW DEPOSITS (kanban #6048, 2026-12-21): its guardians' seats were missing from every protocol-42 census of 12-21/12-22 (their advert
  // updates named 42 only at 167591), so B's records verified with 0 signers on those rounds and B money could not pay there; new money goes to A
  'b18947f085d40df3ce4bc8ac64df9c45256223e88fe7fdbdebf3eae13fb10b73': Object.freeze({ name: 'Arena testnet4 B', network: 'testnet4', nominal: 7, threshold: 5, noNewDeposits: true,
    guardianNodes: Object.freeze([
      '32efc70da2f6a77aa50cfcd6d0572132675405b08d6767e6ff8f56665544e410',
      '58bc28e89cce04178f7147bf502ea61d06b07b702935150dd6a8616009893518',
      '965da6c8b0b86dc2594e5ca76dd7f92329a53cafd4b43167b31f6f13394004ff',
      'c6d5d34b071f72323dc6dd7df5aee33833602a17f8dbd41e3920b14e37817bfa',
      'd5faf2946cc032c329438131c3266e9c5fe6c2ecee5df853c3a854265ad7022a',
      'dc5194be7f23613c391e6572e84d4688d11dbe3320c9f602e91fa762e4ae4c5c',
      'ef11d0993785740958c540fcd946a12af3e330432348e6bf8d63c74e8e001986',
    ]) }),
  // B's successor (kanban #326 step 5, 2026-10-20): seven guardians, 5 of 7 (its client config: 7 api endpoints); its record OPEN and signed by
  // 6 at 157,128 on every seat measured, B's record names it; its gateway holds 98,999 sat of its e-cash. A CRITICAL B's funds move here by themselves
  // NO NEW DEPOSITS (kanban #807, the owner 2026-11-02): what it holds stays and plays out; new money goes to A.
  '4dc88be70830d3619fd8742eaf639ab297774850cc68a203aad5b10a21e1fe98': Object.freeze({ name: 'Arena testnet4 B2', network: 'testnet4', nominal: 7, threshold: 5, noNewDeposits: true, noNewRounds: true,
    guardianNodes: Object.freeze([
      '0656b934176f0920e057bfe68ba04feb0522990acc4c3f5d121d2b326492a0c6',
      '32efc70da2f6a77aa50cfcd6d0572132675405b08d6767e6ff8f56665544e410',
      '58bc28e89cce04178f7147bf502ea61d06b07b702935150dd6a8616009893518',
      '965da6c8b0b86dc2594e5ca76dd7f92329a53cafd4b43167b31f6f13394004ff',
      'c6d5d34b071f72323dc6dd7df5aee33833602a17f8dbd41e3920b14e37817bfa',
      'dc5194be7f23613c391e6572e84d4688d11dbe3320c9f602e91fa762e4ae4c5c',
      'ef11d0993785740958c540fcd946a12af3e330432348e6bf8d63c74e8e001986',
    ]) }),
  // the regtest stand-in every test and vector uses (test-federation.js) - never one that holds money
  [toHex(TEST_FEDERATION_ID)]: Object.freeze({ name: 'regtest test federation', network: 'regtest', nominal: 4, threshold: 3 }),
});

/** Is this federation on the list? `federationId` as 32 bytes or 64 hex. */
export function federationIsKnown(federationId) {
  const hex = federationId instanceof Uint8Array ? toHex(federationId) : String(federationId || '').toLowerCase();
  return Object.prototype.hasOwnProperty.call(KNOWN_GOOD_FEDERATIONS, hex);
}
/** Does this federation take new deposits? Money and rounds already there are not touched by this. `federationId` as 32 bytes or 64 hex. */
export function takesDeposits(federationId) {
  const hex = federationId instanceof Uint8Array ? toHex(federationId) : String(federationId || '').toLowerCase();
  return !(KNOWN_GOOD_FEDERATIONS[hex] && KNOWN_GOOD_FEDERATIONS[hex].noNewDeposits);
}
/** Does this federation open new rounds? Rounds it already holds play out; this says nothing about them. `federationId` as 32 bytes or 64 hex. */
export function takesNewRounds(federationId) {
  const hex = federationId instanceof Uint8Array ? toHex(federationId) : String(federationId || '').toLowerCase();
  return !(KNOWN_GOOD_FEDERATIONS[hex] && KNOWN_GOOD_FEDERATIONS[hex].noNewRounds);
}
/**
 * WHOSE SIGNATURE A RECORD OF A KNOWN FEDERATION NEEDS (kanban #8017). A census entry names the guardian it is by its own word, and the config names the guardians'
 * keys but not their nodes. So the nodes stand here, as read from the federation's records: of a federation with `guardianNodes` only their census entries count.
 * A guardian that moves to another node comes in with a reviewed change here; until then the others still make the threshold. Any other federation: the census as it is.
 */
export const guardianNodesOf = (federationId) => {
  const known = knownFederation(federationId instanceof Uint8Array ? toHex(federationId) : federationId);
  return (known && known.guardianNodes) || null;
};
export function guardianCensus(federationId, census, nodesOf = guardianNodesOf) {
  const nodes = nodesOf(federationId);
  return nodes ? (census || []).filter((e) => e && e.pubkey && nodes.includes(toHex(e.pubkey))) : census;
}
export const knownFederation = (hex) => KNOWN_GOOD_FEDERATIONS[String(hex || '').toLowerCase()] || null;
