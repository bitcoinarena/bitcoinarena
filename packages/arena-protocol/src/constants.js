// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Everything a second implementation has to agree on before anything else can
// be compared: the version, the type bytes, and the hash tags.
//
// Tags are BIP-340 style and every hash in the protocol carries one, so a
// RoundContract digest can never collide with an Advert digest even if their
// bodies happen to encode identically. Adding a type means adding a tag, not
// reusing a neighbour's.

import { taggedHash } from './hash.js';
import { bytesEqual, isBytes32 } from './bytes.js';
import { isOldTestnet4Id } from './old-series.js';
import { utf8Encode } from './utf8.js';
import {
  GENESIS_CONFIG_HASH,
  NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4,
} from './genesis-ids.js';

export const PROTOCOL_VERSION = 1;

/**
 * THE VERSIONS THIS BUILD READS (2026-10-12: "Spiele und Protokolle müssen bestimmte Protokoll
 * Versionen required können. Alte nodes die da nicht updaten fliegen raus."). It writes PROTOCOL_VERSION and reads every
 * version listed here, so a cut-over can run old and new rounds side by side: a build of version N+1 lists N and N+1
 * until the last round of N has settled and refunded, then N leaves the list. A version joins the list only together
 * with its decoding - the layout read is still this build's. Every decoder asks `speaksVersion`, none compares itself.
 */
export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([PROTOCOL_VERSION, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42]);   // 40: TWO_ZERO_VERSION (kanban #3921); 41: HOSTING_VERSION (kanban #3982); 42: HELD_FIXES_VERSION (kanban #5109, #5125, #4895 - one version)
// 39 (kanban #3680 ruling #3704, kanban #3612 rulings #3615/#3663): 1.9's number, the same rules here - the round clock from the join tick and the
// copied run (§13D); 40 runs them too (cumulative, #3921). Written only once the page and every seat list it.
// 38 (kanban #3948): 1.9's number, the same rule here - the kind of a market is fixed by its first certified order batch (KIND_BY_CERTIFICATE_VERSION);
// 40 runs it too (cumulative), until market_kind (#1425) fixes the kind in the round contract. Written only once every seat lists it.

/**
 * THE VERSIONS A NODE LISTS IN ITS ADVERTISEMENT (kanban #3929, spec §27A.10 point 1): a release only makes a node ABLE to run a version; the
 * operator can hold that back with arena.conf advertise_up_to=<version> (default: all the software speaks). Running new software is not a yes
 * to its rules: a round is drawn only among nodes listing its version, and 40 is written only on 80 % of the capital listing it (#3921).
 * `upTo` empty, missing or not a whole number: every supported version. Below every version: the lowest one, so the node still serves.
 */
export function advertisedVersions(upTo, supported = SUPPORTED_PROTOCOL_VERSIONS) {
  const raw = upTo === undefined || upTo === null ? '' : String(upTo).trim();
  const n = Number(raw);
  if (!raw || !Number.isInteger(n) || n < 1) return [...supported];
  const out = supported.filter((v) => v <= n);
  return out.length ? out : [Math.min(...supported)];
}
// 37 (kanban #3824 and the other rulings of 2026-11-28): the entry proof at the door (entry-proof.js ENTRY_PROOF_VERSION). Gated on the round's own
// version; round creators write 37 only once the page and every seat list it.
// 34, 35, 36 (kanban #3897, the 2.0 release): 34 the signed draw (#3743), the genesis run (#3762) and the bound identity proof (#3800); 35 pool first
// (#3854); 36 the census minimum at the role floor (#3855 - 2.0 counts it there for every round already, PR #33). Each gates on the round's own
// version, so no older round changes; round creators write 34+ only once the page and every seat list them.
/**
 * ONE NUMBER, ONE RULE SET, ON EVERY BUILD (kanban #3921, RULED 2026-11-28, spec comment 11941). 27..36 are 1.9's numbers and mean on 2.0
 * exactly what they mean on 1.9; 37..39 stay the 1.9 line's (a rule 1.9 ships at one of them has the same number and meaning here). Every
 * 2.0-only rule - those 2.0 gated at 22 (presence and the signed seating, auditors, settlement ack, re-run settles, no-quorum re-run, custody
 * gateway), 23 (source hosts), 24 (founding pressure), 25 (census key), 26 (stall), the entry proof (#3824) and the Arena lock - is version
 * 40: 1.9's highest number plus all of them. 22..26 are read as they were (2.0 devnet and test rounds already written there); a round of
 * 27..39 runs none of them, so a 1.9 seat and a 2.0 seat sign one message and a 1.9 page reads a 2.0 seat's certificate. 41+ include 40.
 */
export const TWO_ZERO_VERSION = 40;
/** Whether a round of version `v` runs a 2.0 rule 2.0 first gated at `since` (22..26): v in since..26, or v >= TWO_ZERO_VERSION. */
export const runsTwoZeroRule = (v, since) => { const n = Number(v); return Number.isInteger(n) && ((n >= since && n <= 26) || n >= TWO_ZERO_VERSION); };
/**
 * WHEN 40 IS WRITTEN (kanban #3921): a creator or the duty poster writes TWO_ZERO_VERSION or above only when the nodes listing it, at the
 * round's census height, meet the census minimum for every role AND hold at least this share (basis points) of the census's bonded capital;
 * otherwise the highest version that does. Nothing switches on a date, and one operator updating early cuts no seat off.
 */
export const TWO_ZERO_CAPITAL_BPS = 8000n;
/**
 * HOSTING STANDING IS AN ELIGIBILITY RULE OF THE DRAW (§25B.6, kanban #3982, #3925 steps 8 + 9 - one version): from 41 a round's census holds only the
 * nodes the governing hosting root proves standing for (hosting-standing.js), and a signed answer of /play or /asset whose body is not the manifest's
 * is a slash proof (#3983). 41 includes 40 (runsTwoZeroRule); a creator writes it only where the nodes listing it meet TWO_ZERO_CAPITAL_BPS of the
 * census's capital (the rule 40 is written by, duty-poster.js gridProtocolOf).
 */
export const HOSTING_VERSION = 41;
/**
 * THREE 1.9 FIXES IN ONE 2.0 VERSION (kanban #5109, RULED 2026-12-14 comment 14897): 40 and 41 are live on the 2.0 line, so a rule added to
 * them would change rounds already made under them. 42 carries, together (one version, one activation):
 *   - #3864 one committee-certified price sample per tick (certifiesPrices: a round rule - the round's own version, 42+; 1.9's 39 as on 1.9);
 *   - #3739 the gateway claim's Lightning-key proof (gateway-claim.js gatewayLnProofRequiredAt: a gateway-seating rule, required from the
 *     census height at which 42 is in force - version-in-force.js - and accepted, not required, before);
 *   - #3801 the federation record body lists only node-signed guardian entries (federation-record.js listsSignedGuardiansAt: from the census
 *     height at which 42 is in force).
 * 42 includes 40 and 41 (runsTwoZeroRule, runsHostingRule). It is activated as every 2.0 version: a creator writes it only where the nodes
 * listing it meet the census minimum and TWO_ZERO_CAPITAL_BPS of the census's capital (duty-poster.js gridProtocolOf), and a round is made
 * at it only when its game version speaks it (#4502/#4911). No height, no date (§27A.10 point 4). The 1.9 line's gates for the same fixes
 * (its protocol 39 and 34, GATEWAY_LN_PROOF_FROM) are 1.9 history here, read only for rounds below 40 (no-compiled-switch-3929).
 */
export const HELD_FIXES_VERSION = 42;
/** Whether version `v` (a round's, or the version in force at a census height) runs the rules of 42 (kanban #5109). */
export const runsHeldFixes = (v) => { const n = Number(v); return Number.isInteger(n) && n >= HELD_FIXES_VERSION; };
/**
 * A BAD NODE NEVER TAKES MORE THAN ITS BOND (kanban #4895 + #4894; owner 2026-12-16 "als Protokoll mit consensus", and later the same evening: #5109 and
 * #4895 ship together as ONE protocol 42, one activation - the paid Orange Pill Run day round (#5125) comes later as 43; spec rulings 14792, 14810, 14836, 14838). 42 carries, besides HELD_FIXES_VERSION's:
 *   - the POCKET TICKET (pocket.js): a seat signs a ticket for one paid entry's pocket only for a round of 42+ it sits on, only while the
 *     unexpired tickets it signed for that hoster plus this one stay within the hoster's bond; the ticket names the player's CLAIM KEY.
 *     A round rule: the round's own version (runsPocketRule(contract.protocolVersion)).
 *   - the SERVED_FOREIGN_FILE SLASH (served-file.js servedFileSlashes): a proven offence slashes the whole bond only where 42 is in force
 *     at the judging seat; below it the offence is recorded and named, as today.
 *   - the CHAIN SLASH BAR (census.js): a census of a 42+ round leaves out a key a confirmed SLASH marker bars (6 deep).
 *   - the STAKES BACK (served-file.js slashClaimStands): a claim is a pocket ticket of a 42+ round, signed by the ticket's claim key.
 * Activated as 42 is (duty-poster.js gridProtocolOf: the census minimum and TWO_ZERO_CAPITAL_BPS of the capital listing it; a round is made at it
 * only when its game version speaks it). No height, no date. Below 42 every one of these is today's behaviour: no ticket, no slash, no bar.
 */
export const POCKET_VERSION = HELD_FIXES_VERSION;
/** A HANDOUT ROUND RULE (kanban #7523, #7315), from this version on. Not active: no build lists a version above 42. */
export const HANDOUT_BOUND_VERSION = 43;
export const bindsHandout = (v) => { const n = Number(v); return Number.isInteger(n) && n >= HANDOUT_BOUND_VERSION; };
/** Whether version `v` (a round's, or the version in force at a census height) runs the pocket rules (kanban #4895): 42 and on. */
export const runsPocketRule = (v) => { const n = Number(v); return Number.isInteger(n) && n >= POCKET_VERSION; };
/** THE RECEIPTS OF AN OBJECTION'S MARKS (kanban #7050): a round rule from this version on. Not active: no build lists a version above 42. */
export const OBJECTION_THRESHOLD_VERSION = 43;
export const objectsAtThreshold = (v) => { const n = Number(v); return Number.isInteger(n) && n >= OBJECTION_THRESHOLD_VERSION; };
/** THE SIGNATURE OF A PAID ENTRY (kanban #7234): a round rule from this version on. Not active: no build lists a version above 42. */
export const PLAYER_SIGNED_ENTRY_VERSION = 43;
export const signsPaidEntry = (v) => { const n = Number(v); return Number.isInteger(n) && n >= PLAYER_SIGNED_ENTRY_VERSION; };
/** THE MARKS A RE-RUN READS (kanban #7271): a round rule from this version on. Not active: no build lists a version above 42. */
export const RERUN_CARRIED_MARKS_VERSION = 43;
export const rerunsCarriedMarks = (v) => { const n = Number(v); return Number.isInteger(n) && n >= RERUN_CARRIED_MARKS_VERSION; };
/** THE LOCKS OF A GAME ROUND (kanban #7411): a round rule from this version on. Not active: no build lists a version above 42. */
export const LOCK_OUTLIVES_ROUND_VERSION = 43;
export const locksOutliveRound = (v) => { const n = Number(v); return Number.isInteger(n) && n >= LOCK_OUTLIVES_ROUND_VERSION; };
/**
 * THE HELD REST OF A SLASH (kanban #6134; spec ruling comment 19724): an escrow keeps what is unsure for 30 days, so a census names a key until its hold is spent + 31 days
 * (census-key-held.js). For rounds of 44 and later, and for censuses with 44 in force. Not in SUPPORTED_PROTOCOL_VERSIONS: no build lists it before all of #6134 is in, so it is in
 * force on no network yet. A regtest runs it already.
 */
export const SLASH_HELD_VERSION = 44;
/** Whether version `v` (a round's, or the version in force at a census height) runs the rules of 44 (kanban #6134). */
export const runsSlashHeld = (v) => Number.isInteger(v) && v >= SLASH_HELD_VERSION;
/**
 * THE VERSION THAT RUNS THE CENSUS KEY'S DAEMON (5A.3B, RULED 2026-11-02, kanban #1048 answer 2). A node that does not speak it cannot deal or sign, so a share given to it counts against
 * the threshold and nobody can use it: a node whose advertisement does not list this version is out of the key's census, in T and the shares alike. It is above BOND_SUM_VERSION, so
 * bonds sum. No round runs it, and a build that lists it changes no round.
 */
export const CENSUS_KEY_VERSION = 25;
/**
 * STALLED NODES LEAVE THE DRAW (§5A.3 "Stalled in its rounds", RULED 2026-11-02, kanban #1044 option 2, #1052). 3 of a round's 7 seats can stop an entry or a settlement, which is
 * silence and leaves nothing to slash, so a set of nodes could do it all day. After a failed round each seat signs which seats gave it nothing (stall.js StallNote); a node named
 * by 4 of a round's seats in 3 duty rounds at least 1 h apart in 72 h leaves the census, by proof, as absence does (presence.js). It costs it fees for as long as 3 proofs lie in
 * the window and nothing else. It moves the draw only: not pay, not absence, not the bond, not the census key. Rounds below this version are untouched.
 */
export const STALL_VERSION = 26;
/** A round names a node when this many of its seats signed notes listing it, none of them itself. 4 silent seats leave 3 honest, so no note stands: accepted (#1052). */
export const STALL_NOTE_QUORUM = 4;
/** A node is out on this many rounds that named it, closes at least ABSENCE_PROOF_SPACING_MS apart, each a fresh draw and a duty posting's. */
export const STALL_PROOF_ROUNDS = 3;
/** The proofs must lie in the 72 h before the census block's median time. There is no timer: a node is back once fewer than 3 do. */
export const STALL_WINDOW_MS = 72n * 3600n * 1000n;
/** Nodes out by this rule hold at most this share of the census's weight, in basis points, over and above absence: past it those named longest ago are out and the rest stay in. */
export const STALL_CAP_BPS = 1000n;
/**
 * THE ABSENCE CAP (§5A.3, RULED 2026-11-07 kanban #1291): the census a duty node posts leaves out as absent at most this share of the chain
 * census's bonded weight, in basis points - oldest-missed first, the rest stay in. A claim over it is refused by every seat and the client.
 */
