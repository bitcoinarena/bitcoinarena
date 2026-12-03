// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * THE ONE CUT-OVER OF RELEASE 2026.1.9.31 (kanban #3903 in the #4030 form, spec ruling #4066 comment 12493; #4030 comment 12190).
 *
 * For every protocol version the 1.9 line wrote (27..39) a price round's PlayerResult carries the constant front SIM / FLAT / 0 / 0: the seats
 * have always signed exactly that (verdict.js resultFrom priceRound reads a transcript without batches). Until 1.9.31 the objection check and the
 * re-run built the run WITHOUT a front, so they never equalled the signed run: an honest objection to any price-round run was upheld (201) and
 * every auditor objected instead of AUDITing - measured on the 1.9.30 code, test wf1489-price-front-objection-3903.
 *
 * A round whose census height is at or above its network's height below is judged by the fixed check (the run in the constant front form when
 * that is the form the seats signed, and a re-run signed in it); a round below it exactly as on 1.9.30. Every seat reads a round's census height
 * the same. The 2.0 line carries the same heights for rounds numbered 27..39 (this file, byte for byte the 1.9 line's); a round of 40 and up
 * follows the 2.0 rule (verdict.js runIdAs, the front read off the run's attested samples) and never reads these heights.
 *
 * >>> RELEASE STEP (#4065): set testnet4 (and mainnet) ONCE, on both lines,, when the publish height of 1.9.31 is known: at least 1,008 blocks after it, and
 * >>> state it in the release notes. null = not set = every round judged as on 1.9.30. Named here and nowhere else (2.0: the same file).
 * This is the last compiled height of its kind (ruling #4066): from 2.0 on no release switches a rule on by a height.
 */
import { toHex } from './hash.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from './genesis-ids.js';
import { FRONT } from './round-result.js';

export const PRICE_FRONT_CHECK_HEIGHT = Object.freeze({
  regtest: 0,
  testnet4: 166000,   // set 2026-12-03 18:01Z at testnet4 tip 164,643 (#4065 step 1a): >= publish + 1,008 while 1.9.31 is published by height 164,992
  mainnet: 980000,    // set 2026-12-03 18:01Z at mainnet tip 978,653: >= publish + 1,008 while it is published by height 978,992
});

/** The constant front every price-round PlayerResult of versions 27..39 carries (#4030 comment 12190, rule 2). */
export const CONSTANT_FRONT = Object.freeze({ front: FRONT.FLAT, frontOpenCents: 0, frontCloseCents: 0, frontMode: 2 });

const nameOf = (networkId) => {
  const h = networkId instanceof Uint8Array ? toHex(networkId) : String(networkId || '');
  if (h === toHex(NETWORK_ID_REGTEST)) return 'regtest';
  if (h === toHex(NETWORK_ID_TESTNET4)) return 'testnet4';
  return 'mainnet';
};
// A TEST'S OWN TABLE (tests only: a round below the height on regtest); null restores the table above
let active = PRICE_FRONT_CHECK_HEIGHT;
export const usePriceFrontTableForTest = (t) => { active = t || PRICE_FRONT_CHECK_HEIGHT; };
/** The cut-over height of a round's network, or null while it is not set. */
export const priceFrontCheckHeight = (networkId, table = active) => {
  const v = table[nameOf(networkId)];
  return Number.isInteger(v) ? v : null;
};
/** Whether a round (its decoded contract) is judged by the fixed check: census height at or above its network's height. */
export function priceFrontJudged(contract, table = active) {
  if (!contract) return false;
  const gate = priceFrontCheckHeight(contract.networkId, table);
  return gate !== null && Number.isInteger(contract.censusHeight) && contract.censusHeight >= gate;
}
