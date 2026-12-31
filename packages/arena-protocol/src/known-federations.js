// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE FEDERATIONS THIS CLIENT LETS A PLAYER DEPOSIT AND STAKE INTO WITHOUT ASKING (spec §23.6): "federation_id
// is on the client's known-good list, or the client shows it and its guardians and requires an explicit confirmation -
// the same rule as sim_wasm_hash (§5)". By federation id (the hash of its configuration). Adding one is a reviewed code
// change, like adding a game core to known-games.js - never a setting, a query parameter or a seat's word.
import { toHex } from './hash.js';
import { TEST_FEDERATION_ID } from './test-federation.js';
import { thresholdOf } from './federation-record.js';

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
    ]),
    configKeys: Object.freeze([
      '027acbeac63a5e1e54cd4048b2372d9c05caa7c5ffca3d0d8b59b1fc0884cf812b',
      '03610d2cdca659586689edc7de39aab459f21c5cc691d2cff2a4fb12446b2226df',
      '0332875f35309d6ef7d3b1eb782d803189e42edd6f815c9a7931e99cff06e85ee8',
      '03884c3aafcb6f2a68f4f0c2669532241dbcbb622fd5ff0c0845b758aa9894be7b',
      '02f750bda3f62018f37cd45ac03ee6e539f53a8b145cf26cf5ef2bbe9e8090375e',
      '03d5131f38a6105f69b08a393fefddec929eb16056a790647d18406035486526a8',
      '03c864c9b73c4d9b7878798a25a52b5fd695b2ff707d994c5c9a5fc3baca5eb023',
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
    ]),
    configKeys: Object.freeze([
      '020c1548922b6613cab43f15389aedb929bd82d639efadcabf92a94e2bcba8c1f0',
      '022471a7207a644456b24f3fdeb46f5e8e3152d4c5b2f9cf70f0d3775fd45af2a1',
      '023e91d0fba12fb648f06d1ed8b3c007e58767478b0f65e658472769adda925bbb',
      '03d446be3eb279df4dbfa5372839899e7440180ef598debc916b1bdaf6c3a6ad75',
      '03debc8eb5b4b40dd2901dd8d125aa3da0c11a78d3a556632bc70b1a3ee7d98201',
      '02de4a995238260202f012f83c723f7399828a59ad8a48e89fc2cc7e9f6588519f',
      '03356d3d4a29da40be1584c15f5d26288f064038f66f4cd65328cdc7503b73ea65',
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
    ]),
    configKeys: Object.freeze([
      '03f2a8d71441619e8a573a1ae51bacf5024b9cbc504d18c0b2266c78da536f7708',
      '02a6c454e2b4d76e32021144b7655fc5ae484d2aedc5c9655cce989bd132baa0c1',
      '03c33da74b2215be8527c584970aa1b97127427b3677e24e2951e99eed96c0dff7',
      '033d8c8a8fab23cabd6be82950bea9bec00487f64fd90520d04417703d8a22d290',
      '02de69959c4fd36bd1d33bebea4ed969c509b2d78c52af855d3c4c661a5bc99d72',
      '02617d240c5b998f0eb7ae78de416136fa2d8c24b0d5354909f215569aae1ffcfa',
      '03b1556402ad38ab9e1560a34a98b3bf91d47250df6169ba7dc29a4981085eba63',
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
/** The config keys of a listed federation as 66 hex, in peer order (kanban #8027, ruling 23962); null: none held here. `federationId` as 32 bytes or 64 hex. */
export const configKeysOf = (federationId) => {
  const known = knownFederation(federationId instanceof Uint8Array ? toHex(federationId) : federationId);
  return (known && known.configKeys) || null;
};
/** Do keys read elsewhere (33 bytes or 66 hex each, in peer order) differ from the ones held here (`pinned`, hex)? Nothing read: no. */
export const otherThanPinned = (pinned, keys) => Array.isArray(keys) && keys.length > 0
  && (keys.length !== pinned.length || keys.some((k, i) => (k instanceof Uint8Array ? toHex(k) : String(k).toLowerCase()) !== pinned[i]));
export function guardianCensus(federationId, census, nodesOf = guardianNodesOf) {
  const nodes = nodesOf(federationId);
  return nodes ? (census || []).filter((e) => e && e.pubkey && nodes.includes(toHex(e.pubkey))) : census;
}
/** Does the node say itself, in its advert among `entries` (a census or bonds read), that it guards that federation with that guardian key (kanban #8028)? */
export function namesGuardian(entries, nodePubkey, federationId, peerKey) {
  const hex = (x) => (typeof x === 'string' ? x.toLowerCase() : x ? toHex(x) : '');
  return (entries || []).some((b) => b && hex(b.pubkey || (b.advert && b.advert.nodePubkey)) === hex(nodePubkey)
    && ((b.advert && b.advert.guardianOf) || []).some((g) => hex(g.federationId) === hex(federationId) && hex(g.guardianKey) === hex(peerKey)));
}
/**
 * HOW MANY OF A LISTED FEDERATION'S GUARDIANS MUST SIGN ITS RECORD (kanban #8027): the pinned threshold, whatever nominal the record names, since that is the
 * record's own word. A list with no known federation behind it: thresholdOf its length. No list: null, and the record's own threshold is all there is.
 */
export function pinnedThreshold(federationId, nodesOf = guardianNodesOf) {
  const nodes = nodesOf(federationId);
  if (!nodes) return null;
  const known = knownFederation(federationId instanceof Uint8Array ? toHex(federationId) : federationId);
  return known && known.guardianNodes ? known.threshold : thresholdOf(nodes.length);
}
export const knownFederation = (hex) => KNOWN_GOOD_FEDERATIONS[String(hex || '').toLowerCase()] || null;