export const ABSENCE_CAP_BPS = 2000n;
/** THE CLIENT'S FLOOR (§5A.3, kanban #1291): a client refuses a committed census weighing under this share, in basis points, of the chain census it can see itself. */
export const CLIENT_CENSUS_FLOOR_BPS = 7500n;
/** A settlement that has not landed this long after the round's final_after is a stalled one. */
export const STALL_SETTLEMENT_WAIT_MS = 7200000n;
/** EVERY BONDED NODE HOSTS A MARKET WITH A SOURCE (kanban #920): its rounds say so in their question (`event.allBonded`), so no node's advertisement has to name each new market. */
export const SOURCE_HOSTS_VERSION = 23;
/** THE FOUNDING DRAW UNDER PRESSURE (kanban #993, §23A.3a): no round's layout changes; from FOUNDING_PRESSURE_HEIGHT only a node that advertises this version is a candidate. */
export const FOUNDING_PRESSURE_VERSION = 24;
/** The last BLWP/v1 tags become ARENA/v1 at one point per network (tag-switch.js, kanban #525). */
export const TAG_SWITCH_VERSION = 18;
/** A node's bond outputs count as their sum: the round's floor is applied to it (census.js nodeBonds, kanban #544). */
export const BOND_SUM_VERSION = 19;
/** Under capacity pressure the guardians' custody share is weighted by bond up to B*, squared (§23A.3a part 1, kanban #559/#543). */
export const PRESSURE_WEIGHT_VERSION = 20;
/** About three auditors, drawn in secret by a VRF, replay every paid round and object to a false result (§13A.1, kanban #725). */
export const AUDITOR_VERSION = 22;
/**
 * A seat joins the FROST signing of a settlement only with acks from at least the threshold (settlement-ack.js, §5A.3, kanban #1040).
 * Folded into 22 with the auditors: 2.0 is unreleased and no series of 22 is posted on any network, so one number keeps 2.0's rules one
 * set, and a round of an older version settles as it always did with seats that have no ack door.
 */
export const SETTLEMENT_ACK_VERSION = 22;
export const acksSettlement = (c) => !!c && runsTwoZeroRule(c.protocolVersion, SETTLEMENT_ACK_VERSION);
/**
 * AFTER A RE-RUN ENDS FINAL THE MONEY READS THE RE-RUN'S RESULT, NOT THE SEAT'S OWN (§13A "the replay outcome is authoritative", kanban #1049). It changes
 * what a seat that signed the contradicted run puts in a table, so it is gated, and folded into 22 as the acks are: no series of 22 is posted on any network.
 * A round of an older version reads each seat's own PlayerResult, as it always did.
 */
export const RERUN_SETTLES_VERSION = 22;
export const settlesOnRerun = (c) => !!c && runsTwoZeroRule(c.protocolVersion, RERUN_SETTLES_VERSION);
/**
 * NO QUORUM GOES TO THE RE-RUN WINDOW BEFORE VOID, AND THE ROUND WAITS FOR IT (§13A, §13C, RULED 2026-11-02, kanban #1038, #1045, #1047). A signed result held at final_after and
 * no in-time quorum, or an in-time quorum short of its postings, is decided inside the re-run window, at most end + 1205 s, and a quorum there gets its one objection
 * window, to end + 1805 s. The round's settlement waits for it, because F depends on every result: left out, a rescued winner is paid nothing. Folded into 22 as the
 * acks are: no series of 22 is posted on any network. A round of an older version decides at final_after, as it always did.
 */
export const NO_QUORUM_RERUN_VERSION = 22;
export const noQuorumGoesToRerun = (c) => !!c && runsTwoZeroRule(c.protocolVersion, NO_QUORUM_RERUN_VERSION);
/** How long past end + 1805 s the FINAL signatures on a no-quorum entry's agreed re-run may still come in with the round waiting: then it is left out, as §13A says. */
export const NO_QUORUM_FINAL_GRACE_MS = 60000n;
/**
 * A node that seating certificates prove drawn and not present at 3 seatings of the 24 h before the census, and present at none,
 * leaves the census (§5A.3, presence.js, kanban #727); from the same version the certificate names who was present (seating.js SEEN).
 * Folded into 22 with the auditors: 2.0 is unreleased and no series of 22 is posted on any network, so one number keeps 2.0's rules one set.
 */
export const PRESENCE_VERSION = 22;
/**
 * ABSENCE ONLY WITH PROOF, AND NOT FOR A FEW MISSED SEATINGS (§5A.3, kanban #727, the owner 2026-10-27): a node leaves a 22 census only
 * when threshold-signed seating certificates of at least this many window seatings show it drawn (or left out already) and not present,
 * and it is present at none. One or two missed seatings - a restart, a network blip, an attacker flooding it while it is drawn - keep it in.
 */
export const ABSENCE_PROOF_SEATINGS = 3;
/**
 * THE HEARTBEAT (§5A.3, protocol 22, kanban #727, the owner 2026-10-27). On 10-27 20 of 28 bonded nodes were stopped, almost no round
 * reached 5 present, so almost no seating certificate existed and the stopped nodes took 3 days to be proven out. So from 22 every
 * node also signs a HEARTBEAT for each heartbeat slot of a round and hands it to that slot's heartbeat committee; the committee's live
 * members sign who they heard (HEARD), and a certificate of at least HEARTBEAT_THRESHOLD of them proves every census node it does not
 * list missed at that slot - not only the drawn. A round that seats itself has HEARTBEAT_SLOTS_PER_ROUND slots, closing
 * HEARTBEAT_SPACING_MS apart up to its seating close (heartbeat.js).
 *
 * ONE SLOT PER ROUND (the owner 2026-10-27, ruling the trade-off): any rule that lets a few live nodes prove many stopped ones out in a
 * day lets as many colluding nodes make the same proofs against honest ones. On 28 nodes over 100 simulated days: with 1 slot per
 * round a stopped node is out within a day on 83 % of days (3 slots: 100 %), and a colluding group of 7 has the proofs on 36 % of days
 * (3 slots: 90 %), 6 on 2 %, 5 never. A 15-min grid gives a slot every 15 min, 96 a day, closing with the round's seating.
 * HEARTBEAT_DRAWN members per slot, drawn on the round's own census and beacon (one key one seat, by bond, on their own seed).
 * The threshold is 5 of 9, as a seating's: 2 x 5 > 9, so two certificates of one slot share a signer, and no group of fewer than 5
 * nodes can make one at all.
 */
export const HEARTBEAT_SLOTS_PER_ROUND = 1;
/**
 * THE 3 MISSED CLOSES LIE AT LEAST 1 H APART (kanban #727, the owner 2026-10-27: not out for a short outage). With a heartbeat slot every
 * 5 min, a 10-min restart misses three of them; so the closes a proof counts are each at least this far from the next, and one outage
 * shorter than 2 h - a restart, an upgrade, a blackout - is never proof. Seatings and heartbeat slots alike.
 */
export const ABSENCE_PROOF_SPACING_MS = 3600000n;
export const HEARTBEAT_SPACING_MS = 300000n;
export const HEARTBEAT_DRAWN = 9;
export const HEARTBEAT_THRESHOLD = 5;
/**
 * 2026.0.27 - NO DEVELOPER OR RESERVE MONEY FOR AN ENTRY THAT IS NOT ACCEPTED (kanban #1486, ruled 2026-11-11: "Er sollte keine fees
 * entgegen nehmen wenn die order nicht angenommen wird"; FEDERATION.md "Amended 2026-11-11"). A paid game round of this version takes the
 * developers' 4 % and the reserves' 2 % in the entry's FEE LOCK, beside the nodes' 4 % (fee 10 %, donation 0, no donation or reserve
 * output), and pays them at settlement for counted entries only - a refused, void or refunded entry gets them back with its stake. 21 is the
 * drawn attestors' label (#630) and 22-26 are taken on the 2.0 branches, so this is 27; versions are cumulative, keep them in step.
 * The Arena lock is not 27's: it is 2.0's version 40 (arena-lock.js NAMED_CLAIM_VERSION, kanban #3921) - a 27 round locks stock LNv2 as on 1.9.
 */
export const GIFTS_IN_FEE_LOCK_VERSION = 27;
/**
 * 2026.0.28 - THE CERTIFIED LOCK SET (kanban #2561, spec ruling #2116 (b), 2026-11-12; multiplayer_p2p.md §17A). A paying head-to-head round of
 * this version plays only the entries its committee certified at the entry close: a threshold of the round's seats (5 of 7, 2 of 2) sign
 * LockSet { round_id, entries[] } (lock-set.js), the entries whose stake lock each signer verified before the close. No seat takes or serves a
 * reveal before it holds that certificate; no certificate by the close + LOCK_SET_WINDOW_MS and the round is VOID, every stake back. It
 * replaces the per-seat timing rules of #1598 for these rounds; every round below 28, and every free round, keeps them byte for byte.
 * 22-26 are the 2.0 branches' and 27 the gifts', so this is 28.
 */
export const LOCK_SET_VERSION = 28;
/**
 * 2026.0.29 - A SCORE TIE IS BROKEN BY H(round_id || pubkey) (kanban #1614, decided 2026-11-14 "Ja alle 15": "tie-break H(round_id ||
 * pubkey), from the next protocol"). Below this version computePayoutTable orders equal scores by the bare player key, which the player
 * mints - a key ground to start 0x00 won every tie at a paid boundary in every round. From 29 the tie goes by the remainder rule's own
 * hash (TAG.remainder over round_id || pubkey), which no key can win in advance for every round. Rounds below 29 keep the old order
 * byte for byte, so the seats agree on every round already played. 22-26 are the 2.0 branches', 27 the gifts', 28 the lock set's.
 */
export const TIE_SALT_VERSION = 29;
/** Whether a round of protocol version `v` breaks score ties by H(round_id || pubkey) (kanban #1614). */
export const saltsTies = (v) => Number.isInteger(v) && v >= TIE_SALT_VERSION;
/**
 * 2026.0.30 - EVERY BOND COUNTS IN THE BOND_MIN MEDIAN (kanban #2686, audit #1489 r3-census-1; the owner 2026-11-14 "ja"). Below this version
 * census-median.js leaves out every node that declares nothing (the installer's adverts declare nothing), so one declaring seat was the
 * whole median and, after notice_period, every seat refused every new round naming less. From 30 a node that declares no bond_min counts
 * at its network's BOND_MIN_DEFAULT_SATS with its whole bond. Rounds below 30 keep the old median byte for byte.
 */
export const BOND_MEDIAN_ALL_VERSION = 30;
/** Whether a round of protocol version `v` counts every census bond in the bond_min median (kanban #2686). */
export const mediansAllBonds = (v) => Number.isInteger(v) && v >= BOND_MEDIAN_ALL_VERSION;
/**
 * 2026.0.31 - A TIE AT A PAID PLACE IS SPLIT EVENLY (kanban #2687, audit #1489 r3-settle-11; spec ruling #2776, 2026-11-15). From 29 a tie
 * went by H(round_id || pubkey), but the round id is public before a player's key is fixed: a client that ground 32 keys per round won the
 * tie - the whole loser pool with one paying rank - in 24 rounds of 24. From 31 entries tied at a paid place share the sum of the places
 * they occupy, equally; no order among them is computed, and the odd msat of that division goes to the protocol reserves. Rounds below
 * 31 keep #1614's order byte for byte.
 */
export const TIE_SPLIT_VERSION = 31;
/** THE CERTIFIED REVEAL SET (kanban #2832, ruling 2026-11-16 (a)): a paying head-to-head round of this version decides its verdict from the
 * reveal set its committee certified after a gather, never from what each seat happened to fetch. PREPARED: not in SUPPORTED_PROTOCOL_VERSIONS
 * until the seats that serve it roll; its own protocol height, older rounds keep today's rule. */
export const REVEAL_SET_VERSION = 32;
/** Whether a round of protocol version `v` splits a tie at a paid place evenly (kanban #2687). */
export const splitsTies = (v) => Number.isInteger(v) && v >= TIE_SPLIT_VERSION;
/**
 * 2026.0.33 - THREE RULES EVERY SEAT OF A ROUND MUST COMPUTE ALIKE (owner decision 2026-11-22 "Ja", kanban #3257, #3260, #2983). Rounds below 33
 * keep every rule byte for byte; a round written at 33 is served only by a build that speaks it (speaksVersion), so a rolling restart never has
 * two seats of one round compute two rules: a seat on the old build refuses the round by its version, and the round creators (the duty days,
 * round-2of2, ARENA_PROTOCOL_VERSION) write 33 only once every seat of the network runs a build that lists it.
 *   - #3257 THE LOCK-SET VIEW HOLDS EVERY ENTRY WHOSE STAKE WAS SEEN BEFORE THE CLOSE (lock-set.js lockSetViewsAllSeen): not round.js
 *     seatedEntriesOf, already cut to the game's `players` lowest entry ids - a low-id third lock handed to only some seats moved the cut, the
 *     views split and the honest pair fell out of the certified set (VOID). The set is certified as before; the game's `players` lowest entry
 *     ids of the certified set are the seats (certifiedSeats), the rest VOID and returned as now.
 *   - #3260 A SCALAR MARKET'S DISPUTE ONLY BETWEEN DISJOINT SIGNER SETS (attested.js marketTransition): an attestor key that signed two different
 *     values is an equivocator - flagged, its signatures dropped - and a value attestation counts only with the threshold left without it.
 *   - #2983 A FEDERATION'S FEE LOCKS THAT PAY NO SIGNER NODE ARE NOT CLAIMED (federation-settlement.js splitByFederation): a federation's fee part
 *     that pays no payout leaves its fee locks out of its transaction (they expire back to their players), as the one-federation feeSettlement does.
 * 32 is the certified reveal set's (prepared, not spoken): versions are cumulative, so a round at 33 is at or above 32 - the build that wires the
 * reveal set must gate it on a version of its own above every version spoken by then, never on `>= 32` alone.
 */
export const DISJOINT_RULES_VERSION = 33;
/** Whether a round of protocol version `v` runs the 2026.0.33 rules (kanban #3257, #3260, #2983). */
export const runsDisjointRules = (v) => Number.isInteger(v) && v >= DISJOINT_RULES_VERSION;
/**
 * 2026.0.35 - POOL FIRST (kanban #3854, audit #1489 r41-entry-1; spec ruling 2026-11-27, comment 11620). Below this version a market round is
 * an order book as soon as a certified batch holds an order (#1417 option B), so a losing plain-pick holder's one minimum order seconds before
 * the close refunded every plain pick of the pool. From 35 a market is a BOOK only if a certified batch holds an order AND the round has no
 * backed plain pick (one whose stake the seat saw, the set its settlement counts); with any backed plain pick it is a POOL - its orders are no
 * entries of it (never filled, their locks back as an unfilled order's), its picks settle as if no order was posted. Inputs: the backed-entry
 * and certified-batch sets only; the doors and what a seat signs stay as they are. Rounds below 35 keep option B byte for byte. 34 is the
 * bound identity proof's on 1.9. ON 2.0 (kanban #1489 port) 34 is also the signed draw (#3743, sortition.js SIGNED_DRAW_VERSION) and the
 * genesis run (#3762); versions are cumulative, so a round at 35 runs all of them. 2.0 speaks 34, 35 and 36 together (kanban #3897) - the
 * census of a 35 round assigned no keys in the lock fixture only because its bond bodies were unsigned (a 34+ draw takes node-signed entries
 * only, #3743); signed, the 35 cases pass. Round creators write 35 only once every seat of the network lists it.
 */
export const POOL_FIRST_VERSION = 35;
/**
 * A LATE SETTLEMENT NEVER PAYS THE SERIES PUBLISHER (kanban #3882, RULED 2026-11-28; §5A.5 reimburses the first confirmed publication once): the fee back is
 * paid by round 0's own settlement and by nothing else - a settlement that replaces it (another txid for the same table, a fallback claim of it) still
 * names the publisher, a late loser's second settlement beside it does not: its fee lock's nodes' part goes whole to the sitting seats' pools. By the
 * round's version; a late settlement of an earlier round is built and co-signed as before, so a fixed and an unfixed seat derive the same bytes.
 */
export const LATE_NO_PUBLISHER_VERSION = 37;
export const latePaysNoPublisher = (c) => !!c && Number.isInteger(c.protocolVersion) && c.protocolVersion >= LATE_NO_PUBLISHER_VERSION;
/**
 * 2026.0.38 - THE KIND IS FIXED BY THE FIRST CERTIFIED ORDER BATCH (kanban #3948, spec 0A.7b.4c, ruling comment 11997; amends pool first, #3854).
 * At 35..37 a backed plain pick made a round a pool, read live at settlement: a plain pick entered with no lock before the book formed and backed
 * seconds before the close turned a traded book into a pool at every seat (every filled order 'no entry', the book's winners never paid). From 38:
 *   1. a round is a BOOK iff a certified batch holding an order exists - for good once it does; without one at close it is a pool;
 *   2. a seat does not sign or countersign a batch holding an order while it holds a plain pick of the round whose stake lock it verified and no
 *      certified order batch ("pool: plain pick <entry id>"), so such a batch reaches its threshold only at seats that held no backed pick;
 *   3. a plain pick backed after the first certified order batch is wrongType in the book: no entry of it, its stake and fee locks back whole.
 * standing(), the forfeit path and the settlement read the kind from 1 only. Rounds of 35..37 keep pool first, below 35 #1417 option B. 1.9's
 * number with 1.9's meaning (kanban #3921); 40 is above it and runs it, until market_kind (#1425) fixes the kind in the contract.
 */
export const KIND_BY_CERTIFICATE_VERSION = 38;
/** Whether a market round of protocol version `v` takes its kind from the certified order batches only (kanban #3948). */
export const kindByCertificate = (v) => Number.isInteger(v) && v >= KIND_BY_CERTIFICATE_VERSION;
/** Whether a market round of protocol version `v` is a pool once it holds a backed plain pick, orders or not (kanban #3854). */
export const poolsFirst = (v) => Number.isInteger(v) && v >= POOL_FIRST_VERSION;
/**
 * 2026.0.39 - A RUN IS TIMED BY THE ROUND CLOCK FROM ITS JOIN TICK (RULED 2026-11-25, kanban #3704 (b), audit #3680). Tick t of an entry is due
 * at start_time + t x tick_ms (t >= join_tick); the start window's origin and the door's walk-away are start_time + join_tick x tick_ms, never
 * the moment a seat saw the stake held (#2826 / #3568 timed it from there: a late-join entry locking 44 s after the start played ~49 s behind
 * the round and was receipted). A mark more than MARK_LAG_TICKS plus the start deadline behind that clock is not receipted, in free rounds
 * too; a stake a seat sees held only after join_tick + start_deadline on the round clock makes the entry ENTRY_VOID there. It changes which
 * marks seats receipt, so rounds below 39 keep today's rules byte for byte; the round creators write 39 only once every seat (and the page)
 * runs a build that lists it.
 */
export const ROUND_CLOCK_VERSION = 39;
/** Whether a round of protocol version `v` times its runs by the round clock from the join tick (kanban #3704). */
export const timesByRoundClock = (v) => Number.isInteger(v) && v >= ROUND_CLOCK_VERSION;
/**
 * 2026.0.39 - §13D COPIED RUN (spec ruling kanban #3615, 2026-11-24; #3612): in a shared-world round an entry that joined later and replays an
 * earlier joiner's inputs (relative to each join tick, its first 32 input changes the same: #3663) is signed FORFEIT, score 0
 * (copied-run.js). Only a round written at 39 or later with a shared-world config; every round below closes byte for byte as before. An entry
 * into such a round names the rule's hash (contracts.js `copiedRunRule`). The round creators write 39 only once every seat of the network
 * runs a build that lists it, as for 38.
 */
export const COPIED_RUN_VERSION = 39;
/**
 * THE CERTIFIED PRICE SAMPLE (kanban #3864, audit #1489 r30-attest-1; spec §11, ruling comment 11911; on 2.0 kanban #5109, ruling 14897).
 * In protocol 5..38 any threshold-sized subset of committee readings stood, letting a modified player client pick
 * the five lowest or five highest readings per tick and steer the median within the honest spread. Under the rule:
 *   1. each tick has ONE committee-certified sample (leader rank (t / interval) mod n at SERVE_AFTER_MS builds from
 *      all readings it holds >= threshold, sorted by key, and signs H(round_id, tick, readings' ids));
 *   2. another seat countersigns only if every reading verifies under a distinct committee key, the set contains
 *      every reading of that tick this seat itself holds, and it has signed no other sample for that tick;
 *   3. leader + countersignatures >= threshold certifies the sample; price is the lower-middle median of that set;
 *   4. a silent leader is passed over after the wait window and the next rank builds and leads it;
 *   5. signing two different samples for the same (round_id, tick) is slashable equivocation;
 *   6. batches carry kind 4 (certified sample) and kind 5 (certified tape); kind 2/3 player-assembled samples are refused.
 * WHICH ROUNDS (ruling 14897): 1.9 ships it at 39, so a round of 39 - a 1.9 round, served by a 2.0 seat - runs it exactly as a 1.9 seat does;
 * rounds of 40 and 41 (activated and live on the 2.0 line before it) keep today's rule; on 2.0 it is version 42 (HELD_FIXES_VERSION) and on.
 * CERTIFIED_SAMPLE_VERSION (39) is also the version field of the certified sample's and tape's signed bytes, the same at 39 and at 42+, so one
 * certified body has one id on both lines.
 */
export const CERTIFIED_SAMPLE_VERSION = 39;
/** Whether a price round of protocol version `v` (or contract `c`) requires committee-certified price samples (kanban #3864, #5109): 39, or 42+. */
export const certifiesPrices = (c) => {
  const v = typeof c === 'number' ? c : (c && c.protocolVersion);
  return Number.isInteger(v) && (v === CERTIFIED_SAMPLE_VERSION || v >= HELD_FIXES_VERSION);
};
/**
 * 2026.0.2 - A ROUND CONTRACT THAT DOES NOT NAME ITS DRAW (RULED 2026-10-13, path 1: "The contract stops
 * naming the draw. The node list leaves the hashed contract bytes. Seats and the page work out who serves from the census
 * and the beacon ... Thresholds count the 7 seated nodes"). Measured 2026-10-13 00:28Z: with federation B's 7 bonds the
 * testnet4 census held 14 nodes, and no round could name its draw - the draw is seeded by the round id, which hashed the
 * very `nodes` it had to name (a fixed point only while the census is no larger than the draw). From this version:
 *   - the round id (and a series id) hash the contract with `nodes` emptied, so the list is no input to its own draw;
 *   - both roles take ONE draw, the settlement pool's (sortition.js drawRoleOf), so the seated nodes are one set of 7;
 *   - a seat fills `nodes` with that seated set itself, and every threshold counts those seats (5 of 7).
 * Other message types are written at PROTOCOL_VERSION as before: the version names the round's rules.
 */
export const DRAW_FREE_VERSION = 2;
export const namesNoDraw = (c) => !!c && Number.isInteger(c.protocolVersion) && c.protocolVersion >= DRAW_FREE_VERSION;
// EVERY GAME THROUGH EVERY FEDERATION (2026.0.32026-10-13 ~11:45Z: "Es muss möglich sein für alle Spiele über
// alle Federation zu zahlen"): from version 3 a paying round need not name one federation - a zero federation_id takes a stake
// lock in any federation its seats hold OPEN, each entry naming its own (contracts.js FEDERATION_MARKER) - and it settles one
// balanced federation transaction per federation by one payout table.
export const MULTI_FEDERATION_VERSION = 3;
export const takesAnyFederation = (c) => !!c && Number.isInteger(c.protocolVersion) && c.protocolVersion >= MULTI_FEDERATION_VERSION
  && c.federationId instanceof Uint8Array && c.federationId.length === 32 && c.federationId.every((b) => b === 0);
// TOP-N PRIZE SPLITS (2026.0.4, feature 3): from version 4 a replayed game's manifest may pay its rounds by fixed
// shares of the pot over its top places (manifest.js PAYOUT_RULE.TOP_SPLIT, payout.js computePayoutTable) instead of §18A's rank
// curve. Nothing of a round's bytes changes with it - the rule is the manifest's - and a TOP_SPLIT manifest REQUIRES this
// version, so its rounds name 4 or later and the census seats only nodes whose advert lists such a version: a node
// that cannot pay the split is never drawn for it.
export const TOP_SPLIT_VERSION = 4;
// THE MEDIAN OF SIGNED READINGS (2026.0.5RULED 2026-10-14 ~21:50Z: "Build A as protocol 5 ... each seat
// signs the price it read, and the sample is the median of five signed readings. Nobody proposes a price, so nobody chooses
// BULLS, BEARS, or FLAT. That signature change is protocol 5."). A price round of version 5 or later plays prices no seat
// proposed: each committee seat signs ITS OWN reading of each moment (price-sample.js priceReadingId), and a sample is the
// median of at least `threshold` of them (priceSampleStands5); its tape and its RoundResult are made the same way. A round
// below 5 keeps the proposed-and-countersigned sample (priceAttestationStands) exactly as before. The round's own version
// picks the scheme, never the seat's.
export const PRICE_MEDIAN_VERSION = 5;
export const mediansPrices = (c) => !!c && Number.isInteger(c.protocolVersion) && c.protocolVersion >= PRICE_MEDIAN_VERSION;
// MARKETS ON GAMES (2026.0.6, feature 6, docs/PLATFORM-RESEARCH.md item 6: "an attested market whose outcome is a
// game round's signed result ... no external oracle: the committee's 5-of-7 RoundResult resolves it"). From version 6 an ATTESTED
// manifest may name a source game instead of attestors (manifest.js `gameSource`, marker 0x05), and each round of it names the one
// round of that game it is a market on (contracts.js `sourceRoundId`, marker 0xc4). Its outcome is that source round's own
// signed result, verified against the source round's committee and threshold (game-market.js) - no attestor signs anything.
// Both fields are new bytes only a version-6 manifest and round may carry, so nothing below 6 moves; and a game market REQUIRES
// this version, so the census seats its rounds only on nodes whose advert lists 6.
export const GAME_MARKET_VERSION = 6;
// SCALAR MARKETS (2026.0.7, feature 8, docs/PLATFORM-RESEARCH.md item 8: "a numeric outcome (a price, a count) paid
// linearly between bounds. Richer questions than buckets; one market instead of many"). From version 7 an ATTESTED manifest may
// name a scalar (manifest.js `scalar`, marker 0x06): integer bounds low < high in a named unit and the two sides LONG and SHORT.
// Its attestors sign the observed VALUE, not an outcome index - a message of its own type and tag (scalar.js
// ValueAttestation), so neither kind of attestation can ever stand for the other - and the pool is split linearly between the
// sides by where the clamped value lies (scalar.js scalarPayoutTable). No round byte changes: a round of a scalar market is an
// attested round whose picks are 0 (LONG) and 1 (SHORT); the manifest REQUIRES this version, so its rounds name 7 and the
// census seats them only on nodes whose advert lists 7. Nothing below 7 reads or writes any of it.
export const SCALAR_VERSION = 7;
// SCALAR TEMPLATES (2026.0.8docs/PLATFORM-RESEARCH.md items 5 + 8: "Left: scalar templates"). From version 8 a scalar
// market may be a template (manifest.js `template` beside `scalar`): anyone opens a numeric question by publishing one round of it,
// and the round names - inside its own question's tail (contracts.js `event.scalar`) - the bounds it is paid between, low < high,
// within the manifest's bounds, in the manifest's unit. The bounds are in the round's hashed bytes, so they are its id. Only a
// version-8 round may carry them and only a version-8 manifest may be a scalar template: nothing below 8 moves.
export const SCALAR_TEMPLATE_VERSION = 8;
// THE WEBSITE THAT BROUGHT THE ENTRY (2026.0.9, roadmap item 7, RULED 2026-10-15: path (a) - "Take it out of the
// nodes' 5% fee, 20% of that fee, so nodes earn less ... The player's stake is not increased by this fee"). An entry may name the
// payout key of the page that brought it (contracts.js `frontendPk`, marker 0xac); at settlement that key is paid 20% of the nodes'
// fee on the stakes it brought, off the top of the nodes' part (fee.js frontendShares, lock-settlement.js). Only on a round of
// version 9 or later, so its seats are only nodes that pay it; every entry without it keeps its bytes.
export const FRONTEND_FEE_VERSION = 9;
// IN-GAME ITEMS (2026-10-15: "ein Spiel kann ingame items haben zb ein neuer Trick. Der kostet X Satoshi, wobei 25%
// an die protocol devs gehen, 25% an den a game dev und 50% an die nodes die in den letzten 24h an einer Runde beteiligt waren"): a
// manifest's item catalogue (items.js, marker 0x07), a purchase (purchase.js) and an entry's items (contracts.js, marker 0xad) require
// version 10; spoken since the purchase, its money path (paySubmit) and the seats' check of an entry's items were built.
export const ITEMS_VERSION = 10;
/**
 * THE PROTOCOL RESERVES' VERSION (§27A.9): a paid round's 10 % split mandatory as nodes 4 %, developers 4 % (2 + 2),
 * reserves 2 %; items 40 % nodes, 20 % reserves, the developers' share 40/30/20/10/0 %. Spoken since slice 3: an entry locks the
 * reserves' part to its federation's reserve key (reserves.js reservesEntryExpected), and the seats check it.
 */
export const RESERVES_VERSION = 11;
/** 2026.0.12: the leaderboard payout - a proposal that pays the top N of a season from the protocol reserves. */
export const LEADERBOARD_VERSION = 12;
// 2026.0.13 - THE GUARDIAN POOL IS THE FEDERATION'S SEATED GUARDIANS (§22A v4.6.4, gap 1; measured on Tick Tock round 32cfad1c,
// 10-16: test host 7, seated in federation A - no absence, no departure - was out of that day's census and got no guardian share, while
// the six in the census were paid). From this version a round's guardian third goes to the guardians its federation's record seats (not
// gone, §23A.1), whether or not each is in the round's census; below it, the census nodes naming the federation, as before.
export const SEATED_GUARDIAN_VERSION = 13;
/** 2026.0.14 (ruling 3, §23A.2 event 4): the cohort - ten guardian-capable operators guarding no OPEN federation found one. */
export const COHORT_VERSION = 14;
/** 2026.0.15 (§23A.9): a third of the guardian pool goes to the federation's two gateway seats (the record names them). */
export const GATEWAY_SEAT_VERSION = 15;
/** 2026.0.16 (§23A.10): the node fee in four pools of a quarter each - game/verify, settlement, custody, liquidity (the
 * federation's liquidity providers, who open incoming channels to new nodes). */
export const LIQUIDITY_VERSION = 16;
/**
 * A ROUND WITH NO ELIGIBLE GUARDIAN (§23A.9, kanban #559): the custody pool's guardian part goes to the eligible gateway seats, evenly;
 * the gateway seats' own third and the liquidity quarter are paid as with guardians; only with no eligible gateway either does the
 * custody pool fall to the two committees. Below it such a round kept the two-pool table, which zeroed the gateways and the providers.
 * 2.0's number, as PRESENCE_VERSION: 2.0 is unreleased and no series of 22 is posted on any network.
 */
export const CUSTODY_GATEWAY_VERSION = 22;
/**
 * THE GATEWAY SEATING RULES OF 2.0 (§23A.9, kanban #559, the owner's rulings 1 and 2): a guardian floors each paid seat's proved peg-in to
 * whole PEG_IN_FLOOR_SATS before it signs (guardians reading the federation's coins minutes apart sign one body), and a seating of epoch
 * E is judged against the federation record in force at E's last block. A seating belongs to an epoch, not a round, so both apply by the
 * SEATING'S epoch - from this gateway epoch (144 blocks) on - never by a build's version or the clock: 1.9.x and 2.0 guardians signing
 * the same epoch apply the same rules. null: never - every guardian signs and judges as 1.9.x (exact peg-ins, the record held now).
 * ONE CONSTANT PER NETWORK (the owner's ruling, 2026-10-28), keyed by the network's name as networkOf() answers it; nobody switches it by
 * hand. regtest/devnet 0: the rules on from the first epoch, so tests run with them. A network not named here: null.
 * testnet4/mainnet: set at the 2.0 tag to N = floor(tag height / 144) + 14; deploy gate: every guardian of every live federation on 2.0
 * by epoch N-2.
 */
export const SEATING_RULES_EPOCH = Object.freeze({ regtest: 0, devnet: 0, testnet4: null, mainnet: null });
/**
 * HOW OLD A PEG-IN MAY BE AND STILL COUNT (§23A.3a, kanban #999/#1026), in blocks at the first height of the epoch being seated. A genesis
 * parameter; the test networks' genesis bytes cannot take it, so it stands here beside genesis. It applies from SEATING_RULES_EPOCH.
 * testnet4 is a week, not a day, because a peg-in there needs 100 confirmations.
 */
export const PEG_IN_MAX_AGE = Object.freeze({ mainnet: 4320, testnet4: 1008, regtest: 100, devnet: 100 });
export const pegInMaxAgeOf = (network) => { const n = network === 'testnet' ? 'testnet4' : network; return Object.prototype.hasOwnProperty.call(PEG_IN_MAX_AGE, n) ? PEG_IN_MAX_AGE[n] : null; };
/** The activation epoch of the 2.0 seating rules on `network` (SEATING_RULES_EPOCH; 'testnet' is testnet4, as networkAnchor reads it). */
export const seatingRulesEpochOf = (network) => {
  const n = network === 'testnet' ? 'testnet4' : String(network || '');
  return Object.prototype.hasOwnProperty.call(SEATING_RULES_EPOCH, n) ? SEATING_RULES_EPOCH[n] : null;
};
/**
 * THE FIRST since_height AN ABANDONED ROW MOVES MONEY FROM (§23A.5, RULED 2026-11-02, kanban #1062). A rule does not reach back: an older row stays in its records and keeps its meaning for the
 * cap and the seat, and nothing lists it, slashes on it or holds a node's release for it. ONE CONSTANT PER NETWORK, as above; a network not named here: never. Mainnet from genesis.
 * testnet4 157492: read on every seat store of the three machines, the newest ABANDONED row of any signed record has since_height 157091 (b18947f0), and T2's rehearsals 14 and 17 wrote none,
 * their guardians' last block being 157491. So nothing of ours is slashed by accident.
 */
export const ABANDONED_SLASH_HEIGHT = Object.freeze({ mainnet: 0, testnet4: 157492, regtest: 0, devnet: 0 });
/** The point of `network` (networkOf's name; 'testnet' is testnet4, as networkAnchor reads it), null on a network that names none. */
export const abandonedSlashPoint = (network) => {
  const n = network === 'testnet' ? 'testnet4' : String(network || '');
  return Object.prototype.hasOwnProperty.call(ABANDONED_SLASH_HEIGHT, n) ? ABANDONED_SLASH_HEIGHT[n] : null;
};
/**
 * THE FIRST HEIGHT THE CHAIN'S OWN CENSUS SUMS A NODE'S BONDS (RULED 2026-11-02, kanban #1063, #1064). A census decides money and seats, and a reader who differs signs different bytes, so what a
 * census reads at a height changes for everyone at one height: the height read decides, not the clock. Below the point a census reads as before, the floor on each output, at the point and above
 * it summed, so a record, a ballot or a founding checked later against an old height gets the old answer on any release. ONE CONSTANT PER NETWORK, as above; a network not named here, or null: never.
 * Mainnet from genesis. testnet4: null until every seat and installer node runs a release that has this, then a height above the tip at that time.
 */
export const CHAIN_CENSUS_SUM_HEIGHT = Object.freeze({ mainnet: 0, testnet4: null, regtest: 0, devnet: 0 });
/** The point of `network` (networkOf's name; 'testnet' is testnet4, as networkAnchor reads it), null on a network that names none. */
export const chainCensusSumPoint = (network) => {
  const n = network === 'testnet' ? 'testnet4' : String(network || '');
  return Object.prototype.hasOwnProperty.call(CHAIN_CENSUS_SUM_HEIGHT, n) ? CHAIN_CENSUS_SUM_HEIGHT[n] : null;
};
/**
 * THE FIRST CENSUS HEIGHT A SETTLEMENT StallNote COUNTS AT (§5A.3 "Stalled in its rounds", RULED 2026-11-03, kanban #1069). RESULT and FINAL go on with the stall rule at STALL_HEIGHT (stall.js).
 * The settlement stage stayed off until a replay of at least 8 days of logs since #1068 benched nobody: the replay of 11-03 to 11-11 over all 15 testnet4 seats, read under the rulings of
 * 2026-11-11 (#1339, #1448), benches nobody, and the owner named it "ab sofort" (the owner 2026-11-11): the stage goes on with the stall rule itself, at the same height - mainnet from genesis,
 * testnet4 at STALL_HEIGHT's point, null until every seat runs the stall rule and that height is named. ONE CONSTANT PER NETWORK, as above; a network not named here, or null: never.
 */
export const STALL_SETTLEMENT_HEIGHT = Object.freeze({ mainnet: 0, testnet4: null, regtest: 0, devnet: 0 });
/** The point of `network` (networkOf's name; 'testnet' is testnet4, as networkAnchor reads it), null on a network that names none. */
export const stallSettlementPoint = (network) => {
  const n = network === 'testnet' ? 'testnet4' : String(network || '');
  return Object.prototype.hasOwnProperty.call(STALL_SETTLEMENT_HEIGHT, n) ? STALL_SETTLEMENT_HEIGHT[n] : null;
};
/**
 * THE FIRST CENSUS HEIGHT AT WHICH ONLY A ROUND'S OWN SEATS MAY ASK FOR A SETTLEMENT'S COMMIT OR SHARE (§5A.3, RULED 2026-11-03, kanban #1075). A share request spends the asked
 * seat's nonce pair for that pass, so anyone who reached the door could spoil pass after pass with a made-up list (#1070). From this height a commit or share request carries a
 * SettlementAsk signed by the asking seat's node key (settlement-ack.js), and the asked seat answers only a seat of that round's seating. The ack door stays open: acks are public
 * evidence. A seat of an older release would refuse signed asks or send unsigned ones, so ONE CONSTANT PER NETWORK, as above, named after every seat of the network runs it; a
 * network not named here, or null: never. Mainnet from genesis; testnet4 null; 0 on a regtest and a devnet so the code stays run. The 1.9 line has none of this.
 */
export const SETTLEMENT_ASK_HEIGHT = Object.freeze({ mainnet: 0, testnet4: null, regtest: 0, devnet: 0 });
/** The point of `network` (networkOf's name; 'testnet' is testnet4, as networkAnchor reads it), null on a network that names none. */
export const settlementAskPoint = (network) => {
  const n = network === 'testnet' ? 'testnet4' : String(network || '');
  return Object.prototype.hasOwnProperty.call(SETTLEMENT_ASK_HEIGHT, n) ? SETTLEMENT_ASK_HEIGHT[n] : null;
};
/** The owner's emergency key (§23A.5a): the advert names it, a request it signs takes an offline node out without losing its bond. */
export const EMERGENCY_VERSION = 17;
export const speaksVersion = (v) => SUPPORTED_PROTOCOL_VERSIONS.includes(v);

/**
 * THE FEWEST PLAYERS A ROUND OPENS FOR. The preflight sizes a signer node's Lightning
 * for it, and the fee-lock gate (lock-settlement.js `feeLockPays`) takes it as
 * the worst case: more players only raise each signer node's fee share.
 */
export const MIN_PLAYERS_PER_ROUND = 2;

/**
 * THE ENTRY WINDOW, from 5A.5's own line:
 *
 *   committee_time  >= published_at + min_publication_lead   (reference: 5 min)
 *   entry_open_time == committee_time
 *   start_time      >= committee_time + min_entry_window     (reference: 60 s)
 *
 * Entry opens when the committee exists, because the preimage shares are
 * encrypted TO the settlement committee (23.1) - an entry cannot be built
 * before there is one. So the window between them is the whole time anybody
 * has to enter, and a round that leaves none is a round nobody can join.
 *
 * The number is the spec's reference, not a taste: sixty seconds.
 */
export const MIN_ENTRY_WINDOW_MS = 60000n;

/** min_publication_lead, 5A.5's other number: how long before a round's committee forms its publication must already be in a block (kanban #1015). */
export const MIN_PUBLICATION_LEAD_MS = 300000n;

/**
 * THE START DEADLINE A ROUND GETS WHEN IT NAMES NONE (§16), in ticks after a
 * player's join tick. A first mark signed at a tick after join_tick + this is
 * the player's own late start: the entry is FORFEIT, not ENTRY_VOID
 * (first-mark.js; §13C). §16 names no number; this is the page's own window.
 *
 * MEASURED, not chosen: the core runs 65536/1092 = 60.015 ticks a second; the
 * page marks once a second (MarkEvery 60), so its first mark names tick 60 -
 * 60 for both players on the built page (lobby-regtest.sh). A mark waits up to
 * 10 s for its inputs (MARK_INPUT_WAIT_MS) and every mark due meanwhile is
 * skipped, so one timed-out wait puts an honest first mark at tick 720. 900 is
 * that plus three more missed marks: 15 s. The previous default, 120 (2 s),
 * an honest page under load could miss. A round may still name 120, or any line
 * from 1 to below its run, explicitly. It is not the active-play grace period.
 */
export const START_DEADLINE_TICKS = 900;

export const TYPE_ROUND_CONTRACT = 0x01;
export const TYPE_ENTRY_CONTRACT = 0x02;
export const TYPE_ADVERT = 0x03;
export const TYPE_CENSUS_LEAF = 0x04;
export const TYPE_CHECKPOINT = 0x05;
export const TYPE_RESULT = 0x06;
export const TYPE_PAYOUT_TABLE = 0x07;

/**
 * THE WORD A NODE PUTS ON "I HAVE NOT SEEN THIS STAKE HELD YET" (23.1 step 5).
 *
 * A node takes no play for a paying round's entry until its own Lightning shows
 * the stake held, and a wallet takes seconds to pay. That answer is a WAIT, not a
 * disagreement: the client holds the ticks and asks again, where a refusal would
 * resync and end the run. One word, here, so neither side matches on the other's
 * prose.
 */
export const STAKE_NOT_SEEN = 'stake not seen: ';

/**
 * What a player sends while a round is running.
 *
 * The only message a node takes in M2.1 that was not already here, and the
 * next free byte rather than a reuse: a batch digest must not be able to
 * collide with a contract's.
 */
export const TYPE_INPUT_BATCH = 0x08;

/** A whole round's inputs as one object - what a node hands over. */
export const TYPE_TRANSCRIPT = 0x09;

// The receipt a node returns for a checkpoint (section 10). The spec names
// the object but reserves no type for it, so this is the next free number.
export const TYPE_CHECKPOINT_RECEIPT = 0x0a;

/**
 * 13A's objection. The spec reserves neither a type nor a tag for it - it
 * gives the field list and nothing else - so both are new here, the way
 * `CheckpointReceipt` needed both, and both follow the numbering already in
 * use rather than starting a second one.
 */
export const TYPE_OBJECTION = 0x0b;

/**
 * 5A.3B's fraud proof. Same story as the objection: the spec names the
 * artifact - "the two contradicting signatures, or the transcript + receipts
 * + replay, or the payout table + its inputs" - and reserves neither a type
 * nor a tag, so both are the next free number here.
 *
 * It needs its own tag for a reason step 4 makes concrete: the slashing
 * transaction carries `H(fraud_proof)` in an OP_RETURN, so that hash is what
 * a stranger re-derives years later to check a spend was justified. A digest
 * that could collide with some other object's is a slash nobody can audit.
 */
export const TYPE_SLASH_PROOF = 0x0c;

/**
 * A SEAT'S SIGNED WORD ON A SETTLEMENT AND THE TABLE IT NAMES (§5A.3, RULED 2026-11-02, kanban #1035): settlement-ack.js.
 * 0x0d and 0x0f held the settlement record and the service record, gone with rows 4 and 5, and stay unused.
 */
export const TYPE_SETTLEMENT_ACK = 0x3e;
export const TYPE_SETTLEMENT_TABLE = 0x3f;
/** A seat's signed settlement commit (§5A.3, kanban #1052): settlement-ack.js. A seat's word on who was silent in a failed round: stall.js. */
export const TYPE_SETTLEMENT_COMMIT = 0x40;
export const TYPE_STALL_NOTE = 0x41;
/** A seat's signed request for another seat's settlement commit or share (§5A.3, kanban #1075): settlement-ack.js. */
export const TYPE_SETTLEMENT_ASK = 0x45;
/** The proof an abandonment's slash commits to (§23A.5, kanban #1062): the signed record holding the row, the node, the row's proof_ref and the output. */
export const TYPE_ABANDONED_PROOF = 0x42;
/**
 * The proof a theft's slash commits to (kanban #1093 part 2, ruling #1106): a federation's mark of theft (inflation or an unbacked spend), the guardian the
 * signed record lists, and that guardian's output: theft-slash.js. 0x46, the first free byte past 0x45 (0x0d, 0x0f stay unused, see above).
 */
export const TYPE_THEFT_PROOF = 0x46;
/**
 * The byte after the proof body in a record of offence row (a) or (b) of the named claim (§5A.3, protocol 27, kanban #1044 B1, ruling #1131 4):
 * named-claim-proof.js. 0x47, the first free byte past 0x46.
 */
export const TYPE_NAMED_CLAIM_EVIDENCE = 0x47;

/** The byte `feeTableId` opens with (fee.js). It named a fee claim once; no node claims anything (kanban #1035), and the byte stays so no table id moves. */
export const TYPE_FEE_TABLE = 0x0e;

/**
 * 22A's donation set: the recipients and their shares, as bytes.
 *
 * The spec gives the set as JSON and names no type, so this is the next free
 * number like the fee claim's and the record's. It needs one for the reason
 * every other money object here does: without an encoding a set is a local
 * array, two nodes cannot agree WHICH set was published, and a committee has
 * nothing to check. 22A eventually hashes it into the Round Contract; the hash
 * has to exist before anything can carry it.
 */
export const TYPE_DONATION_SET = 0x10;

/**
 * A PICTURE OF SOMEBODY ELSE'S TRUCK, AND NOTHING ELSE.
 *
 * 0.9: "Other trucks are visible ghosts with no collision... Another player
 * must not be able to change my financial odds by ramming me, blocking a road,
 * pushing me, damaging me, drawing my enemies away, pulling enemies toward me,
 * sacrificing themselves for me, or colluding physically."
 *
 * 0.10: "Ghost snapshots are never inputs to this calculation." It has its own
 * type byte because it must never be mistakable for a message that IS an
 * input - an InputBatch and a Ghost differ in their first byte, before a
 * decoder has read anything else.
 */
export const TYPE_GHOST = 0x11;

/**
 * THE SHARES A PLAYER PUBLISHED FOR THEIR STAKE PREIMAGE, and the polynomial
 * they were cut from. 23.1's `vss_shares_ref` points at one of these.
 *
 * IT DECIDES SOMETHING, which is why it is a type of its own rather than a
 * blob beside an entry: a signer node refuses an entry whose handout it cannot check,
 * so this object gates play. A Ghost is the only frame in this protocol that
 * decides nothing, and this is not a Ghost.
 */
export const TYPE_VSS_HANDOUT = 0x12;

/**
 * ONE SIGNER NODE'S CONTRIBUTION TO THE COMMITTEE'S OWN KEY (M3.3 item 14).
 *
 * Its own type byte and its own tag, and NOT a VssHandout with the fields read
 * differently. A handout is a PLAYER splitting their stake preimage to the
 * committee; this is a SIGNER NODE splitting a secret nobody is meant to know to its
 * peers, and the two are only shaped alike. Sharing an encoding would let one
 * be presented as the other under an id somebody had already signed.
 */
export const TYPE_DKG_CONTRIBUTION = 0x13;

/**
 * 27A.4'S DONATION SET, WHICH IS NOT THE RECIPIENT LIST.
 *
 * `TYPE_DONATION_SET` above is 22A's list of payees and shares - the thing a
 * Round Contract's `donationSetId` names. 27A.4 specifies the object that
 * PUBLISHES one:
 *
 *     DonationSet { network_id, serial, entries[], valid_from, signature }
 *
 * and the difference decides money. A list stands or fails on its own shares;
 * this says WHICH list is the network's, FROM WHEN, and WHO SAID SO. Two type
 * bytes and not one, because a signed publication that could be read as a bare
 * list - or the reverse - is a set with two encodings, and the authority's
 * signature over one would carry to the other.
 *
 * `TYPE_AUTHORITY_ROTATION` is the recovery key's only sentence: it names a
 * new authority and can do nothing else. Its own byte for the same reason -
 * a rotation read as a donation set would be the cold key publishing payees.
 */
export const TYPE_SIGNED_DONATION_SET = 0x14;
/**
 * A DONATION SET OF KEYS (2026-10-03, FEDERATION.md "Donations in the federation"): each recipient is a 33-byte
 * secp256k1 key the player's lock transaction pays a payout contract to, in the round's federation - no LNURL. Its own
 * byte, so a set of keys and a set of LNURLs are never the same bytes, and every set already published keeps its id.
 */
export const TYPE_DONATION_SET_KEYS = 0x1b;
export const TYPE_AUTHORITY_ROTATION = 0x15;
// ONE SETTLEMENT SIGNER NODE SAYING "this is the round's claim key" (§23.1 step 0,
// v4.6.2): a client locks a stake to a claim_pk only with the round's
// threshold of these, so no single signer node can serve a key of its own (F3).
export const TYPE_CLAIM_KEY_ATTESTATION = 0x16;
// ONE SIGNER NODE SAYING WHICH DKG CONTRIBUTIONS IT COMBINED, signed. A signer node keeps its
// share only when every signer node of the committee has said the same set - so a
// dealer who sent different contributions to different signer nodes splits nobody.
export const TYPE_DKG_AGREEMENT = 0x17;
// ONE SETTLEMENT SIGNER NODE SAYING IT POSTED A RUN'S CANONICAL TRANSCRIPT to the
// round's publication relays, signed. A result is FINAL only once the round's
// threshold of signer nodes have said so (§13A, v4.6.2 P2).
export const TYPE_TRANSCRIPT_POSTING = 0x18;
// ONE COMMITTEE SIGNER NODE'S RE-RUN OF A SUSPENDED RESULT (§13A), signed: the result
// its replay of the canonical transcript produces, tied to the contradicted run.
// The spec names no wire object for it; this is that object.
export const TYPE_RERUN_RESULT = 0x19;
// A SEAT'S FINAL SIGNATURE (§13A, WINDOW-10-SPEC, 2026-10-01): one settlement seat's word that a run is FINAL,
// signed once its own clock read the window's close + the tolerance and it held no valid objection in time. Five of
// seven (the round's threshold) make the run FINAL.
export const TYPE_FINAL_SIGNATURE = 0x1a;
// A GAME'S MANIFEST (§0A.3): a game is a plugin the engine reads through this, never through its code.
/** EVERY SERIES RUNS ON ONE 90 s GRID (series.js; §5A.5): a round of a series starts every ROUND_PERIOD_MS. */
export const ROUND_PERIOD_MS = 90000n;
export const TYPE_GAME_MANIFEST = 0x1c;
// AN ATTESTED OUTCOME (§0A.7a): the attestors' word on a non-replay round's result - which outcome, when seen.
export const TYPE_OUTCOME_ATTESTATION = 0x1d;
// AN ATTESTED PRICE SAMPLE (§11): the committee's word on the price a run plays against at one tick - and the
// 64 prices before the start, as one tape - so the player never chooses the price.
export const TYPE_PRICE_SAMPLE = 0x1e;
export const TYPE_PRICE_TAPE = 0x1f;
// A FEDERATION'S RECORD (§23A.4): signed by its guardians, it decides whether a client may deposit into it,
// and whether a seat names it in a new round - OPEN, DRAINING, CRITICAL, CLOSED, HALTED.
export const TYPE_FEDERATION_RECORD = 0x20;
// RESERVE SEATS (§5A.7): a drawn node's word that it is present for a round and role, and the seating its
// seated nodes all sign - which nodes serve the round. Two seatings for one round and role are equivocation.
export const TYPE_PRESENT = 0x21;
export const TYPE_SEATING = 0x22;
// A CONFIG PROPOSAL (§27A.7.2): the full named configuration a ballot decides
export const TYPE_CONFIG_PROPOSAL = 0x23;
// A GUARDIAN'S ABSENCE ATTESTATION AND A DEPARTURE NOTICE (§23A.4 / §23A.5); 0x23 is the ballot's
export const TYPE_ABSENCE_ATTESTATION = 0x24;
export const TYPE_DEPARTURE_NOTICE = 0x25;
/** A leave request signed by a node's emergency key, for a node that is offline (§23A.5a). */
export const TYPE_EMERGENCY_DEPARTURE = 0x35;
/** An auditor's AUDIT of a round (§13A.1, protocol 22, kanban #725). */
export const TYPE_AUDIT = 0x36;
/**
 * A slash proof against a contradicted AUDIT (§13A.1, kanban #724, #725): its own type byte, so neither the proof nor its id can be
 * read as the player-result kind's (TYPE_SLASH_PROOF) - the two share the slash-proof tag and differ from their first byte on.
 */
export const TYPE_AUDIT_SLASH_PROOF = 0x37;
/** A complete fraud proof (5A.3B, kanban #1065): the evidence and what a checker needs beside it. H(fraud_proof) is of these bytes. */
export const TYPE_FRAUD_PROOF = 0x43;
/** The byte after the proof body in a record against a release (5A.3B, kanban #1065). */
export const TYPE_RELEASE_EVIDENCE = 0x44;
/** A seated node's word on who was present at a 22 seating (§5A.7, protocol 22, kanban #727): carried in the seating certificate. */
export const TYPE_SEATING_SEEN = 0x38;
/** A node's HEARTBEAT for one heartbeat slot of a 22 round (§5A.3, protocol 22, kanban #727): its word that it is up, to that slot's committee. */
export const TYPE_HEARTBEAT = 0x39;
/** A heartbeat committee member's HEARD: who it held a HEARTBEAT of at the slot's close; a heartbeat certificate carries them (kanban #727). */
export const TYPE_HEARTBEAT_HEARD = 0x3a;
/** A prober's signed result of one node's daily hosting test (§25B.6, protocol 41, kanban #3982). 0x54-0x57 are arena-client's sync records. */
export const TYPE_HOSTING_ATTEST = 0x58;
/** A false-client slash proof (§25B.7, protocol 41, kanban #3983): a node's signed serving header over a body its manifest does not name - its own type byte. */
export const TYPE_CLIENT_SLASH_PROOF = 0x59;
/** SERVED_FOREIGN_FILE (§5A.3, kanban #4894, spec ruling 14786): a node's signed page-file tuple its claimed release does not list - served-file.js. */
export const TYPE_SERVED_FILE_PROOF = 0x5a;
// MAKING THE CENSUS KEY (5A.3B, census-dkg.js): never read as the claim key's messages, or the other way round.
export const TYPE_CENSUS_DEAL = 0x3b;
export const TYPE_CENSUS_COMPLAINT = 0x3d;
/**
 * AN INPUT BATCH SIGNED BY ITS ENTRY'S SESSION KEY (kanban #1503, feedback #012): the batch's own bytes, then 64 bytes of
 * ed25519 over its id under the session key the Entry Contract names. The only form a player's batch is taken in on
 * /play - an unsigned batch let anybody who knew a public entry id write ticks and loads into that entry. What a seat
 * stores, hands to another seat and serves in a transcript stays the bare batch (TYPE_INPUT_BATCH): there the signed
 * mark's input chain hash endorses it. 0x4e on 2.0, the first free byte past 0x4d (1.9 put it at 0x36, which is 2.0's
 * TYPE_AUDIT).
 */
export const TYPE_SIGNED_INPUT_BATCH = 0x4e;
/**
 * AND ON THE WIRE OF /play, 1.9'S BYTE (kanban #3923, found by the #3918 mixed devnet): a 1.9 seat answered every batch of a 2.0 client "no frame
 * of this protocol begins with 0x4e", so the run had no inputs and closed FORFEIT 0 - a 2.0 page could not play on a 1.9 seat, and a 1.9 page's
 * 0x36 batches read as TYPE_AUDIT on a 2.0 seat. So a client sends a signed batch with 0x36 (joinSignedBatch), and a 2.0 seat's /play takes
 * 0x36 and 0x4e alike: /play takes inputs only, never an AUDIT, and a frame's first byte is read there as a batch's. The signature signs the
 * batch's id, never the type byte, so both frames carry the same signed batch. Inside a 2.0 seat the frame stays 0x4e (signedBatchFrame).
 */
// Not a TYPE_: the byte is TYPE_AUDIT's in 2.0's registry (frames.js), read as a batch only on /play.
export const SIGNED_INPUT_BATCH_WIRE_BYTE = 0x36;
/** THE CERTIFIED LOCK SET OF A HEAD-TO-HEAD ROUND (protocol 28, kanban #2561, lock-set.js): the set, and the set with its seats' signatures.
 * 0x50 and 0x51 are used on neither line (1.9 ends at 0x36, 2.0 at 0x4e). */
export const TYPE_LOCK_SET = 0x50;
export const TYPE_LOCK_SET_CERTIFICATE = 0x51;
/** THE CERTIFIED REVEAL SET OF A HEAD-TO-HEAD ROUND (kanban #2832, ruling 2026-11-16 (a); reveal-set.js): the twin of the lock set. 0x52, 0x53 are
 * used on neither line. Written at REVEAL_SET_VERSION, which no build speaks yet (it is not in SUPPORTED_PROTOCOL_VERSIONS): prepared, not rolled. */
export const TYPE_REVEAL_SET = 0x52;
export const TYPE_REVEAL_SET_CERTIFICATE = 0x53;
/** THE CERTIFIED PRICE SAMPLE AND TAPE OF A TICK (1.9's protocol 39 and 2.0's 42, kanban #3864/#5109, price-sample.js). 1.9's bytes, kept so one
 * certified body reads the same on both lines. On 2.0 arena-client's sync records (sync-crypto.js) also start 0x54/0x55; the two never meet -
 * a certified body is only ever read by decodeCertifiedPriceSample/Tape and signed under its own tag (TAG.certifiedPriceSample/Tape). */
export const TYPE_CERTIFIED_PRICE_SAMPLE = 0x54;
export const TYPE_CERTIFIED_PRICE_TAPE = 0x55;
// A GUARDIAN'S COPY OF A HALTED FEDERATION'S SPENT-NOTE SET (§23A.5 liquidation step 1); 0x23 is the
// ballot's, 0x24 and 0x25 absence and departure
export const TYPE_SPENT_SET = 0x26;
// WHO WON A PRICE ROUND (§13 RoundResult): open and close of the attested tape and the front, signed by the
// settlement committee
export const TYPE_ROUND_RESULT = 0x27;
// A PLAYER RESULT OF A PRICE ROUND, WITH ITS FRONT (§13 front_*): the result's own type, so a stream of results cuts by
// each record's first byte - 168 bytes without the front, 178 with it
export const TYPE_RESULT_FRONT = 0x28;
// A SEAT'S OBSERVATION THAT A FEDERATION HALTED (§23A.5 "How a halt is proven"): no guardian past session S
export const TYPE_HALT_OBSERVATION = 0x29;
// A GUARDIAN'S OWN SIGNED VIEW IN A HALT (§23A.5, RULED 2026-11-07 kanban #1289): the guardians it sees in P2P consensus
export const TYPE_GUARDIAN_HALT_OBSERVATION = 0x48;
/** §27A.4.2 (kanban #1346): a contribution agreement (an entry of a donation set), its contributor's leave, its termination by the cold admin key. */
export const TYPE_CONTRIBUTION_AGREEMENT = 0x49;
export const TYPE_CONTRIBUTION_LEAVE = 0x4a;
export const TYPE_CONTRIBUTION_TERMINATION = 0x4b;
// A GUARDIAN THAT SIGNED A SPENT-SET COPY ABOVE THE HALT'S BOUND (kanban #1269, §5A.3 offence row, RULED #1262): the copy and the halt proof (bound-slash.js)
export const TYPE_BOUND_PROOF = 0x4c;
// A GUARDIAN THE HALT PROOF NAMES ABANDONED (§23A.5 step 3, RULED 2026-11-28 on kanban #3901 Q2): the halt proof and the newest record (halt-abandoned-slash.js)
export const TYPE_HALT_ABANDONED_PROOF = 0x4f;
// AN ATTESTED VALUE (feature 8, protocol 2026.0.7): a scalar market's attestors' word on the number it asked for - its
// own type, so an outcome attestation's bytes (0x1d) never decode as one, nor the other way round
export const TYPE_VALUE_ATTESTATION = 0x2a;
// THE DEVELOPERS' OWN BALLOT (§27A.4.1): a proposed donation set and a recipient's approval of it
export const TYPE_DONATION_PROPOSAL = 0x2b;
export const TYPE_DONATION_APPROVAL = 0x2c;
// A SET OF KEYS WHOSE ENTRIES MAY VEST (§27A.4.1): a set without vesting keeps TYPE_DONATION_SET_KEYS and its id
export const TYPE_DONATION_SET_KEYS_VESTING = 0x2d;
/** PROJECT FUNDING PROPOSALS (§27A.9.3): a proposal signed by a bonded node, a comment signed by anyone, a node's signal. */
export const TYPE_FUNDING_PROPOSAL = 0x2e;
export const TYPE_FUNDING_COMMENT = 0x2f;
export const TYPE_FUNDING_SIGNAL = 0x30;
// A PLAYER'S NAME, NETWORK-WIDE (PIP, 2026-10-17: "Have custom names in the protocol"): player-name.js
export const TYPE_PLAYER_NAME = 0x31;
// A FEE PROPOSAL AND A PROTOCOL DEVELOPER'S ANSWER TO IT (2026-10-17): fee-proposal.js
export const TYPE_FEE_PROPOSAL = 0x32;
export const TYPE_FEE_APPROVAL = 0x33;
// A LEADERBOARD PAYOUT REQUEST: leaderboard-payout.js
export const TYPE_LEADERBOARD_PAYOUT = 0x34;

// A SEALED SHARE IS A FIXED SIZE, and it is not a choice: 32 bytes of scalar
// under AES-GCM plus the 16-byte tag that makes a wrong key a REFUSAL rather
// than a garbage scalar. The nonce is derived rather than carried, so it is
// not on the wire.
export const VSS_SEALED_BYTES = 48;
export const VSS_NONCE_BYTES = 12;

export const TAG = Object.freeze({
  roundContract: 'ARENA/v1/RoundContract',
  // round_id(i) = H(series_id || i) (multiplayer_p2p.md "Round i of a series is derived, never authored"; ALL-BUT-MIN-1727)
  seriesRound: 'ARENA/v1/SeriesRound',
  // WHAT A ROUND'S CREATOR SIGNS (§6 creator_signature): the round's id, under this tag
  roundCreator: 'ARENA/v1/RoundCreator',
  // a series that names its creator: one signature over the series id for all its rounds
  seriesCreator: 'ARENA/v1/SeriesCreator',
  // A RULE A CONTRACT NAMES (§6 *_rule_hash): the rule's text under this tag
  contractRule: 'ARENA/v1/ContractRule',
  // (A GUARDIAN FOUNDING'S TICKET and WHO IS ON DUTY: their tags switch from BLWP/v1 to ARENA/v1 at one point - tag-switch.js, kanban #525)
  // A SEAT'S SIGNED OBSERVATION OF A HALT (§23A.5)
  haltObservation: 'ARENA/v1/HaltObservation',
  guardianHaltObservation: 'ARENA/v1/GuardianHaltObservation',
  contributionAgreement: 'ARENA/v1/ContributionAgreement',
  contributionLeave: 'ARENA/v1/ContributionLeave',
  contributionTermination: 'ARENA/v1/ContributionTermination',
  // THE HALT A PROOF NAMES (kanban #3339): federation, session, halt height and abandoned guardians - the same on every seat
  haltProof: 'ARENA/v1/HaltProof',
  entryContract: 'ARENA/v1/EntryContract',
  advert: 'ARENA/v1/Advert',
  censusLeaf: 'ARENA/v1/CensusLeaf',
  censusBranch: 'ARENA/v1/CensusBranch',
  ticket: 'ARENA/v1/Ticket',
  // 5A.5's committee seed. Its own tag because this repo's H is a tagged hash
  // everywhere else, and a seed that shared a tag with anything could be
  // produced by hashing that other thing.
  committeeSeed: 'ARENA/v1/CommitteeSeed',
  // #630: a round's attestors are drawn on their own seed, H(this tag || committee seed) - never the settlement draw's
  attestorDraw: 'ARENA/v1/AttestorDraw',
  // Template 3: a round's two slash panels are drawn on their own seed, a release commits to its table, and a census key is named (5A.3B).
  slashPanel: 'ARENA/v1/SlashPanel',
  slashPayoutTable: 'ARENA/v1/SlashPayoutTable',
  slashEscrowOutputs: 'ARENA/v1/SlashEscrowOutputs',
  slashOffence: 'ARENA/v1/SlashOffence',
  carrierEscrowPegIn: 'ARENA/v1/CarrierEscrowPegIn',
  // A LIQUIDATION ESCROW SPEND (kanban #1093 part 2, ruling #1111): the accepted claims it pays (claims_id), and its own outputs[] beside them
  liquidationClaims: 'ARENA/v1/LiquidationClaims',
  liquidationEscrowOutputs: 'ARENA/v1/LiquidationEscrowOutputs',
  censusKeyRecord: 'ARENA/v1/CensusKeyRecord',
  censusKeyShare: 'ARENA/v1/CensusKeyShare',
  reshareReady: 'ARENA/v1/ReshareReady',
  reshareList: 'ARENA/v1/ReshareList',
  carrierPegIn: 'ARENA/v1/CarrierPegIn',
  censusRun: 'ARENA/v1/CensusRun',
  censusDealer: 'ARENA/v1/CensusDealer',
  censusDeal: 'ARENA/v1/CensusDeal',
  censusSet: 'ARENA/v1/CensusSet',
  censusComplaint: 'ARENA/v1/CensusComplaint',
  checkpoint: 'ARENA/v1/Checkpoint',
  checkpointReceipt: 'ARENA/v1/CheckpointReceipt',
  result: 'ARENA/v1/Result',
  payoutTable: 'ARENA/v1/PayoutTable',
  inputBatch: 'ARENA/v1/InputBatch',
  transcript: 'ARENA/v1/Transcript',
  objection: 'ARENA/v1/Objection',
  slashProof: 'ARENA/v1/SlashProof',
  // The membership and floor a payout table was computed FROM. Its own tag
  // rather than the table's, because a proof binds to the inputs and a
  // signature binds to the table, and the two must never be interchangeable.
  payoutInputs: 'ARENA/v1/PayoutInputs',
  settlementAck: 'ARENA/v1/SettlementAck',
  settlementCommit: 'ARENA/v1/SettlementCommit',
  // protocol 27 (ruling #1135 1): an ack or commit over a settlement BODY id is signed under its own tag, so it is never read as one over a txid
  settlementAckBody: 'ARENA/v1/SettlementAckBody',
  settlementCommitBody: 'ARENA/v1/SettlementCommitBody',
  settlementAsk: 'ARENA/v1/SettlementAsk',
  stallNote: 'ARENA/v1/StallNote',
  settlementTable: 'ARENA/v1/SettlementTable',
  // One signer node's deal in a committee's key generation, and the id of the epoch
  // those deals belong to. Separate tags: a contribution binds to one epoch,
  // and an epoch is a set of signer nodes - neither may be produced by hashing the
  // other.
  dkgContribution: 'ARENA/v1/DkgContribution',
  dkgEpoch: 'ARENA/v1/DkgEpoch',
  // A FEDERATION'S RESERVE KEY (§27A.9.2): its own epoch, never a round committee's, even over the same seven nodes
  reserveEpoch: 'ARENA/v1/ReserveEpoch',
  // The record and the minimum a claim is measured against, bound as one hash
  // so an accuser cannot choose either of them after the fact.
  // The whole 22A table a claim is measured against: the gross, the fee and
  // every signer node's share. A proof names which table, or the accuser picks one.
  feeTable: 'ARENA/v1/FeeTable',
  donationSet: 'ARENA/v1/DonationSet',
  // The signed publication of a set, and the cold key's rotation. Separate
  // tags from `donationSet` and from each other: the authority signs a digest,
  // and a digest that could be produced by hashing a different object is a
  // signature that carries somewhere it was never given.
  signedDonationSet: 'ARENA/v1/SignedDonationSet',
  authorityRotation: 'ARENA/v1/AuthorityRotation',
  // §27A.4.1: what a developer proposes and what each recipient signs
  donationProposal: 'ARENA/v1/DonationProposal',
  donationApproval: 'ARENA/v1/DonationApproval',
  fundingProposal: 'ARENA/v1/FundingProposal',
  fundingComment: 'ARENA/v1/FundingComment',
  fundingSignal: 'ARENA/v1/FundingSignal',
  playerName: 'ARENA/v1/PlayerName',
  feeProposal: 'ARENA/v1/FeeProposal',
  feeApproval: 'ARENA/v1/FeeApproval',
  feeSignal: 'ARENA/v1/FeeSignal',   // kanban #1283, RULED #1277 B: a fee proposal's signal on chain
  leaderboardPayout: 'ARENA/v1/LeaderboardPayout',
  // The player's lock client's root, per round, from their seed (W1b). Its own
  // tag: it must never be the player key the same seed makes for the round.
  lockClientSecret: 'ARENA/v1/LockClientSecret',
  // The player wallet's root (§24A.1, v4.6.3): one per seed and FEDERATION - never per round. Its own tag, so it is
  // neither a round's lock client secret nor a player key over the same bytes.
  playerWalletSecret: 'ARENA/v1/PlayerWalletSecret',
  // A picture of another player's truck. Its own tag so a ghost's id can never
  // collide with a checkpoint's or a batch's over the same bytes: 0.10 says a
  // ghost is never an input, and a shared tag would be one way to forget it.
  ghost: 'ARENA/v1/Ghost',
  // A /play SOCKET SHOWN TO BE THE PLAYER'S (kanban #3742): the entry's session key signs the seat's key, a nonce the seat drew for
  // that one socket, and the entry id. Its own tag, so no checkpoint, batch or other message signed by the same key is ever this.
  playSocketOwner: 'ARENA/v1/PlaySocketOwner',
  playerSubSeed: 'ARENA/v1/PlayerSubSeed',
  // The census entries a contract's root is checked against, and the height
  // they were taken at. Its own tag: a proof binds to the INPUTS, and a
  // signature binds to the root, and the two must never be interchangeable.
  censusInputs: 'ARENA/v1/CensusInputs',
  vssShare: 'ARENA/v1/VssShare',
  // The key one signer node's share is sealed under, and the nonce it is sealed with.
  // Two tags and not one: a key and a nonce derived from the same bytes under
  // one tag would BE the same bytes, and a nonce that equals its own key is
  // not a nonce.
  vssShareKey: 'ARENA/v1/VssShareKey',
  vssShareNonce: 'ARENA/v1/VssShareNonce',
  // The id of a whole handout - the polynomial's commitments - which is what
  // an Entry Contract's `vss_shares_ref` names. Its own tag, so a ref can
  // never be produced by hashing a single share.
  vssHandout: 'ARENA/v1/VssHandout',
  vssHandoutContext: 'ARENA/v1/VssHandoutContext',   // kanban #7315
  remainder: 'ARENA/v1/Remainder',
  // One signer node's attestation of (round_id, claim_pk), and the attested set an
  // entry names as `claim_key_attestation_ref` (§7, §23.1 step 0, v4.6.2).
  claimKeyAttestation: 'ARENA/v1/ClaimKeyAttestation',
  claimKeyAttestationSet: 'ARENA/v1/ClaimKeyAttestationSet',
  // The player's per-round key from their own seed, and the fingerprint of the
  // refund key it makes - what the player compares outside the page (§24, F2).
  playerKey: 'ARENA/v1/PlayerKey',
  refundFingerprint: 'ARENA/v1/RefundFingerprint',
  // WHO A TAB IS IN THE LOBBY (M3.3-34): its identity key, from the same seed
  // as every round's player key but under its own tag, so it is never one.
  lobbyIdentity: 'ARENA/v1/LobbyIdentity',
  //: the key a player buys in-game items with, and its proof on an entry that plays with one (contracts.js)
  itemsKey: 'ARENA/v1/ItemsKey',
  entryItem: 'ARENA/v1/EntryItem',
  // ONE SIGNER NODE'S SIGNED WORD ABOUT A ROUND IN ITS LOBBY (M3.3-34): the page
  // offers Join only when the round's threshold of its own signer nodes signed it.
  lobbyListing: 'ARENA/v1/LobbyListing',
  // A BOND OF THE NETWORK BEFORE THIS ONE, CARRIED BY ITS OPERATOR (§27A.8.3, spec 0A.9): what the bond's
  // node key signs to say "this bond serves network_id too". Its own tag, so a re-affirmation is never a vote or an update.
  reaffirmation: 'ARENA/v1/Reaffirmation',
  // A JOINED PLAYER'S NAME FOR ONE ROUND (lobby-name.js), signed with the
  // round key it is joined under, so a signer node can serve it but not write it.
  lobbyName: 'ARENA/v1/LobbyName',
  // a seat's READY mark over a name record of a version-40 round (RULED #4420, kanban #4176): lobby-name.js lobbyNameReadyId
  lobbyNameReady: 'ARENA/v1/LobbyNameReady',
  // a seat's signed cancel list and its READY mark over a provisional market cancel of a version-40 round (RULED #4422/#4425, kanban #4181)
  cancelList: 'ARENA/v1/CancelList',
  cancelReady: 'ARENA/v1/CancelReady',
  // The nonce of a DKG dealer's round-1 proof of knowledge, derived from its
  // own secret so no randomness source can repeat it across two proofs.
  dkgProofNonce: 'ARENA/v1/DkgProofNonce',
  dealerProof: 'ARENA/v1/DealerProof',             // #6273, ruling 22072: the dealer knows the secret of its deal's ephemeral key
  dealerProofNonce: 'ARENA/v1/DealerProofNonce',
  // What a signer node signs to say which contributions it combined for an epoch.
  dkgAgreement: 'ARENA/v1/DkgAgreement',
  // What a settlement signer node signs once it has posted a run's transcript (§13A).
  transcriptPosting: 'ARENA/v1/TranscriptPosting',
  // What a signer node signs when it re-runs a suspended result (§13A).
  rerunResult: 'ARENA/v1/RerunResult',
  // What a settlement seat signs when it signs a run FINAL (§13A, WINDOW-10-SPEC).
  finalSignature: 'ARENA/v1/FinalSignature',
  // A game's manifest (§0A.3): what its developer signs (the body), and its id, game_id = H(body || signature).
  // Two tags: the digest a key signs is never the id of the signed object, or a signature could carry somewhere else.
  gameManifestBody: 'ARENA/v1/GameManifestBody',
  gameManifest: 'ARENA/v1/GameManifest',
  // a game developer that is a KEY SET (kanban #3989, ruling 12109): its id, the 32 bytes a key-set manifest names as its developer
  devKeySet: 'ARENA/v1/DevKeySet',
  // a federation record's id, the bytes its guardians sign (federation-record.js)
  federationRecord: 'ARENA/v1/FederationRecord',
  //: a game's description and website, signed by its developer key beside its manifest (game-info.js)
  gameInfo: 'ARENA/v1/GameInfo',
  // A head-to-head player's hidden move: H(round_id || entry key || move || salt), revealed after entry close.
  headToHeadCommit: 'ARENA/v1/HeadToHeadCommit',
  // a market order's id, the bytes its player signs (order-book.js)
  marketOrder: 'ARENA/v1/MarketOrder',
  // a player's cancel of a market entry before its entry close
  marketCancel: 'ARENA/v1/MarketCancel',
  // one batch of a market's order book, the set its seats agreed and signed (order-book.js)
  marketBatch: 'ARENA/v1/MarketBatch',
  // a player's sell of shares its market entry holds (comment 1127)
  marketSell: 'ARENA/v1/MarketSell',
  // a seat's word that it did not sign a batch and never will (a batch is void once 5 can no longer be reached)
  marketBatchDecline: 'ARENA/v1/MarketBatchDecline',
  // a round seat's ask that the others answer whether they signed a batch past its signing window, or decline it (kanban #1167)
  marketBatchVoidAsk: 'ARENA/v1/MarketBatchVoidAsk',
  // a player's identity key naming its head-to-head entry, and a seat's signed running score of two identities
  // THE CERTIFIED LOCK SET (protocol 28, kanban #2561): the set's id, a seat's signature over (set id, its time), and a seat's signed view
  // (what it verified) - each its own tag, so a view is never a certificate's signature
  lockSet: 'ARENA/v1/LockSet',
  lockSetSignature: 'ARENA/v1/LockSetSignature',
  lockSetView: 'ARENA/v1/LockSetView',
  // THE CERTIFIED REVEAL SET (kanban #2832): the set's id and a seat's signature over (set id, its time)
  revealSet: 'ARENA/v1/RevealSet',
  revealSetSignature: 'ARENA/v1/RevealSetSignature',
  matchProof: 'ARENA/v1/MatchProof',
  matchRecord: 'ARENA/v1/MatchRecord',
  presence: 'ARENA/v1/Presence',
  // §5A.7 reserve seats
  seatPresent: 'ARENA/v1/SeatPresent',
  seating: 'ARENA/v1/Seating',
  // §5A.3/§5A.7 protocol 22: who a seated node held a PRESENT of at the seating close, and who the round's census left out
  seatingSeen: 'ARENA/v1/SeatingSeen',
  // §5A.7 protocol 22 (kanban #746): a seated node's SEATING signature binds the hash of its justification - the id it signs, and
  // that hash (of the empty string for a first signature). Below 22 a SEATING signature is over the seating id alone, as before.
  seatingSigned: 'ARENA/v1/SeatingSigned',
  seatingJustification: 'ARENA/v1/SeatingJustification',
  // §5A.3 protocol 22 the heartbeat (kanban #727): a node's HEARTBEAT, a member's HEARD, and the seed a slot's committee is drawn on
  heartbeat: 'ARENA/v1/Heartbeat',
  heartbeatHeard: 'ARENA/v1/HeartbeatHeard',
  heartbeatDraw: 'ARENA/v1/HeartbeatDraw',
  // §25B.6 protocol 41 the daily hosting test (kanban #3982): a prober's HOSTING_ATTEST, the draw of a node's probers and of their times, a
  // prober's signed ask at /hosting/probe, and the root of the nodes without standing a day's duty posting commits
  hostingAttest: 'ARENA/v1/HostingAttest',
  hostingProbers: 'ARENA/v1/HostingProbers',
  hostingProbeTime: 'ARENA/v1/HostingProbeTime',
  hostingProbeAsk: 'ARENA/v1/HostingProbeAsk',
  hostingNoStanding: 'ARENA/v1/HostingNoStanding',
  // §23A.5 a guardian's signed copy of a halted federation's spent-note set
  spentSet: 'ARENA/v1/SpentSet',
  // §13 who won a price round: BULLS / BEARS / FLAT by its attested open and close
  roundResult: 'ARENA/v1/RoundResult',
  // What an attestor signs for a non-replay round (§0A.7a): the outcome attestation's body.
  outcomeAttestation: 'ARENA/v1/OutcomeAttestation',
  // What a scalar market's attestors sign (feature 8): the value attestation's body - another tag than the outcome's,
  // so a signature over one is never a signature over the other, whatever their bytes
  valueAttestation: 'ARENA/v1/ValueAttestation',
  priceSample: 'ARENA/v1/PriceSample',
  priceTape: 'ARENA/v1/PriceTape',
  // protocol 5: ONE seat's own reading of one moment, and of the 64 moments before the start - each signed by that
  // seat alone; nobody signs anyone else's price
  priceReading: 'ARENA/v1/PriceReading',
  priceTapeReading: 'ARENA/v1/PriceTapeReading',
  // protocol 39 (kanban #3864): ONE committee-certified price sample (and tape) per tick
  certifiedPriceSample: 'ARENA/v1/CertifiedPriceSample',
  certifiedPriceTape: 'ARENA/v1/CertifiedPriceTape',
  // THE BALLOT (§27A.7.2-3): a proposal's body the proposer signs, its id, and what a bond key signs to vote
  configProposalBody: 'ARENA/v1/ConfigProposalBody',
  configProposal: 'ARENA/v1/ConfigProposal',
  vote: 'ARENA/v1/Vote',
  // the proposal a deposit commits to (§27A.7.2, ruled 2026-11-12 #2125/#2012): its body without the deposit txid
  configProposalCommit: 'ARENA/v1/ConfigProposalCommit',
  // ABSENCE AND DEPARTURE (§23A.4-5): what a guardian signs, and an abandonment proof's id
  absenceAttestation: 'ARENA/v1/AbsenceAttestation',
  departureNotice: 'ARENA/v1/DepartureNotice',
  emergencyKey: 'ARENA/v1/EmergencyKey',
  emergencySecret: 'ARENA/v1/EmergencySecret',
  emergencyDeparture: 'ARENA/v1/EmergencyDeparture',
  auditor: 'ARENA/v1/Auditor',
  audit: 'ARENA/v1/Audit',
  auditResults: 'ARENA/v1/AuditResults',
  // a seat handing an AUDIT on to the round's other seats signs this over its id: the forwarded copy counts until the close (§13A.1)
  auditForward: 'ARENA/v1/AuditForward',
  abandonmentProof: 'ARENA/v1/AbandonmentProof',
  // THE DAY LEVEL (§25A.8, ruling 12010 on kanban #3986; kanban #3988): the previous UTC day's candles as an attested value of a day
  // round. One seat's own reading of the day; the level the readings make, committed by hash; the certificate the committee signs
  dayLevelReading: 'ARENA/v1/DayLevelReading',
  dayLevel: 'ARENA/v1/DayLevel',
  dayLevelCertificate: 'ARENA/v1/DayLevelCertificate',
  // the id a day round's duty shape names its level by (kanban #3989): the kind of value the level is, not one day's bytes
  dayLevelValue: 'ARENA/v1/DayLevelValue',
});

/** Load-time guard (kanban #5005): every protocol hash tag string must be non-empty and unique across objects. */
export function assertUniqueTags(tagMap) {
  const seen = new Map();
  for (const [name, value] of Object.entries(tagMap)) {
    if (typeof value !== 'string' || !value.length) throw new Error(`protocol tag ${name} must be a non-empty string`);
    if (seen.has(value)) throw new Error(`duplicate tag "${value}" shared by ${seen.get(value)} and ${name}`);
    seen.set(value, name);
  }
  return tagMap;
}
assertUniqueTags(TAG);

/**
 * WHERE THE OTHER HALF OF A SLASHED BOND GOES, and it is the one thing 5A.3
 * leaves to the contract.
 *
 * "Slashed bonds are distributed: half to the affected players of that round;
 * the other half 75% evenly to the active census nodes at the slashing height
 * minus the round's own seats (the witnesses) and 25% to the donation set of
 * §22A - the developers."
 *
 * BURN AND COMMITTEE ARE BOTH WITHDRAWN (RULED 2026-09-21), and so is the split between nodes and developers (RULED 2026-11-02,
 * kanban #976, slashing rule v2). "Nothing is ever burned": every remainder has a recipient, and that recipient is the protocol reserves
 * (§5A.3). That is one rule, so `slashRemainder` has one valid value and a round naming anything else is invalid.
 *
 * THE AMOUNTS ARE NOT A FIELD: a player's real loss is computed and the rest goes to the reserves. A contract that could move them would let
 * an operator write itself the bond, which is the fault a contract field exists to stop. Order is protocol: it indexes the byte.
 *
 * The value keeps its name and byte 0: a contract stored before names the same rule, and the money it describes is paid by v2. Byte 1, the
 * old COMMITTEE, no longer decodes at all.
 */
export const SLASH_REMAINDERS = ['SPLIT'];
export const slashRemainderByte = (where) => {
  const at = SLASH_REMAINDERS.indexOf(where);
  if (at < 0) throw new Error(`${where} is not one of ${SLASH_REMAINDERS.join(', ')}`);
  return at;
};
export const slashRemainderOf = (byte) => {
  const where = SLASH_REMAINDERS[byte];
  if (!where) throw new Error(`${byte} is not a slash remainder byte`);
  return where;
};

/** Roles a bonded node can stand for. Order is protocol: it indexes roleByte. `audit` (§13A.1, protocol 22): replays rounds it is
 * drawn to audit; a decoder from protocol 22 on skips a role index it does not know instead of refusing the advertisement. */
export const ROLES = ['game', 'verify', 'settlement', 'relay', 'audit'];
export const roleByte = (role) => {
  const i = ROLES.indexOf(role);
  if (i < 0) throw new Error('unknown role: ' + role);
  return i;
};

/**
 * THE ONE ADDRESS EVERY BOND PAYS A DUST OUTPUT TO.
 *
 * Section 25.1: "A P2TR output is a 32-byte key and looks like every other
 * one, so a bond cannot be recognised from its output... OP_RETURN does not
 * help either: BIP158 compact filters exclude it." Hence the requirement:
 * "Every bond funding transaction MUST pay a dust output to BOND_MARKER, a
 * single address fixed by this protocol." One address for every bond, so it
 * appears in the compact filters and any light client can find every bond that
 * has ever existed without asking anyone. It costs one dust output, once.
 *
 * 2026-09-08: set for regtest and testnet. Mainnet stays unchosen.
 * Each program is taggedHash(ARENA/v1/BOND_MARKER, network-name) - 32 bytes,
 * not a wallet key. Compact filters match the P2TR script. Changing a value
 * makes every bond posted against the old one unfindable.
 */
const markerProgram = (network) => taggedHash('ARENA/v1/BOND_MARKER', utf8Encode(network));

export const BOND_MARKER_REGTEST = markerProgram('regtest');
export const BOND_MARKER_TESTNET = markerProgram('testnet');
export const BOND_MARKER_MAINNET = null;

/** @deprecated use bondMarker(network). Mainnet is still null. */
export const BOND_MARKER = BOND_MARKER_MAINNET;

export function bondMarker(network) {
  if (network === 'regtest') return BOND_MARKER_REGTEST;
  // BOTH NAMES FOR ONE NETWORK, as `networkAnchor` already takes them. The
  // chain is called `bitcoin-testnet4` in genesis and `testnet` here, and a
  // census that looked up its marker by the id got 'testnet4' back and was
  // told no marker had been chosen - for a network that has one. Two
  // vocabularies for one chain is a translation waiting to be forgotten at a
  // call site, so both are answered here instead.
  if (network === 'testnet' || network === 'testnet4') return BOND_MARKER_TESTNET;
  throw new Error(
    'BOND_MARKER for ' + String(network || 'mainnet') + ' has not been chosen. '
    + 'Regtest and testnet are set; mainnet is fixed once, before the first '
    + 'mainnet bond, and every bond posted without it is unfindable');
}

/**
 * THE NETWORK THIS BUILD IS FOR, AND WHY IT IS ALSO NULL.
 *
 * 27A.4: `network_id = H(genesis_parameters || donation_authority_pubkey ||
 * donation_recovery_pubkey || predecessor || fork_certificate_hash)`. "Round
 * Contracts carry it, nodes and clients reject contracts that do not match the
 * one they were built for."
 *
 * 27A.9 makes it the trust anchor: "The trust anchor is the client's own
 * built-in `network_id`, NEVER A VALUE FROM THE CONTRACT." So it is a build
 * constant, not a field a round can talk this software into.
 *
 * 2026-09-08: regtest and testnet4 are set. Mainnet is not. This build's
 * default anchor is testnet4 (the live LND chain). Recovery keys are test keys
 * on disk, not cold-storage mainnet keys.
 */
export const NETWORK_ID = NETWORK_ID_TESTNET4;

export function networkAnchor(network) {
  if (!network) return NETWORK_ID;
  if (network === 'regtest') return NETWORK_ID_REGTEST;
  if (network === 'testnet4' || network === 'testnet') return NETWORK_ID_TESTNET4;
  throw new Error('NETWORK_ID for ' + network + ' has not been chosen');
}

/**
 * AND THE SAME QUESTION BACKWARDS: which network is this id?
 *
 * A round contract names its network by ID, and the findability rule names it
 * by MARKER - "every bond funding transaction MUST also pay a dust output to
 * BOND_MARKER" (5A.2), one address per network. A census holding the id and
 * checking the marker of some other network is checking a fact about a chain
 * it is not on, and the markers differ, so it would accept a bond posted
 * somewhere else entirely.
 *
 * Null for an id this build does not know: a contract for a network nobody
 * here has genesis for is not a contract whose bonds can be found, and saying
 * so beats guessing regtest.
 */
export function networkOf(networkId) {
  if (!isBytes32(networkId)) return null;
  if (bytesEqual(NETWORK_ID_REGTEST, networkId)) return 'regtest';
  if (bytesEqual(NETWORK_ID_TESTNET4, networkId)) return 'testnet4';
  // PICK B (old-series.js): testnet4 under its id before genesis_series_start, for series 3cfbe516 alone
  if (isOldTestnet4Id(networkId)) return 'testnet4';
  return null;
}

/**
 * THE CONFIG THIS NETWORK STARTED ON, null for the same reason.
 *
 * Live core numbers: exposure 320 m, mouth 34 m, apron 22 m, front span 40 m,
 * T 0.25..1.5, rank 3/4, block 9000 ticks, node fee 2.00%, current heat.
 */
// RE-EXPORTED, NOT RE-DECLARED. `export const GENESIS_CONFIG_HASH = ...` here
// made a SECOND top-level binding of a name `genesis-ids.js` already owns, and
// the client bundler refuses that by design - it flattens the modules into one
// scope, so two top-level declarations of one name is two different values
// under one name for whoever reads it last. The build had been failing since
// the name arrived, which took the client's whole suite with it.
export { GENESIS_CONFIG_HASH } from './genesis-ids.js';

export function genesisConfigHash() {
  return GENESIS_CONFIG_HASH;
}

/**
 * The objection window's reference length: ten minutes, in milliseconds.
 *
 * Section 13A gives "reference: 10 minutes, contract-defined". A REFERENCE is
 * not a default: the number lives in the round contract the player signed, and
 * this is here so a round can be written with the figure the spec suggests
 * rather than one somebody remembered.
 */
export const OBJECTION_WINDOW_REFERENCE_MS = 600000n;

/**
 * THE OBJECTION WINDOW, FIXED (§13A, WINDOW-10-SPEC, RULED 2026-10-01 09:40): exactly 600 seconds of wall time from
 * the round's end as its contract fixes it. Not a contract choice, not blocks, not a range: a Round Contract whose
 * objection_window_W is anything else is invalid. It replaces the six-hour cap (MAX_OBJECTION_WINDOW_MS, withdrawn).
 */
export const OBJECTION_WINDOW_MS = 600_000n;
/**
 * §13A'S ONE EXCEPTION, HEAD-TO-HEAD ROUNDS (RULED 2026-11-10, kanban #1398): a head-to-head round's result is a pure function of two
 * signed commitments and two signed reveals, so its window is 60 s (`objection_window_h2h`), 5 s on a regtest; replayed games keep 600 s.
 * A contract may name one of these; which one its round may name is its game's kind, checked where the game is known (objectionWindowFits).
 */
export const OBJECTION_WINDOW_H2H_MS = 60_000n;
export const OBJECTION_WINDOW_H2H_REGTEST_MS = 5_000n;
/** A window some round may name: 600 s, or a head-to-head round's 60 s (5 s on a regtest). */
export const objectionWindowAllowed = (w) => w === OBJECTION_WINDOW_MS || w === OBJECTION_WINDOW_H2H_MS || w === OBJECTION_WINDOW_H2H_REGTEST_MS;
/**
 * The window a round of this kind may name: a replayed game exactly 600 s; a head-to-head game its short window (60 s, a regtest's 5 s) - or
 * 600 s, as every head-to-head round published before the ruling names. `regtest`: the contract names the regtest network.
 */
export function objectionWindowFits(w, { headToHead = false, regtest = false } = {}) {
  if (w === OBJECTION_WINDOW_MS) return { ok: true };
  if (!headToHead) return { ok: false, why: `that round's objection window is ${w} ms; a replayed game's is exactly ${OBJECTION_WINDOW_MS} ms (§13A)` };
  const short = regtest ? OBJECTION_WINDOW_H2H_REGTEST_MS : OBJECTION_WINDOW_H2H_MS;
  return w === short ? { ok: true } : { ok: false, why: `that round's objection window is ${w} ms; a head-to-head game's is ${short} ms or ${OBJECTION_WINDOW_MS} ms (§13A, kanban #1398)` };
}
/** The clock tolerance (§13A, RULED with WINDOW-10-SPEC): a seat signs FINAL at window close + 5 s, and counts a signed time only within 5 s of its own clock. */
export const FINAL_TOLERANCE_MS = 5_000n;

/**
 * WHICH CUSTODY CONSTRUCTION A ROUND USES. Section 23.6 says "The Round Contract names which construction it
 * uses", and it has one (the other it once named, a threshold-signed Lightning node, is withdrawn - RULED
 * 2026-09-22 22:59, below):
 *
 *   FEDERATION     V1. A Fedimint-class federation with the STAKE LOCK inside
 *                  it - LNv2's OutgoingContract, claimed by preimage and the
 *                  claim key, forfeited by the claim key to the refund key,
 *                  refunded after expiry, all enforced by the guardians'
 *                  consensus. Lightning only at the edges: deposits and
 *                  withdrawals through any of at least two gateways run by
 *                  different operators. No gateway holds a round's money.
 *
 * A round has to SAY which one it ran under: the residual differs by layer
 * (22: the settlement committee over a round's locks, and the guardians over
 * the federation - a halted federation freezes refunds), and a round settled
 * under one cannot be replayed as if it were the other.
 *
 * Naming a construction is not implementing one. The FEDERATION stake lock is
 * rehearsed on stock fedimintd 0.12.0 in arena-node/tools, but this field and
 * its byte do not bring custody into the node or the client.
 */

/**
 * THE CUSTODY FIELD HAS ONE VALUE (RULED 2026-09-22 22:59, §23.6):
 * "[the threshold-signed Lightning custody] does not exist, past rounds included, no decode-only value ... the custody field has
 * ONE value, FEDERATION, and no other value is defined, reserved, or kept for decoding. A round that
 * names anything else is invalid, PAST ROUNDS INCLUDED: a record from before this ruling that carries
 * the old value is not a round of this network and is neither decoded, replayed, settled, listed nor
 * counted; a node that holds such a record treats it as it treats bytes that do not parse."
 *
 * SO FEDERATION KEEPS BYTE 1, AND BYTE 0 IS NOT A VALUE. This is the whole of the wire design and it
 * follows from the ruling rather than from convenience: if FEDERATION were renumbered to 0 - the tidy
 * reading of "one value" - then every record written under the old byte 0 would DECODE, silently, as
 * FEDERATION. That is the one outcome the ruling forbids by name. Leaving 1 where it is makes the old
 * byte undefined, so those records do not parse, which is exactly what they are owed.
 *
 * `CUSTODY` is therefore sparse: index 0 is a hole, not a label. Nothing may fill it.
 */
export const CUSTODY = Object.freeze([undefined, 'FEDERATION']);
export const CUSTODY_VALUES = Object.freeze(['FEDERATION']);
export const custodyByte = (which) => {
  const at = CUSTODY.indexOf(which);
  if (at < 0 || which === undefined)
    throw new Error(`${which} is not a custody this network has: the one value is ${CUSTODY_VALUES.join(', ')}`);
  return at;
};
/** The name a custody byte carries, or null when the byte is not a value of this network. */
export const custodyName = (byte) => (byte === 1 ? 'FEDERATION' : null);

/**
 * HOW LONG A STAKE LOCK RUNS, in the federation's blocks: 144, one day (§23.1,
 * ruled 2026-09-11). It covers round + objection window + the settlement
 * transaction only - a forfeit stays redeemable after expiry, and after it the
 * player's key alone refunds, so delay is never loss.
 */
export const STAKE_EXPIRY_BLOCKS = 144;

/**
 * HOW FAR BELOW THE VERIFYING HEIGHT A LOCK'S OWN HEIGHT MAY BE, in the federation's blocks: 12
 * (§23.1 step 5, `stake_lock_freshness_blocks`, RULED 2026-09-24). A lock verified within 12
 * blocks of its creation still has at least 132 blocks - 22 hours on mainnet - to cover the round, the
 * objection window and the settlement transaction.
 */
export const STAKE_LOCK_FRESHNESS_BLOCKS = 12;

/**
 * THE SCORE'S UNIT: an integer count of 1e-5 points (2026-09-25: "Their product is the score, so the core's score
 * is that product"). The core's score is 1000 · E · T · C with each factor on a 1e-5 grid (core/src/rules/score.js,
 * SCORE_SCALE there is this number and core/test/score-scale.test.js pins the two together); a PlayerResult's u32 score
 * carries it as-is. A round contract's min_score is compared with it directly - multiplayer_p2p.md §18A.5, "score >=
 * min_score" - so min_score is in the same unit: the spec's reference value of 1 point is 100000.
 */
export const SCORE_SCALE = 100000;

/**
 * 2026.0.34 - A RUN WHOSE MARKS NAME GENESIS IS DECIDED (RULED 2026-11-26, kanban #3762 option (a)). Since #3567 a close replays a run only
 * through the inputs its last carried mark commits to; a mark naming GENESIS commits to none, so no seat signed and the round never settled
 * (an old cached client, or a modified one on purpose). From 34 such a run is what its marks commit to - a run that never started: FORFEIT,
 * score 0 (§15), signed over the canonical transcript like every other close. It changes what seats sign, so rounds below 34 keep today's
 * close byte for byte. (34 is in SUPPORTED_PROTOCOL_VERSIONS on 2.0 since kanban #3897.)
 */
export const GENESIS_RUN_VERSION = 34;
/** Whether a round of protocol version `v` decides a run with no committed inputs FORFEIT 0 at the close (kanban #3762). */
export const decidesGenesisRun = (v) => Number.isInteger(v) && v >= GENESIS_RUN_VERSION;
