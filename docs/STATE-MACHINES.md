# State machines

Every explicit and implicit state machine of Bitcoin Arena: its states, transition table, invariants and where its state is kept.
Implicit ones count as much as explicit ones: a status column, a nullable field that means "done", an in-memory map or set used as a
guard, a file on disk, a retry loop, an "already paid" check, browser storage.

**How this file was made.** Three audits read the code (kanban #1148-#1195 on 2026-11-06 morning; #1204 and #1210 that evening). Sections
1 to 10 are their state machine sections, by area (#1204) and by kind of path (#1210), merged without change; sections 11 and later come
from the audits after them, each named in its heading. Line numbers refer to the 2.0 line (worktree-health-199, 6e84fed99 for #1204,
14260fd20 for #1210, else the commit a section names) unless a section says 1.9 (interim-2026.1.9.17). They are those commits' numbers
and have moved since (checked 2026-12-14: the files named still exist, the line numbers no longer fit): find a machine by the function
and table names given. The findings - the invalid
states and transitions the code could reach - are kanban tickets, not this file: "State machine (area, severity): ..." on the board.

**Kept up to date by the release gate** (tools/release/state-machine-audit.md, kanban #1205): before every release the audit runs on the
release commit and brings this file up to date with it - new machines added, changed ones rewritten, removed ones deleted.

## Contents
1. [Rounds and settlement](#1-rounds-and-settlement)
2. [Markets, prices, items, seasons](#2-markets-prices-items-seasons)
3. [Reserves, funding, slashing, arbitration](#3-reserves-funding-slashing-arbitration)
4. [Federations, ballots, census, seating, duty](#4-federations-ballots-census-seating-duty)
5. [The player page and its wallet](#5-the-player-page-and-its-wallet)
6. [Installer, node lifecycle, and every state-changing door](#6-installer-node-lifecycle-and-every-state-changing-door)
7. [Money paths, end to end](#7-money-paths-end-to-end)
8. [Effects and their records (crash/restart)](#8-effects-and-their-records-crashrestart)
9. [Interleavings inside one process](#9-interleavings-inside-one-process)
10. [Decisions several seats must share](#10-decisions-several-seats-must-share)
11. [State the 2026-11-06 fixes introduced or changed](#11-state-the-2026-11-06-fixes-introduced-or-changed)
12. [The page, its storage and its frames](#12-the-page-its-storage-and-its-frames)
13. [State the 2026-11-10 audits (5, 6) introduced or changed](#13-state-the-2026-11-10-audits-5-6-introduced-or-changed)
14. [State audit 2026-11-12](#14-state-audit-2026-11-12)
15. [State audit 2026-11-12](#15-state-audit-2026-11-12)
15. [State audit 2026-11-12 (kanban #1489, base f64efd1bb)](#15-state-audit-2026-11-12-kanban-1489-base-f64efd1bb)
16. [Protocol 42: the pocket, slash claims, certified prices, activation (kanban #5152, base eb92e74d5b)](#16-protocol-42-the-pocket-slash-claims-certified-prices-activation-kanban-5152-base-eb92e74d5b)
17. [Seats: a settlement that can never land, a run read for a resume (kanban #1205)](#17-seats-a-settlement-that-can-never-land-a-run-read-for-a-resume-kanban-1205)
18. [State added or changed on 31 December 2026](#18-state-added-or-changed-on-31-december-2026)

## 1. Rounds and settlement

*From #1204, `settlement.md`.*

#### SM-1 The round's settlement row (`lock_settlements`)
Files: store.js:984; round.js:3031 `putLockSettlement` (INSERT OR REPLACE); settlement.js:124 `ROW_EDGES`, `settlementRowStep`, 2214 `#putRow` (the only writer).
States: none, SUBMITTING(txid), ACCEPTED(txid), REFUSED(txid).

| from | event | to | guard |
|---|---|---|---|
| none | own pass, intent before submit (2631) | SUBMITTING(T) | none |
| none / REFUSED / SUBMITTING(T') | `take()` of a signature over this seat's own rebuild (2131) | SUBMITTING(T) | FROST verify; protocol 27: refused while SUBMITTING/ACCEPTED on another txid (2105) |
| SUBMITTING | `recordSubmit` landed (2381) | ACCEPTED(T) | `verified` (payouts stored + locks gone, or Arena `locksSpent`) |
| SUBMITTING | refused, a history txid reads `in` (2397) | ACCEPTED(**T_other**) | `verified` |
| SUBMITTING | refused, every history txid `out` | REFUSED(T) | `checkedAll` |
| SUBMITTING | kept pass: `federationSaw` / history `in` (2540-2560) | ACCEPTED(T or **T_other**) | `verified` |
| REFUSED | `recover()` history `in` (2415-2421) | ACCEPTED(**T_other**) | `verified` |
| SUBMITTING(T) | own pass, new rebuild T' (2631) | SUBMITTING(T') | **none** (see SETTLEMENT-2) |
| ACCEPTED | anything | (no move) | final |

Invariants the code means to keep: ACCEPTED only on what the guardians hold; ACCEPTED is final; REFUSED only after every kept txid was asked.
Broken implicit invariant: "the row's txid = `lock_settlement_moves.txid` = the in-memory build's txid" (SETTLEMENT-1).

#### SM-2 Federation rows and late rows (`fed_lock_settlements`, `late_lock_settlements`)
store.js:1060, 1166; settlement.js:2236 `#putScoped`, 2323 `checkScoped`, 2347 `recordScopedSubmit`, 815 `settleLate`, 2671 `#settleFederations`.
They use the same edges as SM-1 through `settlementRowStep`. History is in `scoped_settlement_txids` (store.js:1136); moves are written per txid (`keepScopedMoves` 857, 2119, 2727).
The round counts as ACCEPTED once every federation row is ACCEPTED (round.js:3082 `settlementState`).

#### SM-3 Settlement txid history, moves and shares (implicit)
`lock_settlement_txids` (store.js:1086; round.js:3144 insert once, its signature filled in later), `lock_settlement_moves` (store.js:1075; round.js:3138, **INSERT OR REPLACE, one row per round**), `lock_settlement_shares` (round.js `putLockSettlementShares`, INSERT OR REPLACE).
Writers: `keepMoves` (settlement.js:2156), called from `take()` 2132 and from the own pass at 2630. The own pass writes before `#putRow` and does not look at the row.
Readers that pair "the row" with "the moves": `federationSaw` 2172 (falls back to history), `#goneStakes` own-claim check 1415, `indexRecovered` 2783, `lateMessage` 461-466, `lockAfterSettlement` 342, forfeit.js:304, 376-380, server.js:4303, 9012, 9700.

#### SM-4 The batch a protocol-27 scope stands on (`named_batches` / `named_batch_txids`)
store.js:1109, 1123; round.js:3189 `putNamedBatch`, 3218 `standNamedBatch`; settlement.js `namedBatchStep`, 1605 `#keepBatch`, 1628 `batchFor`, 1639 `#standBatch`.
none -> standing(T); standing(T) -> standing(T') only while the row is not SUBMITTING/ACCEPTED on another txid. A batch of another S is kept beside the standing one. When the row moves to T', the standing batch moves with it (`#standBatch` in `#putRow` and `#putScoped`).

#### SM-5 Lock fate (`lock_fates`, #1184)
store.js:1236; forfeit.js:142 `LOCK_FATE`, 143 `lockFateStep`, 163 `markLockFate`; round.js:2991 `putLockFate` (INSERT OR IGNORE, then read back).
none -> CLAIMING (settlement ack 1724, asker ack 1735, share 2083, take 2113) | RETURNING (forfeit share 470, take 519/526, combine 574). Both are final, and the other one is refused. If a store has no row, it falls back to `claimedOutpointsOf` (round.js:3002).
Stored per outpoint. It is never cleared.

#### SM-6 Gone stakes F' (#1146 A, #1183)
`gone_stakes` (store.js:1096; round.js:3161, INSERT OR IGNORE, never removed), memory `#suspectGone` (set at 2647, 1702 `peerSaysGone`, 977 NO_LOCK_HELD) and `#goneLocks`.
settlement.js:1406 `#goneStakes`: kept, so gone. If suspect and the lock is not stored or has <= GONE_MARGIN_BLOCKS left, it is gone unless it is in `own` (1415: the claims of `lock_settlement_moves`, **only when row.txid === moves.txid**). Once a lock is gone it is gone for good, and `planOf` applies it to every later rebuild, ACCEPTED rounds included.

#### SM-7 Send attempt (`winnings_sends`, `donation_sends`, `late_winnings_sends`, #1154/#1186)
store.js:360, 387, 1180; send-state.js `SEND`, `sendMove`; round.js:2466 `putSendPlan` (ON CONFLICT DO NOTHING), 2481 `markSend` (compare-and-set on `statesBefore`).

| from | to | where |
|---|---|---|
| (none) | PLANNED | propose 143, check 179, checkResend 465 |
| PLANNED | HELD / FUNDING / SENDING / PAID | sendAll 750; `paid` 728 (seat-signed preimage) |
| FUNDING | FUNDING / SENDING / PAID | sendAll (txid on disk before the submit) |
| SENDING | SENDING / PAID / REFUNDED | gateway answer; refund (c) |
| PLANNED attempt 0 | deleted | `dropPlannedSends` round.js:2512 (only while every row is PLANNED attempt 0); called from `dropIfStale` 245, `check` 238, planSends loop |

Derived: CONTRACT_FATE LIVE/EXPIRED/GONE/NEVER (winnings-send.js:382). It reads attempt 0's contract at `built.txid` (340) and counts GONE only when a row is ACCEPTED on that txid (392).

#### SM-8 Which send plan is kept (attempt 0) and the plan certificate
winnings-send.js:179 `check` (a lower `planKey` replaces the kept plan only from a seat, only while `replaceable` 256: no SUBMITTING/ACCEPTED, all PLANNED); 245 `dropIfStale` (guard: **only** "not ACCEPTED"); plan-taken.js (a threshold of signed acceptances); settlement.js:2944 `planAgreed`, 2974 `takeCertificate`. `planCertificates` lives only in memory (settlement.js:274), so GET /settle-taken forgets it on restart.

#### SM-9 Settle retry (`settle_retries`, #1186) and the other retry clocks
settle-retry.js `RETRY` WAITING/SETTLED/EXPIRED, `retryStep`; round.js:2963 `putSettleRetry` (compare-and-set); settlement.js:2451 `retryUnsettled`.
none|WAITING -> WAITING (tries+1, next_at_height = tip + retryBlocks) | SETTLED (row ACCEPTED) | EXPIRED (tip >= last stake-lock expiration + 6). SETTLED and EXPIRED are final.
These live only in memory: `#retriedAt`, `#retrying`, `#settling` (one settle per round in flight, 2510), the `confirmSoon` counter (60 per round per process, never reset, 3053), `retryPlan` (120), the settle-backoff map (settle-backoff.js).

#### SM-10 FROST/MuSig2 nonce pairs (memory)
settlement.js:277 `pairs`; commit 2029, share 2065; forfeit.js `pairs`, commit 436; winnings-send.js commit 506, share 532.
fresh -> committed -> listed (signed one list, spent) -> a fresh pair on the next commit. A restart loses every pair, which is safe. Commit and share of a settlement need a seat's signed ask (`#askRefusal`, 2033 and 2070). The ack door (1720) and the send-commit/send-share doors do not.

#### SM-11 Entry finality (#1173)
finality.js:180 `finalityStep`, 168 `PENDING_OBJECTION_MS`; round.js:3684 pending_objections, 3706 `putEntryFinal` (INSERT OR IGNORE); store.js:1149, 1157; server.js:410 `withPendingObjection`, 416 `objectionIntake`, 12013-12090 POST /objection; verify.js:1473-1509 one check in flight per entry (FIFO).
computed (null / PROVISIONALLY_FINAL / SUSPENDED / FINAL / VOID / FORFEIT) -> FINAL kept once (entry_finals). A pending objection that arrived before final_after holds SUSPENDED, but **only for 120 s after its arrival**. An objection that reaches an entry already kept FINAL is re-dated to final_after and counts as late. A restart deletes all pending rows (server.js:930).

#### SM-12 Forfeit and refused-lock return
forfeits (store.js:1210; round.js:2951 INSERT OR IGNORE); refused_locks (round.js:2360, POST /refused-lock server.js:10514). `Forfeit.message` (forfeit.js) derives the result again on every call: ENTRY_VOID, qualifier FINAL, nobody won (needs ACCEPTED plus `lockSettlementMoves`/shares), attested return (needs ACCEPTED plus moves), book return, refused round. `#signable` reads the lock fate first.

#### SM-13 Stake-secret release
stake-secret.js:138 `mayRelease` (derived: FINAL plus CLAIM, attested FINAL, §13B proof, no-quorum FORFEIT); 243 `answer` (only to a seat of the round, sealed); 275 `open` (own share, then held_shares from store.js:208 / round.js:1589, then peers; reconstructed value kept in memory `openedKept`). Once a share is released it cannot be taken back. Release does not read the lock fate.

#### SM-14 Settlement acks (`settlement_acks`)
store.js:1012; round.js `putSettlementAcks`: one row per (round, scope, txid), and a row with more acks replaces it. This is evidence for offences. It never decides settlement state.

#### SM-15 Stall book
stall-book.js:51 tables `stall_notes`, `stall_noted` (once per round and stage), `settle_passes` (round.js:2807, INSERT OR REPLACE per round/scope). RESULT/FINAL/SETTLEMENT due -> noted (final) -> signed note. SETTLEMENT means "the row is not ACCEPTED 2 h after final_after" (107-112).

#### SM-16 Held reads (memory)
held-read.js:25-62: `signed` (one answer per lock per epoch) and `asks` (12 per gateway per epoch). Both are dropped when the epoch moves on and on restart. A second read after a restart may sign a different blocksLeft. Harmless.

#### SM-17 Named-claim gate (memory)
named-claim-gate.js: yes is kept for good, no is asked again after `againMs`, and a gate not asked yet refuses while it asks. Nothing found.

#### SM-18 Caches
verify-kept.js (verdicts on fixed bytes; safe), kept-read.js (key and age; `forget` bumps a generation), stake-secret `mineKept`, tx-record.js `tx_steps` (INSERT OR REPLACE, pruned by age; diagnostics). None of these moves money.

## 2. Markets, prices, items, seasons

*From #1204, `markets.md`.*

#### SM-1 Order batch (BATCH) - node/order-batch.js
States ABSENT, DECLINED, SIGNED, CERTIFIED, VOID (93-101); read by `#state` 159-166 from market_batches / market_batch_declines / market_batch_voids; moved only by `#move` 174-190 (BEGIN IMMEDIATE, compare-and-set).

| from | event (door) | to | guard |
|---|---|---|---|
| ABSENT | POST /batch `accept` 372 | SIGNED | `#check` 325 (leader, cutoff within +interval / -maxLag, orders received before cutoff and close, sells within holdings), `#signGuard` 361 (no batch held above k, none below undecided, no item in another batch) |
| ABSENT | POST /batch-void-ask `voidAsk` 572 | DECLINED | `#askStands` 550 (round seat's signed ask over a set k's leader signed, k inside the book), now >= cutoff(k)+interval |
| ABSENT/DECLINED/SIGNED | POST /batch-certificate `certify` 431 | CERTIFIED | >= needed distinct seat signatures, same batch_id as held |
| ABSENT/DECLINED/SIGNED | POST /batch-void `applyVoid` 594 | VOID | needed distinct declines from seats that signed no set of k; refused once a set of k is certified; a signer's decline is kept as equivocation evidence (#3384) |
| CERTIFIED, VOID | - | terminal | |

Invariants: one set per (round,k); a seat signs upward only; an item is in one batch; VOID deletes the row and frees its items. Persisted: SQLite. Quorum intersection holds for every committee size receiptsNeeded knows (2/2, 5/7, 5/9, 2/3).

#### SM-2 Order / book event placement - node/order-batch.js
market_orders.batch / market_book_events.batch: NULL (unbatched) -> k (in batch k, `#store` 407) -> NULL again only on VOID (614-616). Tradable time = `received_ms` = max(lock verifiedMs) (`#syncTradable` 208). Invariant: an order with received_ms >= close is never batched (proposal 263, `#check` 347). Persisted.

#### SM-3 Sync read of other seats' certificates - node/order-batch.js 722-770
SYNC_STATE UNREAD -> KEPT (`#syncStep` 'kept', epoch unchanged) -> STALE (a certificate stored outside a read). In memory with per-seat cursors `#after` and the `ReplayGate` (refused orders, 10 min or forever). Restart = UNREAD (safe, costly). server.js `bookSyncedAtClose` 2377 (memory, once per round per process).

#### SM-4 Market outcome (MARKET_STATE) - proto/attested.js 278-321, node/game-market.js 108-147, node/round.js 3422-3451
| from | evidence / clock | to | guard |
|---|---|---|---|
| OPEN | first standing outcome received at t < D | ATTESTED (firstMs=t, finalAt=t+W) | evidence `receivedMs` < deadline D |
| OPEN | a held game VOID received < D | VOID (game) | |
| OPEN | now >= D, nothing received < D | VOID (deadline) | |
| ATTESTED | contradiction / game VOID received < min(finalAt, D) | VOID (dispute/game) | |
| ATTESTED | now >= finalAt | FINAL | |
| FINAL, VOID | - | terminal | casMarketState refuses (store triggers too) |

Evidence intake: POST /outcome `holdOutcome` server.js 716-744 (attestationTimely: after resolve time, before D), POST /game-outcome 10118 and the sweep (game-market.js `hold` 289-332: before D, after source end). Persisted: market_states (CAS), outcome_attestations, game_outcomes (INSERT OR IGNORE). All clocks are each seat's own (`receivedMs` = local now).

#### SM-5 Game-market sweep - node/game-market.js 406-459
In-memory `pending` map: new -> due (nextMs) -> retry every 30 s -> removed when any game_outcome is held, past D, or round gone. `fetched` source contracts (memory, 4096). Restart re-scans by rowid cursor from 0.

#### SM-6 Drawn attestor (protocol 21, kanban #630/#920) - node/drawn-attestor.js
Per round, in memory only: `samples` (40 min), `starts` (RISES rule opening value), `words` (round -> signed word or null, pruned to 512 at 122), `held` (Set). No word -> word signed once window end + 5 s passed (wordFor 85 / wordForSource 69) -> combined 5-of-7 -> `hold` (local intake + POST /outcome to peers) -> held. Restart: everything lost.

#### SM-7 Fixed attestor daemon - packages/arena-attestor/bin/arena-attestor.mjs
`samples` on disk (atomic tmp+rename, 54-60); `words`, `posted`, `noRound` in memory (63-69). Word signed once per round between window end+10 s and end+1 h (140); posting retried every 5 s to each seat sequentially, 8 s timeout each (160-170), until 200/201; no deadline awareness.

#### SM-8 Price feed - node/price-feed.js
Legacy (<5): per (round,k) LEGACY_SAMPLE_STATE SIGNED/HELD; `price_signed` written before the signature leaves (#stepSign 260), ends first-wins in `price_ends` (319-347). Protocol 5: `heard` readings per key (memory; ends k=0/kClose persisted with INSERT OR REPLACE 638), a key with two readings counts for none; sample = median of the counted readings once >= needed. RoundResult (`result` 376 / `#result5` 729): STATELESS - signed afresh on every GET /round-result over whatever readings are held then.

#### SM-9 Item purchase (PURCHASE_STATE) - node/item-purchase-seat.js 25-47, 70-125
(none) -claim (BEGIN IMMEDIATE)-> PENDING -federation checks-> KEPT; PENDING -drop-> (none); stale PENDING (10 min) taken over. After KEPT: reserve row, donation rows, gossip (server.js 9208-9212) - outside the state.

#### SM-10 Leaderboard winners (WINNERS) - node/leaderboard-freeze.js 42-55
OPEN -freeze (own read, after toMs+2h15m, INSERT OR IGNORE)-> FROZEN -plan (check passed; CAS)-> PLANNED (one list per payout; same list again ok). Callers reserve-payout.js 482 (bindWinners), 593, 820 (binds on a peer's PLANNED record), 952 (union). Persisted: leaderboard_winners.

#### SM-11 Season account a seat signs (implicit) - node/season-read.js 45-57, 108-140; proto/season.js 398-424
"Signable" = every entry's payoutMsat non-null (settlement ACCEPTED here). The signed account includes each entry's `player` = h2h identity proof (`putIdentity`, first wins) else the lobby name record's `identityPubkey` (lobby_names, newest `atMs` wins, round.js 2822) else the round key. Re-computed and re-signed on every GET /season-rounds. No terminal state: the account can change after it was signed.

#### SM-12 Nostr badges / results publication - node/nostr-badges.js, node/nostr-results.js
Rows nostr_badges / nostr_badge_defs / nostr_results: made -> (attempts, next_ms) retries -> published_ms set, or given up at maxAttempts. Week rows nostr_badge_weeks (awarded once, INSERT OR IGNORE); `boardNext` retry clock in memory. Award first-kept per (d, player, scope).

#### SM-13 Referral name - node/referral-names.js 18-50
Per site: newest (clamped) atMs wins, ties by record hash, one BEGIN IMMEDIATE step.

#### SM-14 Market earnings - node/market-earnings.js
lock_settlements ACCEPTED without market_earnings row -> row (game NULL = not a market, never looked at again). Cosmetic.

#### SM-15 Series pull / writer - node/series-pull.js, node/series-writer.js
`refusedAt` (memory, retry 5 min); writer `written` map and `broken` flag (memory, cleared by restart). Rounds themselves persisted via Round.open.

#### SM-16 App fetch / plugin install - node/app-fetch.js 95-129, node/plugin-package.js 58-102
App: absent -> cache filled (sha checked) -> staged `.fetching` -> renamed with marker. A moved pin removes the old copy before the fetch (113). Plugin: dir per game id, re-verified at load; removed = renamed `.removed-`. Both recover on restart.

#### SM-17 Grid publication (tool) - node/grid-build.js 91-128
fund -> sendrawtransaction -> announce/POST /series with retries; no record between broadcast and announcement (operator tool, re-runnable).

## 3. Reserves, funding, slashing, arbitration

*From #1204, `reserves.md`.*

#### SM-1 Reserve payout record (`reserve_payouts.state`)
Files: reserve-payout.js:79-100 (enum, PAYOUT_NEXT), 233-263 (`transition`, the one CAS write), 525-558 (`expireIfDue`), 784-860 (`learn`, `mayReplace`), 863-1170 (coordinator).
Persisted: SQLite `reserve_payouts` (one row per proposal / leaderboard id / move id), with `planned_at`, `attempt`, `submit_sig`, `refund_sig`.

| from | event | to | guard |
|---|---|---|---|
| none | own plan stands (`round`, :912) / commit opens (`commitHere`, :595) / signed record (`learn`) | PLANNED | turn holder (`mayOpen` :509), `planStands`, inputs not spent by another payout |
| none | coordinator finds no payer (:889) / signed SHORT (`learn` :789) | SHORT | `shortStands` recompute (signer seats only) |
| PLANNED | signed 5-of-7 tx kept before hand-in (`submit` :1080) | SUBMITTING | CAS |
| PLANNED | 12 blocks, all inputs unspent in federation (`expireIfDue` :555) | EXPIRED (inputs released) | port read |
| PLANNED/SUBMITTING | federation accepted (or output 0 held) | SENT (payout) / PAID (leaderboard) | `submit` :1089-1101 |
| SENT | contract expired (`advance` :1156) | REFUNDING -> REFUNDED | refund sig kept first |
| SENT | gateway preimage checks (`advance` :1161) | PAID | sha256(preimage) = paymentHash |
| PAID (move) | destination claim accepted (`claimMove` :1060) | CLAIMED | CAS |
| EXPIRED | next attempt plan | PLANNED (attempt+1) | `laterAttempt` |
| any non-terminal (via `learn`) | guardian-signed record | along PAYOUT_NEXT | `saidByGuardian` :679, `federationSays` :756, `planStands` only when this seat is a signer of `rec.plan.federation` (:817-821) |

Invariants: one record per proposal; an outpoint is held by at most one proposal (`reserve_payout_inputs` PK); terminal REFUNDED/SHORT/CLAIMED.

#### SM-2 Reserve input lock (`reserve_payout_inputs`)
reserve-payout.js:107, 225 (`spentBy`), 251-255 (insert inside `transition`), 250 (release on EXPIRED / new attempt).
States: free -> held(proposal) -> free (only by EXPIRED/replace of the same proposal). Keyed by outpoint string ONLY (no federation).
Consumers: `unspent(fed)` :275, server.js:1902-1908 `reserveHeldSats`, server.js:1953-1960 `moves()` (drained-federation amount), GET /reserves figures (server.js:1739).
Invariant assumed: only a real plan of the federation that holds an outpoint can hold it. Not enforced (RES-2).

#### SM-3 Reserve signing nonce pairs (memory)
reserve-payout.js:222 `pairs` Map `${planId}:${kind}` -> up to 8 pairs; pair: share null -> share set (list fixed) :612-647.
Lost on restart (safe: a fresh pair is drawn). Commit/share asks must be signed by a member of `guardians().get(fed).members` (`askStands` :488).

#### SM-4 Reserve committee and reserve key (derived + memory + DKG DB)
server.js:1675-1688 `reserveGuardians` (members = census entries whose advert names the federation in `guardianOf`, reserve-members.js:11-22);
server.js:1696-1721 `reserveKeyFor` (key kept per epoch, reserve-key-cache.js); server.js:1722-1735 `reserveRound` (DKG every 2 min);
arena-protocol/src/dkg.js:411-423 (combine needs a contribution from EVERY member).
States per federation: no members -> members(epoch E) -> DKG dealing -> key(E) kept -> (members change) -> key dropped (`dropMoved` :1725) -> DKG for E'.
Invariant assumed: members are the federation's real guardians. Not enforced (RES-1).

#### SM-5 E-cash exchange (`ecash_exchanges.state`)
ecash-exchange.js:25-32 enum, 56-67 CAS transition, 86-142 `step`, 145-170 `send`.
none -> receiving (row before reissue) -> taken | refused -> sending (pay amount named) -> paid. Key: sha256 of the trimmed e-cash STRING (:78).
Persisted: SQLite. Serialized by an in-process promise queue (:51, :79-80).
Only between federations on the seat's list (kanban #6747, exchange-federations.js: the reviewed list for its network, and ARENA_EXCHANGE_FEDERATIONS). A new exchange with another is refused 409 before a row or a join; a row whose notes of another are in is held (503) and kept.

#### SM-6 Funding payment row (`funding_payments`)
funding-book.js:47-73 (`fundingPaymentStep`: null -> FIXED -> CANCELLED; FIXED -> FIXED refix while nothing payable), 186-202 (CAS write), 203-238 (`payments`).
Tranche count = f(amount) since #1175 (:37). Persisted SQLite.

#### SM-7 Funding signal / vote outcome
funding-book.js:383-405 (`decide`: signal outcome written once, INSERT OR IGNORE `funding_outcomes`), 104-181 (`voteRound`: census once, blocks by hash, outcome once, reopened on reorg of the counted last block).
signalling -> passed | failed (never revisited). voting -> passed | failed (reopens only on reorg).

#### SM-8 Reserve alarm (`reserve_alarms`)
reserve-alarms.js:21-55 (`alarmStep`), 61-113. null|WITHDRAWN -> RAISED -> CONFIRMED (2 seated signers) ; RAISED|CONFIRMED -> WITHDRAWN (unbacked spend reorged).
Effects: deposits refused (`alarmRefusal` :121), liquidation halt source (liquidations.js:20-24), theft slashes. Persisted SQLite (server.js:5719-5724).

#### SM-9 Liquidation mirror (memory)
liquidations.js:20-25 halt sources (record, seats' halt proof, standing alarm); :25 `copies` Map fid -> signer -> newest spent-set copy, memory only, refilled by guardians every 10 min (server.js:6445-6460).

#### SM-10 Liquidation claims + arbiter payout (`claims` Map persisted by `save`; `v` state in the arbiter's state file)
liquidation-claims.js:29-64 `offer` (nonce -> claim, refused if claimed or in spent set), 71-101 `offerPending`, 104-126 `plan`, 144-235 `payOutLiquidation`:
none -> escrowTxid -> claimedMsat -> per batch notesPay ASKED -> PAID (paidNonces) ... -> after window remainderPay ASKED -> PAID (remainderTxid).
Inputs: tools/arbiter.mjs:426-441 `liquidationOf` (first seat that lists the federation; first spent-set copy any seat lists).

#### SM-11 Keyed payout (NONE -> ASKED -> PAID)
keyed-payout.js:14-60. ASKED (key + list) saved before the tool; retry reads `pay-sent` back; rejected -> next key `key#n`.
Used by slash-release-run.js:642-688, liquidation-escrow-run.js:381-436, arbiter.js:476-497, liquidation-claims.js:205, 224.

#### SM-12 Slash carrier output (`slash_carried`, `slash_margin_owed`, memory `carrying`)
slash-release-run.js:607-694 (`payOn`): {} -> claimedMsat -> pay ASKED -> paidTxid (+ margin owed written in one transaction :679-684). Re-entry guarded by the server's `carrying` flag (server.js:4643) and the per-tag Set.

#### SM-13 Liquidation escrow claim locks (`liq_claim_locks`) and carried outputs (`liq_carried`)
liquidation-escrow-run.js:42 CLAIM_LOCK free -> held -> carried; :327-354 lock taken synchronously before signing; :381-436 carry with keyedPay.

#### SM-14 Slash release send (`slash_release_sent`), fee coin (`slash_fee_coins`), census-key anchor
slash-release-run.js:49, 99 (none -> proposed -> sending -> sent); slash-start-run.js:31, 95 (none -> funding -> funded -> filing -> filed); census-key-run.js:48 (anchor none -> sending -> refused|sent). All persisted.

#### SM-15 Census-key signer session (memory)
census-sign.js:41-43, 87-98: none -> committed -> used, CAS; caps perDigest 4 / perKey 32 / total 256 / checking 16 (:31), sessions pruned after 10 min (:98). Door unauthenticated (server.js:12231).

#### SM-16 Arbiter MuSig2 session (memory)
arbiter.js:540-589: open -> signing -> closed; `allow` checked at nonce and partial. Policy tools/arbiter.mjs:411 (no open/handled proof against the node).

#### SM-17 Hold return (`hold_returns`)
hold-return.js:31-32, 142-160: none -> owed | kept | sent; owed -> kept | sent; kept and sent final. Persisted in round.db (server.js:4395).

#### SM-18 Donation gift (`donation_gifts`, txid UNIQUE) - donation-gift-seat.js:13-46: none -> kept (one txid one gift).
#### SM-19 Faucet book (tools/faucet.mjs:42-95) - serialized queue; grant row written before paying, removed on failure.
#### SM-20 Zap pending (zap-address.js:47-72) - pending (JSON file) -> receipt | expired; no cap on pending.

## 4. Federations, ballots, census, seating, duty

*From #1204, `federation.md`.*

#### Part A: founding, records, halts, update stage, retire, guardians, gateways

##### SM1 Founding phase (one founding, one seat)
Files: founding.js 50-53 (PHASE, NEXT, foundingStep), 63-212. Persisted: memory only. The own code is kept on disk in
`<guardian dir>/founding-code.json` (founding-seat.js 204-208, founding.js 124-142).

| from | event | to | guard |
|---|---|---|---|
| COLLECTING | every seated code held, own posted, addPeer for each, startDkg | DKG | founding.js 184-197; `added` set (in memory) stops a peer being added twice |
| COLLECTING | thresholdOf(seated) seated nodes' own seats say `federation: true` | RUNNING | federationSeen 101-108 (node must be seated; seat bound to its census endpoint in founding-seat.js 415-427) |
| DKG | own guardian `setup.done()` true | RUNNING | 152-153 |
| DKG | threshold of seated say so | RUNNING | 101-108 |
| COLLECTING, DKG | tip >= windowEnd | VOID | 156-160 |
| COLLECTING | no-shows past the alternates | VOID | 167-174 |
| RUNNING, VOID | anything | unchanged | foundingStep, 150 |

Side state: `codes` (first signed code per node wins, take 85-94), `noShows`, `seatedSince` (alternates seated at the tip of the advance
that replaced them, 176), `posted`, `started`, `refreshed` (one fresh setup per founding in postOwn, 133-138).
Invariants: RUNNING and VOID are final; a code counts only signed by its node under the trigger height's tag; a no-show is never seated again.

##### SM2 Founding seat: trigger, current founding, voided draws, fresh setup
Files: founding-seat.js 243-441; freshSetupStep 163-177; fileKeySet 180-192; node-start.js 129-145 (freshSetup re-reads the key files).
Persisted: `current`, `voided`, `capable`, `loads` in memory; foundings a fresh setup was asked for in `<guardian dir>.fresh-tried.json`
(server.js 5943).

| from | event | to | guard |
|---|---|---|---|
| no current | trigger t, beacon and census read | current = createFounding(t) | 356-408 |
| current (key k) | trigger key changes | new current | 356; a RUNNING founding keeps its trigger (343, 2.0 only) |
| draw k, no current | tip >= t.height + window | voided(k) | 347-350 (2.0 only) |
| current | founding VOID | voided(k) | 439 |
| current, via null | guardian now in setup, or freshWait | current rebuilt (codes re-read, phase reset) | 356 |
| named, no guardian in setup | GUARDIAN reading DOWN, not tried | tried(k) on disk, then guardian freshSetup | 383-399, freshSetupStep 170-177 |
| named | reading UNKNOWN | freshWait, asked again next tick | 391 |

Invariants: nothing set aside on an UNKNOWN reading; tried is written before the guardian is touched; freshSetup refuses when key files exist.

##### SM3 Federation record kept per federation (one seat)
Files: federation-records.js recordStep 102-111, keep 170-187, gather 627-702, mirror 738-784, restore 705-736, mySignature 606-624,
mySignatureWithGone 811-872. Persisted: `store.save` (newest per federation) and `store.saveAt` (per height); `kept`, `draining`, `halted`,
`history` in memory (160-167). Doors: GET /federation-record server.js 11515-11539 (no auth), GET /federations 11803, GET
/federation-records-at 11792.

Status derived from the signed body: OPEN / DRAINING / CRITICAL / HALTED / CLOSED (arena-protocol federation-record.js statusFor 47-53;
7 guardians: 7 seated OPEN, 6 DRAINING, 5 CRITICAL, <5 HALTED; threshold 5).

| kept | next (verified at threshold) | from | result | guard |
|---|---|---|---|---|
| none | any | any | taken | recordStep 103 |
| height h | height < h | any | refused (still into history) | 104, 178 |
| height h | height > h | any | taken | 105 |
| CLOSED at h | not CLOSED at h | any | refused | 106 |
| X at h | worse at h | mirror | refused | 107-108 |
| X at h | better or equal at h | mirror | taken | 109 |
| X at h | anything at h | gather, restore | taken | 109 |

Side effects of a take: `draining` set for DRAINING/CRITICAL/CLOSED/HALTED else cleared (182); `halted` keeps the lowest height of the
current HALTED run and is cleared by any non-HALTED take (183-185).
Gather is a two-ask protocol: ask 1 every guardian signs the plain body (no one gone) for anyone (mySignature 606-624); ask 2 the body with
gone named, each gone entry checked by the signer (mySignatureWithGone 811-872, the #1157 fix). A failed gather falls back to mirror (896).
Invariants (intended): CLOSED final at its height; no gone without a proof each signer checks; height only grows.

##### SM4 Halt clock and halt proof (one seat)
Files: halts.js clockStep 54-65, observe 91-124, take 127-135, proofOf 138-151; arena-protocol halt-proof.js haltProof 63-101.
Persisted: `<store>.halts.json` (observations, newest height per observer and federation; `seen` per federation) - server.js 5854-5856.
Door: POST /halt-observations server.js 11814-11819 (any active census seat's signed observation).

| clock (seen) | event | to | guard |
|---|---|---|---|
| none | pass | { session: reading or 0, firstHeight: tip } | 56 |
| S | reading > S | { reading, tip } | 57 |
| S, old rule | reading != S | { reading, tip } | 57 |
| S, never heard | no reading, need-1 peers name > S | { that session, same firstHeight } | 60-63 |
| S | tip - firstHeight >= abandon_blocks | signs observation at S, posts it | 113-119 |

Proof: >= haltQuorum observations at one session S each spanning abandon_blocks (halt-proof.js 74-89); void if `laterSession > S`
(91-92); halts.js passes this seat's own session as laterSession only when every kept observation is below it (146); void if this
seat's reading this pass is below S (149, #1158). Observations never expire.

##### SM5 Update stage per fellow guardian (2.0 only)
Files: update-stage.js FELLOW 31-38, fellowStep 60-68, stageDecision 79-104, createStageBook 107-121; doors GET /release and GET
/update-stage server.js 7081-7116. Persisted: table `update_stage_seen (node, version, since_ms)`.

| fellow | reading this ask | to | row kept |
|---|---|---|---|
| any | none / unsigned / wrong nonce | SILENT (on trial) | deleted |
| any | signed, other version | ELSEWHERE | deleted |
| any | signed, on V, healthy false | TRIAL | deleted |
| any | signed, on V, healthy | TRIAL until now - max(since, startedAt) >= 1 h, then PROVEN | { V, since } |

Go when onTrial + waitingBefore < f (node-key order among ELSEWHERE). `healthy` is the fellow's own `fetch('http://127.0.0.1:<apiPort>/')`
answering at all (server.js 7082-7085).

##### SM6 Retiring an empty federation
Files: federation-retire.js 47-56 (retire book), server.js 5717 (`<store>.retire.json`), 5806 (retiringOf), 5809-5825 (timer), 8038-8063
(owner door). 1.9: server.js 4782, 4786-4800, 6873-6895. Persisted: retire.json; guardian dir renamed by node-start.js retire 110-120.

| from | event | to | guard |
|---|---|---|---|
| none | owner POST /owner/federation/retire, typed RETIRE | consented | audit holdsNothing and record reserve 0, at that moment only (8053-8060) |
| consented | own gathers / signs | this seat builds the body CLOSED | retiringOf (federation-records.js bodyFor, closed: true) |
| consented | record CLOSED, no successor, threshold of guardian seats list it CLOSED | guardian dir set aside, setup guardian started; book `retiredAtMs` | 5813-5822 |

No revoke, no expiry, no re-audit.

##### SM7 Guardian RAM snapshots and restore
Files: guardian-ram.js ramRestore 42-82, takeClean 84-90, ramGroupSnapshot 141-178, ramFinal 180. Persisted: `<data>/ram-snaps/` (snap-*,
`current` symlink, `clean` marker), RAM dir under /dev/shm.
States: on disk -> in RAM (first snapshot = disk copy); running (group snapshot each minute, all frozen together or none written);
clean stop (ramFinal writes `clean`); restore: clean (marker matches) | unclean (any other snapshot) | fresh (never snapshotted) | refused
(no RAM, no snapshot). The clean marker is removed at every start (84-90). No finding.

##### SM8 Guardian recovery after an unclean restore
Files: guardian-recover.js decideGroup 136-167, ramRecover 223-269, decide 303-334, latecomer 341-356. Persisted: `<RAM base>/recover/<fed>/`
(peer-<id>.json, verdict.json, decide.lock dir).
Verdicts: consistent | repair (drop 0x05+0x01 on the top, behind ones lone) | lone (wait for a peer past its session, then start) |
unchecked | refuse. Lock: mkdir decide.lock, stolen after verdictWaitMs. loneWait takes the highest single peer answer (173-184), but a timeout
starts the guardian anyway (268), so a lying peer changes nothing a timeout would not. No finding.

##### SM9 Gateway watch per federation (a guardian)
Files: gateway-watch.js 48-58 (epochs, volumes, cursor, seatedBy), probeOnce 104-157, view 159-244. Persisted: tables gateway_probes and
gateway_state (server.js 5986, 5999). Epoch rows kept 2 epochs, seatedBy 4; the volume cursor and the volumes saved together (155), so a
crash between them re-reads, never double-credits. Probes are timer-only (server.js 6052-6060). No finding.

##### SM10 Founding pressure reading (2.0 only)
Files: founding-pressure.js 36-82. Persisted: `answers` per trigger height, in memory. States per trigger height: unknown -> B*_net | null
(cached) ; or throws ("not yet") while a record handed in cannot be checked for want of the census at its height (70). Records are taken
from every reachable seat's GET /federation-records-at (43-51), unbounded per seat.

##### SM11 Small derived states (no finding)
- federation-endpoints.js createEndpointsOf 69-92: per federation endpoints cached 10 min (1 min on a miss); local client.json first, else
  the first guardian that answers client_config.
- opening-federation.js 10-16: the federation a new round opens on = lowest load among records with status OPEN (reads SM3).
- pegin-check.js peginVerdict 36-59: mismatch | waiting | credited | unchecked, pure.
- guardian-probe.js guardianAnswers 56-69: ours / not ours / no answer, pure (password-checked).


#### Part B: ballot, census, seating, presence, absences, heartbeat

##### B1. Config proposal (ballot) - proposals.js, ballot-tally.js
States: COUNTING | PASSED | FAILED | ORPHANED (`PROPOSAL_STATE`, proposals.js:38). Persisted: `ballot_proposals(id, json)` (server.js:1473-1475, INSERT OR REPLACE per row, never DELETE). In memory: `held` Map (proposals.js:48), tally's `open` / `votesByHeight` / `hashByHeight` caches (ballot-tally.js:76-79).

| from | event | to | guard |
|---|---|---|---|
| (none) | POST /proposal or peer pull, `add` | COUNTING | deposit in the named block of this chain (main.js:466-472, `confirmations >= 1`), `proposalStands`, history known (else 503) (proposals.js:80-131) |
| COUNTING | pass: phase read, last voting block `depth` deep | PASSED / FAILED | `transition` CAS on state (proposals.js:59-78), anchor = hash of last voting block (ballot-tally.js:237-241) |
| PASSED/FAILED | anchor hash differs, publication block same | COUNTING | `undecide` (ballot-tally.js:162-163) |
| any but ORPHANED | publication block differs | ORPHANED | `orphan` (ballot-tally.js:160-161) |
| ORPHANED | publication block same again | COUNTING | `restore` (ballot-tally.js:153-154) |
| ORPHANED | posted again from another block | COUNTING | `add` re-checks, `transition(ORPHANED->COUNTING, record)` (proposals.js:124-127) |
| COUNTING (open) | last-read block hash differs / is above the tip | COUNTING, votes re-read | `open.delete` (ballot-tally.js:155-158) |

Invariants: an RPC error never moves state (chainHashReader throws, pass skipped: ballot-tally.js:48-55, 187-190); store write precedes memory (proposals.js:50-53); a decided proposal is not re-tallied; invalid-on-face proposals (#1196) never counted. The #1152 fix (three answers, never delete, peer pull, min depth) is present and correct on 2.0; see FED-B5 for one cache gap it left.

##### B2. Census cache (roster) - roster.js, main.js
States per (series-or-census key, view start, census height): absent -> derived (memory `this.censuses`, roster.js:257, 619) -> stored (`census_kept`, roster.js:151-155) ; refusals memoised per block object in `REFUSED_AT_BLOCK` (roster.js:132, 609-612). main.js `chainCensusKept` (main.js:400-429) keys by height AND block hash.

| from | event | to | guard |
|---|---|---|---|
| absent | censusFor, derivation matches the round's root (or root less a held absent claim) | derived + stored | root compare (roster.js:592-621) |
| absent | derivation does not match | refused (memoised per block object) | not memoised while the absent claim is "not yet" (roster.js:610) |
| derived | any later ask with the same memory key | derived (returned as is) | non-series: root compare against kept root; series: none (roster.js:543-553) |
| stored | restart, ask | derived | store key carries the census block hash (#786, roster.js:564-570) |

Invariant intended (#786): a census kept on a branch the chain left is never served again. Holds for the store and main.js, not for the memory key (FED-B2).

##### B3. Reserve seating - seating-agent.js
States per (round, role): no PRESENTs -> PRESENTs held (`seat_presents`) -> own signature (`seat_signed`, one row, may be replaced by a justified second signature #738) + `seat_sigs` (every signature by seating id) + `seat_seen` -> certificate (`seat_certs`, first wins, INSERT OR IGNORE: seating-agent.js:207) | equivocation (`seat_equivocations`: 199). In memory: `certs`, `seatings`, `starts`, `tables`, `resting`/`failing` (peer backoff), `reseats`.

| from | event | to | guard |
|---|---|---|---|
| none | POST /present, own PRESENT | PRESENT held | verifyPresent, window, drawn or left out (seating-agent.js:340-365) |
| PRESENTs | seating_close tick, seated | own signature | no cert, no `seat_signed` row, `presignMine` (seating-agent.js:682-692, 698-720) |
| PRESENTs (fewer than the threshold at seating_close) | tick after seating_close, before the start and entry close | late first signature: the leading list (#4891 rule 2), else the seating of the PRESENTs read late | no cert, no `seat_signed` row (`shortAtClose`, `signLateFirst`, #5854); no path signs a seating below the threshold (`signSeatingOf`); after a late own seating one #4891 switch is still allowed |
| own signature S | a member signed T not before S | own signature S' | canNeverStand + ordered rule + justification (seating-agent.js:747-812) |
| own signature S (protocol 22 on) | seating_close + 75 s, and of a member of S no signature, or none with a SEEN, is held in a form a certificate can carry | own signature S' without it, the next reserve in | canNeverStand + resignPastSilent, justified by this seat's own SEEN (#1332, #6174) |
| signatures | all seated signed one seating | certificate | before entry close (`certify`); keepCert, second differing cert -> equivocation |
| any, entry close past | a tick, a peer's signatures | unchanged: no seating is signed and no certificate made | `closed`, read right before the signature (#5211) |
| no certificate, entry close past | a peer's certificate (POST /seating, batch answer, table ask) | certificate, taken and never signed | a later round of its table is open (`lastRoundOf`), or the round was entered under it (next row); else refused and asked for (#5211). The price: where three seats of seven were away across the close, or two stay silent, a seat that missed the round's certificate cannot take it after the close, because five other seats must name that seating; the round is then not played, its stakes go back, and the seat is back for the table's next round. Its own signature over the seating does not count as one of the five: "I agreed to it" is not "it stood" |
| certificate refused after entry close | ask beside the tick: at once, again after 60 s doubled up to 30 min, until 24 h after the last entry close; 4 rounds at a time (`askEntry`); a restart asks on (`seat_entry_asks`), after the pause it had reached, a table's rounds are read from both ends, 8 an ask; at most 512 at once, half of them for posted certificates; 4 ids tried an ask, the next ones at each | entry held, then the certificate | `receiptsNeeded` of the seats it seats name that seating at GET /seating and list one entry of a round it covers; the entry comes through `takeAcceptedEntry` (#5216) |
| certificate held, the last entry close it seats past | another complete seating | the one held stays, unless the round was entered under the other one alone | as above; while a later round of its table is open the next row decides (#5211) |
| certificate (protocol 22) | another complete seating, or a copy with a step not held yet, the seating it leaves held or not (POST /seating, batch answer) | the seating that stands by all signatures in the certificates held stays in or moves to `seat_certs`, the others go to `seat_copies`, with at most 3 more copies of a seating a member signed again and again; a signature that would make a certificate larger than a page reads, with keys of no node of the round in it, stays in the copy it came in, and one this seat gathered itself, which came in no copy, does not count (#6477, #6617) | it verifies; more than half of the shared members stepped there and not back, else the #738 order, else the lower list hash (`seatingStanding`); a round that took entries keeps its seating (#2083) |
| two seatings held | confirm read | every held certificate handed to each seat that answered, once per state of what is held, at most 8 tries, each after twice the wait of the one before (10 s first): again after no answer, 429 (over its budget) or 425 (it has no draw or no holds of the round yet) (`handOn`, #6477) | the seat did not show that certificate itself and is not resting; the seat reads on while a drawn seat gave no answer or did not take them; a seat that could not judge one reads again once it can |

Invariant: no seat signs one seating twice (checked against `seat_sigs`: seating-agent.js:700-704). The three writes of one signature (`seat_signed` 706, `seat_sigs` 709, `seat_seen` 715) are separate statements (FED-B6).

##### B4. Presence book / absent claims - presence-book.js
States per census root: no claim -> claim held (`absent_claims`, INSERT OR REPLACE: presence-book.js:418) ; proofs `presence_proofs` / `presence_certs` (INSERT OR IGNORE), heartbeat certs `hb_certs` (bigger replaces smaller: 341-348).

| from | event | to | guard |
|---|---|---|---|
| none / held | POST /absent (server.js:11665-11668, no auth), fetchClaim from a peer (server.js:2677-2682), own posting (2767) | held (replaced) | well-formedness only (presence-book.js:386-420) |
| held | roster censusFor of a 22 round | census less absent, or refusal memoised per block | root less claim nodes = round's root, proofs checked (roster.js:470-492) |

Invariant intended: absence only with proof (threshold-signed certificates). The claim slot itself is last-writer-wins and unauthenticated (FED-B3).

##### B5. Absences, departure notices, emergency requests - absences.js, absence-producer.js
Per (fid, peer, attester): newest attestation; per (fid, peer): ONE departure notice, newest `postedAt` wins (absences.js:78-87); per node: earliest emergency request (92-101). Cap `max = 4096` per map. Persisted as one JSON file `<db>.held-absences.json` (server.js:667-673, `writeFileSync`, rewritten whole on every offer). Producer: `lastSeen` / `lastSigned` per peer id, JSON state file (server.js:6373-6374).

| from | event | to | guard |
|---|---|---|---|
| none / older | POST /absence (server.js:11567-11571), own producer | attestation held | signed by its attester (any key) |
| none / older notice | POST /departure (server.js:11607-11611), own Leave (7663) | notice held for (fid, peer) | signed by the node key the notice itself names (absences.js:79), newer postedAt |
| none / later | POST /emergency-departure (takeEmergency, server.js:2831-2848) | request held | advert names the emergency key, fresh (emergencyDepartureStands) |
| notice held | record gathering at leave_after (federation-records.js:668, 678) | gone row DEPARTED | departureFor -> departureStands (node key must be the record's) |
| attestations 2f+1, abandon_blocks | record gathering | gone row ABANDONED (slashable on 2.0: arbiter.js:379-389) | abandonmentProof |

Invariant intended: a guardian that gave notice is DEPARTED, never ABANDONED, its bond untouched (§23A.5 "Leaving is legitimate"). Broken by FED-B1.

##### B6. Heartbeat slots - heartbeat-agent.js
Per (round, slot): beats (`hb_beats`, first per node) -> own HEARD (`hb_heard`, first per member, signed once after close) -> certificate (`hb_certs`, replaced by one with more signers). In memory: `sent` (beat once per process), `heardOut` (resend once). A restart before close can sign a second HEARTBEAT (different bytes, harmless: INSERT OR IGNORE at members). No finding.

##### B7. Others (derived, no transitions worth a table)
`standing.js` (entry standing recomputed per read from finality and settlement rows), `node-standing.js`, `uptime.js` (`uptime_spans`, owner page only), `seatings.js` (missed-in-a-row counter, owner page), `source-ballot.js` (stateless steps; the page holds the deposit txid), `approved-sets.js` (publisher tool's kept tally; replaced by the last answer of one local seat).


#### Part C: duty, adverts, owner and operator doors

##### SM-C1 Day posting (one per item and day slot, primary or backup)
Files: `duty-day.js` createDayDuty 206-647; `duty-guard.js` dayDueCapped 272, postingVerdict 204, dayVerdict 224; protocol `duty.js` dayPostDue 130, backupPostDue 169.
States: NOT_DUE -> DUE -> PUBLISHED (kept file, verdict pending/unconfirmed) -> {published, beacon, seats, drawn} | DEAD; day verdict none | pending | drawable | dead.

| from | event | to | guard |
|---|---|---|---|
| NOT_DUE | clock reaches rank's hour | DUE | `posted` false (620-623), rank <= cap (625), order read, mempool read (604-608) |
| DUE | `publish` returns | PUBLISHED | canPay (632); file written by `keep(k)` 284 after the broadcast |
| PUBLISHED | judge each pass | stage update | postingVerdict 400; reorg of census block -> DEAD 387 |
| PUBLISHED | wallet confirmations < 0 | DEAD | 398-399 |
| any | marker of the day that counts | posted=true | `marks.some(m.counts ...)` 620 (#1168) |

Invariants: one primary per day per item network-wide; "posted" read only from markers that count (OWN/DUTY/TRUSTED) or this node's own wallet tx (621-623).
Persisted: `<dir>/<item>-<slot>.json` and `-e<n>.json` (keep 234), `status-<item>.json` (570). Memory: `seen.mine`, `censusAt`, `poolSeen`, `creatorOfTx`.

##### SM-C2 Marker standing (MARKER, derived each pass, #1168)
Files: `duty-day.js` 50-74 (markerStanding 67), creatorOfMarker 237-245, standingOf 247-258, look 600-605; `duty-poster.js` creatorOf 318-326; `server.js` announcedCreatorOf 12795.
States: OWN | DUTY | TRUSTED | UNREAD | FOREIGN.

| input | to | guard |
|---|---|---|
| txid in kept files / replaced / seen.mine | OWN | 235 |
| some ARNS id in the tx has a held or announced line whose creator is in the day's order | DUTY | 240-243, 72 |
| creator in ARENA_DUTY_CREATORS | TRUSTED | 70 |
| no creator / no order | UNREAD | 69, 71 |
| creator outside both | FOREIGN | 72 |

Invariant intended: only a duty poster's posting counts. Persisted: nothing (recomputed); `creatorOfTx` (txid -> creator) memory only, never invalidated. NOT bound: the marker's tx to the series' publication, the series' game to the marker's item, the series' day to the marker's slot (see FED-C1).

##### SM-C3 Fee raise of a posting (BUMP, #1168)
Files: `duty-day.js` BUMP 83-95, settleBump 373-380, judge 404-411, look 584-585.

| from | event | to | guard |
|---|---|---|---|
| NONE | unconfirmed, mtp >= committee - 3 h | ASKED (file written) | 404-406 |
| ASKED | bumpfee answers | DONE + new txid, replaced[] (file written) | 408, 411 |
| ASKED | bumpfee throws | DONE, txid unchanged | 409 |
| ASKED (at start) | wallet `replaced_by_txid` | DONE + that txid | 376-377 |
| ASKED (at start) | no replaced_by_txid OR the RPC threw | NONE | 376 `catch { by = null }`, 378 |

Invariant intended: the posting's file always names the transaction the wallet holds. Persisted: `k.bump`, `k.bumped`, `k.replaced` in the kept file. See FED-C2 for the two error edges.

##### SM-C4 Re-announce and keep-alive of a posting (#1126)
Files: `duty-day.js` reannounce 431-445, keepAlive 451-489, postKept 333-349.
States per posting: announcedTxid == txid (done) | announce {txid, tries<=6, atMs}; posted [{took, of}] + postedAtMs; lastSent (memory).
Guards: not dead, day not over, every 10 min (DUTY_RESEND_EVERY_MS), lines posted only once the posting's own txid is in a block (338).
Persisted: kept file; `lastSent`/`inFlight` memory only (a restart sends at once - harmless).

##### SM-C5 Emergency grid of a day
Files: `duty-day.js` watch 495-569; `duty-guard.js` emergencyDue 239-255, foreignConfirmed 50.
Inputs: own emergency postings not dead + foreign counting emergency markers (516), in flight (517-518), confirmedAny (521-522).
Transitions: not due -> due (dead / nothing posted in duty hours / not drawable by start-4 h or committee+4 h / no confirmed rounds by start-8 h) -> waits rank*20 min (`dueSince` memory 530) -> published (`-e<n>.json`). Blocked by: day over, in flight, emergencies >= 3.
Invariant: at most 3 emergency grids per app per day, counted from markers that count (#1168).

##### SM-C6 Duty poster engine and wallet (duty-poster.js)
Files: `duty-poster.js` 154-436. States: setting off|on|auto x wallet canPay (readWallet 169-176, on 178, canPay 179); engines per game/role (memory); chainView cached by best hash (183-193); `creators` map rebuilt when held count changes (319-324).
Guard: auto posts only with a payable wallet. Persisted: nothing beyond SM-C1 files.

##### SM-C7 Announced grids (POST /expected)
Files: `server.js` announceGrid 6074-6098, door 7174-7178, expectedEntries 6100-6110, pendingRead 6178-6200; 1.9 5021-5042, door 6052.
States per series id: absent -> announced {creator, publication.txid} -> (ON CONFLICT) re-announced with another publication -> gone after lastClose.
Guards: creator signature over series id (6080-6081), the tx bytes carry the series' ARNS output (6083-6084). Not guarded: who posts, whether the tx is valid, signed, broadcast or the same one as before (FED-C5).
Persisted: `expected_grids` table + `announced` Map.

##### SM-C8 Owner (owner.js)
Files: `owner.js` createOwner 70-171; `owner-leave.js` takesRound 42; doors `server.js` 7302-8215.
States: UNOWNED(code) -> OWNED -> LEAVING <-> OWNED; settings sub-state.

| from | event | to | guard |
|---|---|---|---|
| UNOWNED | POST /owner/claim with the log's code | OWNED | 118-129: signature, code, 409 if owned |
| OWNED | signed leave | LEAVING(atMs) | authorize 163-169; idempotent (135) |
| LEAVING | signed stay | OWNED | 142-147 |
| OWNED | any signed action | action | authorize: signature, +-120 s, `used` replay set (73, memory) |

Invariants: one owner; every POST door under /owner/ except claim calls `owner.authorize` (checked: 7612-8215). Persisted: owner file (store.write); replay set `used` in memory only (a restart forgets it for the 120 s window - feeds FED-C4).

##### SM-C9 Operator tokens (operator-tokens.js)
Files: `operator-tokens.js` 33-79; first() called at start `server.js` 945 (1.9 869); door `server.js` 7266-7300.
States: list of {id, hash, scopes}; [] -> (start) pairing token minted -> minted/revoked by owner signature (7612-7621).
Invariant intended: a token exists only if the owner minted it or at first start. Conflated: an empty list after revoke-all reads as "first start" (71) (FED-C7). Fixed by kanban #2548: the file keeps `paired`, see section 15.
Persisted: token file (store.write), pairing file 0600 + log line.

##### SM-C10 Own advertisement (advert-self.js)
Files: `advert-self.js` ownAdvertDue 50-69, advertSelfOnce 96-136, createAdvertSelf 155-182; `server.js` 6401-6442.
States: current | due -> read (lastRead, memory) -> posted (`.advert-self.json` {txid, want, atMs}) -> census takes it 6 deep.
Guards: same `want` within 6 h (52-53); a recorded update still in the mempool (99); a scan lock file per bitcoind (76-88).
Persisted: `.advert-self.json` written AFTER the worker broadcast (178) (FED-C6); lock file.

##### SM-C11 Address book (address-book.js)
Files: `address-book.js` take 17-26, own 28-34; protocol `address-announcement.js` 38-51.
States per node: none -> newest {endpoint, atMs}. Guards: node signature, atMs <= now + ADDRESS_FUTURE_MS (43), strictly newer wins (51). Persisted: `address_announcements`. No finding.

##### SM-C12 Window chain header view (tip-view.js)
Files: `tip-view.js` 23-57; used as `round.chainView` (`server.js` 1064, `main.js` 659).
States: pending -> view {firstHeight, headers}; a block that does not link drops 12 and re-reads (38-43).
Invariant gap (no finding): a reorg that keeps or lowers the height is not seen until a block above the held tip arrives (loop 36 does not run when `tip <= held tip`). The evidence it feeds now decides by `seen_ms` (round.js markCounts 2688-2693), so the stale tip hash is cosmetic there.

##### SM-C13 Beacon source (beacon-source.js)
Files: `beacon-source.js` 41-136. States per (committeeTime, depth): unread -> reading -> held; held -> dropped when the window shows another hash at its height (121-127), re-checked every 30 s. Memory only. No finding.

##### SM-C14 Publication wait (publication-wait.js)
Files: `publication-wait.js` awaitPublishedBeacon 40-94. Loop state (memory): current txid, rate, bumpedAt; -> ok (beacon above publication) | dead (beacon at/before publication) | throw after maxLooks. Fee raised only after a block that took other txs. No finding.

##### SM-C15 Spent-set copy (spent-set-producer.js)
Files: `spent-set-producer.js` 33-69; timer `server.js` 6445-6458 (halted federations only). Stateless: nonces read, then session_count, signed as session-1. The two reads are not atomic, but run only for halted federations, where no session completes in between. No finding.

##### SM-C16 Service at-boot settings (service-settings.js, service-control.js)
`service_settings` (id, at_boot), default on (11); setAtBoot only for OWN_SERVICES (12-13); doors `/owner/service(s)` authorized (7809-7900). No finding.

## 5. The player page and its wallet

*From #1204, `client.md`.*

#### SM-C1 E-cash in flight: merge and exchange records (kanban #1149 fix)
Files (2.0 @ 6e84fed99): `packages/arena-client/src/ecash-transfer.js` (edges 30-38, step 43-51, CAS move 70-81, sendKeptEcash 151-171, recoverEcashIntent 174-184, receiveKeptEcash 193-225, advanceEcashExchange 243-283, exchangeEcashInto 290-319, resumeEcashExchanges 322-337); lock client `lock-client/src/lib.rs` sendAllEcash 828-844, sendEcash 847-857, sentEcash 862-878, receiveEcash 924-940; drivers `src/arena-ui/index.html` merge receiveKeptPass 7889-7928, mergeOne/take 7954-7995, handover 7660-7666, exchange ARENA_EXCHANGE_INTO 5122-5156, ARENA_PREPARE_FUNDS 5158-5183 (called from the lobby paint, 8708).
Persisted: localStorage `arena.ecash.pending.<fed16>.<ms>.<from>` (merge), `arena.ecash.exchange.<ms>.<i>` (exchange), one JSON record each `{v:3,state,...}`; the bearer string also in the sending wallet's operation log tagged `{arena_intent: key}` (2.0 lock client only). Seat side: `ecash_exchanges` table (packages/arena-node/src/ecash-exchange.js 25-31, #1160).

| from | event | guard | to |
|---|---|---|---|
| none | intent written (putRoomy) | key absent (CAS vs null) | intent |
| intent | wallet send returned / found by sentEcash(key) | CAS | kept |
| intent | send threw before commit, or sentEcash(key) = null | CAS | none |
| kept (merge) | receive Success/AlreadyReceived, credited >= agreed | federation of string = fed | none |
| kept (exchange) | seat written before POST | CAS | handed |
| kept (exchange, resumed) | never handed | - | reclaiming |
| handed | seat answers e-cash | - | answered |
| handed | seat answers 400/404/409/429 | `SEAT_NOT_TAKEN` | reclaiming (refusedBySeat) |
| handed | silent >= 10 min, !seatTook | clock | reclaiming |
| handed | silent < 10 min | - | handed |
| reclaiming | receive back Success | - | none |
| reclaiming | Rejected, refusedBySeat && seat | - | refused (terminal) |
| reclaiming | Rejected otherwise | - | handed (seatTook) |
| answered | receive Success, credited >= agreed | federation = to | none |
| answered/kept | credited < agreed | - | short (terminal) |
| answered | Rejected | - | refused (terminal) |

Invariants: a bearer string exists only after its intent is on disk; one seat per string; removed only on a credited receive; short/refused kept forever as evidence; merge intents are resolved only by the wallet that sent (`fromKey === cur`, index.html 7896; `left.fromKey === fromKey`, 7976-7979). The exchange records carry no phrase; the merge records carry `fromKey`.

#### SM-C2 Seat e-cash exchange as the page sees it (#1160 seat, #1149 page)
Seat `packages/arena-node/src/ecash-exchange.js`: none -> receiving -> taken -> sending -> paid | receiving -> refused (25-31, CAS 55-67). Refusals before the row is read or regardless of it: 400 (72-76), 409 maxMsat (77), 409 other pair (90), 409 no port (92-93), 409 "is <state> here" (141), 404 exchange off (server.js 10447). The page reads every 400/404/409/429 as "the seat took nothing" (ecash-transfer.js 40, 234).

#### SM-C3 Liquidation claim (kanban #1148 fix)
Files: `packages/arena-client/src/liquidation-claim.js` (edges 24-25, claimStep 31-35, presentNotes 54-136, collectLiquidationPayouts 174-190); driver `src/arena-ui/index.html` claimLiquidations 4606-4661, timer 8504 (load + every 10 min).
Persisted: `arena-liquidation-ecash-<fid>` (one record per federation, not per phrase), `arena-liquidation-pending-<fid>` (issuance requests), `arena-liquidation-paid-<txid>:<idx>` (payout collected, raw setItem), `arena-liquidation-checked-<fid>` (2.0 only: "this seed held nothing", per federation, not per phrase).

| from | event | guard | to |
|---|---|---|---|
| none | in window, signed liquidation stands | height known, standingLiquidation k-of-n | intent |
| intent | sendAllEcash() (untagged) returned notes, kept written | - | kept |
| intent | send threw / wallet empty | - | none |
| intent (left by a closed tab) | next pass | - | none, then a fresh intent for what the wallet still holds |
| kept | POST to the signed door answered ok | !memoryOnly | posted |
| posted | >= 1 h | - | posted (re-POST) |
| kept/posted | a later signed event lists this pass's payoutPk as accepted | `taken` with the CURRENT phrase's key | none |

Invariants: notes only to the signed door, only in the window; a kept record is dropped only on a signed acceptance. Not held: the record is not bound to the phrase whose notes it holds; an intent has no link to the wallet's send (no `arena_intent` tag).

#### SM-C4 Paid record: item purchase, developer gift, zap (memory only)
Files: `packages/arena-client/src/item-buy.js` buyItem 70-124; `packages/arena-client/src/donation-gift-page.js` giftDonation 33-67, zapPlayer 74; drivers `src/arena-ui/index.html` onBuy 9332-9337, buyShopItem 9343-9370, zapInFederation 6650-6664. Recipient side: `identity.js` collectZaps 254-289 (`arena.zaps.collected`, last 500 outpoints).
States (implicit, all in memory): built -> paySubmit sent -> accepted (lockAccepted) -> record POSTed -> kept by a seat. `{ ok:false, step:'record', retry: body }` is returned and dropped by every caller; nothing is written to storage between "paid" and "kept by a seat" (giftDonation writes only a history row, 50).

#### SM-C5 Swap, Move, Evacuation receive legs (LNv2 through a gateway)
Files: `packages/arena-client/src/page-lock.js` migrateFromDraining 3210-3243, evacuatePlayerWallet 3268-3277, swapForRound 3316-3349, movePlayerWallet 3364-3380, swapPlayerWalletForRound 3387-3398, ledgerFederations 3399-3413; drivers ARENA_EVACUATE index.html 8397-8424 (automatic on DRAINING/CRITICAL), the join's swap, the Move panel.
States (memory only): invoice made in `to` -> paid from `from` -> awaitReceive Claimed -> history rows moved-in/moved-out (ledgerAppend). Which wallets the page opens again = ledgerFederations (history rows + pending deposit keys) + wallets already open (ARENA_SUM_BALANCES 8142-8170).

#### SM-C6 Merge runs (in-memory guards)
`src/arena-ui/index.html`: `combiningBy` (7846, one run per federation, dropped after 60 s by the guard 8047), `mergeNoOpen` (7872, 120 s), `mergeDeadFeds` (7876, 5 min after 2 misses), `arena.wallet.empty.<fed>.<phrase>` = entry count when found empty (7933-7935, 7966), `arena.wallet.known.<fed>.<phrase>` remembered balance, `ARENA_PHRASES_HELD_HERE` + `navigator.locks arena.phrase.<16>` (8000-8015). A second run after the 60 s guard cannot double-send a phrase: it waits 8 s for that phrase's lock and gives up (8005-8008).

#### SM-C7 Developer donor client (packages/arena-donor)
`src/donor.js`: donation: listed at seats -> recorded (donations.jsonl, append + fsync, 376-383; rate first, 397-408) -> redeemed / spent (redeemAll 133-147) -> read receipt to every seat (deletes the seats' rows, 409-422). Unclaimed outputs: none -> noted -> recover (backup, recover, reopen until balance, swap | keepFailed) (claimUnclaimed 189-223, `state.json` via tmp+rename, bin/arena-donor.mjs 34). Withdraw: per gateway, stop when e-cash left without Success (225-245, 286-302). No finding: a receipt names only recorded AND redeemed/spent outpoints; `spent` is "guardians hold no contract there", which only the recipient key can cause after the seat verified the outpoint.

#### arena-sdk, arena-web
`packages/arena-sdk/src/*` are 4-line re-exports of arena-protocol; no state. `packages/arena-web/src` is React presentation: component state only, plus three localStorage conveniences (owner currency, MarketCreator draft, SetupStatus hidden flag); every money step it shows is driven by page-lock.js / index.html callbacks covered above. No state machine of its own.


#### SM-L1 Stake lock record (kanban #1162 fix)
Files (2.0): `packages/arena-client/src/page-lock.js` 1740-2017 (lockRecordStep 1759, lockRecordOf 1768, stepLockRecord 1776, keptLockStake 1803, saveLock 1866, reconcileKeptLock 1920, keptLockUse 1948, bindLockEntry 1978, markLockCommitted 1991); driver `src/arena-ui/index.html` 3654-3700, 3876-3990.
Persisted: localStorage `arena.lock.saved.<round>.<pk16>` (the record), `arena.lock.intent.<round>.<pk16>`, `arena.lock.orphan.<tag>.<atMs>`; Web Lock `arena.lock.<tag>` in memory.

| from | event | guard | to |
|---|---|---|---|
| none | PLAY: intent written (putRoomy, room reserved) | - | intent |
| intent | PLAY: it failed, was never handed on, or the guardians refused it for good (`gone`) | under the round's Web Lock | intent (new) |
| intent, handed on, > 120 s old | the round is opened or pressed again, or the lobby after a reload of a game in its frame (`ARENA_STAKES_ON`): `takeUpStake`, the federation holds it | asked outside the Web Lock, written inside it on the same try | record written accepted, with its press, wallet and order number |
| intent, handed on, > 120 s old | the same, the guardians' own final refusal | same | intent `gone` |
| intent, handed on, > 120 s old | the same, no answer | - | as it was: "still being checked", nothing is paid |
| intent, handed on, > 120 s old | the same, no transaction known and nobody can tell | same | intent `closed`: this key never pays for the round again |
| intent | lockSubmit answered (txid written into the intent) | - | intent removed, record written submitted (accepted for an old lock client) |
| submitted | `made.accepted` resolves (only in the making tab) | - | accepted |
| submitted | reload: lockStatus stored | - | accepted |
| submitted | reload: the guardians' own final refusal (`lockAccepted`); "not stored" is no refusal | - | refused |
| submitted | reload: neither within 30 s | - | submitted: "still being checked", nothing is paid |
| submitted/accepted | markLockCommitted (a page: seatCommittedLock, under the round's navigator lock) | entry and outpoint match | committed (final) |
| refused | new PLAY | copied to orphan first | intent (new) |

Invariants: only accepted/committed records are reused (submitted is checked first); `entry` written once; lockRecordOf reads the saved record first, so an intent under it is invisible. Outside keptLockStake, `arena.lock.intent` is read by `keptLocks` alone.

The press kept with the lock (kanban #7814, `packages/arena-client/src/kept-press.js`, model `spec/tla/way-back`): the intent is v4 and holds `press` (the way in, the choice, the entry's bytes, the session key, a hidden move's salt); the record takes it over. `submitting` and, for an Arena lock, `untagged` are written before the lock client is asked: an untagged submission with no transaction id cannot be found again, so no second lock is made over it. The press goes with the lock's commit, a failed intent and a copy kept aside. A seat's commit is noted only on the record of the lock it names.

| the round's own address opened again, the lock is | press | what the page does |
|---|---|---|
| submitted, accepted | kept | goes on with it: the same lock, the entry of that press; its bytes are written into the record (`entryToSend`) before the first post, and from then on only they are sent |
| submitted, accepted | its order or the entry close is past, or every seat refused the entry (`over`) | sends nothing; tells why, and when the stake comes back. An entry that was named for its post and has no commit noted is told as one this browser does not know about, never as one that did not go in |
| submitted, accepted | none (an older page's lock) | a run goes on; for the other ways the player is told and can choose again on the same lock |
| intent, `submitting` | kept | is taken up first (`takeUpStake`, the table above). Not settled: makes no stake and asks for no deposit, also when it lies beside a refused record, and tells what is known |
| no lock | - | locks nothing; only a press does |

`press.key` and `press.salt` leave the record when a seat has committed the lock, when every seat refused that very entry (`pressRefused`), or one hour after the round's end (`dropOldPresses`, as the page opens and every minute it is open); a record kept aside (`arena.lock.orphan`) and the copy the wallet frame gets have no press. An entry whose bytes are kept is never let go of (`releaseUntakenEntry`). When a join has ended, the round's other kept locks are gone on with, each once a page (`otherKeptLocks`). `stakeWords` alone decides whether "nothing was locked" may be said; a record an older page called 'refused' only by "not stored" answers counts as submitted, and one kept aside still counts until its refusal is booked.

One press, one record (kanban #7814, #7822 to #7826): no stake is made beside one of the round that is not settled, whatever its order number (`stakesOf`, `blocks`, asked inside the Web Lock). Ten minutes after its press (`STAKE_FIND_MS`) such a stake shuts out no further ORDER; the player first reads what is known of it and that a new one is a second stake, and the next press locks. Only that sentence makes a stake `told` (`stakesTold`), but for one refused by every seat or of a closed round, beside which no press locks a second one: a stake that still holds a press back is told as such and noted as nothing. Until then the page's order line says what the order waits for, with a bar (`stakeWait`, `ARENA_ORDER_WAIT`): the refused press locks nothing, and the earlier stake is asked for again every 30 s by a join of its own, beside presses in other rounds, until it is settled, the ten minutes are over or the entry closes. The kept first choice stays, also against the same order with another amount, and is named (`choiceWords`); a hidden choice made in a game's frame is known here by its commitment alone and is called the one made first in the game. A round with one entry a player stays shut to that key until the close. `onLockRecord` is the only way to write a record: the Web Lock `arena.lock.<round>` is one for all order numbers of the round, and each write looks at the record again inside it. No answer from the network is waited for inside it, but for the lock client's own answer to the lock it is making.

#### SM-L2 Collect record (kanban #1163 fix)
`saveCollect` 2519, `markCollectDone` 2650 gated by `collectState` 2634, `tidyStorage` 354. Persisted: `arena.collect.<round>.<seed16>[.oN]` `{done}`, notes `arena.payout.*` / `arena.stakeback.*`, `arena.tabempty.<round>` (index.html 4388).
open -> done only when the payout is none/gone/collected (or owed with a final redeem), the stake gone/none/collected (or owed with a final redeem/refund) and the tab wallet 0. Done records are skipped; Rescan (index.html 4794) clears `done`. tidyStorage drops `arena.lockdb.<round>` once done with `tabMsat '0'` and > 1 h old; under pressure any done record's lockdb.

#### SM-L3 lookOwed sub-states (page-lock.js 2931-3032, memory, re-derived on every look)
payout: collected (note) | waiting (no agreed settlement) | none | owed | gone (`held(s.txid)` false). Stake: collected | waiting | gone (no seat-named lock held) | owed by forfeit (forfeitOf on `locks[0]`) | owed by refund (`expiredBack`) | refused-return. Locks come from `findLock` 2020-2045: the union of every asked seat's `/stake-lock` answer, in node order.
Lost beside another lock (kanban #7814): `lostBeside` on the stake once the settlement stands and pays this key nothing, the seats say of the played lock's entry "that run is ... with score", and another lock of the player (one the round did not take, or one kept aside) is still held. Its msat is that other lock alone; the round is never final while it is held. The words are `lostWords` (stakes.js), in the tab's line, the Rescan row and the notice; a framed round carries it as `paid.besideMsat`. Not set for a played lock that came back before (the seats give its forfeit again) or that is past its expiry and still held.

#### SM-L4 Pending deposit (kanban #1179 fix)
`pendingAdd` 1033, `depositEnded` 1060, `scanLostDeposits` 1109. Key `arena.deposit.pending.<fed>.<op>` one per deposit. pending -> Claimed (history row `dep-<invoiceHash>` first, then the entry removed) | Expired | Failure. `lost` entries dropped only after a complete scan.

#### SM-L5 Ledger rows
`ledgerAppend` 1697: one key per row `arena.ledger.<fed>.<id>`, id from content, written once; `markLockCommitted` patches the stake row's entry (one-row lists handled).

#### SM-L6 Lock-client tab store commit
`lock-client/src/store.rs` 198-220, `lockStoreFor` page-lock.js 160: a commit writes every touched key, then removes deleted ones; no rollback (a refused put leaves part of a commit). A store over `LOCK_ROOM_CHARS` moves to memory, one way. 1.9 store.rs 201-208 still writes and deletes in operation order.

#### SM-T1 The tab's hold on its phrase (kanban #1164 fix)
Files (2.0): `src/arena-ui/index.html` arenaSeedKeeper 2513-2615 (EDGES 2542, lockPhrase 2556-2581, beat 2584-2594, pagehide 2595, ready 2598-2604, lockSeen 2605), useWalletGate 2614 -> page-lock.js 521-545 (openPlayerWallet waits on it).
States (memory `state`): free, asking, held, waiting, lost, dropped.

| from | event | guard | to |
|---|---|---|---|
| free | beat -> lockPhrase(cur) | the session holds a 64-hex phrase | asking |
| asking | `ifAvailable` granted | session key still cur | held |
| asking | not granted, `arena.seed.collecting.<16>` < 30 s | - | waiting (queued request) |
| asking | not granted, no fresh collecting mark | - | dropped (session phrase removed, new tab id, reload) |
| waiting | queued request granted | - | held |
| held/waiting | request rejected (an older page stole) | - | lost (reload) |
| any | phrase taken in this tab without reload | lockedFor changes | free |

Invariants intended: nothing steals a phrase's lock; no wallet of the tab's own phrase opens before the tab holds it; a restore is refused when the phrase's lock is seen held. Gap: `ready(hex)` resolves at once for any hex other than the tab's own phrase (2600), so other phrases' wallets are protected only where each caller takes `arena.phrase.<16>` itself. Takers: withRecordPhrase 4433-4455 (writes the collecting mark), merge 7997-8018 (no mark), handover responder 7635-7670 (its own phrase); the deposit resume `others()` 8083-8094 takes none.
Persisted: sessionStorage `arena.player.seed`, `.from`, `arena.tab.id`, `arena.wallet.fresh`; localStorage `arena.seeds`, `arena.seed.held.<16>` (4 s heartbeat), `arena.seed.collecting.<16>`; Web Lock `arena.phrase.<16>` for the tab's life.

#### SM-T2 Kept round wallets and the per-round lock
index.html holdRound 4360-4371, roundWallet 4373-4381, lookRound 4392-4412, TAB_EMPTY 4387-4391. Per round id: not held -> held for the tab's life (`heldRounds` + a never-resolving Web Lock `arena.round.<roundId>`); another tab gets `held:false, look:null`. The lock and `arena.tabempty.<round>` are keyed by round only; the round database by round and seed (`arena.lockdb.<round16>.<sha(secret)16>`, page-lock.js 160).

#### SM-T3 Join (`window.ARENA_JOIN`)
index.html 8850-9070, 9142-9160; lock step 3880-4015. States: joining (finding), refused, joined, picked; flags cancelled, locking, held, loaded, committed, missed.

| from | event | guard | to |
|---|---|---|---|
| none | PLAY, row not painted yet | 3 s retry (8873) | joining (finding) |
| joining | another PLAY | `!locking && !next` (8915-8921) | refused, cancelled |
| joining | 600 s without a stage | 8963-8971 | refused, cancelled |
| joining | lock step | cancelled re-check 3992, sync to 4007 | locking = true |
| joining | entry made, start ahead | ARENA_JOIN_GOES_ON 9157 | held -> joined at the start |
| joining | market pick / hidden move | 9014-9035 | picked |
| any | ARENA_REFUSED_JOIN | 9142-9152 | refused, cancelled |

Persisted: memory and the address bar (`round`, `play=1`); localStorage `arena.paid.run` (2 s heartbeat, stale after 6 s, 6038-6066), `arena.pending.<round>.<entry>`; sessionStorage `arena.pending.mine`; the lock record (SM-L1).

#### SM-T4 Play socket (Client)
`packages/arena-client/src/client.js` state 563, connect 972-1019, connectFirst 1030-1048, reconnect 1074-1119, send 1151-1158, endRun 1878-1891, close 2482. opening -> ready <-> dropped -> ended; one reconnect loop at a time (`reconnecting`). One `said` FIFO across sockets; a close is ignored when `this.sock !== sock`; any socket's open sets `this.sock = sock`. Memory only.

## 6. Installer, node lifecycle, and every state-changing door

*From #1204, `installer-doors.md`.*

#### SM-I1. Installer state file (state.json) - kanban #1178 fix as it stands
Files: `packages/arena-installer/src/state.js` 37-137 (2.0 = 1.9 except 2 lines).
States: absent -> fresh `{step:'chain'}` (only when state.json AND .bak are ENOENT) -> written (atomic, .bak first) ; unreadable -> `StateUnreadable` (refuse).
| from | event | to | guard |
|---|---|---|---|
| any | `update(fn)` | `{...now, ...patch}` | `withStateLock(state.json.lock)` (O_EXCL file, stale after 10 s or dead pid), re-read inside lock, `atomicWrite` .bak then file (72-92, 113-124) |
| file torn | `read()` | .bak content | parse fallback (103-111) |
| both bad | `read()` | throw | never a fresh state |
Invariants: every writer goes through `update`; .bak == last committed state. **Broken by** two writers outside state.js (finding INSTALLER-DOORS-29): `node-services.js` 362-368 (`followQuickTunnel`, plain `writeFileSync` text replace, every minute from the custody agent when the quick host moved) and `launchd-interactive.js` 42-75 (fixed `${stateFile}.tmp` + rename, no lock, no .bak).
Lock caveat: stale-takeover is check-then-unlink (87): two waiters that both judge a dead holder stale can each unlink the other's fresh lock (narrow; needs a crashed holder + 2 contenders).

#### SM-I2. Wallet on-chain action (onchain-action.js) - kanban #1165 fix
Files: `onchain-action.js` 29-209; callers wizard.js 939/991/1016, add-bond.js 42/156, rebond.js 53, identity-switch.js 68, change-roles.js 64/152, custody-agent.js 115-221. Persisted: state.json `onchain.{open,last,seq}`.
| from | event | to | guard |
|---|---|---|---|
| none | `onchainAction` build ok | BUILT (hexes+txids+ops) | CAS: no open action, `seq` unchanged, kind not `repeat` (191-196) |
| BUILT | every tx broadcast ok / ALREADY / seen since `a.tip` | SENT | `transition` CAS (151) |
| BUILT | tx refused by CONFLICT regex and none of txs[at..] seen since `a.tip` | VOID | `transition` CAS (143-146) |
| SENT | effect ok (`key-switch`: one SQLite txn, CAS on old key) | DONE + ops applied in same write | `transition` CAS (159) |
| DONE/VOID | - | terminal; `last[kind]` kept | `once` / same `key` answer `already` |
Invariants: one open action per wallet; nothing built while one is open; ops written exactly once with DONE.
Gaps (finding INSTALLER-DOORS-31): DONE means "accepted by the one mempool asked", never re-checked; `txSeen` on Core scans at most 300 blocks (wallet.js 119-130), so a long-open BUILT whose tx was mined earlier can be judged VOID.

#### SM-I3. Node update (update.js journal) - kanban #1166 fix
Files: `update.js` 189-295 (journal, resume, rollback), 515-812 (moveNode); `auto-update.js` 59-240. 2.0 = 1.9 (update.js identical; auto-update.js differs only by the guardian stage gate).
Persisted: `<home>/update-journal.json` (atomic), `<home>/update.lock` (`{pid, atMs, boot}`), `backups/<stamp>/`, `releases/.unpacked-<base>`, `auto-update.json` (written, never read).
| from | event | to | guard |
|---|---|---|---|
| none/KEPT/ROLLED_BACK | `beginJournal` | STOPPING | refuses over an open journal (225-231); update.lock held |
| STOPPING | backup written | BACKED_UP | `journalStep` CAS (212-218) |
| BACKED_UP | units written | UNITS_WRITTEN | CAS |
| UNITS_WRITTEN | services started | STARTED (+reachUrl) | CAS |
| STARTED | same key + version answers + no leftovers | KEPT | CAS (745) |
| any open | failure / resume finds it unhealthy | ROLLING_BACK -> ROLLED_BACK | CAS; DB restored only if `served` false (245, 291, 803) |
| (outside the journal) ROLLED_BACK | next auto-update tick (30 min) for the same `latest.json` | STOPPING again | **no guard** (finding INSTALLER-DOORS-9) |
Invariants: an open journal is finished (kept or rolled back) before any new update; DB is not put back once the new release answered (`served`). Backups: one full copy of node.db (+WAL) per attempt, never pruned (`backupNode` 166-172; no remover anywhere).

#### SM-I4. Custody agent tick (custody-agent.js 123-327)
Implicit state = fields in state.json `custody.*` + LND channel list + `node.db.guardian` entry. Steps run in order, first unmet one acts per tick:
| state | event | to | guard |
|---|---|---|---|
| open on-chain action | tick | resume it, nothing else | `resumeOpen` (126) |
| liquidity role, no `liquidityFund` | tick | `liquidity-fund` sent (once) | onchainAction once |
| guardian drawn, `custody.guardianOf.federationId != g` | tick | advert update with guardian_of (once per fid) | onchainAction once (173-196) |
| gateway not joined | tick | joined; `gateway.federations` merged | gateway's own answer |
| `pegInSats`, no pegIn for fid | tick | peg-in (once per fid) | load cap read from seat (211-213) + once |
| claim older than 1 h / URL moved | tick | gateway-claim.json rewritten (plain writeFileSync), `custody.claimAtMs` | - |
| no channel to hub | tick | outside-fund (once ever) / `openTo` then `custody.outside` | LND pending/open list is the guard (250) |
| ring next changed | tick | close old, then fund (once ever) / open | LND lists (276-324) |
Invariant relied on: `custody.guardianOf` true <=> the node's NEWEST advertisement names guardian_of. **Broken by `rebond`** (finding INSTALLER-DOORS-10).

#### SM-I5. Owner binding (arena-node owner.js; persisted `node.db.owner.json`, claim code file)
| from | event | to | guard |
|---|---|---|---|
| unclaimed (code in memory + file) | POST /owner/claim with code + valid sig | claimed {pubkey} | code compare, sig, 2-min window, replay map |
| claimed | leave / stay / settings | owner.leaving / settings | `authorize`: sig by owner key, window, replay map |
Replay guard `used` (73, 95, 110) is memory only: lost on restart (see INSTALLER-DOORS-26).

#### SM-I6. Wizard session (wizard.js 150-190, 1140-1189)
token (memory, 30 min) -> session cookie (sha256 kept in `sessions.json`, 7 days idle) -> Finish clears all. Host allow-list + `x-arena-wizard` header on POST. No finding.

#### SM-L1. Node process and its guardians (main.js 766-791, node-start.js 68-201, guardian.js 229-400)
In-memory `guardian`/`next` handles: none -> starting -> running(kept|adopted|child) -> halted/exited -> restarted.
| from | event | to | guard |
|---|---|---|---|
| running | owner stop (`guardianControl.stop`) | none | - |
| running, cookie fingerprint changed | cookieWatch (154-167) | halt, start fresh | none against exitWatch |
| running, `alive()` false | exitWatch (174-189) | start fresh | once a minute per slot; `guardian !== g` re-check after start |
| setup | `retire` / `freshSetup` | database set aside, setup again | key files re-read (kanban #1177) |
| any | SIGTERM/SIGINT | `node.close()` then exit(0) | `stopping` flag |
Invariant: one fedimintd per data dir. Not guarded between cookieWatch and exitWatch (finding INSTALLER-DOORS-32).

#### SM-L2. Core sandboxes (core-sandbox.js 107-262, core-supervisor.js, core-host.js)
Per thread `cache` key -> sandbox: loading -> loaded -> ended (deadline 2 s/30 s/120 s, heap death, array budget, RSS backstop) ; or `refused` at load.
| from | event | to | guard |
|---|---|---|---|
| none | `sandboxFor` | loaded or {refused} cached | LOAD_MS |
| loaded | call misses deadline / dies / grows process RSS > 416 MB | ended (terminal for this cache entry) | - |
| ended / refused | any later `sandboxFor` | the same dead entry | `askedAt` refreshed on every ask, so the idle sweeper never drops it (239, 252-261) |
Replays run in a fresh Worker each (replay.js 260-287), so their cache dies with them; the daemon's own thread keeps its entries for the process lifetime (h2h `decide` verify.js 686-688, `runTicks`/`runLengthFits` plugins.js 120-140, ghosts' `stepTo`). Finding INSTALLER-DOORS-11.

#### SM-L3. Guardian P2P tunnels (p2p-tunnel.js 122-180; server.js 12381-12411)
`ports` Map port -> {key, slot, root, state: new|opening|listening|shared|failed}; synced every 60 s from the census.
Invariant assumed: one census node per port. Not true: `p2pTunnelPort` = 20000 + sha256(key) mod 10000 and `sync` keeps the last entry per port (160). Finding INSTALLER-DOORS-7.

#### SM-L4. Transcript and unused-round pruning (transcript-prune.js, server.js 4236-4280)
round row -> (claim window over) transcripts deleted -> (unused and past end+W+claim) round + committee/seating rows deleted. `used` set read before the batch, all in one SQLite transaction, no await inside. No finding. Note: `seat_signed`/`seat_sigs` go with an unused round; a re-POSTed old round starts with no record of what this seat signed for it (past every window). An unused round goes at the earliest 3 days after end+W, 7 where the stall rule runs: a census's claim can name it until then. A table's first round, and a check-in that holds a seating, stay while a later round of the table is used, and else a day longer (kanban #6563).

#### SM-L5. Replay pool (pool.js)
queues[3] -> running (<= workers) -> resolved. `order` (every started key) is never trimmed: grows for the process lifetime (memory, cosmetic).

#### SM-L6. Transcript posting to relays (relay.js 23-38, verify.js 1415-1428)
not posted -> PUT + GET back at each listed relay (sequential) -> posting row when one holds it. No timeout on either fetch (finding INSTALLER-DOORS-30).

#### SM-L7. Game Nostr relay (nostr-relay.js, run as tools/nostr-relay.mjs)
events table (INSERT OR IGNORE; replaceable kinds keep newest per pubkey/kind/d). No bound on stored events from any author; REQ scans the whole table per filter. Finding INSTALLER-DOORS-33.

#### SM-D. Every state-changing HTTP door of server.js (2.0)
Three slices. Findings named in the tables by their slice id (doorsA-n, doorsB-n, doorsC-n) map to INSTALLER-DOORS-n as listed at the top of Findings.

2.0 = worktree-health-199 6e84fed99 (line numbers), 1.9 = interim-2026.1.9.17 6243790a3. GET doors that only read the store or files are left out, except
GETs that write a cache/table, fan out, spawn a process, or draw a signature.

##### SM-D1. Doors (7047-8360)

| door | server.js line | caller (who is meant to call it) | auth / proof checked | state it moves (where persisted) | guarded? |
|---|---|---|---|---|---|
| ANY /gateway, /gateway/* (proxy) | 7054-7060 | federation clients reaching the node's gatewayd at its public api-addr | none at the seat; gatewayd's admin routes need its bcrypt password (installer gateway.js 56, random) | whatever gatewayd does; seat holds one socket per request (no timeout, outside `timed`) | partly: gatewayd's own auth; no timeout or body limit in the proxy |
| GET /release | 7081-7093 | fellow guardians' seats (update-stage), with ?nonce= | none; answer signed with node key over the asker's nonce (tag ARENA/v1/ReleaseAnswer, update-stage.js 42-45) | signature drawn per call; a local fetch to the guardian API (3 s) | yes for the signature (domain tag); no rate limit |
| GET /update-stage | 7096-7114 | the node's own auto-updater (arena-installer auto-update.js 43, via 127.0.0.1) | none (open to the internet; ?version= is any string) | update_stage_seen rows (DB, update-stage.js 113-118): written or DELETED; one GET /release fan-out to every fellow | no: see doorsA-1 |
| POST /held-read | 7152-7156 | a seated guardian's gateway (§23A.3a) | ask signed by the gateway node key (checkHeldAsk), node and asker seated in the record (held-read.js 29-39), MAX_ASKS 12 per gateway/epoch | in-memory `signed`/`asks` maps (held-read.js 26, 40-45), a HeldRead signed with the node key, two federation-client calls | yes (counters reset on restart: 12 more reads per restart, harmless) |
| GET /pending | 7168-7171 | /health, health watcher, markets UI | none | caches blockIds/blockMtp (bounded by PENDING_BACK), pendingKept; one mempool RPC per expected grid (6184-6188) | partly: cost scales with POST /expected entries (doorsA-2) |
| POST /expected | 7174-7178 | the grid publisher (grid-build.js 107, duty-day.js announce) | series line parses, is a grid, lead valid; creator signature only if the line names a creator (creator.js 38-45); tx only parsed, never looked up | expected_grids table + `announced` map (6072-6097); pendingKept.forget() | no: unbounded, see doorsA-2 |
| GET /gateway-seats | 7211-7215 | other seats, owner page | none | gateway-watch view: held-lock judgement cache (gateway-watch.js 60) | yes (cached per lock) |
| POST /operator/vote | 7284-7298 | operator UI with a vote-scoped token | operator-tokens.js check (hash, timingSafeEqual) | node key signs H(proposal, choice); nothing persisted, nothing broadcast | yes |
| GET /owner/leave | 7310-7327 | owner page (public) | none | stakeLocks.guardians() outgoing read per call | n/a (read; one outbound call per GET) |
| GET /owner/rounds | 7348-7400 | owner page (public) | none | auditEarned memory cache (3202), up to 8 settlements.summaryOf reads per GET | yes (bounded by own audit work) |
| GET /owner/version | 7408-7413 | owner page (public) | none | latestReleaseFor: outgoing fetch, reader kept (4343-4350) | yes (kept reader) |
| GET /owner/bond | 7424-7448 | owner page (public) | none | hand-set seat (ARENA_BOND_CLI): execFileSync bitcoin-cli getbalances on the event loop per GET (7444-7446, add-bond-wallet.js 36, 104-108) | no rate limit (doorsA-10) |
| GET /owner/dev/donations, /owner/dev | 7572-7598 | owner page (public, no signature) | none | learnRoundApps fan-out to all seats (954-990, roundTried cache), fiat-rates.json write + CoinGecko fetches for missing rows (fiat-rates.js 33-63), up to 12 s per GET | partly (doorsA-10) |
| POST /owner/claim | 7610 | first owner, with the claim code from the node log | owner.js check (sig, 2-min window, `used`) + 12-char code (2^60) | owner file (store.write), claim-code file cleared (owner.js 120-131) | yes (no await between check and write) |
| POST /owner/operator/mint, revoke, list | 7612-7621 | owner page | owner.authorize | operator token store (hash list, file) | yes (replay after restart: doorsA-8) |
| POST /owner/funding-propose, -signal, -comment | 7625-7650 | owner page | owner.authorize | fundingBook row (dedup by bytes), forwardFunding fan-out | yes |
| POST /owner/leave | 7652-7673 | owner page | owner.authorize | owner file `leaving` (owner.js 132-139), one departure notice (absences file) + POST /departure to every seat | partly: doorsA-4 |
| POST /owner/market-publish | 7676-7690 | owner page (market creator) | owner.authorize + node in census at tip-1 | adoptPackage: plugins dir, hosted map | yes |
| POST /owner/plugins/install, update | 7692-7699 | owner page | owner.authorize | takeGame: fetch from args.from, plugins dir, hosted | yes (owner-chosen URL) |
| POST /owner/apps/split | 7700-7710 | owner page | owner.authorize + developer signature / key installed | hosted split, plugin files | yes |
| POST /owner/apps/dev-key | 7712-7721 | owner page | owner.authorize | appDevKeys file (secret key) | yes |
| POST /owner/plugins/remove | 7722-7727 | owner page | owner.authorize | plugins dir, hosted | yes |
| POST /owner/network/install, update, remove | 7730-7745 | owner page | owner.authorize + network-check | networksHeld, network package files | yes |
| POST /owner/musig/nonce, partial | 7748-7772 | owner page (cooperative bond spend) | owner.authorize (action 'musig' for both) | musigNodeSessions memory (660): secnonce, random (musig2.js 80-93), deleted before signing; never pruned | yes (one use); sessions never expire (owner-only) |
| POST /owner/reach | 7779-7807 | owner page | owner.authorize | reach-switch.req (cfToken, 0600) + reach-switch.json + spawns bin/reach-switch.mjs (installer reach and service steps, restarts the seat) | yes (sync check-and-write, 15-min stale) |
| POST /owner/services | 7809-7857 | owner page | owner.authorize | none (probes, node-services.js overview) | n/a |
| POST /owner/service | 7861-7901 | owner page | owner.authorize | start/stop/restart/boot on/off of installer services (node-services.js control/setBoot: systemd/launchd), own toggles (svcSettings), detached seat restart | yes |
| POST /owner/add-bond | 7904-7934 | owner page | owner.authorize | installed: addBondOnNode -> onchainAction (state.json onchain BUILT/SENT/DONE, idempotency `key`); hand-set: addBondFromWallet sends funding + bond (+ presig) from ARENA_BOND_CLI | installed yes (#1165); hand-set no: doorsA-5 |
| POST /owner/first-bond | 7938-7951 | owner page | owner.authorize | firstBondOnNode -> onchainAction once (add-bond.js 160-175) | yes |
| POST /owner/key-from-words | 7957-7978 | owner page | owner.authorize | identity-switch onchainAction once + key-switch effect (onchain-action.js EFFECTS) + detached seat restart | yes |
| POST /owner/roles | 7980-8004 | owner page | owner.authorize | installed: changeRolesOnNode onchainAction (change-roles.js 64); hand-set: changeRolesFromWallet sends 2 txs (add-bond-wallet.js 122-176) | installed yes; hand-set partly ("same roles" check only): doorsA-5 |
| POST /owner/bond-wallet/address | 8007-8014 | owner page | owner.authorize | getnewaddress (wallet keypool) | yes |
| POST /owner/liquidity/become | 8019-8030 | owner page | owner.authorize | add-liquidity.js 23-87: LND install (setUpOwnLnd), installProgram liquidity + custody agent, liquidity.key, state.json roles, arena.conf | partly: no serialisation (doorsA-9) |
| POST /owner/federation/retire | 8038-8061 | owner page (typed RETIRE) | owner.authorize + guardian audit holdsNothing at consent | retire.json consent (federation-retire.js 47-56); later the seat builds the record CLOSED and sets the guardian aside (5809-5823, node-start.js 110-120) | partly: doorsA-7 |
| POST /owner/custody/add | 8063-8078 | owner page (typed I UNDERSTAND) | owner.authorize | custody-add.req/json, spawns bin/custody-add.mjs (LND, guardian, bond advert update, peg-in) (add-custody.js 94-106) | yes (sync check-and-write; STALE_MS) |
| POST /owner/gateway/setup | 8081-8092 | owner page | owner.authorize | same runner, gatewayOnly (add-custody.js 74-88) | yes |
| POST /owner/liquidity/new-address | 8094-8102 | owner page | owner.authorize | provider service POST /new-address (LND address, claim re-signed) | yes |
| POST /owner/referrer/setup, name | 8106-8132 | owner page | owner.authorize | new referrer dev client + key (devClients.setup), referral_names row, POST /referral-name to every seat | yes (#1190 covers names) |
| POST /owner/market-test | 8134-8145 | owner page | owner.authorize | outbound example reads only | n/a |
| POST /owner/source-proposal | 8147-8176 | owner page (Add a source) | owner.authorize | without txid: payDeposit sends the deposit from the bond wallet (source-ballot.js 29-33); with txid: proposals.add + POST /proposal to every seat | no for the deposit: doorsA-6 |
| POST /owner/source-vote | 8178-8194 | owner page | owner.authorize + kept proposal | node key signs the vote; bond wallet `send` OP_RETURN per call | partly (a repeat costs a fee; the later vote counts) |
| POST /owner/dev/setup, withdraw, remove | 8196-8206 | owner page | owner.authorize | dev client dirs; withdraw-request.json picked up by the client (dev-clients.js 252-264) | yes (request-file guard, sync) |
| POST /owner/dev/propose, vote | 8211-8249 | owner page | owner.authorize + dev key a recipient | donationBallots row + forwardBallot | yes |
| POST /owner/dev/fee-answer | 8252-8265 | owner page | owner.authorize | fundingBook fee-approval + forward | yes |
| POST /owner/settings, /owner/stay | 8267-8268 | owner page | owner.authorize | owner file (settings / leaving removed) | yes |
| POST /owner/bond-withdraw | 8271-8329 | owner page | owner.authorize; template 3 and hold return need the owner key's signature over a digest prepared here | ownerSigns memory (4391-4392, 30 min), chainSend / holdWatch.submit | yes (same input: second spend conflicts) |
| POST /owner/old-bond-withdraw | 8331-8348 | owner page | owner.authorize + key in identity_old + maturity | chainSend with the old key | yes |
| POST /owner/login | 8350-8355 | owner page | owner.authorize | `used` map only | yes |

48 rows (door groups that share one handler are one row); read-only GETs (/guardian, /gateway-claim, /held-proof, /expected GET, /duty, seatings, /identity, pages and bundles, /owner, /owner/seatings, /owner/standing, /owner/app-devs, /owner/plugins, /owner/network, /owner/donations, /operator/status) omitted.

##### SM-D2. Doors (8360-10290)

Line numbers: 2.0 (worktree-health-199 6e84fed99), packages/arena-node/src/server.js unless named. 1.9 = interim-2026.1.9.17 6243790a3.

| door | server.js line | caller (who is meant to call it) | auth / proof checked | state it moves (where persisted: DB table / file / memory) | guarded? (yes / partly / no + why) |
|---|---|---|---|---|---|
| GET /setup-status | 8361 | the installer's status page | none | memory `setupStatusKept` (60 s cache), calls setup-status.js + foundingSeat.readiness | yes - one cache slot, rebuilt at most once a minute |
| GET /uptime, GET /dashboard.json | 8381, 8387 | dashboard, health page | none | memory `uptimeKept` / `dashboardKept` (30 s) | yes - one slot each, 30 s |
| POST /proposal | 8462 | proposer / any seat handing on a ballot proposal | proposer signature + deposit tx confirmed in the named block of this seat's chain (proposals.js add, `confirmedTx`, `depositOf`, `proposalStands`) | DB ballot_proposals via `commit`; ORPHANED->COUNTING `transition`; memory `held` | yes - costs an on-chain deposit; re-check after the await (`held.has(id)`) |
| POST /round | 8516 | the opener / a page's PLAY posting a round | contract decode; creator BIP-340 sig over round id when it names a creator (8527-8538); rules, config, committees, bond_min, hosted game, leaving, offerRefusal, funded() (8569), custody, gateways, bonded | DB round_creators (8538, BEFORE funded/other checks), rounds (`round.open` 8652), signer_nodes (`roster.assignSignerNodes` 8672), funding floor (`settlements.noteFundingFloor` 8654), kept beacon (`randomnessFor`), memory `awaitingBeacon` (8677), DKG claim-key run (`makeClaimKey`, outgoing /dkg fan-out) | partly - round_creators row written for rounds refused later (doorsB-5); round stored before the census assignment refuses it (8680, doorsB-5) |
| POST /first-mark | 8692 | another signer node forwarding a player's first mark | mark signed by the entry's session key (`round.checkpoint`, `onTimeFirstMark`), late evidence = player's own signed mark or a verified receipt (`lateEvidenceHere` 2207), Void receipts checked (`receiptSigners`) | DB refused_first_marks (`putRefusedFirstMark` round.js 2755, INSERT OR IGNORE), entry_voids (`voidHere` 2229), checkpoints + receipts, batches, evidence blocks; memory `gathering` + outgoing /proof-pull spread (`gatherOnProof` 1624) | yes - every stored item carries the player's signature; spread single-flighted per entry |
| POST /name | 8765 | a joined player's page | BIP-340 sig of the record by `rec.playerPubkey`; that key must be an entry of the round here | DB lobby_names upsert, newest at_ms wins (round.js 2822); memory listingKept small entries dropped | yes - only the player's own key can write its row (a far-future at_ms only freezes the player's own name) |
| GET /network-games?fresh=1 | 8869 | the plugin store page | none | memory `networkApps`; outgoing GET /games to every seat (`readNetworkApps` 1257) | partly - single-flighted, but `fresh=1` restarts the fan-out as soon as the last one ends (doorsB-6) |
| GET /rounds | 8892 | every lobby, every few seconds | none | memory `listingKept` (16 slots, key = `listQuestion`: the values the door reads, so an unknown query param is no new key, #6940), `listingBuilding`, gzip kept; with `form=2` the same rows under one signature, kept with the listing, today's form when it is not signed in 200 ms | partly - `games` and `ahead` are part of the key (doorsB-4) |
| GET /season, GET /season-rounds | 9062, 9091 | season board, other seats' network season | none | memory `seasonKept` / `seasonNetKept` (32 slots, key = ids + days); scope=network fans out to every seat's /season-rounds; /season-rounds signs every round's account (`signSeason`) | partly - any 64-hex id (hosted or not) x days 1..90 is a new key (doorsB-4) |
| POST /series | 9145 | the operator's grid keeper / a page posting a grid | grid validity, lead, creator sig (`seriesCreatorStands`), bond_min, hosted game + donation set, funded() named OR its publication confirmed on this seat's chain (`publishedHere` 5436) | memory series/writers/postedSeries, file `gridSeriesFile` append (5425), rounds written by the series writer | yes - an unnamed series needs a confirmed on-chain publication; re-check of `writers` inside takeGridSeries after the await |
| POST /item-purchase | 9166 | buyer's page, then every seat that kept it | buyer sig, manifest/donation set/served list (`purchaseStands`), federation output by output with the item-bound image | DB item_purchases PENDING->KEPT in IMMEDIATE txns (item-purchase-seat.js 82-118), donation_outputs + reserve row (INSERT OR REPLACE), fan-out POST to all seats when kept 'new' | yes - #1180 fix holds (claim before the await, CAS to KEPT) |
| POST /donation-gift | 9220 | donor's page, then every seat that kept it | donor sig + set shares (`giftStands`), federation outputs with image = donor key | DB donation_gifts (INSERT OR IGNORE, donation-gift-seat.js 42), donation_outputs INSERT OR REPLACE (round.js 3369), fan-out POST to all seats | partly - the #1180 race is still open on this path (doorsB-3) |
| POST /reach-check | 9285 | a seat checking a new node's reachability (installer) | none; rate limit 6/min per asker IP, 60/min total (reach-check.js 53-80) | memory `asks` map (pruned at 10 000), one outgoing HTTP GET ip:port/reach-nonce | partly - asker IP taken from x-forwarded-for when the socket is localhost (doorsB-7) |
| POST /handout | 9370 | the player's page, one sealed share per signer node | round's threshold, own share on the published polynomial (`takeHandout`); a head-to-head round inside its handout lead (2 s live, #1485) takes it only with a stake lock the federation holds for its A0 (`x-arena-stake-lock`, #1596) - a client gets its handout taken before it locks | DB handouts (sealed bytes only), tx_steps (named only on success) | yes - per the door's checks; a node dealt nothing keeps nothing |
| POST /census-objection | 9393 | a client that found the census block disagreeing with an explorer | none on the asker; the seat asks the explorer URL THE CLIENT NAMES (9396-9403) | memory `censusObjections` (512, 9406-9407): the round then refuses every new entry (9422-9423) and lists `census_objected` | no - the "independent" explorer is the attacker's own URL (doorsB-1) |
| POST /entry | 9412 | player's page; seats relaying a client's copy (`x-arena-relayed`) | entry contract decode, round held, censusObjection, seating, funded(), stake ceiling, federation port/gateways/fee rule/bonded, donation/reserve outputs | DB entries (`round.enter`), tx_steps; outgoing relay to the seats the client missed (entry-relay.js, skipped when the header is set) | yes - the relay header only suppresses the relay of the caller's own entry |
| GET /federation-invoice | 9617 | player's page before entry (old invoice-first path) | none | federation.receive (an LNv2 invoice at the federation) | yes in practice - main.js passes no `federation`, so it answers 409 (dormant) |
| POST /tx-timing | 9788 | the page holding the order's session key | Ed25519 sig by the entry's session key over timingMessage | DB tx_client_timing upsert, size-capped (tx-record.js 94) | yes |
| POST /proof-pull | 9865 | another signer node that formed a two-first-marks proof | none (entry must be held here) | outgoing /late-first-mark, /entry-void, /equivocation to every peer of the round (verify.js 1028-1075); a verified pair is kept (round equivocation table) | partly - what is kept is verified, but every request starts a fresh 3-per-peer fan-out, not single-flighted (doorsB-6) |
| GET /share | 10016 | another signer node collecting stake shares | asker named in `?signer node=`; answer sealed to that key; released only when final + lock claimable (stakeSecrets.answer) | with `proof=1` or no result: proof pull fan-out (verify.js 1028); `gatherOnProof` spread | partly - GET that fans out on demand (doorsB-6) |
| POST /outcome | 10096 | attestors / anyone handing on a signed attestation | `attestationStands` / `valueAttestationStands` (threshold of named or drawn attestors), `attestationTimely` (deadline, #1151) | DB outcome_attestations (`putOutcomeAttestation`), timer `settleAttestedSoon` | yes |
| POST /game-outcome | 10118 | anyone handing a source round's signed result | source committee signatures by the source's threshold (game-market.js `hold`), sigs capped at 64 | DB held market outcome / VOID, timer `settleAttestedSoon` | yes (markets area) |
| POST /h2h-want | 10164 | a lobby page that found no open head-to-head table | none | memory `round.__h2hWants` (one ms per hosted h2h game); read by the operator's grid keeper, which publishes a grid tx (run-testnet4-paid.mjs 531-535) | partly - by design any page may ask; at worst the keeper keeps publishing a grid every ~30 min as with RPS_GRID_ALWAYS=1 (not reported) |
| POST /here | 10177 | a tab sitting at a head-to-head table | BIP-340 sig of any identity key over (round, key) | memory presence tables (256 tables x 32 keys) | partly - any fresh key fills a table / the 256 tables; presence decides nothing (cosmetic, not reported) |
| POST /reveal | 10211 | the player's page, to every seat of the round | move+salt hash to the entry's commitment (`revealStands`); identity: sig of ANY key over (round, entry, key) - not bound to the entry's player | DB h2h_identities (INSERT OR IGNORE, round.js 3478), head_to_head_reveals (INSERT OR IGNORE 3495), may close the round (`round.close` + `afterClose`) | partly - the identity is first-writer-wins and unbound (doorsB-2) |
| all POST doors above | 323 (`read`) | - | - | whole request body buffered in memory, no size cap | no (doorsB-8) |

Doors in the range that only read (no row): /headers, /bond, /proposals, /market-sources, /config, /roles, /census, /guardian-bonds, /entry-void, /names, /refused-first-mark, /evidence-blocks, /start-forfeit, /game-icon, /network, /plugin, /games, /api/rounds (reads, but builds the full listing uncached - see doorsB-4), /api/round-result, /nostr-results, /badge-*, /donation-gifts, /items, /reach-nonce, /served, /block-random, /series-template, GET /series, GET /round, GET /handout, /stake, /settlement, /tx, /txs, /payments, /order-locks, GET /entry, /foreign-receipts, /equivocation, /late-first-mark, /canonical, /replay*, /transcript, /closing, /results, /postings, /attestation-word, GET /outcome, /polymarket (router), /price-samples, /round-result.

Read only. Every path below is under `packages/arena-node/` unless it says otherwise. `read()` (server.js 323) has no body cap and applies to every POST row (doorsC-9).

##### SM-D3. Doors (10290-12876)

| door | server.js line | caller (who is meant to call it) | auth / proof checked | state it moves (where persisted) | guarded? |
|---|---|---|---|---|---|
| POST /price-sign | 10290 | leader seat of sample k (legacy, protocol < 5) | leader's BIP-340 `leaderSig` (price-feed.js `#signAsk` 271-317) | one price per (round, slot): `price_signed` (CAS `#stepSign` 260) + `signed` map | yes (#1181 fix) |
| POST /price-attested | 10290 | any seat (fetchEnds) | threshold of committee sigs (`hold` 319-357) | `samples`/`tapes` memory, ends in `price_ends` INSERT OR IGNORE | yes; mid-samples first-wins lives in memory only (lost on restart, low) |
| POST /price-reading | 10290 | committee seat (protocol 5) | committee key signature (`reading` 614-644) | `heard` memory; ends rewritten in `price_ends` (INSERT OR REPLACE of the whole reading set) | partly: no time window on a committee seat's reading (median absorbs one) |
| POST /batch | 10326 | batch leader seat | order-batch.js `accept` 379-405 → `#check`/`#signGuard` | `market_batches` + order/event rows (`#store` 407-423, conflicts refuse) | yes (#1150 fix) |
| POST /batch-certificate | 10326 | any seat | threshold seat sigs (`certify` 439-469) | `market_batches.certificate`, rows moved | yes (#1150 fix) |
| POST /batch-void-ask, /batch-void | 10326 | round seat | `voidAsk` 520 / `applyVoid` 542 (signed ask) | `market_batch_declines`, VOID | yes (#1167 fix) |
| POST /sell | 10326 | player (any seat relays) | entry session key over sellId (`#sellStands` 242-255) | `market_book_events` INSERT OR IGNORE (`ask` 257-267) | partly: one entry can add unbounded sells (free nonce) until close |
| POST /cancel | 10351 | player | session key over cancelId; entry close | `cancels` (round.putCancel) or a book event | yes |
| POST /donations/read | 10417 | dev client | recipient key ECDSA + 10 min window | deletes `donation_outputs` rows of that key | yes (replay only re-deletes) |
| POST /exchange | 10446 | page holding e-cash of `from` | none (bearer e-cash); id = sha256(string) (ecash-exchange.js 78) | `ecash_exchanges` row + seat's e-cash of `to` paid out | **no: doorsC-2** |
| POST /lock | 10457 | page / relaying seat | takeStakeLock 5074 → verifyStakeLock stake-lock-signer-node.js 269-332 (federation holds the entry's own outpoint, contract id) | `stake_locks` INSERT OR REPLACE (round.js 2380) | yes (outpoint fixed by the entry; repeat is idempotent) |
| POST /fee-lock | 10486 | page | verifyFeeLock (same file, ~340-375) | `fee_locks` | yes |
| POST /refused-lock | 10514 | page of a refused round | handout A0/refund key + federation status | `refused_locks` INSERT OR REPLACE (round.js 2360) | yes |
| POST /forfeit-commit | 10587 | a round seat gathering a forfeit | none (forfeit.js `commit` 436-460 needs only that the forfeit is due) | nonce pair in memory `pairs` | **partly: doorsC-5** |
| POST /forfeit-share | 10587 | same | own commitment is in the list (`share` 462-482) | pair.list/share in memory (one list per pair) | **partly: doorsC-5** |
| POST /forfeit-signature | 10587 | same | verifies under claim key / KeyAgg (`take` 508-533) | `forfeits` (putForfeit) | yes |
| POST /settle-ack | 10636 | round seat | none; signs only the table it computed (settlement.js `ack`) | ack signature | yes |
| POST /settle-commit, /settle-share | 10645, 10655 | round seat | `x-settlement-ask` node-key signature (#1075) | nonces in memory | yes on 2.0; open on 1.9 (see doorsC-5) |
| POST /settle-signature | 10621 | round seat | verifies over own rebuilt txid (`take`) | `lock_settlements` | yes (#1170/#1171 scope) |
| POST /payout-address | 10707 | player | session key; first address stands | `payout_addresses` | yes |
| POST /settle-sends | 10752 | coordinator seat | sendPlanAskOf (node key, #1154) | `send_plans` | yes |
| POST /settle-taken | 10777 | asker | threshold of signed acceptances (`takeCertificate`) | plan certificate | yes |
| POST /send-commit | 10814 | sending seat | none (winnings-send.js `commit` 506-530: needs a plan row; `hash` only filters) | nonce pair in memory | **partly: doorsC-5** |
| POST /send-share | 10814 | sending seat | own commitment in the list (`share` 532-549) | pair.list/share in memory | **partly: doorsC-5** |
| POST /winnings-paid | 10826 | seat that asked the gateway | PLAN_ASK.PAID signature (#1185) | send PAID | yes |
| POST /resend-sends | 10858 | round seat | sendPlanAskOf RESEND (#1154) | attempt N+1 plan | yes |
| POST /series-publication | 10973 | anyone | tx is the chain's first publication; parents prove fee (publisher-payout.js 24-44) | `series_publications` INSERT OR IGNORE (round.js 3091) | yes |
| POST /referral-name | 11184 | site owner | site key signature (referral-names.js) | `referral_names` + fan-out once | yes (#1190) |
| POST /reserve-payout/commit\|share\|record | 11210 | guardian seats | signed asks (reserve-payout.js `askStands` 488, record 681) | FROST nonces / payout rows | yes (#1156/#1159) |
| POST /funding | 11249 | anyone, forwarded once | object signature by any key (funding-book.js `add` 317-389) | `funding_items` + forward to every seat (header `x-arena-forwarded` only suppresses the forward) | **partly: doorsC-6** |
| POST /donation-ballot | 11257 | anyone, forwarded once | proposer/approver signature, any key (donation-ballots.js `add` 62-77) | `donation_ballots` + `retally()` + forward | **partly: doorsC-6** |
| POST /address-announcement | 11548 | any node | node key signature, any key (address-book.js `take` 17-27) | `address_announcements` + memory `map` (loaded at boot), pulled by every seat | **partly: doorsC-6** |
| POST /founding | 11554 | drawn node | signed setup code (founding-seat.js `take`) | founding memory | per #1161 |
| POST /absence | 11567 | guardian seats | attester's own signature, any key (absences.js `offer` 64-74) | `held` map (cap 4096) + absences file | **no: doorsC-4** |
| POST /emergency-departure | 11580 | owner page | census advert names the emergency key (takeEmergency 2831-2848) | `emergencies` + file + forward | yes |
| POST /departure | 11607 | leaving guardian's node | signature by the node key the notice names, any key (`offerDeparture` 78-86) | `notices` map keyed (fid, peer) (cap 4096) + file | **no: doorsC-4** |
| POST /seating | 11614 | seats | certificate against own draw (`keepCert`) | `seat_certs` / equivocation | yes |
| POST /present, /presents | 11621, 11700 | drawn nodes | drawn for the round (seating-agent.js `takePresent` 333-365) | `seat_presents` | yes |
| POST /presence | 11638 | seats | PRESENT signature by the key it names, round held (presence-book.js `takeProof` 309-318) | `presence_proofs` INSERT OR IGNORE | partly: any fresh key adds rows (doorsC-6) |
| POST /absent | 11664 | posting (duty) node | **none**; shape only (presence-book.js `keepClaim` 386-419) | `absent_claims` INSERT OR REPLACE (418) | **no: doorsC-3** |
| POST /stall-notes | 11676 | seats | seat signature, round held (stall-book.js `take` 56) | stall notes | yes |
| POST /heartbeats, /heard | 11684, 11688 | members | committee member signature (heartbeat-agent.js) | heartbeat rows | yes |
| POST /node-facts | 11759 | any node | node key; bonded unless the census is unknown (node-facts.js `offer` 90-104) | `node_facts` + fan-out to every seat | partly (unknown census takes any key) |
| POST /halt-observations | 11814 | census seats | census seat signature (halts.js `take` 127-134) | halt observations + persist | yes (#1158) |
| POST /liquidations/events | 11836 | arbitration set | k-of-set signatures (arbitration-events.js `offer` 42-56), capped | events + file + fan-out | yes |
| POST /liquidations/spent-set | 11844 | guardians of a halted fed | record guardian + halt proof (liquidations.js `offer` 28-42) | `copies` memory | yes |
| POST /slash/&lt;id&gt;/carriers | 11865 | carrier node | carrier node key + carrier rule (`takeCarrierPegIn`) | carriers | yes |
| PUT /slash/&lt;id&gt; | 11871 | anyone | hash = id; abandoned/theft: threshold record; double: judged | `relayed` (forever) + `slashStarter.handed` | partly: any parseable proof is kept forever and handed to the starter (doorsC-7) |
| PUT /transcript/&lt;hash&gt; | 11909 | publisher of a run | only taggedHash(bytes) = path | `relayed` INSERT OR IGNORE, never pruned (round.js 3605) | **no: doorsC-7** |
| POST /final-sig | 11947 | committee seats | committee signature + timing (takeFinalSig 3640, final-sig.js 80-98) | `final_sigs` / `final_sig_evidence` (round.js 2145-2157) | partly: doorsC-8 |
| POST /audit | 11961 | auditor or forwarding seat | VRF/eligibility (`auditDesk.take`); forward needs seat signature | audits + forward + relays | yes |
| POST /objection | 12013 | anyone | receipts on every checkpoint + replay (verify.js `checkObjection` 1460, deduped by bytes) | `pending_objections` (withPendingObjection 410) then objection; 503 with nothing stored while this seat cannot judge yet (#7788) | yes (#1173) |
| POST /dkg | 12175 | committee seats | contribution checks (`dkg.accept`) | epochs; `peerMakesEpoch` 3561 | yes |
| POST /census-sign/commit\|share | 12231 | census-key holders | census-sign.js | nonce sessions | known: #1155, #1187 |
| POST /census-dkg/ready\|deal\|statement | 12257-12278 | holders of the run | holder signatures (census-key-run.js 178-226) | run state | yes |
| GET /forfeit (writes) | 11049 | player / anyone | forfeit due on own record (forfeit.js `forfeit` 536) | fan-out to peers, `forfeits` | yes (public return door by design) |
| GET /claim-key (writes) | 11295 | page | this node assigned | `wantedTables`, `makeClaimKey` 3586 (DKG fan-out) | yes (once per committee) |
| GET /dkg (writes) | 12184 | seat that missed a deal | none | `peerMakesEpoch` scan, `epochMissedAt` (cap 4096) | yes (CPU per unknown id) |
| GET /federations?fresh=1 (writes) | 11803 | health page | none | `fedRecords.gatherAll` fan-out to every guardian, mirrors | partly: doorsC-10 |
| GET /founding?members=1 | 11560 | health page | none | asks every drawable node | partly: doorsC-10 |
| GET /federation-record (signs) | 11515 | gathering seat | `left`/proof params | a signature | per #1157 |
| GET /reruns, /final-sig (sign) | 11330, 11926 | holders | none | fresh signatures, no state | yes |
| GET /settled, /lock-settlement | 11030, 11005 | pages | none | `summaries` cache (cap 4096) | yes |
| GET /reserves, /capacity | 11116, 11766 | pages | none | `reservesKept` (2 keys), `capacityWas` (per fed) | yes |
| GET /settle-sends (signs) | 10735 | asker | none | signed headers | yes |
| GET /slash-pegin (writes) | 12250 | escrow signers | start read here | `slash_pegins` + a client peg-in address (slash-release-run.js 205-218) | yes |
| ws /play `close <round>` | 12617 | (test harness only) | **none** | `rounds.state = CLOSED` (round.js `close` 1649) + `afterClose` 3987 (replay, sign, settle) | **no: doorsC-1** |
| ws /play `watch`, receipts, marks | 12566, 12650-12670 | players / peers | session key / receipt signatures | `watching` per socket, receipts | yes |

A seat that cannot open its share of a deal complains only when the dealer signed the deal and proved beside it that it knows the deal's ephemeral secret; that complaint proves the deal bad to every member, and its dealer is in no Q proposed or signed from then on; a key t members signed before keeps the deal, and each of them its share. A proposal that comes together with t valid SIGNs of its Q proves that key to every member it names, also one that was shown another proposal, another SIGN or another deal of the dealer first, or heard the complaint before the deal: it takes the named deals by their ids for that key alone and keeps its share (kanban #7305). Otherwise the seat drops the deal and tells nobody (ruling 22072 on #6273). A complaint proven after the key is made retires that key at every seat that holds its share, also after a restart: it goes on signing for the rounds locked to it, and its dealer is in no later key epoch's Q of that committee (rulings 22120 and 22223). A member may prove it at any time while the key is served: back after its own epoch FAILED it still reads the others' bundles once a start, and each seat passes the proof on until the others show it. The limit: one dishonest dealer whose deal is bad for exactly the two members that are absent while the key is made; four honest members and the dealer form the key, and the dealer can then hold the stakes under it until the locks expire. It takes three of seven failing together; no stake is lost, the winner goes without his win. A key no attempt can form leaves the round VOID, and no stake is taken.

A key whose Q holds a dealer proven bad is retired at every seat that holds its share, from the moment that seat keeps the proof (rulings 22120, 22223, 22263). **A round keeps the key it opened with:** one whose entries were open by then goes on with the retired key to its end, with or without a lock in it, also once a newer key is served; one that opens later takes no stake on it (GET /claim-key 409, the lock doors refuse) and is served by the next key epoch's key. A round of a grid opens 10 minutes before its start, or two of its game's round periods and 2 minutes when that is more (Up or Down: 32 minutes), never before its committee time (ruling 22274, stakesOpenAtMs); a grid's first two rounds from the committee time, because a page offers them however far ahead when no grid runs before them; a day round from its start, no entry is taken before it (ruling 22293); the lock doors take no stake for it before that and name the time, so stakes laid ahead tie no later round of the day to a key. No key changes inside an open round: seats decide one by one, and would end on two. The key watch passes the proof on, does not count the retired key as attested, and opens the next key epoch without the 30 minutes of being short. Limits: in the rounds open at that moment players go on staking under a key with a crooked dealer, a day round for up to a day; two seats that hear the proof on two sides of a round's opening can differ in that round; a member without a share of the key of a past slot does not read it late.

With `ARENA_REQUIRE_DEAL_PROOF=1` (#6273, ruling 22072) a seat takes, relays, proposes and signs no deal without its dealer's proof that it knows the deal's
ephemeral secret; a proof that comes later beside the same signed deal makes it good. An epoch is read as before when the seat holds its share, when t members signed a proposal
naming the seat, or when the seat itself signed a proposal naming a deal it has no proof of (dkg.js `refusesUnproven`): a share of a key that may exist is never given up. The
seat's own deal of older code has no proof and gets none; it counts for nothing at that seat in that epoch and is never dealt anew.

A table's claim key has an epoch (#4450; #6202, ruling 22024; `src/key-epochs.js`, `keyEpochWatchTable` in server.js): SERVED(e) -> SHORT (fewer than the threshold attest
key e; kept in memory, a restart counts the 30 minutes again) -> OPEN(m) -> SERVED(m), or the next slot. Time is cut into slots of 31 minutes from one fixed moment that is the
same in every seat; in slot m the only epoch a seat can open or join is m, with the slot's start as its clock, and only in the slot's first 15 minutes. A seat opens it after 30
minutes SHORT and joins it on one member's word at once; while its own key is attested only when f + 1 members (three of seven) name it, and then it opens nothing itself. A row with another number or start is not read; a formed key's row always is, so a
lock made to an older key keeps it. A slot without a key is written FAILED at its end and changes nothing: key e is served on. The health watcher says a seat whose clock is over
10 s off, and the day three quarters of the 65535 numbers are used (2029-11).
A seat watches a paid table that was asked for or whose key it holds, so also after a restart; a table nobody asked for and without a key is not watched and gets none.
For a slot without a key a seat signs its STALLED word only while the key it serves has been SHORT at its own watch for 15 minutes, or while it holds none.
GET /claim-key names the epoch of the key it attests; a round locked at this seat to another key than the served one is counted by no watch (nor by #4470's): the first later round of the same members that is not is asked.

Doors in the table: 68 rows (80 doors counting the grouped ones).

## 7. Money paths, end to end

*From #1210, `money.md`.*

Only what audit 2 does not describe, or where audit 2 is now wrong (audit 2 reserves.md SM-5 still says the exchange key is sha256 of the string; see D / SM-D1).

#### Part A: deposit, wallet, withdraw, zap

Only what audit 2 does not describe.

##### SM-MA1 Where the page's balance and "held federations" come from (the seam every inflow writes into)
Every inflow has to leave one of two marks, or its federation's wallet is never opened again on a later page:
- a history row `arena.ledger.<fed>.<id>`;
- a pending deposit key `arena.deposit.pending.<fed>.<op>`.
- Read by: ledgerFederations (page-lock.js 3399-3413), the open list of ARENA_SUM_BALANCES (index.html 8146-8153), withdrawFederation (federations.js 303; it picks only from summed parts), and the join's `have` (index.html 3757, read from ARENA_WALLETS only).
- Writers per inflow:
  - deposit: pending key at the invoice, row at Claimed;
  - swap / move / evacuate: row after Claimed (CLIENT-7);
  - collect: row 'winnings'/'refund' (3088);
  - zap / referral: row 'zap-in' / 'referral' after the collect (index.html 6710);
  - **e-cash exchange: no row and no key, ever** (ecash-transfer.js 290-319; ARENA_EXCHANGE_INTO index.html 5122-5152).
- The in-flight part of the sum scans only `arena.ecash.pending.*` (index.html 8193). It never scans `arena.ecash.exchange.*`, although `ecashTransferMsatInFlight` (ecash-transfer.js 86-93) is written to count answered/handed exchange records.

| inflow | mark before money moves | mark after | counted while in flight |
|---|---|---|---|
| LN deposit | pending key (pendingAdd 1033) | row dep-<hash> (depositRowOnce 1067) | yes (wallet issuing) |
| merge | `arena.ecash.pending.*` record | none needed (same federation) | yes |
| exchange in | `arena.ecash.exchange.*` record | **none** | **no** |
| zap / referral collect | none (seat listing) | row zap-in / referral | n/a |

##### SM-MA2 Zap and referral collect (identity.js collectZaps 254-289), per outpoint, browser-wide
- `found`: one listing per outpoint, from the first seat that answers (262-268). Each later seat's version is ignored.
- Per pass, each outpoint not yet seen moves to one of four states:
  - `waiting`: no open wallet client for `d.federationId` (272-273). Retried; no wallet is ever opened for it.
  - `failed`: the refund threw, or the federation refused (279, 282). Kept in `arena.zaps.notheld` as silent (kanban #7758), also when another federation named answered: asked again after a quarter of its counted age, from a minute up to an hour, and never filed. The first pass in which every federation named answers counts its age from zero. A row not held whose other version names a federation with no wallet here is kept the same way. A call that fails after 5 s or more closes its federation for the rest of the pass, and the lists are then written after each row.
  - `collected`: `accepted` (280). Added to seen.
  - `spent`: `stored_before` null in the named federation: spent, or not there yet (kanban #7758). Settled for the pass only when every other version naming another federation was asked too; one that waits settles nothing. Kept in `arena.zaps.notheld` and asked again after a quarter of its counted age (at least 1 hour, at most 1 day), filed after 14 counted days. A row that every seat listing it dates 30 days back or more is kept the same way and asked once a day: a row's age, and with it the device's clock, sets only the wait. A row only an older page filed is asked once more while it is young, and then filed when two seats list it or every seat answered and every federation named gave its answer; a leaderboard payout among them goes on the 14 days. It is due at once when its rows name more federations with a wallet here than at any ask before (the player opened the payout's own federation).
- Persisted: `arena.zaps.collected` (the last 500 seen outpoints, in browser storage, not per phrase), 285. Memory: ARENA_ZAPS_IN.
- Driver: index.html 6698-6716 (20 s after load, then every 60 s, no new pass while one runs, a hanging one holds the next for 10 minutes at most (kanban #7758); `clients` = ARENA_WALLETS only, 6701).

##### SM-MA3 Withdraw (page-lock.js withdrawCollected 2758-2789, withdrawPlayerWallet 2791-2801; lock client lib.rs withdraw 583-640)
- States: asked -> invoice (pasted, or made by NWC) -> `ln.send` (fedimint persists the send state machine) -> Success | Refunded | Failure.
- Nothing is written by the page before or during the send. The 'withdrawal' row is written only on Success while the page is still open (2799, 3121).
- Duplicate guard: only fedimint's, per wallet database. The operation id is `(invoice, attempt)` (fedimint-fork modules/fedimint-lnv2-client/src/lib.rs 563, 698): a second send of a paid invoice from the SAME wallet is refused. No guard spans wallets: the player wallets of other federations, other phrases, or a round's tab wallet (tabLockWallet).

##### SM-MA4 Seat-side index of settlement payouts to keys (settlement.js indexDonationKeys 2750-2770)
- `donation_outputs` rows for 'donation key', 'reserve' and 'frontend' (website/referral) payouts. These rows are what GET /donations serves: to dev clients, to the page's collectZaps and to the reserves' book.
- Written at: the single-federation ACCEPTED path (2653-2660), indexRecovered (2776-2805), the backfills (2825-2865, which read only `lock_settlements`).
- **Never written** for an any-federation round's per-federation rows (#settleFederations 2671-2742). Even if it were, `federationId` would be taken from the round contract (2753), which is 32 zero bytes for such a round (constants.js 144-145).

#### Part B: stake/fee lock, entry, fees in force

Only what audit 2 does not describe.

##### SMB-1 An entry's stake at one seat (implicit; the seam the settlement reads)
Tables: `entries` (entry_id PK), `stake_locks` / `fee_locks` (entry_id PK, `outpoint` TEXT, **no UNIQUE on outpoint**, store.js:956-982),
`stake_seen` (INSERT OR IGNORE), `donation_outputs`.

| from | event | guard | to |
|---|---|---|---|
| none | POST /entry -> `round.enter` (round.js:535-762) | round open, fee/donation by **constants** (714-722), handout A0 = stake point; **no check that another entry of the round uses the same playerPubkey, stake point or lock outpoints** | entry stored |
| entry | POST /lock -> takeStakeLock -> verifyStakeLock (stake-lock-signer-node.js:270-331) | `stakeLockAt(outpoint)` read at 285, then 1-3 awaited federation calls, then `putStakeLock` INSERT OR REPLACE (322): check-then-act, not atomic | stake lock kept (+ stake_seen, or waits for fee lock) |
| entry | POST /fee-lock -> verifyFeeLock (341-379) | **no outpoint-in-use check at all** | fee lock kept (+ stake_seen if stake waits) |
| stake_seen | planOf / #attestedPlan / #bookPlan (settlement.js:1036-1059, 651-667) | locks put in a `Map` **keyed by playerPubkey hex**; a second entry of the same key overwrites the first | plan (claims looked up by key, lock-settlement.js:126/264/289/559/720) |

Invariant the settlement assumes but no door enforces: one stake lock, one fee lock and one entry per player key per round.

##### SMB-2 The fees in force for one round (derived; three readers)
Source: `feesFor(contract)` = funding book `feesAt(censusHeight)` (server.js:1993-1994), FEES_TODAY until a fee proposal is accepted
(fee-proposal.js:28-44, 164-180; `roundNodeBps`, `roundReserveBps`, `marketNodeBps`, `marketReserveBps` change by vote alone, no developer approval).

| reader | uses | where |
|---|---|---|
| page (entry it builds and locks) | the set its seats name, `round.feeSet` / `round.feeBps` | index.html:3591-3600; join.js:52-53; reserves-page.js:103 |
| /entry door, gifts at /lock | the set in force (`roundSplitBps(feesFor(rc))`) | server.js:9502, 5085 |
| `round.enter` (the same door, a few lines later; also the relay path) | **constants**: RESERVES_NODE_FEE_BPS, `roundSplit()` default, manifest `entryFeeBpsOf` | round.js:714-722 |
| settlement fee table | the set in force (`roundFees` -> feeBps nodes; markets `marketRates(manifest, fees)`) | settlement.js:622-626; order-batch.js:53-60 |

No state is persisted; the disagreement appears the moment an accepted proposal activates.

#### Part C: settlement payout, re-sends, donation index

Only what audit 2 does not describe.

##### SM-C-1 A send's next attempt (attempt N+1), and who owns it (implicit)
Rows: `winnings_sends` / `donation_sends` / `late_winnings_sends`, one row per (entry or send id, attempt). round.js:2466-2475 `putSendPlan` is INSERT ... ON CONFLICT(entry_id, attempt) DO NOTHING.
- none -> PLANNED(N+1, own invoice): `proposeResend` winnings-send.js:418-441. Called by `sendAll` for a HELD attempt-0 share (763-770) and for an expired attempt (834). It writes its own row at 437 first, then offers it (`offerResend` 448).
- none -> PLANNED(N+1, peer's invoice): `checkResend` 465-496, door POST /resend-sends server.js:10858. It refuses when this seat already holds any other attempt N+1 (470-473, 493-494).
- PLANNED(N+1) -> FUNDING -> SENDING -> PAID / expired -> N+2: `sendAll` 772-835.
- PLANNED(N+1) -> deleted: **no such edge**. `dropPlannedSends` (round.js:2512-2519) deletes attempt 0 only.
- Who may run `sendAll`: every seat where `turn().mine` (settlement.js:3030-3050). That is every seat of the round once the chain is (n-1) x 2 blocks past the beacon (payout.js:121-146), and the sweep runs on every seat every 60 s (server.js:4719-4732).
- Attempt 0 has a convergence rule (`check`: a lower `planKey` from a seat replaces the kept plan while `replaceable`). Attempt N+1 has none. See MONEY-C2.
- 1.9: winnings-send.js:398, 412, 440-469, 616-686; round.js:2352-2357, 2398; settlement.js:2103-2121; server.js:3785. Same.

##### SM-C-2 Settlement-paid key outputs in the donations index (`donation_outputs`, implicit)
Rows of kind 'donation key' (developers), 'frontend' (the website that brought an entry) and 'reserve' (a market's protocol reserve) of a landed settlement, keyed by outpoint `txid:idx`.
- none -> indexed: `indexDonationKeys` settlement.js:2750-2765. It is reached only from the ROUND's own row: 2548, 2558 (`indexRecovered`), 2653, 2656, and the backfills 2824-2846 and 2848-2885, which read `lockSettlement` / `lockSettlementsIn` (round rows only).
- indexed -> deleted: POST /donations/read (the recipient's read receipt).
- Readers: GET /donations server.js:10406-10409 (arena-donor `gatherDonations`, packages/arena-donor/src/donor.js:90-112, reads nothing else); the reserves book and reserve payouts `reserveRows` server.js:1967-1968; website totals server.js:11173.
- Never written for: a federation row of a round that takes any federation (`#settleFederations` 2671-2743), and a late settlement (`settleLate` 815-873). See MONEY-C1.

##### SM-C-3 Where a winner's page learns what it is paid (implicit)
- GET /lock-settlement (server.js:11005-11021) answers the round's own row, or each federation row (`fedSummary`).
- GET /settled (11030-11045) lists the qualifier keys of round settlements.
- The page collects from these only: page-lock.js `settlementOf` 2203-2230, `redeemPayout` 2280-2317, `redeemPayoutsAcross` 2348-2378.
- A late settlement's row (`late_lock_settlements`), its txid and what it pays are served by no door. See MONEY-C3.

#### Part D: exchange after #1207, liquidation payers, reserve move

Only what audit 2 does not have, or has wrong after the fixes.

##### SM-D1 E-cash exchange after #1207 (corrects audit 2 reserves.md SM-5, which still says "key: sha256 of the string")
ecash-exchange.js (same file on both lines). Key = `noteKey` (:47-50): sha256 of the decoded base32 bytes (lowercased, prefix stripped, trailing bits dropped, as fedimint `decode_prefixed_bytes`), or the legacy sha256(trimmed string) when a row with that key already exists (:109-110).

| from | event | to | guard / write |
|---|---|---|---|
| none | first POST, hour cap and B balance ok | RECEIVING, receive_asked=0 | INSERT OR IGNORE (:133) |
| RECEIVING | before each reissue ask | (same), receive_asked=1 | `markAsked` (:141) written BEFORE the tool runs |
| RECEIVING | tool throws (timeout, lock busy, WrongFederation) | RECEIVING (asked=1) | 503, nothing else (:144) |
| RECEIVING | Success | TAKEN, in_msat = **the client's balance rise** (tool main.rs 2.0 1296-1306, 1.9 1123-1133) | :146, :166 |
| RECEIVING | AlreadyReceived and the row had not asked before | REFUSED | :147-151 (the #1207 guard) |
| RECEIVING | AlreadyReceived, asked before, earlier Success, carriedMsat | TAKEN, in_msat = carriedMsat (face of the notes) | :152-166 |
| TAKEN | in_msat > 0 | SENDING (pay_msat = min(in, want)) | :171-178 |
| TAKEN | in_msat = 0 | **TAKEN, 409 "carried nothing" - no transition exists** | :173 |
| SENDING | keyed send read back / made | PAID | :185-209 |

Checked against variants: re-cased, mixed case, Unicode case-folding (Rust and JS both map U+212A to `k`), whitespace (both trim the same JS-trimmed string), changed trailing bits: one noteKey. Re-wrapped notes (an ECash with an extra Invite/Default field or another field order) decode to other bytes and so another key, but also to another `OperationId::from_encodable(&ecash)` (mintv2 lib.rs 978), so the second reissue is a real double spend the federation rejects (Rejected -> REFUSED), not an AlreadyReceived. fedimint's decoders are canonical (BigSize, `consensus_decode_whole`, enum length checks), so I found no two byte strings for one ECash. The RES-3 fix holds for the variants I tried. The one gap left is narrow: a legacy row (keyed by string, receive_asked NULL so "asked") left in RECEIVING before the upgrade, whose reissue never reached the federation. A re-cased copy is then a new row that receives Success and is paid, and the legacy row's retry then gets AlreadyReceived/Success and is paid as well. That needs a pre-upgrade RECEIVING row whose receive failed before it was submitted, so I do not report it as a finding (fix: when a legacy key is hit, also check the noteKey and treat both keys as one row).

##### SM-D2 Who pays a liquidation claim (seam between SM-10 and SM-13 of audit 2), 2.0 only
One claims ledger (the arbitration set's door, liquidation-claims.js `claims` Map, which keeps nonce, amount, payoutPk and height only, :58) and two payers:
- the arbitration set's escrow: payOutLiquidation (liquidation-claims.js 144-235). escrowTxid (the on-chain escrow moved into a safe federation at the window's opening, :156-165), then claimedMsat, then note batches. It pays `plan(fid, { escrowMsat: v.claimedMsat })` (:179) and records what it paid in `v.paidNonces` / `v.payouts` (the arbiter's state file).
- the census-key liquidation escrows (liquidation-escrow-run.js `buildAt` 259-265): owed = `claimsOwed(accepted, coveredMsat)` (arena-protocol liquidation-escrow.js 120-124). coveredMsat comes from GET /liquidation-claims `paidNotes` (server.js `liquidationLedger` 4614-4623), and the door computes that over `escrowMsatOf(fid)`, the on-chain escrow UTXO (tools/arbiter.mjs 443-448, `gettxout`).

Intended invariant: for each nonce, arbiter paid + census-key paid <= face, paid once. Persisted in two places (the arbiter's state file and the seats' liq_claim_locks / liq_carried), and the coverage that links them is recomputed on every read rather than taken from what was paid (MONEY-D3).

##### SM-D3 Drained-federation reserve move id
reserve-move.js 17 `moveIdOf(from, to)` = one id per (drained X, destination). reserve-payout.js `moveRound` 983-1050: every pass `moveTargets` lists the move while X holds anything unspent. A record PAID or terminal (CLAIMED, REFUNDED, SHORT) is skipped for good (:1007). States: none -> PLANNED -> ... -> PAID -> CLAIMED (terminal). Nothing makes a second move for the same pair (MONEY-D5).

## 8. Effects and their records (crash/restart)

*From #1210, `crash.md`.*

These are only the ones audit 2 did not describe, or described without the crash edge.

#### SM-A Arbiter slash posting (`state.handled[proof]`, tools/arbiter.mjs)
Persisted in `ARENA_ARBITER_STATE` by `keep()` 75: one whole-file `writeFileSync`, no temp file, no fsync. It is loaded at start with
an unguarded `JSON.parse` (74).

| from | event | to | guard |
|---|---|---|---|
| absent | handle(): judged, bond unspent (`gettxout` 205), built, `post()` ok | `{ done, posted, players, escrowSats, ... }` | written by pass() 396 AFTER `post` returned |
| absent | `gettxout(bond)` null | `{ done: true, why: 'the bond is spent already' }` (no `posted`) | 206 |
| absent | handleAbandoned(): `gettxout(out, true)` null | `{ done: true, why: 'that output is spent already' }` | 120 |
| handled with `posted`+`escrowSats` | payOut | stages ... settled | 399 |
| handled without `posted` | - | final: no payout, no event (arbiterEvents 347) | |

Invariant intended: every bond this set spent by path B has a handled row carrying `posted`. It does not hold (CRASH-1).

#### SM-B Arbiter escrow split (`v.stages[]`, arbiter.js payOutSlash 419-497)
none -> stage `{ txid, pegIns[{ address, sats, vout }], kept }` (pushed 455 AFTER `post` 451) -> per peg-in `claimedMsat` -> `pay`
(keyed, #1174) -> `paidTxid` -> `stage.done` -> next stage from `kept`, or `settled`. Each pass asks the fed client for fresh peg-in
addresses (440) before it builds. On a legacy wallet module that is a new address per call; on walletv2 it is the same address.

#### SM-C Liquidation escrow into the safe federation (`state.liquidations[fid]`, liquidation-claims.js 143-221)
none -> `escrowTxid + pegInAddress` (written 163 AFTER `spendEscrow` 160 posts) -> `claimedMsat` -> note batches (keyed) ->
remainder (keyed). `spendEscrow` (tools/arbiter.mjs 296-308) answers "spent or unknown" when `gettxout` of the escrow is null.
The claims book (`claimsFile`, 450-451) is a whole-file `writeFileSync`. Its `load` turns any read error into `[]`.

#### SM-D Gateway held proof journal (held-proof-run.js 20-101)
wait -> sending (`sendAsked` written before gatewayd's send) -> funding (the notes kept) -> locking -> reading -> expiring -> refunding
-> sendback -> homing (the notes kept) -> done. The journal is written tmp + rename (gateway-held-proof.mjs 59). Every send has a
write-ahead guard except one: the client's send of the money home at 94 is unkeyed, and the notes are written only after it answers.

#### SM-E Protocol-5 own reading (price-feed.js 158, 577-606, 751-766)
Per `(round, k)` and `(round, 'tape')`: none -> signed (`this.mine`, MEMORY ONLY) -> posted to the committee. The legacy path
writes `price_signed` before its signature leaves (175-178, #1181). This path does not. Receivers (`reading` 614-646): one key with
two different readings of one sample counts for neither.

#### SM-F Census-key anchor post (census-key-anchor.js 87-108)
none -> commit tx to `carrier(secret)` sent -> reveal tx sent. `secret` is `randomSecretKey()`, kept in a local variable only. Any
throw between the two sends returns `{ ok: false }`. Nothing records the commit.

#### SM-G Durability under every SQLite write-ahead record (store.js 64-76)
`journal_mode = WAL`, `synchronous = NORMAL` (both lines, 1.9 store.js 69). A commit is durable across a crash of the PROCESS. It is
not durable across a power loss, an OS crash or a VM hard stop: the WAL is fsynced only at checkpoints (`wal_autocheckpoint = 10000`
pages). The SQLite documentation says so: "a transaction committed in WAL mode with synchronous=NORMAL might roll back following a
power loss or system crash". Every "written before the effect" step on a seat (#1160, #1171, #1181, #1186, `keepDeal`, `putEpoch`,
`putResult`, `receive_asked`) stands on this.

## 9. Interleavings inside one process

*From #1210, `concurrency.md`.*

Only what audit 2 does not describe, or describes only for one writer.

#### K1 Who may run a round's winnings sends (in-memory serializers)
Two serializers guard one action, `WinningsSender.sendAll(round)`:
- `settle()` keeps one promise per round in `#settling` (settlement.js 2.0 2510-2521, 1.9 1616-1627). `#settleOnce` calls
  `sendWinnings` -> `sendAll` when the row is already ACCEPTED (2.0 2532-2535) and right after a submit lands ACCEPTED (2.0 2661).
- The winnings sweep keeps one boolean, `sweepingWinnings` (server.js 2.0 4716-4733, 1.9 3782-3799). It calls
  `settlements.sendWinnings(rid)` (settlement.js 2.0 3124-3139, 1.9 2197-2212). For a row that is not ACCEPTED, that goes through `settle()`.
  For an ACCEPTED row it calls `winnings.sendAll` directly, outside `#settling`.
- Invariant the code assumes (send-state.js header): one proposer at a time moves a send row. Nothing enforces it across the two serializers.
- Late sends (`sendLate`/`settleLate`) have only the late timer as caller (`sweepingLate`, server.js 2.0 4739). That is a single serializer, so no finding.

#### K2 Stake lock binding (`stake_locks`)
- Row: entry_id (PK) -> outpoint, fields, contract_id (store.js 2.0 956-963, 1.9 879-886). Written only by `verifyStakeLock`
  (stake-lock-signer-node.js 2.0 322, 1.9 196) via `putStakeLock` (round.js 2.0 2380, INSERT OR REPLACE).
- Invariant, as the code comments it: "ONE LOCK IS ONE ENTRY" (stake-lock-signer-node.js 2.0 283-287, 1.9 167-171).
- Guard: `round.stakeLockAt(outpoint)` is read once, before 3-5 awaits (arenaLockStands 291, status/contractId 300, verifyEntryGifts 316,
  roundMintsFees 326). There is no UNIQUE on `outpoint` and no check again at the write.
- Writers that can run at once for the same outpoint: POST /lock (server.js 2.0 10457), POST /order-locks from a peer via `takeEntryParts`
  (server.js 2.0 ~5151, which calls takeStakeLock), and the seat's own retries.
- Settlement reads the locks into a Map keyed by player key, not by entry (settlement.js 2.0 659, 775, 1042).

#### K3 Reserve payout row: plan identity under compare-and-set
- `transition(pid, from, to)` (reserve-payout.js 2.0/1.9 233-261) does `UPDATE ... WHERE proposal = ? AND state = @from`. It checks the
  state only, never `plan_id`.
- The row's plan can change while it stays in PLANNED: PLANNED(N) -> EXPIRED -> PLANNED(N+1). This happens through `expireIfDue` plus
  the re-plan in `round()` (2.0 863-930), or through `learn` -> `mayReplace` -> `expireIfDue` (2.0 842-858).
- `submit()` reads the plan at the start of the pass and awaits `sign(plan,'tx')` and `txidOfPlan` (a tool spawn). It then moves
  PLANNED -> SUBMITTING with that plan's txid and signature (2.0 1073-1083, 1.9 1075-1080).
- Driver: the funding chain `setInterval(..., 120000)` (server.js 2.0 1995-2002, 1.9 1877-1884) runs
  `decide -> voteRound -> decideFees -> reservePayouts.round`. It has no busy flag, so a pass longer than 120 s overlaps the next one.

#### K4 Background loops and their overlap guards (checked list)
| loop | file:line (2.0) | guard |
|---|---|---|
| winnings sweep | server.js 4719 | `sweepingWinnings` (see K1: not shared with settle) |
| late sweep | server.js 4740 | `sweepingLate` |
| attested settle sweep | server.js 856-890 | `sweeping` |
| settle recover / retryUnsettled | server.js 4198-4217, settlement.js 2451 | `recoveringNow`, `#retrying` |
| founding | server.js 5973-5975 | self-rescheduling setTimeout |
| arbiter pass | tools/arbiter.mjs 474-478 | `passing` |
| funding + reserve payouts + moves | server.js 1995 | **none** (K3, CONC-3) |
| reserve DKG | server.js 1722-1736 | **none**; DKG fetches have no timeout (CONC-4) |
| claim-key DKG | server.js 3600-3640 | `claimKeyRuns` per epoch; DKG fetches have no timeout |

## 10. Decisions several seats must share

*From #1210, `consensus.md`.*

Only those not already in sections 1-6 above, or where that description is incomplete.

- **SM-1 Donation ballot (developers' set vote, §27A.4.1).** Table `donation_ballots(id PK, kind, proposal, hex, at_ms)`
  (donation-ballots.js 20). Per proposal, derived on every `retally`: open -> approved (validFrom = the approval's at_height + 1)
  | refused (proto/donation-vote.js 97-135).
  - Guards: the signer's signature, an approval only for a proposal held here (else 404, 68), and each recipient counted once by
    lowest at_height (124).
  - Not guarded: at_height is a number the signer picks (it is never checked against any chain). Approvals arrive only by POST,
    plus one fire-and-forget forward (server.js 1417-1420). There is no pull, and a POST carrying `x-arena-forwarded` is not
    forwarded at all (11262).
  - Consumers: `approvedSets()` -> `donationSetInForce` -> `donationSetFor` / `ballotRecipients` / `donationInForceRefusal`.
    The last one is memoised in `inForceKept` (1538-1543), which is cleared only on a network package change (6506, 6574),
    never when a ballot approves a set.
- **SM-2 Config proposal intake (proposals.js).** audit 2 B1 has the states. Missing there: intake fixes `votingFrom`,
  `votingUntil` and `repeal` ONCE, from `historyFor(net, publishedAt)` (99-111). That history is built only from proposals this
  seat already holds and has decided. The peer pull walks each peer's list newest first (133), takes at most 256 (156), and never
  re-checks a kept record.
- **SM-3 Ballot census per proposal (ballot-tally.js 204-209).** Memory only: none -> read (`o.census`), kept until the proposal
  is decided, its count is reset by a reorg, or the seat restarts. The read is main.js `chainRead` -> `chainCensusKept` (399-430).
  Its cache key carries the block hash and `standingKeysName(censusKeyScan.standing())`, but no read waits for
  `censusKeyScan.scannedTo() >= height`.
- **SM-4 Census view (main.js 599-647).** Memory: absent -> reading -> held short of the beacon (re-read every 10 s) -> held
  complete. "Held complete" is terminal: it is never checked against the chain again, and the `views` map does not evict (341).
- **SM-5 Round beacon.** none -> held (beacon-source.js 103) -> dropped when the 400-header window shows another block at its
  height (121-127). Each beacon is also written to `round_beacons` (round.js 2899-2904), and that stored row is served whenever
  beacon-source holds nothing (server.js 1567).
- **SM-6 Signer nodes (`signer_nodes`).** none -> assigned. INSERT OR IGNORE (round.js 159-168). Assigned once by POST /round
  (server.js 8672), the posted-ahead sweep (5274-5281) or the series writer (5379-5381), and never re-derived. Only v2 rounds are
  rewritten, by a seating certificate (round.js 178-200).
- **SM-7 Window presence evidence.** `seat_presents` (seating-agent.js 358), `presence_proofs` (presence-book.js 316), `hb_beats`:
  all INSERT OR IGNORE, with no receive time. The only time gate is the seating close held in the in-memory `starts`, which drops a
  round 10 min after its start (seating-agent.js 258, 486-487).
- **SM-8 Seating certificate as one seat knows it.** none -> one certificate (the seat stops reading peers, seating-agent.js 501)
  -> equivocation (`seat_equivocations`, 192-200). A second certificate can arrive only by POST /seating.
- **SM-9 Who is in a round, per seat.** `entries` INSERT OR IGNORE (round.js 768).
  - Paths in: the door, the relay (head-to-head only, server.js 9513 and 10475), `importEntry`, `takeAcceptedEntry`.
  - Time limits at the door: CLOSED; start + 37 s for a late-join entry new here (round.js 590); entry close only for attested
    and head-to-head rounds (621, 661).
  - `stake_seen` / `stake_seen_tick` are written once, when this seat's lock verification finishes (round.js 1873-1894).
- **SM-10 First mark, per seat and entry.** none -> held | `start_forfeits` (round.js 1063-1081) | `refused_first_marks` |
  ENTRY_VOID.
  - Forward answers per peer (`first_mark_offers`, server.js 2052-2074): receipted / refused (any 404 or 409) / late / unanswered.
  - Two start lines: the door uses `max(joinTick, stakeSeenTick) + 900`; `startLine` (§13C/§16) uses `joinTick + 900`
    (round.js 2918-2925).
- **SM-11 Head-to-head reveal.** Taken once at the door, timed by this seat's clock (proto head-to-head.js 50; server.js
  10206-10230). At the close, peers' reveals are carried in once, with no time check (verify.js 743-772).
- **SM-12 Fee proposal outcome.** Table `fee_outcomes`: none -> accepted | refused. INSERT OR IGNORE (funding-book.js 270), with
  no transition out, and it is not reopened when its vote is (130-139).
  - Developer approvals: `funding_items` kind `fee-approval`. Any number per developer, no deadline; read `ORDER BY at_ms`, and
    the last one counts (proto/fee-proposal.js 145-158).
- **SM-13 Halt height.** Derived and never persisted (halt-proof.js 57-87): recomputed on every call from the observations kept
  now and the census now. The arbiter freezes its own `v.halt` once, from the first seat that lists the halt
  (tools/arbiter.mjs 317), so two views exist.
- **SM-14 Proof-judge verdict cache.** proof-judge.js 139-165, memory: absent -> judging -> true | false, kept until 256 others
  push it out. Nothing revisits a kept verdict when its inputs (reserve key, entries held) change.
- **SM-15 Reserve key, for payees and plans.** server.js 1698-1722, reserve-key-cache.js: one key per federation, the current
  epoch only, no history.

## 11. State the 2026-11-06 fixes introduced or changed

*From #1210, `fixes.md`.*

Only what audit 2 does not describe, or describes wrongly. Every entry is persisted unless it says memory.

- **Liquidation pending-outputs claim** (client; missing from client.md SM-C3). Key `arena-liquidation-pending-<fid>`, written with putRoomy.
  The code is in arena-client/src/liquidation-claim.js:114-133.
  - Moves: none -> kept (in the window and pendingOutputs is not empty); kept -> posted (the door answers ok); posted -> posted (posted again after 1 h).
  - kept|posted -> none on `taken`, which is true when **any** accepted claim under the payout key is listed.
  - The same `taken` drops a notes record that is only `kept` (line 72), not just a posted one. SM-C3 says only posted records are dropped.
- **Pending deposit** `arena.deposit.pending.<fed>.<op>` (correction to client.md SM-L4). The code is in arena-client/src/page-lock.js:1019-1135.
  - pending -> gone on depositEnded (Claimed writes its row first, or Expired, or Failure).
  - pending -> gone also when the entry is in `lost` and **any** wallet's scan read the stream to the end (line 1133). That wallet may be another phrase's, and the receive it found may still be running.
  - Entries name no phrase.
- **Re-send slot, attempt N >= 1** (addition to settlement.md SM-7/SM-8). winnings-send.js:418-497.
  - Written by putSendPlan with ON CONFLICT DO NOTHING. There is no replace edge, no drop edge and no tie-break; dropPlannedSends (round.js:2512) clears attempt 0 only.
  - HELD's only edge is HELD -> HELD (send-state.js NEXT).
  - A round whose latest row is REFUNDED stays in roundsWithUnpaidSends (round.js:2523-2531) and is visited every minute.
- **Reserve payout** (corrections to reserves.md SM-1). reserve-payout.js:88-96.
  - SUBMITTING has no edge to EXPIRED (line 91). Its kept `submit_sig` is handed in on every pass with no height check (1073-1088).
  - EXPIRED is reached only when every input is unspent (548-555). A plan with one spent input that this seat holds no record for stays PLANNED for good.
  - SHORT is terminal and is written from transient reads (694-707, 887-893).
- **E-cash exchange** (update of reserves.md SM-5, after #1207). ecash-exchange.js.
  - Key: noteKey, the sha256 of "notes:" plus the decoded bytes. A string that does not decode is lowercased instead. A legacy row keeps the sha256 of the trimmed string (108-110).
  - `receive_asked` is 0 on a new row, set to 1 before each ask, and NULL on a legacy row (NULL counts as asked, line 140).
  - On RECEIVING with AlreadyReceived: a row that asked before goes to TAKEN; a first ask goes to REFUSED (147-161).
- **Funding payment row** (reserves.md SM-6). funding-book.js:187-216.
  - null -> FIXED -> CANCELLED, plus FIXED -> FIXED (refix).
  - A refix is allowed while no part is payable at the tip, and the "payable" test is false when the tip is unknown (213-216).
- **Funding/leaderboard vote** (correction to reserves.md SM-7). The "blocks by hash" are null after an RPC error:
  - main.js:482 blockHashAt returns null on any error;
  - funding-book.js:127 swallows it again;
  - 177-179 then write the outcome with last_hash NULL, and 137 never checks that outcome for a reorg again.
- **Order batch** (gap in markets.md SM-1). A seat that signed another set of batch k answers a void ask with that signature (order-batch.js:536-537).
  - That signature is neither a decline nor a vote for the asked set.
  - With two leader-signed sets of k, nothing leaves SIGNED (FIXES-22).
- **Update stage** (addition to federation SM5). update-stage.js 38-100; server.js 1675-1687.
  - `members` is every census guardian_of entry, including gone, departed and dead ones; members with no endpoint drop out of `peers`.
  - Both kinds read SILENT, which holds a place on trial with no expiry.
- **Slash carrier margin** (gap in reserves.md SM-12). slash_margin_owed is shared by every output of one federation.
  - payOn reads it fresh (slash-release-run.js:638) and is not part of the keyed payout's ASKED record.
  - On a read-back it is still cleared by its current value (670, 681).
- **Liquidation claim lock** (gap in reserves.md SM-13).
  - held -> free only when the chain shows the held escrow output spent without the claim (liquidation-escrow-run.js:111-117). There is no timeout and no release when a signing fails.
  - The owed set a holder builds depends on its own locks (265), so two holders can build different outputs for one start.
- **Release send** (gap in reserves.md SM-14). slash-release-run.js:337-347.
  - SENT is terminal even if the transaction later leaves the mempool.
  - A send refused because the same txid with another witness is in the mempool ("txn-same-nonwitness-data-in-mempool", which the ALREADY regex at line 42 does not match) moves sending -> proposed. The next pass rebuilds and re-gathers.
- **Slash fee coin** (gap in reserves.md SM-14). slash-start-run.js:151-160.
  - filing -> funded on any send error that ALREADY does not match. That includes a lost answer, and the signed bytes are cleared.
- **Census-key shares held** (census-key-store.js:75-88). After #1188 a holder keeps two epochs of one key for 288 blocks; a new epoch's shares are written at local completion, before its record stands.
  - held(publicKey) with no epoch answers the **newest** epoch.
  - census-key-run asks by the standing generation's epoch (137, 394). The slash signer does not (slash-start-run.js:77, 186; server.js:4638 heldKey).

## 12. The page, its storage and its frames

*From #1210, `page.md`.*

Only what audit 2 does not describe, or describes wrongly.

#### SM-P1 Game catalogue -> tile -> chosen game -> lobby filter (memory, address bar)
- `fetchGames` (games.js 25-75): every node's `GET /games`. A game is kept when `gameIdOf(manifest) === id`. The developer's signature is never checked: `manifestStands` has no caller in arena-client or index.html.
- `oneTilePerGame` (games.js 79-100): groups by `${manifest.gameDevPubkey}:${gameName}` and shows the highest `manifest.version`.
- Chosen (index.html 6923-6925): the address's `game=` (an id, else `tiles.find(name)`), else the tile pressed. #1132 swaps an id with no live rounds for its tile (6930-6940).
- After the choice:
  - `ARENA_GAME_ID` / `ARENA_GAME_IDS` (7004-7009): every version for nextblock, otherwise the shown version only.
  - `ARENA_UNITY = game.known && name==='nextblock'` (8507).
  - The lobby keeps only rows whose contract game id is in `ARENA_GAME_IDS` (8614-8618).
- Persisted: `?game=` and `arena.game-name.<id>` (6977). Nothing else.

| from | event | guard | to |
|---|---|---|---|
| none | /games answers | id = H(manifest) | listed |
| listed | grouped | claimed dev key + name | version in a tile |
| version | highest `version` in its group | none (no signature, no parent check) | shown version (the tile) |
| shown | `?game=name` or a press | - | chosen; lobby rows = rows of the shown id |

#### SM-P2 Shop catalogue (memory)
`shopOf` (item-buy.js 158-164) picks the newest manifest of a game NAME that sells items, whatever its developer key, and nothing checks its signature. `buyShopItem` (index.html 9342-9371):
1. Takes the donation sets from a paid row of any version with that name.
2. Pays.
3. Posts the record to `shop.game.nodes`, the nodes that served the chosen manifest.

`ownedItems` (item-buy.js 127-135) uses the first seat that answers 2xx. Recording and retry are covered by CLIENT-8.

#### SM-L2 correction: payout and stake notes are per round, not per phrase
Audit 2's SM-L2 lists the notes `arena.payout.*` / `arena.stakeback.*` next to the per-seed record `arena.collect.<round>.<seed16>`. The notes are keyed by round and order only:
- `${PAYOUT_NOTE}${round}${orderTag(order)}` (page-lock.js 2286, 2944)
- `${STAKE_NOTE}${round}${orderTag(order)}` (2457, 2955)
- `arena.slash-payout.<round>` (2390, 2429)
- `orderTag` (2517): '' for order 0.

Storage is localStorage (`roundAsk` index.html 4351-4354, `vault()` 2756). A note is final:
- redeemPayout and returnStake return `{ok, final, kept}` from it (2287-2289, 2458-2460).
- lookOwed reads it as `collected` (2945, 2956).
- collectState makes `collected` terminal (2633-2645).

#### SM-P3 Head-to-head move (sessionStorage `HIDDEN_KEY`, index.html 3257; RPS client memory)
1. hidden (entry with a commit)
2. The reveal is sent when the local clock passes `entryCloseMs`:
   - the page's timer at close + 120 ms (7114-7117);
   - the RPS client's refresh at `Date.now() >= entryCloseMs` (RPS index.html 977-978).
3. revealed: `ARENA_GAME.reveal` answers `ok` when any one seat answers 200/201 (7133). The RPS client stops retrying on `ok` (978: `revealing.delete` only if `!x.ok`).
4. Seats carry reveals from peers without the window check (verify.js 738-775, "a peer's door already was").
5. The result is read from the fullest single seat (7163-7198).

Persisted: the hidden move and salt in sessionStorage. The rest is memory.

#### SM-P4 Round link at load (address bar)
The boot (9609-9611): `showTheLobbyIfOneWasNamed()` is false for any address with `round=`. `lobbyQuery` returns null when a round is named (lobby.js 90), and `dailySearch` returns null for any query (index.html dailySearch). Then `joinOrBackToTheLobby` (9206). First (kanban #4235): a round link this tab did not write itself (no `arena.ownRoundLink` mark in its session) asks the player to confirm the join; Cancel drops `round`/`play` and opens the lobby. Then:
- `play=1` and the start more than 5 s ahead: heldRoundLink joins from the lobby with `{ link: true }` (9192), no further press.
- Otherwise: `joinTheRoundIfOneWasNamed` (3278). It reads the round from the link's own `node=` list (join.js 97-140, 838) and goes straight to the stake (3443 `pays`; 3676 `use === 'new'` makes a new lock).

The only prompts on that path:
- an unknown federation (5056-5082);
- the contract warnings (5103), shown only when a warning code exists;
- the swap confirm.

#### SM-P5 Market order placement (memory; lock record SM-L1)
States: entry 201 at a seat, then `accepted`, then placed.
- `accepted` resolves on the lock client's acceptance, or on any one seat's 201 for `/lock` (`seatSaw`, market.js 155-170, 176).
- placed (`first`, 201-213) is the first seat that holds the entry and the locks.
- committed (`onCommitted`) needs `sharesNeededFor` seats (178-181; index.html 3982, 4026).

#### SM-P6 App client frame (no state, a trust boundary)
`gameClientFile` (games.js 107-127) accepts only bytes whose SHA-256 a manifest of that developer key and name pins, fetched from this page's own origin, `games/<name>/index.html`.

The frame is a blob of those bytes (index.html 7316): same origin, so it gets `localStorage` and `window.parent`. The seeds in plain hex are `arena.seeds` (2514) and sessionStorage `arena.player.seed`. `window.parent.ARENA_WALLETS` holds the live lock clients. Under arena-embed.js the client and engine run in the host site's window (arena-embed.js 24-27).

## 13. State the 2026-11-10 audits (5, 6) introduced or changed

Audit 5 (#1399, base 1502786b) and audit 6 (#1415, base eb7fd30fc) for release 2026.1.9.27. Each machine as it stands after its fix; the ticket that fixed it in brackets.

#### SM-11 (add) Entry finality: the head-to-head window
- The objection window is the contract's W: 600 s, or 60 s for a head-to-head game (5 s on regtest), §13A as ruled 2026-11-10 (#1398). `Round.open` refuses a W that does not fit the game kind and network (`objectionWindowFits`); windows, standing, lock expiry and the price feed read W from the contract.
- The duty poster names 60 s for RPS only with `ARENA_H2H_WINDOW=1` until §13A.1's audit exists (#1400, build #1412).

#### SM-F1 (change) Funding signal period end
- The cutoff is the end block's header time (`endTimeAt`, the launcher's `blockHeaderTimeAt`), the same on every seat; a signal counts when some seat held it by then. `funding_signal_ends.seen_ms` is only the fallback without a chain (#1410).

#### SM-M1 (change) Book or pool
- A two-outcome round is a book iff a threshold-certified batch holds an order (`order-batch.js isBook`); batches take only orders whose locks their signers verified. Settlement reads the other seats' batches before deciding; a pool settles over plain picks only (#1411, spec §0A.7b ruled #1417).
- The door refuses a plain pick once the round is a book; an order is not refused for picks. A plain pick in a book is no entry of it: its stake secret stays sealed (stake-secret.js) and its lock is returned at once (forfeit.js, as §23.2 REFUSED).

#### SM-21 Feedback report (`reports.state`, feedback-store.js)
| from | to | by | guard |
|---|---|---|---|
| none | new | POST /feedback `{event}` (`take`) | kind 27842, signed within a day, bug or improvement, >= 50 characters, a node report names its node, a named screenshot exists; one row per event id; `number` = MAX + 1, unique (#1413) |
| new | accepted | admin `approve` | not ours; a player (finished a round), except level node; <= 3 per key in 7 days; weekly budget 100,000 sat except critical and node; level node: a node report, one per key, one per node, the first 10; the level stored normalised (#1422) |
| new | rejected / duplicate | admin `move` | a reason; a duplicate names an earlier report by id or number |
| accepted | rejected | admin `move` | its reward link voided by compare-and-set; refused while paying or paid (#1402) |
| accepted | paid | `claim` / `settle` | its reward paid |
- `note` changes the ticket in any state and the level only while a report is new (#1422). A report is counted toward the limits when kept, per address by `ipKey` (#1424). The page signs from the tab's own seed, so a report from the games screen is kept too.

#### SM-22 Feedback reward link (`rewards.state`)
- open -> paying (claim, compare-and-set, the invoice for exactly the amount) -> paid; paying -> open on a sure failure or a `settle` read failed >= 180 s after the try; open -> void when the report is rejected (#1402).

#### SM-19 (change) Faucet book
- Player grants and refills run in one queue (`one()`), admin actions in their own (`oneAdmin`) (#1419). A queued request whose connection closed takes nothing.
- Invoice grant: the row is booked before paying; a verdict that is not final is booked as `pending` with its payers, a removed row whose payer may still pay is kept in `unsure`; a sweep in the queue reads each payer's `listpayments` every 2 min and sets the book to SUCCEEDED / FAILED (#1421).
- Invoice grant: the row is booked before paying; a verdict that is not final is booked as `pending` with its payers, a removed row whose payer may still pay is kept in `unsure` (never cut for room: while it holds 500 rows no new invoice grant is paid, kanban #2132); a sweep outside the queue (`sweepPayments`, every `FAUCET_SWEEP_MS`, 2 min; one pass at a time) reads each payer's `trackpayment <hash>` and then applies only its own decisions to a freshly read book in one synchronous step: pending + any SUCCEEDED -> booked; pending + every payer FAILED or "not initiated" -> row removed; unsure + any SUCCEEDED -> booked again unless a row with that hash exists; unsure + all FAILED/none, or no IN_FLIGHT after 24 h -> forgotten (#1421, #1426). See SM-19b for what the sweep reads.
- E-cash welcome: a note is taken by rename into `taken/`; the row keeps its file; the same caller (`ipKey`) asking again within 15 min gets the same note (#1419).
- Limits: per address by `ipKey` (an IPv6 /64 is one), 2,000,000 sat an hour, 10,000,000 a day; screenshots by `ipKey`, a day byte cap and a free-disk floor (#1405).

#### SM-C8 (change) Owner actions and the owner statement
- Add-bond and roles changes are kept in `owner_actions` before the broadcast (#1374); the same ask again is answered "already" only while its transaction is in the mempool or mined, else built again (#1423).
- GET /owner carries a statement signed by the node key over [node, owner, atMs]; the node bounty's checklist counts only such a statement, at most a day old, the newest (#1418).

#### SM-X1 Explorer admin marks (`marked`, `admin_ips`)
- POST /api/mark with the admin code marks keys and, for kind owner, keeps the caller's address (`admin_ips`, IPv6 by /64) (#1414).
- An address is the admin's for 48 h after its last code mark. POST /api/mark-ip marks only entry ids the explorer holds, never over an existing mark, the row naming the address (`by_ip`) (#1420).

#### Absences, spent set, arbiter, reserves (changed rules)
- Absences: the store is read back whole at start, each signature verified again, capped per federation at `max` (#1404).
- Spent set: the newest session where one content has n - t + 1 distinct guardian signers (#1408).
- Arbiter slash intent: an RPC error is "wait", never "posted" (#1403).
- Reserve payout: rows whose round this seat cannot read are `unknown` - taken as a co-signer, never picked as coordinator, never a SHORT while they could cover it (#1409).
- Donation sets: a network's first set is its founding serial; a set's parent is the last set in force below it (#1407).

## 14. State audit 2026-11-12

#### Ballot tally memory (ballot-tally.js `lives` / `spansAll`) vs the kept outcome (kanban #1570)
- Invariant: the serving rule (`spans`, configServesRound) and GET /config (`live`) always answer from every PASSED record in `ballot_proposals`, from the tally's construction on. `refreshLive()` runs when the tally is made (a restart reads the kept outcomes at once) and on every pass that read a tip, including one skipped because the chain did not answer the reorg check (#1152). A restarted seat never serves a round naming the config its own kept outcome replaced.

#### Seat e-cash exchange x liquidation halt (ecash-exchange.js `step`, server.js `halted`, liquidations.js) - kanban #1577
- Invariant: a federation this seat holds HALTED (a signed HALTED record or the seats' halt proof, `liquidations.haltOf`) takes no new exchange, out of it or into it (409), before anything is written or any note is taken.
- `createLiquidations` exports `haltOf` and `haltedFederations`; server.js passes `halted` without a catch. A halt check that throws refuses the exchange (503, nothing taken): "cannot tell" is never read as "not halted". Before the fix `haltOf` was missing, the call threw, the catch answered null, and a halted federation's notes were exchanged here and claimed at the liquidation too (paid twice).

#### Seat e-cash exchange x liquidation halt: an asked reissue (ecash-exchange.js `step`) - kanban #1579
- Invariant: a RECEIVING row that asked its reissue (`receive_asked` 1, or NULL from before #1204) is never stuck by a halt of `from` or `to`. The halt refusal (409, nothing written) holds for a new exchange and for a RECEIVING row that has not asked yet (`receive_asked` 0). An asked row asks the receive again: AlreadyReceived (its own reissue from before the halt) -> TAKEN -> SENDING -> PAID, the player paid in `to`; a fresh Success after the halt (the earlier ask never reached the federation) -> REFUSED, nothing paid, the notes held for the operator. TAKEN and SENDING rows are paid out after a halt as before (#1272).

#### Per-federation settlement rows (kanban #1576)
- Before a round that takes any federation signs anything in any federation, `#settleFederations` keeps the split's federations in `fed_lock_split` (one row per federation, never removed). A federation gets its `fed_lock_settlements` row only at its first SUBMITTING, so a part that fails before that (its port not reachable this pass, fewer than the threshold committed, a share withheld) used to leave no row.
- Invariant: the round is ACCEPTED (`settlementState`), off the retry list (`closedLockRoundsUnsettled`) and open to late settlements (`lateSettlementCandidates`) only when every row is ACCEPTED **and** every federation in `fed_lock_split` holds an ACCEPTED row. A named federation with no row keeps the round SUBMITTING, so `retryUnsettled` asks it again.
- A round with no `fed_lock_split` rows (settled before this change, or a seat that only took handed signatures) reads its rows as before.

#### Federation record kept per federation: the halt start (federation-records.js `halted`, kanban #1578)
- Invariant: `halted[fid].height` is the lowest height of the current run of HALTED records, the same at every seat that holds the run's records, before and after a restart (§23A.5). The liquidation clocks (`liquidatesAt`, claim window, late-claim tail, remainder split) count from it.
- Before: only memory held the run's start. The store keeps the newest record per federation, and `restore()` keep()s that one, so a restarted seat counted the halt from the newest HALTED record, later than a seat that did not restart.
- Now: when `keep()` takes a HALTED record and no halt is held, the start is read from the record history (`historyOf`, which reads `store.loadAt` once): from the kept height down, height by height, while the record is HALTED. Any non-HALTED take still clears it.
- Limit: a seat that first sees the federation by mirror after the run began holds no older records, so it counts from the first record it verified until those records reach its history.

#### SM-E (change) Refused-lock return of a lock /lock refused (server.js POST /refused-lock, kanban #1582)
- "The player entered the round here" now means an entry of that player whose stake this seat saw or whose stake lock it holds (round.js `seatedEntriesOf`'s rule), not any entry it holds: the /entry door takes an entry before any lock (#1437), and a lock /lock refused for it (head-to-head full, another entry of the key staked, a lock after close) is never counted or settled by the round.
- Invariant: a stake lock every seat refused at /lock for an entry they hold is kept at /refused-lock once the entries closed and `unenteredGraceMs` passed, and its forfeit by handout id returns it before its expiry. A lock a seat verified (`stakeLockAt`) is still never kept as refused there, so the seats that settle it and the seats that return it stay disjoint.
- Not covered: a fee lock verified before its stake lock was refused stays a verified fee lock (`feeLockAt`) and only expires.

#### SM-N1 (add) Guardian handle per slot (node-start.js `startNode`, `guardianControl`, cookie watch, exit watch)
- Slots `guardian` and `next`, each a handle: none (`running: false`) / running (one fedimintd, or its systemd unit, on `<store>.guardian[-next]`).
- Every move of a slot's handle - owner start / stop, `retire`, `freshSetup`, the cookie watch's restart, the exit watch's restart, the node's close - runs on that slot's own promise chain (`serial(slot, ...)`), one at a time (kanban #1580).
- Invariant: one fedimintd per guardian data dir, and it is the one the handle holds. A second Start sent while one is in flight finds the first one's guardian running and spawns nothing; a Stop sent during a Start waits for it and stops what it started, so a Stop that answered ok leaves no guardian running.
- After `node.close()` (flag `closed`) no door and no watch starts a guardian again; close stops what each slot holds after the moves queued before it.

#### SM-R (change) Head-to-head close retry (verify.js `#retryClose`, `retry`, `#kept`; kanban #1586)
- A head-to-head entry is signed only from the round's reveals (WIN / DRAW / LOSS, FORFEIT only for no reveal), by `#headToHeadClose`. A close whose decide failed (a sandbox call past ASK_MS, a load past LOAD_MS, a thrown error) leaves each entry HOLDING; the finality watch's `retryClose` (and `retry`) runs `#headToHeadClose` again for that one entry - reveals carried, decide asked, `#sign` - or answers `{ stored: false, why }`. It never reaches the replay pool, `#neverStarted` or `stoppedOutcome`, and `#kept` refuses a head-to-head entry outright, so no seat signs a revealed move as a run that never started.
- `sandboxFor` caches a core's load refusal for the thread's life, except a load that only ran out of LOAD_MS: that one is tried again on the next ask.

#### Round close at start: no close before the seat can learn who is in a round (server.js `afterClose`, kanban #1587)
- Invariant: no close logic (entry-void at the close, settleRound, the stakes, the finality watch) runs before serve() has set `headToHeadReady`; a close asked for earlier - the start's synchronous close sweep, a round overdue while the seat was down - waits for it, so a head-to-head round always goes through membersKnown (#1071) first. A seat restarted past a round's end signs what the threshold signs, never VOID over the entries it alone holds.
- One round's close logic runs once at a time (`closingNow`): the start's sweep and resumingCloses no longer close one round twice in parallel; a second ask while one runs gets the running one's promise.

#### H2H (change) Head-to-head reveal per seat and the verdict signed over it (kanban #1589)
#### H2H (change) Head-to-head reveal per seat and the verdict signed over it (kanban #1589, #1648)
- A seat signs no head-to-head verdict while the round's reveal set is open: a seated entry has no reveal held here and a peer of the round did not answer this seat's `/reveals` pull (`carryReveals` names it in `down`; a 404 - the peer holds no such round - counts as an answer). Its close returns each entry `waiting`, the finality watch closes the round again (`retryClose`, which re-runs `#headToHeadClose` for a head-to-head round) until every peer answered or the result window has passed; only then are all entries decided and signed together.
- Invariant: an entry's result at every seat is decided from every reveal that stood in the window at any seat of the round that answered before the result window closed; two seats never sign opposite verdicts because one peer missed one seat's single pull.

#### H2H (change) Head-to-head verdict per seat: one decision per round (verify.js `#headToHeadClose`, `retryClose`; kanban #2625)
- Invariant: every verdict one seat signs for a head-to-head round comes from ONE decision over one reveal set - never WIN for two players of a two-player round. The first decision of a round (not `waiting`) is kept in `head_to_head_decisions` (round -> the verdicts and the reveals they were decided over, `keepHeadToHeadDecision`, insert-or-ignore) before any of its verdicts is signed; every later close or per-entry retry (`retryClose`, the finality watch's `retry`), after a restart too, signs from the kept decision and does not pull reveals or decide again. Before, past the result window each per-entry retry decided from its own `/reveals` pull: A signed WIN as the lone revealer while the peer holding B's reveal was silent, then B signed WIN when it answered.

#### SM-M (change) Stake-share release in a market order book (kanban #1593)
- `mayRelease` reads the book standing (`bookStanding`) before any other rule of an attested round, a scalar market's too: an order still in an undecided batch is refused, an unfilled order is refused (its lock comes back whole), a filled order is released (`FILLED_ORDER`). The scalar pari-mutuel table decides only a pool. The share door releases exactly the locks the book settlement (`#bookPlan`, `bookSettlement`) claims.

#### SM-H2H (change) Head-to-head seating per seat (round.js `seatedEntriesOf`, kanban #1588)
- Invariant: every seat of one paying head-to-head round seats the same players once it holds the same entries and locks. The seated set is the game's `players` lock-backed entries (stake seen or stake lock held) with the lowest entry ids (kanban #2538; it was the order the entries were first taken at this seat, rowid, which two entries posted at the same moment break) - not the order their locks arrived.
- /lock no longer refuses a valid stake lock because the round already seats its players ("this lock seats no one" is gone): a seat that saw B's lock first and one that saw C's first both keep both, and the close (`membersKnown` -> `takeEntryParts`) fetches any lock still missing, so no seat waits for a lock its own door refuses.
- A locked entry outside the seats is played against nobody and signed VOID; its stake and fee locks are never claimed and expire back to the player (EXPIRE).
- The /entry door still refuses a new entry once `players` lock-backed entries stand (#1437); an entry relayed as accepted is taken as before.

#### SM-M (change) Stake-share release in a scalar pool (kanban #1594)
- Invariant: the share door counts exactly the entries the settlement counts. In a scalar market round that ended a pool (no certified batch holds an order, §0A.7b), `mayRelease` tables only the plain picks whose stake this seat saw - the set `#attestedPlan` and forfeit `#marketRefund` table (#1436) - so a lock is released exactly when the settlement claims it. An order in a pool is no entry of the round: its share stays sealed and its lock comes back whole. A scalar round that is a book goes to the book's rule (filled orders released, `FILLED_ORDER`). Book or pool is read from `isBook` (order-batch.js), wired in server.js as for the forfeit door.

#### SM-E (change) A held head-to-head lock outside the seats (forfeit.js `#outsideTheSeats`, kanban #1582 with #1588)
- With #1588 (merged in #1489): /lock no longer refuses a head-to-head lock as "full", so the lock of a player left outside the seats (seats = the game's players by entry order) is HELD and verified, never refused. Its return is GET /forfeit (forfeit.js `#outsideTheSeats`): a held stake lock of a paying head-to-head entry not in `seatedEntriesOf` comes back once this seat's settlement is ACCEPTED and did not claim it.

#### SM-C1 x SM-C2 (change) E-cash exchange: a seat's 4xx after it took the notes (kanban #1583)
- Invariant: a page exchange record is `refused` (terminal, never asked again) only for notes that were never handed to a seat. While the seat's row is TAKEN or SENDING (or RECEIVING with `receive_asked`), the page record is `handed`, `reclaiming` or `answered`, never `refused`.
- Seat (`ecash-exchange.js`): a row whose notes it took or may have taken (TAKEN, SENDING, RECEIVING asked before) is never answered 4xx for a passing condition: no client of a federation yet (a restart, guardians not answering at boot) or a halted federation answers 503 "ask again". The per-exchange cap is checked only for a new row. A new row, or a RECEIVING one never asked, may still be refused with 409.
- Page (`ecash-transfer.js`): a Rejected take-back after a seat's refusal moves the record back to `handed` with `seatTook` (asked again, same seat, same notes), as after a silence. A record with `seatTook` that meets another refusal is asked again, never taken back from twice. Only `kept -> reclaiming` (`neverHanded`) goes to `refused` on Rejected.

#### SM-T2 x SM-L2 (change) Kept round wallets and the collect record (kanban #1585)
- A tab's round wallets (`roundWallets`) and the empty note (`arena.tabempty.<key>`) are keyed by round and phrase (`walletKey`: `<round id>.<seed hex 16>`), as the round's lock database is (`arena.lockdb.<round16>.<sha(lockSecretFor(seed, round))16>`). A record is looked at, and marked done with its `tabMsat`, only through its own phrase's round wallet: a second phrase's record in the same round never reads the first phrase's wallet or empty note, so its own wallet is never tidied away unread. The browser lock (`arena.round.<round id>`) stays per round. An empty note under the old round-only key is no longer read; that round's wallet is joined and read once more.

#### SM-L1 (change) Stake lock record: a refused record is kept aside (kanban #1584)
- `refused` is decided from three "not stored" reads 2 s apart on a reload (reconcileKeptLock), not from the guardians' word: their consensus can still accept that transaction afterwards.
- refused -> intent (a new PLAY, keptLockStake) now first copies the refused record to `arena.lock.orphan.<tag>.<refusedMs>` (putRoomy); with no room for the copy the PLAY is refused before anything is spent.
- Invariant: no lock record this browser wrote with an outpoint is overwritten without a copy - every transaction the page submitted stays named (outpoint, fields, stake) in `arena.lock.saved`, `arena.lock.intent` or `arena.lock.orphan`.

#### SM-19 (change) Faucet book: one JSON file, several writers (kanban #1573)

- Every writer of the book that awaits anything (bitcoind, lncli) applies only its own change to a book read after its last await, in one synchronous step (readBook -> change -> saveBook). `pay()` (POST /faucet) reads the book for its decision, but pushes its `paid` row onto a freshly read copy after `sendtoaddress`; a refill row booked by POST /refill meanwhile, the sweep's keep/drop/rebook/forget decisions and the refill timer's removals stay in the book. Invariant: a paid refill always has its row in `book.refills` (its day cap counts it).

#### SM-19 (change) Faucet book: the installer's POST /faucet (kanban #1572)
- `pay()` books the address before `sendtoaddress`: a row `{ address, ip, sats, atMs, txid: null, pending: true }` is saved first; a send that answers sets its txid, drops `pending`, and appends the txid to `FAUCET_PENDING`.
- On a failed send the row is removed only when bitcoind answered with an error (it refused the send) or the wallet's `listtransactions` holds no send to that address; a send found there is booked with its txid; anything else (a timeout, no answer, a crash) keeps the row `pending`.
- Invariant: no coins go to an address without a row naming it in the book, so an address is paid at most once whatever the RPC or the process does between the send and the book.

#### SM-I4 (change) Auto-update record vs the update journal's resume (kanban #1581, audit #1489 sm1-node-2)
- Invariant: every rollback of a release on this node is in auto-update.json (`rolledBack: true`, `to` = its VERSION, `commit` = its COMMIT) before the next check reads it - the updater's own (updateOnce), one that threw (#1440), and one the journal's resume made after its updater died (`resumeUpdate`, `resumed: true`; at the service's start through `resumeUnderLock`, or inside `updateNode`). So the #1369 day's wait applies to all of them.
- `updateNode` with `retryRolledBack: false` (the auto updater, unless `bitcoinarena update` forces it) does not move to the release its own resume rolled back in the same call; it answers rolled back.

## 15. State audit 2026-11-12

#### SM-H2H-SEAT x SM-H2H-CLOSE x SM-H2H-SETTLE (change) Seated is not played (kanban #1626)
- Seated (round.js `seatedEntriesOf`, #1437): in a paying round an entry with its stake seen OR its stake lock verified and waiting for its fee lock. It holds a seat at the /entry and /lock doors (`waitsForFeeLock` still blocks a third player).
- Played (round.js `seatedEntriesOf(..., { played: true })`, #1544 in 2.0): in a paying round only an entry whose stake this seat counted (`stake_seen`) - the same set the settlement takes (settlement.js `entriesOnRecord`). A free round plays every entry.
- Invariant: an entry is signed DELIVERED / FAILED / FORFEIT in a paying head-to-head round only if it is in the settlement. `#headToHeadClose`, the reveal door's early close and the match record (match.js `matchOf`) read the played set. An entry still waiting for its fee lock at the close is signed VOID; its counted opponent, alone, is VOID too (fewer than the game's players) and gets its stake back.

#### SM-C-1 / SM-7 (change) Send attempt N+1: two seats proposing at once meet (kanban #1629)
- A peer checking another seat's attempt N+1 (`checkResend`, `/resend-sends`) counts as used only the gateways of attempts <= N (`usedGateways(..., upTo)`), both for the next gateway and for the list `sendPlanStands` checks; its own kept PLANNED attempt N+1 is the competitor, not an earlier attempt. So two seats that each kept their own attempt N+1 through the same next gateway reach the #1241 lower-hash replace and end on one hash; before, each refused the other's offer ("no other live gateway") and no attempt N+1 reached the threshold.
- `proposeResend` picks its gateway by the same bound.
- A kept attempt N+1 this seat already gave a share on (a `resend` or `auth` pair with a list) is never replaced: a swap after signing cannot strand a funded attempt.

#### Ballot tally per proposal (ballot-tally.js `open`, `readHash`; kanban #1633)
- The votes a count holds come from one chain: every height a pass read for a proposal (and the block it went on from) is asked again before the count is tallied or decided. A hash that differs, or a height above the tip now, drops the proposal's open count and the vote cache; its phase is read again from its first block on the next pass. A decided outcome never counts a vote from a block that is not below its anchor on this seat's chain.

#### Seat e-cash exchange (ecash-exchange.js, `ecash_exchanges.state`; kanban #1637)
- Invariant: the seat reissues a player's notes only when it can pay them and the payout fits its hour. Both checks run before EVERY reissue ask: on a new row and on every retry of a row in RECEIVING, not only when the row is made.
- "Can pay": the seat's balance in `to` less what it owes there already (`pay_msat` of every SENDING row, the taken amount up to `want_msat` of every TAKEN row) is at least the row's `want_msat`.
- A check that fails on a row that never asked (`receive_asked` 0) answers 409/429 and leaves the row in RECEIVING, nothing taken. On a row whose earlier ask may have reached the federation (`receive_asked` 1, or NULL from before #1204) it answers 503 and holds the row in RECEIVING (`why` names the reason); the same notes asked again later go on once the seat can pay.
- The hour counts a payout by `pay_ms`, the time TAKEN -> SENDING named it (a row from before: `made_ms`), so a late retry counts in the hour it pays.

#### SM-O1 (add) Owner binding across a crash (main.js `ownerFiles`, owner.js `createOwner`, durable-json.js; kanban #1630)
- `<db>.owner.json` (and `<db>.operator-tokens.json`, `<db>.retire.json`) is written atomically: `<file>.bak` first, then the file, each a temp file + fsync + rename. A reader sees the value before or after a write, never a torn one.
- An absent file (ENOENT) is "no owner" as before. A file that exists but does not parse is read from `<file>.bak`; with no good `.bak` the node refuses to start (`DurableJsonUnreadable`). A claimed node never comes back unclaimed, never writes a new claim code over an owner, and keeps its owner's `leaving` and `settings` across any crash.

#### SM-E1 (change) Refused lock vs stake lock of an entry (kanban #1639)
- One outpoint is never both a lock this seat returns (kept in `refused_locks`, or fated RETURNING in `lock_fates`) and a verified stake or fee lock of an entry. `verifyStakeLock` and `verifyFeeLock` refuse such an outpoint before the federation is asked and again right before the write (`returnedHere`, `refusedLockAt`); this covers `takeEntryParts`/`membersKnown`, which call `takeStakeLock` directly. The reverse already held: POST /refused-lock and a refused lock's forfeit refuse an outpoint that stakes an entry.
- A round that flips back from refused to offered does not take the lock the player handed back: the page locks anew; the kept lock comes back by its forfeit while the round is refused, or at its expiry.

#### SM-B15 (change) Ballot tally: a recount after a reorg keeps the outcome in force (kanban #1635)
- A reorg below a decided proposal's anchor moves it PASSED | FAILED -> COUNTING (`undecide`) as before, but the outcome it had stays in force for the live config (`live`, `spans`, `historyAt`, so configServesRound and configForNewRound) until the recount decides it again: the new outcome then rules (the same one when no vote moved). Invariant: an undecide alone never changes the config live at the tip.
- The replaced outcome is kept in memory and in the record (`undecided.outcome`, proposals.js), so a restart mid-recount still holds it.
- ORPHANED holds nothing: its publication block left, so `undecided.outcome` is dropped at the orphan move and the replaced config is live again at once.

#### SM-C15 (change) Config proposal: its schedule follows the history at its publication (kanban #1631)
- Invariant: a kept proposal's `repeal`, `votingFrom` and `votingUntil` are always those the history live at its publication height gives (`historyAt(net, publishedAt)`, 27A.7.6), at every seat - never the ones frozen when this seat first took it. A seat that took a repeal before it heard of the proposal it repeals (posted to one seat; the peer pull runs every 10 min) no longer keeps the ordinary window for good.
- Each tally pass asks `proposals.reschedule(id)` for every kept, non-orphaned proposal before counting it: `pending` (a proposal activating by then is undecided here: a COUNTING one is not counted this pass), `same`, or `moved` - the record's schedule rewritten from that history (written to the store first; compare-and-set on the record), a decided one back to COUNTING and counted on its new window, and one whose activation is before the end of its cooldown under that schedule FAILED as void (`decided.void`), anchored at its publication block. A record moved carries `rescheduled: { at, was }`.

#### SM-E (change) Stake lock / fee lock per entry (one player key, one entry: kanban #1215, #1640)
- A player key's stake lock and fee lock stand on ONE entry of the round at a seat. A lock of either kind is refused while another entry of the same player key holds a verified lock of either kind there (`otherStakedUnderKey`, stake-lock-signer-node.js), at the door and again at the write. The entry whose lock stood first owns the key; a reload's second entry under the same key (join.js playerFor) gets no lock, so an entry waiting for its fee lock (`waitsForFeeLock`) is never left beside another entry holding the key's fee lock, where neither could ever be seen.

#### SM-H2H-MATCH (change) Match record waits for the round before (kanban #1748)
- match.js `matchOf` keeps a round's match record (INSERT OR IGNORE, never revisited) only once the round before it in the match (the last earlier round of this game either identity played, within MATCH_CONTINUE_MS) is decided here or is not a match. While that round is held with its two entries named and a result still missing, and it is open or closed less than an hour ago (`UNDECIDED_GRACE_MS`: its close waiting on its members, a slow peer's /reveals, a restart resuming closes), nothing is kept and the round answers no match yet; the same holds down the chain.
- Invariant: a round's kept match record does not depend on the order in which this seat decided its rounds - every seat keeps and signs the same score.

#### SM-FV1 (change) Funding / fee / leaderboard vote census is held to its block (kanban #1749)
- `funding_vote_census` stores the hash of block `period.from` it was read at (`hash`; read before and after `censusAt`, a census whose hash moved in between is not stored).
- Every `voteRound` pass, decided or not, compares it with `blockHashAt(period.from)`: a different hash drops the census, every vote block, the vote outcome and a fee proposal's `fee_outcomes` in one transaction, and all are read again on the current chain. A missing hash (RPC error, tip below) changes nothing; a census without a hash (older store) takes the first hash it finds.
- Invariant: two seats on one chain count a vote with the census of the same block `period.from`; no seat keeps a census of a block the chain left.

#### Funding/fee/leaderboard vote (funding-book.js voteRound): the anchor of a decided vote (kanban #1750)
- A vote is never decided without its anchor: the outcome is written only when `blockHashAt(period.last)` answers a hash equal to the hash of the held `funding_vote_blocks` row for `period.last`, and every held row of the period has a hash. A hash read that answers null (above the tip, or an RPC error read as null by main.js `blockHashAt`) decides nothing that pass.
- No `funding_vote_blocks` row is stored without its hash: a block whose hash does not answer is read on the next pass.
- Recovery of older stores: a decided outcome with `last_hash` NULL is counted again once the chain answers the last voting block's hash (outcome and fee outcome dropped, blocks from the lowest hashless row, at most from `period.last`, read again); a held row with no hash is read again with every row after it. So `funding_vote_outcomes.last_hash` is never NULL for long, and a reorg of the counted block always reopens the vote.

#### SM-B16 (change) Ballot tally: the served history is the store's from construction (kanban #1751)
- `createBallotTally` builds `spansAll` (the history configServesRound reads at POST /round and offerRefusal) from the kept outcomes at once, before any pass: it needs no tip. Invariant: after a restart, a PASSED proposal in `ballot_proposals` is in the history a seat serves by from its first request, whether or not bitcoind answers yet.
- `live(net)` needs the tip: until a pass has read one, a network that keeps a proposal answers null and GET /config answers 503, never genesis alone.
#### Seat e-cash exchange (ecash-exchange.js, `ecash_exchanges.state`; kanban #1637)
- Invariant: the seat reissues a player's notes only when it can pay them and the payout fits its hour. Both checks run before EVERY reissue ask: on a new row and on every retry of a row in RECEIVING, not only when the row is made.
- "Can pay": the seat's balance in `to` less what it owes there already (`pay_msat` of every SENDING row, the taken amount up to `want_msat` of every TAKEN row, and `want_msat` of every other RECEIVING row whose reissue was asked - `receive_asked` 1 or NULL, its notes may be with the seat and its answer lost; kanban #2143) is at least the row's `want_msat`. The hour counts those asked RECEIVING rows too; a row is never counted against itself.
- Not e-cash, no row (kanban #2384, #2436): a string the federation's base32 cannot read is refused 400 before any row is written (a RECEIVING row such a string left is closed REFUSED on its next ask); the stake-lock tool answers base32 that is not notes of this federation (does not decode, another federation's, an uneconomical denomination) `Invalid`, exit 0, and the row goes REFUSED with 400. Neither is ever counted as owed or in the hour.
- A check that fails on a row that never asked (`receive_asked` 0) answers 409/429 and leaves the row in RECEIVING, nothing taken. On a row whose earlier ask may have reached the federation (`receive_asked` 1, or NULL from before #1204) it answers 503 and holds the row in RECEIVING (`why` names the reason); the same notes asked again later go on once the seat can pay.
- The hour counts a payout by `pay_ms`, the time TAKEN -> SENDING named it (a row from before: `made_ms`), so a late retry counts in the hour it pays.

#### SM3 (add) Federation record: restore before the first answer (kanban #1765)
- A restarted seat reads every saved record (`federation_records`) back synchronously before its doors open (`federationRecords.restoreNow`, called in `serve` ahead of `listen`), each against its own guardian list: every signature and the threshold. From the first answer a federation saved HALTED, CRITICAL or DRAINING is that status here: `draining()`, `haltOf()` (the #1244 exchange guard), the draining gate, GET /federations and GET /liquidations read it. "No record yet" is never read as OPEN for a federation with a saved record.
- Such a record is provisional; the 20 s `restore` checks it against the census again (same bytes only - a record gathered in between is kept), and the next gathering replaces it as before.

#### SM-8 (change) Kept first send plan: the held plan is the lowest (kanban #1782)
- `planKey` counts a held row (no invoice, payment hash '') as '!', below every hex hash: a plan with more held rows sorts lower than one with fewer, and the all-held plan lowest of all. Hole 1 (a)'s re-proposal with the unreachable donation recipients HELD therefore replaces the first plan at the seats that kept it (`check`, `adoptPeerPlan` take only a lower key), and the round's seats meet on the plan every seat can check. Before, the held key ':' sorted above about 86 % of first plans, the seats split between the two for good and the walk-away never settled.

#### SM-4 (change) Market outcome: one attestation, every seat on the same side of the deadline (kanban #1787)
- Invariant: a seat that takes a standing, timely attestation FRESH at POST /outcome hands the same bytes to the round's other settlement seats (`winningsPeers`: the settlement committee, or the DKG peers before a census is read) before it answers, each post bounded at 3 s. The other seats' `receivedMs` then differs from the first by the hand-on's milliseconds, not by an attestor daemon's per-seat timeouts, so one market round no longer ends FINAL at one seat and VOID by deadline at another (neither the settlement nor the return door could reach its threshold; every lock waited for its expiry).
- A handed-on post carries `handed=1` and is not handed on again; a post that was already held (200), or held as evidence only (the round already FINAL or VOID), is not handed on. Each receiver still checks it in full (`holdOutcome`: stands, timely, window end) - the deadline rule of #1151 is unchanged, so an attestation withheld until after the deadline is refused everywhere.

#### SM-E (add) Entry at one seat: a pool's plain pick reaches the stake-seen state at every seat that holds it (kanban #1790, #1489 sm2-entry-4)
- Invariant: the seats of one attested round (a market) do not hold different sets of stake-seen plain picks once the round closes, as long as one seat verified the pick's locks and the others hold its entry. Each seat's pari-mutuel table (settlement.js `#attestedPlan`) counts stake-seen entries only, so a split set means no threshold ever signs one settlement.
- A plain pick's stake or fee lock taken at POST /lock or POST /fee-lock is handed on to the round's other seats by the entry relay's lock pass (`plainPickRound`), as a replayed or head-to-head round's lock is; each seat checks it with the federation at its own door. An order keeps its own way (the order book's replayOrder).
- The hand-on lives in memory. At every close of an attested round, a resumed close after a restart too, a seat asks its peers (GET /order-locks, `takeEntryParts`) for the locks and address of each plain pick it holds unseen (`pullPickLocks`, a few passes while the outcome is not yet final).

#### SM-E (change) Entry at one seat: a pool pick's lock doors (kanban #1793)
- The same hole as #1554, found again: merged in #1489 onto #1554's `lockAfterCloseRefusal` (and #1598's head-to-head rule before it); of #1793 only the wider "holds an outcome" read (`heldOutcomes`: a game market's held game outcome as well as an attestation) is taken.
- A plain pick of an attested round (a market's entry with no limit price) moves "entered, no lock" -> "staked" only through a lock this seat takes by its round's entry close plus `ENTRY_CLOSE_GRACE_MS`, as a relayed round's (#1260); after that a stake or fee lock new to this seat is refused at POST /lock and POST /fee-lock (409).
- Once the seat holds any outcome of that round (an attestation or a held game outcome, `heldOutcomes`), a lock new to it is refused even inside the grace. A lock already held is answered as before, so a resend still works. Orders keep their own rule (#1150).
#### SM-19 (change) Faucet book: an unsure welcome blocks another (kanban #1834)
- Invariant: an account is paid one welcome, counting the rows in `unsure` - payments no payer has called FAILED or NONE yet, which may still arrive. `grant` and `grantEcash` decide over book.players plus book.unsure (toward the welcome, the top-ups and the day, hour and address caps); a welcome asked while one of the account's welcomes is unsure is answered "your welcome is still on its way" and nothing is paid. The sweep's rebook of a late SUCCEEDED can therefore never book a second welcome row next to one paid meanwhile.
- (kanban #2132) A row leaves `unsure` only through the sweep (rebooked or forgotten), never because the list is full: `grantPay` no longer keeps the newest 500 (other accounts' 500 unsure grants pushed an in-flight welcome out, and the account was paid again); `grant` refuses every new invoice grant while `unsure` holds 500 rows (fail closed).
#### SM-19 (add) E-cash welcome: pool shelf -> taken/ -> book row (kanban #1835)
- A note leaves the shelf only for a welcome the book holds. `grantEcash` renames the note into `taken/` and then writes the book; when the book write fails (a full disk), the note is renamed back to the shelf before the 500, so a retry takes the same note, not the next one.
- At start the faucet puts back every note in `taken/` that no book row names as its `noteFile` (a faucet killed between the take and the book write). It does so only when the book file is there and reads: a lost or broken book puts nothing back, so a note already handed out is never offered twice.
#### Bond outputs of one node x stepping out (serving) x the seat's own advertisement writers (kanban #1836)
- Every writer of a node's advertisement starts from the advertisement IN FORCE as the census reads it (census.js `newestPerNode`): the newest over all the node's bond outputs (an update's height, else the output's own; an update before an own body at one height, then the larger txid) - `add-bond-wallet.js inForceOf`, never `bondsOf()[0]` (the newest output by height). This holds for the seat's own check (`guardianOfFromWallet`, advert-self.js), the owner's roles change and Add to bond, and the tools `testnet4-add-bond.mjs`, `testnet4-step-out.mjs`, `testnet4-advert-update.mjs`.
- Two updates of the node in ONE block (kanban #2190): the later POSITION in the block wins, as `newestPerNode` and `newestUpdates` order them. `regtest-bond.mjs newestUpdateOf` reads the position (getblock verbosity 1), breaks same-block ties of one output by it and carries it as `updatedBy.position`; `inForceOf` orders by it, and its txid tie compares the internal byte order (the census's), not the display hex. An update whose position is not known loses a same-block tie to one that says serving = false.
- Invariant: a node stepped out (its advertisement in force says serving = false) stays out after any post the seat or its owner makes for another reason; only a post that asks for serving = true returns it. Roles, games and guardians the newest update carried are never replaced by an older output's body.

#### Liquidation claim record (`arena-liquidation-ecash-<fid>`, liquidation-claim.js `presentNotes`) (kanban #1837)
- Every claim step is a compare-and-set on the stored record: it writes only when the stored value is still the one this pass read or wrote last; otherwise the step throws and the notes take the "cannot be written" path (back into the wallet, or presented at the signed door at once). A tab never writes over, or removes, a record another tab changed.
- One record per phrase: the federation record names the payout key it was handed over for (`pk`). A record of another phrase is left alone; this phrase keeps its claim under `arena-liquidation-ecash-<fid>-<payoutPk>`. A record without `pk` (an older page's) is presented by whichever phrase finds it.
- An intent is dropped as "left by a closed tab" only when it is older than `CLAIM_INTENT_LIVE_MS` (120 s); a younger one is another tab handing over now, and this pass hands nothing over.
- Invariant: every note that left a wallet (sendAllEcash returned) is kept in exactly one record until the arbitration set takes it.
- (kanban #2184) Notes are never kept in memory only while storage can be written: a `kept` step whose compare-and-set fails because another tab changed the record writes the notes to a record of their own, `<claim key>~<n>` (n < `CLAIM_SPILL_SLOTS`, state kept, this payout key), and every pass presents, posts and drops as taken each such record as it does the claim's own. Only a write that fails outright takes the "cannot be written" path.
- (kanban #2184) A tab that dropped a stale intent and then finds its own wallet empty writes that intent back (the tab that wrote it may be a frozen background tab still in its hand-over) while it is younger than `CLAIM_INTENT_CLEAR_MS` (1 h); an older one is cleared.
#### Settle (change) A round that takes any federation: settled only in every federation of its split (kanban #1838)
- The federations of the split (`planOf` `split.settlements`) are kept with the round (`fed_lock_split`, kanban #1576) by `#settleFederations` (before its turn check) and by every peer's `fedMessage`, right after the plan and before anything is built or submitted there.
- `settlementState` is ACCEPTED only when every row it holds is ACCEPTED and every federation of the split holds an ACCEPTED row; a federation the pass never reached (no port, too few commitments, its shares failed) has no row and keeps the round SUBMITTING.
- `closedLockRoundsUnsettled` and `lateSettlementCandidates` follow the same rule: the round stays in the retry sweep, and its late losers are not asked about, while one federation of its split lacks an ACCEPTED row. The attested sweep, GET /round-result and the season/Nostr readers read `settlementState` (`stateOf`), so they wait with it.

#### SM-2 (change) Config proposal intake: one deposit, two proposals of its proposer (kanban #1840)
- A proposal naming a deposit that a kept proposal of the SAME proposer already names is kept (and taken in the peer pull), up to 8 per deposit; one of ANOTHER proposer is still refused 409.
- Invariant: a deposit that backs more than one kept proposal backs none (proposals.js `counts`). Each of them is void: not tallied, never PASSED into the live config or the serving spans, not pending for `historyAt`, phase `void` (ballot-tally.js). The answer is read from the kept set alone, so it does not depend on arrival order, and every seat that holds two of them agrees.
- Changed by ruling #2591 (c), kanban #2607: a BOUND proposal's identity is its deposit's commitment (proposer key + body hash). Twins - the same body re-signed on the same bound deposit - are ONE proposal: the deposit is not voided, one twin stands for the group (`counts` / `twinOf`: a decided one first, then one holding an outcome through a recount, then a counting one, then the lowest id), votes under any twin id count for it with the #2125 seq rule across all twins, and the other twins show its phase. #2590's tip check for twins is gone. A different body on one deposit (unbound only: a bound deposit commits to the body) stays void.

#### SM-B2 (change) Config proposal intake: one schedule at every seat (proposals.js add/pull/decide, ballot-tally.js, kanban #1842)
- Invariant: a kept proposal's `repeal`, `votingFrom` and `votingUntil` are the ones the history at its publication height gives once every proposal of its network activating by then is decided at this seat - the same at every seat, whatever order the seat learned the proposals in.
- The peer pull checks a peer's records oldest publication first (the peer lists newest first): the proposal a repeal repeals is held when the repeal is checked, and the repeal is refused (503) until that one is decided here.
- A proposal kept before an earlier one reached the seat (read on a history without it) is read again from its own bytes when that earlier one is decided (`decide` -> `rescheduleAfter`): each still-COUNTING proposal of the network published at or after its activation gets its repeal flag and voting window rewritten (written first, state unchanged, `rescheduled` names the cause). A decided proposal is never rescheduled.
- The tally does not count a proposal while `historyAt` at its publication height is unknown (a proposal activating by then is undecided), and counts a proposal whose window moved afresh from its new first block.

#### SM-6 (change) Drawn attestor: readings and words survive a restart (kanban #1844)
- State: `samples` (the seat's readings, the last `KEEP_MS` = 40 min) and `words` (round -> its signed word) now live in the seat's store as well as memory: `drawn_samples (at_ms, price)` written on each `read()`, `drawn_words (round_hex, word)` written (INSERT OR IGNORE) before a word is served. A new `DrawnAttestor` (a restart) reads back the readings of the last `KEEP_MS`, and a round's kept word before signing anything.
- Invariant: a drawn seat that read a round's window [start - 60 s, end] can sign its word for that round after any restart, as the fixed daemon can (arena-attestor.mjs `SAMPLES_FILE`); and it signs at most one body per round: a word kept before a restart is the one served after it.
- Measured (test/wf1489-sm3-market-1.test.js): three of seven drawn seats restarted just after the window's end - all seven sign, the attestation held at 7 seats (was: 4 signed, none held, the market VOID at its deadline); a seat restarted after it signed serves the same word.

#### SM-6 (change) Drawn attestor: a window is signed only when it was read (kanban #2461)
- Invariant: a drawn seat signs a round's word only over a window it actually read (drawn-attestor.js `windowRead`): for each of the two 60 s averages (ending at the window's start and at its end) a reading at most `READ_GAP_MS` (3 x `READ_MS` = 30 s) before the average's first moment, no gap over `READ_GAP_MS` between its readings inside it, and one at most `READ_GAP_MS` before its last moment. Otherwise its word is null (not signed, not kept in `drawn_words`), as before #1844 for a seat without the readings.
- Before: the readings #1844 restores took the last one before a downtime as in force through it, so seats down over the window's end signed the END PRICE from minutes earlier; 5 of 7 down together made an attestation that stood and the market paid a stale outcome instead of going VOID. A seat restarted after a window it read up to the end (#1844's case) still signs.
- Measured (test/wf1489-sm1-market-2461.test.js): 7 drawn seats read until end - 5 min, down, back at end + 5 s: no seat signs, no attestation held (was: 7 of 7 sign Up from a reading 310 s old, held at 7 seats, true outcome Down).
- Not changed: the fixed attestor daemon (arena-attestor.mjs, `SAMPLES_FILE`) still reads its restored samples without this check.
#### Entry finality / objection intake (kanban #1845)
- Each objection check holds its own count on its `pending_objections` row (round, entry, arrived_ms); the row goes only when the last check holding it answered. Two objections that reach a seat in the same millisecond (a junk one refused first, a valid one still queued) keep the entry SUSPENDED until both answered: while any check of an objection that arrived before final_after is queued or running here, no FINAL is kept, signed, or acted on. A restart clears the rows and the counts together.

#### SM-F (add) Seat drain state x a held entry's locks (kanban #1848)
- The drain (`drainingRefusal`: a package naming a successor via `markDraining`, ARENA_DRAINING, or the guardians' DRAINING/CRITICAL/CLOSED/HALTED record) refuses new rounds, series rounds, entries, handouts and deposits only.
- Invariant: a stake or fee lock handed for an entry this seat already holds is never refused for the drain: POST /lock and POST /fee-lock ask `offerRefusalOfRound(rid, { held: true })`, which leaves `drainingRefusal` out. The entry was taken while the federation was OPEN (POST /entry still asks the drain), so its lock is a stake the round already holds and settles there (§23A.6 step 2). Before: both lock doors answered "draining ... no new round or deposit names it" and POST /refused-lock answered "that player entered the round at this signer node", so the stake waited in the federation for its lock's expiry.

#### SM-L4 (change) Liquidation claim on the page and the claims book (liquidation-claim.js `claimStep`, liquidation-claims.js) - kanban #1849
- Invariant: notes a player handed to a liquidation are either paid from the escrow or back in the player's wallet.
- New edge: kept | posted --(the signed door answers 409 "not being liquidated" naming no refused note, the set lists no acceptance for this payout key, and the wallet's own `receiveEcash` of the kept notes answers Success / AlreadyReceived)--> none. Any other receive answer (an error, Rejected, a federation still halted) keeps the record as it was.
- The return is noted under `arena-liquidation-returned-<federation>` with the signed halt height; while the same halt's event stands, the page hands no notes over again for that federation (one return per halt, not a send and a reissue on every pass).
- The book keeps nonces, amounts and payout keys only, not the e-cash: a federation that comes back before the payout (no seat lists it HALTED: `liquidationOf` null, `plan` 404) pays nothing from it. The notes reissued into the wallet are spent, so a later halt's spent set refuses the book's stale rows of them.

#### SM-C15 (add) Chain census cache (main.js chainCensusKept, census_kept): a reorg during the read
- A census_kept row's key and body come from one chain (kanban #1841): after the derivation the census height's hash is read again and the view's own block there must be the key's block; a census read across a reorg is never kept and answers `ok: false` "read again", so a census kept on a branch the chain left is never served again (#786).

#### SM-C1 (change) E-cash in flight: an exchange belongs to one phrase (kanban #1641)
- An exchange record (arena.ecash.exchange.*) names the phrase whose wallet sent the notes (`fromKey`, its first 16 hex, as merge records do). `resumeEcashExchanges` moves on only the records of the asking tab's phrase (`phrase16`); a record of another phrase is left for that phrase's tab, so the seat's answer (or the notes taken back) is received only into the wallets of the phrase that sent them, never into another player's of the same browser.
- A record of an older page names no phrase: it is moved only when the browser keeps one phrase (`takeUnnamed`, arena.seeds holds at most one), otherwise it is left as it is.

#### SM-L2/SM-L3 (change) The order's fee lock has its own state (kanban #1642)
- The seats' `/stake-lock` names the stake lock only; the order's fee lock is known from the tab's saved lock alone. Once the stake reads `collected` (its note `arena.stakeback.*`) or `gone`, `lookOwed` reads the kept fee lock's `lockStatus` on every look (`keptFeeHeld`): spent - nothing more; stored past its expiry - owed by refund (`refundKept` with that lock); stored before it - owed by its forfeit when the seats give `GET /forfeit?lock=fee` (asked again on every look), else waiting. The answer stands in `stake` with `fee: true`; `collectOwed` redeems it alone (`redeemFee`), never the stake again.
- Invariant: a lock this tab made that the federation still holds is never final - `final` is false and `collectState` is open while the kept fee lock is stored, so the record is not marked done and `tidyStorage` keeps the round's lock wallet. A fee forfeit missed on the one collect that redeemed the stake is asked again on the next look.

#### SM-C3 (change) Liquidation claim: one record per federation and payout key (kanban #1771)
- A notes record (`arena-liquidation-ecash-<fid>`) and a pending-outputs record (`arena-liquidation-pending-<fid>`) name the payout key they were written for (`payoutPk`). A phrase uses the plain key only when it is free or names its own key (a record from an older page that names no key is read as this phrase's); otherwise its record is `<key>.<16 hex of its payout key>` (`claimSlot`).
- Invariant: every phrase's notes in a liquidated federation are handed over inside the claim window, whatever another phrase's tab of the same browser did. A record is posted, and dropped as taken, only with the payout key it names; another phrase's record is never re-posted under this phrase's key.

#### SM-C5 (change) Swap, Move and evacuation legs: the receive is written ahead of the payment (kanban #1774)
- Before the paying wallet pays the receiving wallet's invoice (`swapForRound`, `migrateFromDraining`: a join's swap, the player's Move, a DRAINING/CRITICAL evacuation), the receive is a pending entry of the receiving federation (arena.deposit.pending.<fed>.<operation>, `kind: 'move'`, the row its claim writes, the moving phrase): `ledgerFederations` names that federation from then on, so a page opened after a tab closed between the payment and the claim opens its wallet and `resumeDeposits` claims the invoice.
- The entry ends as a deposit's (`depositEnded`): Claimed writes the leg's row (moved-in / swapped-in) once per invoice, then the entry goes; Expired or Failure removes it; a payment that ended Refunded, or none made, removes it at once; any other end keeps it for the next page.
- Invariant: once money has left one wallet for another wallet's invoice, this browser names the receiving federation until that receive ends. A resumed leg writes the receiving side's row only; the paying side's row (moved-out / swapped-out) is written only by the live leg.

#### Liquidation claim record (`arena-liquidation-ecash-<fid>`, liquidation-claim.js `presentNotes`) (kanban #1837)
- Every claim step is a compare-and-set on the stored record: it writes only when the stored value is still the one this pass read or wrote last; otherwise the step throws and the notes take the "cannot be written" path (back into the wallet, or presented at the signed door at once). A tab never writes over, or removes, a record another tab changed.
- One record per phrase: the slot is #1771's (`claimSlot`, the record names its `payoutPk`; another phrase's record is left alone and this phrase keeps its own at `<key>.<16 hex of its payout key>`). #1837's own `-<payoutPk>` key was not taken in the merge.
- An intent is dropped as "left by a closed tab" only when it is older than `CLAIM_INTENT_LIVE_MS` (120 s); a younger one is another tab handing over now, and this pass hands nothing over.
- Invariant: every note that left a wallet (sendAllEcash returned) is kept in exactly one record until the arbitration set takes it.

#### SM-T5 (change) Welcome on the page
- The welcome ask is sent once more when the first gets no answer (#1426). The faucet answers the same e-cash note to the same caller within 15 min (SM-19); an invoice ask whose first request is still being paid is answered "already has its welcome".

#### SM-19 (change) Faucet book: players + unsure (kanban #1628)
- Invariant: an account holds at most one welcome, whatever the order of payer answers. A grant parked in `unsure` (its payer timed out, lnd may still pay it) counts as taken until the sweep rebooks it (any payer SUCCEEDED) or forgets it (all FAILED/NONE, or no IN_FLIGHT after 24 h): `playerGrantDecide` refuses a welcome while the same account has an unsure welcome ("your welcome is still being checked"), and counts the account's unsure top-ups of the day toward `PLAYER_TOPUPS_PER_DAY`.
#### SM-19 (change) Faucet book: a grant row before its payment (#1627)
- Invariant: a player grant row (welcome or refill) without `pending` stands only for a payment some payer reported SUCCEEDED. The row is booked `pending` with every payer that may be asked (`payers`: all indices) BEFORE the first payinvoice; SUCCEEDED clears `pending`, IN_FLIGHT narrows `payers` to those asked, no payer paying moves it to `unsure` (as before).
- A faucet killed inside payinvoice leaves a pending row; after the restart the sweep reads it like any other: any SUCCEEDED -> booked, every payer NONE/FAILED -> removed (the welcome can be asked again). The sweep skips a row whose grant is still paying in this process (`GRANTING`), so a payer not asked yet ("not initiated") never removes a row mid-grant.
#### SM-19 (change) Faucet book: an unsure welcome blocks another (kanban #1834)
- Invariant: an account is paid one welcome, counting the rows in `unsure` - payments no payer has called FAILED or NONE yet, which may still arrive. `grant` and `grantEcash` decide over book.players plus book.unsure (toward the welcome, the top-ups and the day, hour and address caps); a welcome asked while one of the account's welcomes is unsure is answered "your welcome is still on its way" and nothing is paid. The sweep's rebook of a late SUCCEEDED can therefore never book a second welcome row next to one paid meanwhile.
#### SM-19 (add) E-cash welcome: pool shelf -> taken/ -> book row (kanban #1835)
- A note leaves the shelf only for a welcome the book holds. `grantEcash` renames the note into `taken/` and then writes the book; when the book write fails (a full disk), the note is renamed back to the shelf before the 500, so a retry takes the same note, not the next one.
- At start the faucet puts back every note in `taken/` that no book row names as its `noteFile` (a faucet killed between the take and the book write). It does so only when the book file is there and reads: a lost or broken book puts nothing back, so a note already handed out is never offered twice.

#### SM-N1 (add) The key move steps the old key out (identity-switch.js `switchToSeedKey`, onchain-action EFFECTS `key-switch`; kanban #1776)
- Once the node stops signing with a key, that key is not serving in the census. The `key-switch <old>` on-chain action carries, after the new bond's funding and bond, one advertisement update per old bond output, signed by the old key, with `serving = false` (§5A.3), funded from the new bond's change and chained. All of them are written into the action's BUILT bytes before anything is sent, so a crash re-sends them with the bond and never leaves the old key drawn and silent.
- Not enough coins for the step-outs refuses the move as a whole. Nothing is sent and the key stays as it was.
- Not covered yet: committee seats the seat holds as the old key at the moment of the move. The move does not wait for them.
#### SM-H2H (change) Head-to-head entry seat on a paying round: entered (no lock) -> seated (kanban #1850)
- The same hole as #1551 and #1598, found again: merged in #1489 onto their `lockAfterCloseRefusal` / `h2hLockRefusal` (no grace on a head-to-head round, and none once a reveal is held); #1850's own change was not taken, its test wf1489-sm3-h2h-2 holds their code to the invariant.
- Invariant: no head-to-head entry takes a seat once a move of its round can be known. Moves are revealed from the entry close on and served by GET /reveals, so the /lock and /fee-lock doors (`lockAfterCloseRefusal`) take a lock new to the seat only before the entry close - no `ENTRY_CLOSE_GRACE_MS` in a head-to-head round; a lock the seat holds already is answered as before. A peer's lock pulled by `takeEntryParts` can only be one a seat verified before its own close, as every seat's door refuses it after. A late honest lock goes back through POST /refused-lock, never a seat.
#### SM-6 (change) Funding payment row: a cancellation is held to its due block (kanban #2536)
- New column `funding_payments.cancelled_hash`: the hash of the tranche's due block as the vote blocks held it when the re-count failed (`fundingPaymentStep` 'cancel' carries it). A row cancelled before the column takes the held hash at its due height on the next pass.
- New edge: CANCELLED --(`reopen`: the held vote block at the cancelled part's due height has another hash than `cancelled_hash`, i.e. voteRound walked the reorged blocks back and read the new chain, and no reserve payout record exists for part k or a later one)--> FIXED, then counted again in the same pass (a NO still on the new chain cancels again, held to the new hash). No held row at the due height yet (walked back, not read again) keeps the cancellation.
- Invariant: a tranche's cancellation always rests on the vote blocks this seat holds on its current chain, so two seats on one chain list the same payable tranches of a passed proposal; a part whose payout may have gone is never reopened.
#### SM-H2H (change) Head-to-head seating x close: entries reaching the seats in different orders (round.js `seatedEntriesOf`, kanban #2538)
- #1588 seated the first `players` lock-backed entries in the order this seat took the entries (rowid), assuming every seat took them in one order. Two players tapping one table at the same moment (or the RPS bot entering beside a player) post to all seats in parallel and the entry relay hands each entry on 0.7-1.2 s later: seat 0 held [A, B, C], seat 1 [A, C, B], seat 0 seated {A, B}, seat 1 {A, C}, and no entry got a threshold result - the round was never decided.
- Invariant: the seated set depends only on the entries and locks a seat holds, never on the order it took them: the `players` lock-backed entries with the lowest entry ids. Every seat that holds the same entries and locks seats the same players, whatever order the entries, the relay or the locks came in. An entry outside the seats is VOID and its locks come back (#1582). The /entry door still refuses a new entry once `players` lock-backed entries stand (#1437), so only entries that raced in before the seats filled compete for them; an earlier entry may lose its seat to such a racing entry with a lower id (VOID, stake back), never to the order the network delivered them.
#### SM-F2 (change) Seat drain state x the return door: a held entry's lock is never kept as refused while the lock doors take it (kanban #2547)
- The drain made POST /refused-lock read the round as refused (`unenteredReturnOfRound` -> `offerRefusalOfRound` without `held`) while POST /lock and POST /fee-lock still took a held entry's locks (#1848). A lock handed to the return door first - by anyone, every field is public - while the page's hand-over was in flight was kept as refused, and `returnedHere` (#1639) then refused it at /lock and at every repair: one seat staked the entry, the other never could.
- Invariant: while a round is refused here only for new entries (`offerRefusalOfRound(rid)` set, `offerRefusalOfRound(rid, { held: true })` null) POST /refused-lock refuses (409) a lock that an entry held here names as its stake or fee lock outpoint (`firstEntryNamingLock`) and that the lock doors would still take for that entry (`lockAfterCloseRefusal` and `orderLockAfterClose` null). Such a lock is either taken at /lock (settled with the round) or, once the lock doors close, kept for its return - never kept as refused at one seat and staked at another.
- Measured (test/wf1489-sm2-entry-6.test.js): seat a takes the lock (201) during the drain, the return door at seat b answers 409, seat b's /lock then takes it (201): both seats stake the entry.
#### SM-C9 (change) Operator tokens: a revoke of every token survives a restart (kanban #2548, #1489 sm2-node-13)
- The token file (`<db>.operator-tokens.json`) is `{ tokens, paired }`; `paired` turns true with the first token minted and never goes back. An older file (a bare list) is read as before, a list holding a token as paired.
- Invariant: a token exists only because the owner minted it (a signed `operator-mint`) or because the node never had one (`first()` at the first start). After the owner revoked every token, a restart (update, reboot, the owner's restart button) mints nothing, logs no pairing URI and writes no `<db>.operator-pairing`; a new token is the owner's signed mint. Closes FED-C7.
#### SM-B1 (change) Config proposal tally: a reorg of the publication block before the phase's first read (ballot-tally.js pass) - kanban #2414
- Invariant: a proposal is counted only on a chain that holds its publication block. The reorg check asks the publication block while nothing of the phase is read; the pass that reads the phase's first blocks (no block to go on from) asks it once more after those reads, beside the #1633 recheck. Another block there orphans the proposal (proposals.js orphan) and drops its open entry and the vote cache; a height above the tip drops the count to be read again. A reorg landing between the reorg check and the first read (the census read in between) can no longer leave a proposal COUNTING/PASSED on a branch without its deposit while a seat that looked later orphans it.
#### SM-21 x SM-22 (change) An approved report's open link of another network is made again on the payout network (kanban #2452, after #1784)
- Invariant: an `accepted` report can reach `paid`. Its reward link is payable on the faucet's payout network, or is `paying`/`paid`, or the report leaves `accepted` by a move that says why. A link left `open` on testnet4 by the payout switch is no longer stuck: `createReward(id, { network })` (the admin's reward action) with another network moves the open row to that network under a new k1, by one compare-and-set from `open` on the old network. The old k1 is dead (no such reward) and was never paid. Failed tries (`invoice`, `payment_hash`, `tried_ms`, `address`, `why`) are cleared, and `report_moves` notes "reward link made again". The answer is `made: true`.
- Unchanged: a `paying` row of another network stays `paying` and is decided only by its own network's payer (`settle`, #1784/#2177). A `paid` or `void` row is never moved. A report that is not `accepted` gets no new link. A node bounty's accepted report is paid on the new network and frees nothing early: it holds its bounty as a paid one.
#### Client withdraw pick x federation status (federations.js `withdrawFederation`, index.html `moneyContext('withdraw')`) - kanban #2434
- Invariant: the Withdraw reads only a federation whose verified status allows a withdraw (`FEDERATION_ALLOWS[status].withdraw`, or the status's own `allows`). A HALTED part is never picked, however much it holds: the part holding the most among the others is, else the lobby's. The page's allows check reads the withdraw-from federation's own status (`ARENA_FED_LOADS`), not the lobby federation's (`ARENA_FED_STATUS`), so a HALTED lobby federation no longer refuses a Withdraw from an OPEN one; with no part held it still reads the lobby's.
#### SM3 Federation record per seat (federation-records.js `recordStep`, `keep`, `gatherAll` -> `mirror`) - kanban #1664
- Invariant: at the height a seat keeps, a mirrored record never changes the status (better or worse); only CLOSED (final) or a record of a newer height moves it. This seat's own gather (a fresh threshold of signatures) still may. So a failed gather that falls back to mirror never clears `draining` or the halt height (`halted`).
- Why: a record's height is the census height (a day's), so records of one height are signed hours apart. Before the fix a mirror took a better status at the kept height: a seat that gathered CRITICAL, whose next gather failed (a reserve read short of the threshold), mirrored the older OPEN record a guardian node still served and was OPEN again (new rounds, entries and deposits named the federation; GET /federations served OPEN).
- Known gap: the page's `newestRecord` (arena-protocol) still picks by height only, so at one height two pages may read different statuses from different seats.
#### SM-D3 (change) Drained-federation reserve move (reserve-move.js moveIdOf, reserve-payout.js currentMove/moveRound) - kanban #2435
- Invariant: a draining (or critical) federation that holds unspent reserves either has a move under way or says why it waits - a finished move never ends the moving. The move id is per (X, destination, sequence): sequence 0 is the id as before, and a seat moves under the lowest sequence whose record is not REFUNDED, SHORT or CLAIMED. A move refunded after a gateway outage, or a reserve output reaching X after its move was claimed (a round already open in X settling while it drains), is moved under the next sequence. PAID is not finished: the claim comes first. Each input is still spent once (the spent set); co-signers derive the same current sequence from the records that go round (`moveOf`).
#### SM-N2 (add) First bond and custody agent (add-bond.js `firstBond`, `agentIfMissing`; wizard.js `POST /api/bond/post`)
- The first bond (or a later custody's advertisement update) is an on-chain action BUILT -> SENT -> DONE that records `state.bond`; the custody agent's install (`custodyAgent.installedMs`) is a separate, later step, so a crash or a failed install can fall between them (kanban #2464, audit #1489 sm1-node-4).
- Invariant: a custody or liquidity node with a recorded bond either has `custodyAgent.installedMs` or the next ask installs the agent. `firstBond` installs a missing agent on every ask that finds a bond recorded (plan or post) before it answers `done`; the wizard's bond post does the same before "posted already". A failed install is kept as `{ why }` with no `installedMs` and is tried again at the next ask. Not before a custody added later has its advertisement update recorded (`custodyLater` with no `bond.custodyAdvert`).
#### SM-N6 (change) Custody add / gateway-only setup runner progress (add-custody.js, custody-add.json, custody-add.run): runner gone -> interrupted (kanban #2462)
- A runner the machine's restart, a kill or a crash ended left custody-add.json in running / funds / lightning / gateway, and every start was refused "custody is being added already" (or "already running") for up to STALE_MS (6 h), with nothing running and custody-add.req already taken. startCustodyAdd and startGatewaySetup now record the runner they start in custody-add.run { pid, boot, atMs } (boot: the machine's start in minutes, as update.lock keeps it, #1166).
- Invariant: a non-final progress holds the next start only while its runner is alive - its pid answers and the record was written after the machine last started (a minute or two either way); otherwise custodyProgress answers it with `interrupted: true` and the next start runs at once. A progress with no runner record (a start before this change) keeps the age rule (STALE_MS).
#### SM-I3 (change) Node update journal: the resume's KEPT path advertises the kept release's app versions (kanban #2463, audit #1489 sm1-node-5)
- Invariant: a release kept on this node is advertised with its app versions and protocols, whichever path kept it. moveNode posts the games update (change-roles `refreshHostedGames`, `refreshGames`) after its KEPT; resumeUpdate's KEPT path (an updater that died after the units were written, finished by the next updateNode or by runAutoUpdate's resumeUnderLock) now does the same with the same injection and default, never fatal. Before: the next check found the node up to date ("that release is the one running") and nothing ever posted it, so the census never drew the node for the new versions.
#### SM-C1 x SM-C2 (change) E-cash exchange: a seat's 4xx after it took the notes (kanban #1583, found again as #1657)
- Invariant: a page exchange record is `refused` (terminal, never asked again) only for notes that were never handed to a seat. While the seat's row is TAKEN or SENDING (or RECEIVING with `receive_asked`), the page record is `handed`, `reclaiming` or `answered`, never `refused`.
- Seat (`ecash-exchange.js`): a row whose notes it took or may have taken (TAKEN, SENDING, RECEIVING asked before) is never answered 4xx for a passing condition: no client of a federation yet (a restart, guardians not answering at boot) or a halted federation answers 503 "ask again". The per-exchange cap is checked only for a new row. A new row, or a RECEIVING one never asked, may still be refused with 409.
- Page (`ecash-transfer.js`): a Rejected take-back after a seat's refusal moves the record back to `handed` with `seatTook` (asked again, same seat, same notes), as after a silence. A record with `seatTook` that meets another refusal is asked again, never taken back from twice. Only `kept -> reclaiming` (`neverHanded`) goes to `refused` on Rejected.
- Test: `wf1489-sm1-page-1.test.js` (#1583) and `wf1489-sm1-page-1657.test.js` (#1657, the same path found again on f64efd1bb, which predates the #1583 fix): the real seat and the page over one exchange across a seat restart with its client of B down.
#### SM-L1 x SM-L2 x SM-L3 (change) Lock record, collect record, lookOwed: an orphaned lock is collected (kanban #2460)
- Invariant: a round's collect is never final (and its record never done) while a lock this browser submitted for the round is still stored by the federation: the saved record's lock, every lock kept aside in `arena.lock.orphan.<round>.<pk16>.*` (#1584 refused record, #1162 closed tab's intent) and an `arena.lock.intent` that names its transaction.
- `lookOwed`: once the round's own stake reads collected, gone, none or lost, each orphaned lock is read with `lockStatus` (outpoints of the saved record are not counted twice). Stored before its expiry: stake `waiting` (refund). Stored after it: stake `owed` by refund with those locks, so `collectOwed` refunds them through `refundKept`. Gone: not counted. A stored lock whose fields the record cannot rebuild stays `waiting`, so it is never final.
- The intent now keeps its submitted stake and fee outputs (outIdx, amount, expiration) and the claim key, so the fields of a closed tab's lock can be rebuilt (the stake image from the handout, the fee image from `feeSecretFor`) and refunded by the player's key.
- Measured (test/wf1489-sm1-page-4.test.js): before the fix, the first lock (950,000 msat, accepted late) stayed stored past its expiry, and the look read FINAL with 0 owed and the record was marked done. After the fix, look2 reads `owed` refund 1,000,000 msat (stake plus fee lock). The next collect refunds it, and only then is look3 final and the record done.

#### SM-L1 (change) Stake lock record: an intent handed on and never answered is found again, never orphaned blind (kanban #2459)
- `page-lock.js keptLockStake`: the intent is v3 and carries `submitTag`; `submitting: true` is written into it before `lockSubmit` is asked (a browser that cannot write it submits nothing), and the tag goes to the lock client as the submission's operation-log key (2.0 lock client: `lockSubmit(..., tag)`, `lockSubmittedFor(tag)`, the counterpart of `sendEcash(msat, key)` / `sentEcash(key)`). Edge: intent (not failed, older than `LOCK_INTENT_LIVE_MS`, no txid, submitting or older than v3) --(the wallet's log names the submission)--> its txid/operation written into the intent and its orphan copy, then the new intent; --(the log holds none)--> orphaned with nothing named (nothing was handed on); --(the wallet cannot say)--> the PLAY is refused by name, the intent stays.
- Invariant: every transaction the page asked the lock client to submit is named (txid) in a lock record of the browser, or no further stake lock is made for that round and player.
#### SM-15 settle-3 (kanban #1663) Reserve payout record: EXPIRED holds no input
- Invariant: a `reserve_payouts` record in EXPIRED owns no row of `reserve_payout_inputs`, whichever way it got there. expireIfDue's PLANNED -> EXPIRED and submit()'s cutoff SUBMITTING -> EXPIRED (#1229: output 0 not stored, every input unspent, sessions passed) both free the inputs in the same step (`release: true`); the next attempt locks again what it plans.
- A store written before the fix is repaired when it opens: inputs held by an EXPIRED record are freed.
#### Settlement moves of an any-federation round (lock_settlement_moves, txid `federations`) vs fed_lock_settlements (kanban #1661)
- Invariant: a seat that holds any federation row of an any-federation round ACCEPTED keeps the round's moves (every claimed lock over all federations, the payout count, the winners' shares), whether or not it combined the round. The combining seat writes them before its first submit (keepFederationMoves); every other seat writes them from its own plan when a federation row moves to ACCEPTED (checkScoped, recordScopedSubmit), and recover() fills a round already ACCEPTED here with none kept. They are written only when, for every ACCEPTED federation, the plan claims exactly the locks and pays as many payouts as the transaction this seat kept for that row's txid; kept moves are never rewritten. So lockAfterSettlement, forfeit.js's attested returns and lateMessage read the same record at every seat of the committee.
#### SM-H2H (change) Head-to-head seating x close: entries reaching the seats in different orders (round.js `seatedEntriesOf`, kanban #2538)
- #1588 seated the first `players` lock-backed entries in the order this seat took the entries (rowid), assuming every seat took them in one order. Two players tapping one table at the same moment (or the RPS bot entering beside a player) post to all seats in parallel and the entry relay hands each entry on 0.7-1.2 s later: seat 0 held [A, B, C], seat 1 [A, C, B], seat 0 seated {A, B}, seat 1 {A, C}, and no entry got a threshold result - the round was never decided.
- Invariant: the seated set depends only on the entries and locks a seat holds, never on the order it took them: the `players` lock-backed entries with the lowest entry ids. Every seat that holds the same entries and locks seats the same players, whatever order the entries, the relay or the locks came in. An entry outside the seats is VOID and its locks come back (#1582). The /entry door still refuses a new entry once `players` lock-backed entries stand (#1437), so only entries that raced in before the seats filled compete for them; an earlier entry may lose its seat to such a racing entry with a lower id (VOID, stake back), never to the order the network delivered them.
#### SM-19 (change) Faucet book, the installer's POST /faucet: a pending row is read again (kanban #2533)
- An HTTP answer from bitcoind that is no JSON-RPC answer (503 "Work queue depth exceeded", 401, a 5xx with no body) was never run: `rpc()` throws it as `rpcRefused`, and pay() removes the row it booked `pending` (the address can ask again), as for a refused send.
- Invariant: a `pending` installer row (txid null) is never kept for good. At start and every FAUCET_PAY_CHECK_MS (60 s), outside the queue, each pending row older than FAUCET_PAY_CHECK_GRACE_MS (120 s, past the 30 s RPC timeout) whose pay() is not running is asked of the wallet (`walletSentTo`): a send found sets its txid and appends it to FAUCET_PENDING; "none" removes the row; no word (bitcoind busy, a full listtransactions page that starts after the row) keeps it for the next pass. The decisions go onto a freshly read book in one synchronous step.
- Measured (test/wf1489-sm2-faucet-1-2533.test.js): sendtoaddress and listtransactions answered 503, the faucet restarted - the second ask was paid once (was: refused "got coins from the faucet already", 0 sends); a start scan with two rows 10 min old set the txid of the one the wallet sent, removed the one it did not, and left a fresh row pending.
#### SM-C9 (change) Operator tokens: a revoke of every token survives a restart (kanban #2548, #1489 sm2-node-13)
- The token file (`<db>.operator-tokens.json`) is `{ tokens, paired }`; `paired` turns true with the first token minted and never goes back. An older file (a bare list) is read as before, a list holding a token as paired.
- Invariant: a token exists only because the owner minted it (a signed `operator-mint`) or because the node never had one (`first()` at the first start). After the owner revoked every token, a restart (update, reboot, the owner's restart button) mints nothing, logs no pairing URI and writes no `<db>.operator-pairing`; a new token is the owner's signed mint. Closes FED-C7.
- **Config proposal, ORPHANED (kanban #1941, ballot-tally.js followReorgs):** a proposal is ORPHANED only while its deposit is not
  found on this seat's chain. Each pass, every orphaned proposal's deposit is looked for in the blocks from its old publication
  height up to `REFIND_SPAN` (36) above it (each height once per block hash); a block that holds it goes through `proposals.add`, the
  ORPHANED -> COUNTING move that checks deposit, donation set, census and schedule again. A reorg that re-mines the deposit one
  block later no longer orphans a paid proposal for good.
- **Config proposal, ORPHANED below its old height (kanban #3809, ballot-tally.js followReorgs, sm1-census-1):** the refind scan
  starts `REFIND_SPAN` below the old publication height, not at it. A reorg two or more blocks deep forks below the publication
  block, and the winning branch may hold the deposit one block lower; that block is now asked too (once per hash).
- Invariant: a proposal whose deposit is confirmed on this seat's chain within `REFIND_SPAN` of its old publication height, above
  or below, does not stay ORPHANED: it is taken again from the block that holds it (proposals.add checks the schedule again).
#### SM-E (change) Refused/unentered lock: each try's fee lock beside its own stake (kanban #1945)
- POST /refused-lock keeps a fee lock (image H(F)) under H(handout id || "fee") of the handout whose kept stake lock shares its txid (both are outputs of one lock transaction); only when no kept stake of that player's handouts shares it, under the first handout whose player's refund key it names, as before. A player's second try (a fresh handout, the same player key) in a refused round therefore has its fee lock kept for its return, not refused as "another lock for that handout"; "the first kept lock stands" still holds per (handout, kind).
#### SM-L1 (change) Stake lock record: an intent under a refused record (kanban #1946)
- Before a PLAY writes its intent, `keptLockStake` reads the intent key itself, whatever the saved record says. An intent under a `refused` record (a later PLAY whose tab died after its transaction went out) gets the same treatment as one under `none`: younger than `LOCK_INTENT_LIVE_MS` and not failed refuses the PLAY ("another tab is locking"); older and not failed is kept as `arena.lock.orphan.*` before the new intent replaces it. A submitted lock transaction is never left without a record, an intent or an orphan in the browser.
#### SM6 + SM3 (change) Retirement record only over an empty federation (kanban #1980)
- A retirement record (CLOSED, no successor) is built and signed only while the reserve its body names is 0 (`bodyFor`: `retiringOf` and `reserveSats === 0`). The owners' consents are checked once when given and kept; money paid in before the next gather leaves the record OPEN at its reserve, and the retirement goes on once the federation is empty again.
- The retire timer sets a guardian aside only over a CLOSED record naming reserve 0.
#### SM-D3 (change) Drained-federation reserve move: a closed federation still holding reserves (kanban #1981)
- Invariant: a federation that takes no new money (DRAINING, CRITICAL, CLOSED) and still holds unspent reserves at this seat either has a move in `moveTargets` or is listed in `waiting` with its reason. HALTED waits (frozen notes).
- The drain clock (server.js `closedOf`: DRAIN_MS passed, no open round names it) may turn the record CLOSED while a move still waits (the successor's reserve key not dealt yet); the move is then taken as soon as a destination with a key is known, under the same move id (`moveIdOf(from, to)`).
#### SM-11 (change) Head-to-head round per seat: close sweep and reveal door (kanban #1976)
- A seat that closes its rounds itself (closeAtEnd) closes a head-to-head round, and so carries the peers' /reveals and decides it, only once its end + FINAL_TOLERANCE_MS (5 s) has passed on its own clock (close sweep, and the socket `close` refused before then). The reveal door still takes a reveal only up to the end on the receiving seat's clock, so every reveal any seat with a clock up to 5 s behind took is held by a peer before any seat decides: every seat decides from the same reveals and signs the same verdict.
- The early close at the reveal door (every seated player revealed) is unchanged: a full set of reveals cannot change.
#### SM-I3 (add) Node update: the recorded release after a rollback (kanban #1972)
- Invariant: state.json's `release.path` is the release the node's units run. Every rollback (failedAfterStop, the rollback after a new release that did not answer, and the resume's) sets it back to the journal's `from` when it names the journal's `to` (`rollBack`, `from`), with `rolledBackFrom` and `atMs`; anything else in state.json stays (it is still never put back from the backup, NEVER_RESTORED).
- So a KEPT write that fails after the release was recorded (a full disk, #1440; a Windows EPERM on node.env), or a crash between them that the resume rolls back, no longer leaves the node "up to date" on the old release: nodeOf() reads the old version and the next check updates again. A state.json that cannot be written is named in the rollback's `notRestored`.
#### SM-I3 (add) Node update: update.lock taken over (kanban #1975)
- A stale update.lock (from before the boot, its pid gone, or older than `staleMs`) is taken over by `renameSync(update.lock, update.lock.taking-<pid>-<ms>-<rand>)`, never by removing it. Of two updaters that judged the same dead holder, one rename succeeds; the other finds no file and reads again.
- The moved file must be byte for byte the lock that was judged stale. When it is, it is kept as `update.lock.stale` (the last one taken over) and the updater creates its own lock with `wx`. When it is not (another updater made its lock in between), it is put back by `linkSync`, which never lands over a newer lock, and this updater waits for that holder.
- Invariant: at most one updater returns from `takeUpdateLock` holding a node's lock, and the lock on disk names that one, so its `release()` frees the node (#809: one update of a node at a time).
#### SM-P (add) Wallet store packing and storage-full handling (page-lock.js `keptValue`, `putRoomy`, `packWallets`; kanban #1977)
- Every wallet entry `^<id>` names a blob `arena.walletblob.<id>` that is in storage. A blob is written before the entry naming it; from `keptValue` until that entry's write returns or throws, the blob's id is held (`blobsWriting`) and `packWallets`' sweep of long values named by no wallet spares it, also when the sweep runs inside the storage-full handler of that same entry write.
#### SM-L2 / SM-T2 (change) Collect record: a final look with nothing owed closes it (kanban #1979)
- A record whose round's wallet was read empty (`arena.tabempty.<round>` = 1) is looked at through the player wallet's lockStatus alone while that look is not final or something is owed. Once that look is final with nothing owed, `lookRound` joins the round's wallet once and reads its balance, so `inTabMsat` is read (0n or the ecash still there) and never null: a settled round (lost, refunded, paid and withdrawn) is marked done on a read 0 and is not looked at again; ecash still in the round's wallet keeps it open to be withdrawn.
#### SM-3 / SM-7 (add) An ACCEPTED round's sends are driven from the txid that landed (kanban #1988)
- Invariant: every send of a round whose settlement row is ACCEPTED on txid T is asked against an output of T, and is carried to PAID (or re-sent from T's contract) - after any restart of any seat.
- keepMoves keeps, with every settlement txid it records, where each payout output sends (`lock_settlement_payout_keys`: kind, payment hash, donation send id per output, in order). Once the row is ACCEPTED, `sendsBuilt` drives the sends (the winnings sweep, settle() on an ACCEPTED row, and the peers' `/send-commit`, `/send-share`, `/resend-sends`) from the row's txid and those keys, never from `message()` - a rebuild that a restart may make on other bytes (the guardians' fee rule read again) or refuse. A round with no kept keys (rows from before the fix) still takes the rebuild.
- Late settlements (`sendLate`, `lateMessage`) still take their rebuild.
#### B1/B1b (add) Ballot tally: the vote cache follows the chain (kanban #2019)
- Invariant: every vote a count holds was read from a block that is this seat's block at that height when the count reads it; a decided outcome's votes come from the chain its anchor commits to.
- A cached height (`votesByHeight` / `hashByHeight`) is used only after `blockHashAt(h)` still names the hash it was read from; a changed block is read afresh, a height above the tip ends the pass's reading.
- The reorg check's `above` for an open count (the tip seen below its last read block) drops the count and every cached height above the tip.
- SM-P3 page hidden move (index.html HIDDEN_KEY, kanban #2024): a move the seats took is readable by the page that hid it until
  its reveal, whether or not sessionStorage accepted the write. rememberHidden keeps it in the page's memory (hiddenInPage, at most
  50) as well as in sessionStorage, and readHidden returns the stored list plus every in-page move it lacks; a refused write is
  logged ("kept for this page only: do not reload before its reveal") instead of being swallowed.
#### Round settlement row `lock_settlements` (and late / federation rows, `#scopedSaw`) - a landed settlement whose payouts were redeemed first (kanban #2030)
- Invariant: a seat that holds a signed txid T reaches ACCEPTED(T) once T landed, even when every payout of T was redeemed before its first look. A read of "every claimed lock gone, no payout stored" (the guardians do not tell a spent contract from one never made) is no longer 'mixed' for good: the round's other seats are read (GET /lock-settlement, `&late=<entry>` / `&federation=<id>` for a scoped row), and T is in when needed - 1 of them (at least one) hold that row ACCEPTED on T with a signature that verifies under the round's claim key over the message this seat kept for T. Short of that the verdict stays 'mixed' as before; nothing is submitted on it.
- A seat's ACCEPTED rests only on the guardians' read or on this threshold, so short of a threshold of lying seats (who could sign anything) one of the answers came from a seat that read T landed.
#### SM-I3 (change) Node update: the keep-the-database decision is made after the stop (kanban #2097)
- `rollBack` stops the moving services first and only then reads `dbChangedSince(home, backup)`; `keepDb` is the caller's `served` OR that read. The callers' earlier reads (moveNode after the wait, `failedAfterStop`, `resumeUpdate`) only set `served` in ROLLING_BACK; the final answer is the `dbKept` recorded at ROLLED_BACK.
- Invariant: a node.db (or WAL) the new release wrote at any time before its stop returned is never replaced by the backup - a nonce it used, a lock or an entry it took survives the rollback.
#### SM-L2 (change) Collect record: its invite names its round's federation (kanban #2104)
- A collect record's invite names the federation its round is in. The 24 h scan (`findTheRoundsOwed`) chooses it per found round as the join does (`inviteForRound`): the lobby's when it names the round's federation, else that federation's verified status (`ARENA_FED_LOADS`), else the invite this browser opened that federation's wallet with. With none known the round is not kept, and the next scan finds it again.
- A record kept before with another federation's invite is repaired on read (`recordsToCollect` with `loads`): only its invite is rewritten, its done, lock and savedMs stay.
- A federation's remembered invite (`arena.federation.invite.<fed>`) is never an invite that reads as another federation's (`rememberInvite`).
#### SM-I2 (add) On-chain action + advertisement in force: the games refresh (kanban #2181)
- Every advertisement update is built inside its action's `build(s2)` from s2 alone: the games refresh (`refreshHostedGames`, run by the updater after KEPT) takes the roles from s2, not from the state it read before loading the new release's apps. A roles change the owner page finished meanwhile (roles action DONE, state.json roles = the new ones) is therefore carried by the later games update too: the update sent last, the one the census reads, advertises the roles state.json holds.
#### SM-T4 (change) Play socket: one attempt at a time (kanban #2213)
- Each `connect()` is the current attempt (`connectingSock`); only that socket may become `this.sock` on 'open'. A socket that opens after a newer attempt started, or after connectFirst gave up on it, is closed at once and never takes the client's place.
- connectFirst's timeout closes the pending attempt itself (not only `this.sock`), so after connectFirst answers the client's socket is the one it answered with: one socket feeds `said`, and every reply goes to its own send.
#### SM-C1 (change) E-cash in flight: one receive of a record at a time (kanban #2212)
- receiveKeptEcash first claims the record: a self-step (kept -> kept, reclaiming -> reclaiming, answered -> answered) stamping `receivingAtMs`, a compare-and-set like every move. A tab whose claim finds the record moved, or claimed by another receive less than `ECASH_RECEIVE_CLAIM_MS` (5 min) ago, receives nothing, writes nothing and answers `busy` (the page's merge does not call it stuck).
- Every move out of the receive (none, short, refused, handed) drops the claim; a receive that throws or ends without a final answer gives it back; a claim of a closed tab is taken over once it is 5 min old. A memory-only record is received unclaimed.
- Invariant: a record ends 'refused' only when its notes went to nobody of this browser; one received in full by any tab is removed.
#### Late send plan: its settlement is the late row only (kanban #2178)
- A late settlement's send scope (`round.js lateSendScope`) answers `settlementState` and `lockSettlement` from its one `late_lock_settlements` row, and `fedLockSettlementsOf` with no rows. It never reads the round's own settlement rows (`lock_settlements` or `fed_lock_settlements`), in a round of one federation or one that takes any federation.
- So while nothing of the late settlement is signed (no late row), its attempt-0 plan is replaceable by a lower plan and dropped when the late payout no longer matches it (#1154), and `contractFate`'s attempt-0 GONE check reads only the late row.
#### SM-H2H-M (change) Match record per round (match.js `matchOf`, `match_records`) - kanban #2280
- "The last round of this game either identity played" is read from every round the identity is a side of: the rounds it revealed in (`h2h_identities`, `roundsOfIdentity`) and the rounds its consented name record names it in (`lobby_names` with `identity_sig`, record bytes 64..96, `roundsOfConsentedIdentity`) - the same two ways a side is named (#1401).
- Invariant: a round either identity played with a third player, a forfeit (no reveal) included, ends the match; the next record between the two names no previous round and starts at 0:0.
## 15. State audit 2026-11-12 (kanban #1489, base f64efd1bb)

#### SM-N9 (add) Key move to the words' key: the seat restart is owed by the move (kanban #2297)
- The key-switch action's DONE record (one locked write with the new bond, after node.db's identity swap) sets `keySwitch.restart: true`. Whichever door finished the action (the key panel, Add to bond, the roles, the games refresh, the custody agent), `switchToSeedKey` answers that move with its plan and bond while the mark stands, and POST /owner/key-from-words restarts the seat on that answer.
- The answer that carries the bond clears the mark (compare-and-set on `keySwitch.bond`), so the restart is asked for once per move and a later ask answers `{ already }`. Invariant: node.db naming the words' key with no restart ever asked for is not a resting state.
- The effect opens node.db with a 2 s busy timeout, so a write of the running seat in another process does not leave the move open at once.
#### Entry finality x objection intake: no §13C outcome while an in-time objection is checked (kanban #2272)
- While an objection that reached this seat before final_after is still being checked (a `pending_objections` row with `arrived_ms < final_after`, younger than `PENDING_OBJECTION_MS` or with a check still queued or running in `objectionChecks`), `computeFinality` writes no no-quorum record in its no-objection branch (the late transcript posting's VOID, the not-FINAL-by-the-re-run-window VOID/FORFEIT): the entry reads SUSPENDED with `pendingObjection` until the check answered. Taken, the re-run decides it; refused, the branch decides as before.
- An objection's intake never takes an objection as in time over a no-quorum record this seat already holds for the entry: like one over a kept FINAL, it is stored dated at final_after (late, evidence) and the §13C outcome stands. So `noQuorum(entry)` and a SUSPENDED entry from an in-time objection never stand side by side.
- **Entry: outage Void, then two first marks (kanban #2318).** An entry this seat holds ENTRY_VOID (§16) and later decided
  FORFEIT on two first marks (no_quorum FORFEIT, or the pair held) is FORFEIT everywhere it is read: the forfeit door
  (forfeit.js), the settlement's `entriesOnRecord` (settlement.js, `atTheDoor` when the equivocation is proven) and the
  standing (standing.js). The Void stays as history; ENTRY_VOID is read only when no such record or pair is held. So a seat
  with the Void and a seat without it list the same entry the same way, and the equivocator's lock is claimed like a
  walk-away's (ruling 2026-10-04 (b)), never left to return to him at expiry.
#### SM-19c (add) The faucet's e-cash wallet: one writer (tools/faucet-ecash.mjs, kanban #2337)
- The wallet (ECASH_DIR/wallet.json) is read whole before the federation join and written whole at the end of a run. A run that may change it (mint, fund, keep) holds the wallet's lock from before that read until it exits: the newest of the files ECASH_DIR/wallet.lock.<n> (made with O_EXCL, never removed) names its pid; another such run waits while that pid is live (an empty lock file counts as held for 5 s), and takes <n+1> once it reads `free` or a dead pid.
- `balance` takes no lock and never writes the wallet back.
- Invariant: a note the wallet spent into the pool is never unspent in the wallet again; no underlying note is in two pool notes.
#### Founding seated set: one seating at every seat (kanban #2317, `packages/arena-node/src/founding.js`)
- Invariant: every seat of one founding holds the same seated set; a no-show is never replaced at some seats and kept at others.
- The no-show rule is still read locally at `seatedSince + fifth`. The one fact every seat shares is the replacing alternate's code: an alternate posts it only once it is seated in its own seat's view.
- A seated node past its fifth with no code out (no saved code of this founding either) that holds the code of the alternate that would take its position steps aside: it is a no-show in its own view too, never posts, and starts no DKG of its own.
- A no-show's code that arrives before this seat's DKG started, while none of the alternates its return would unseat holds a code, seats it again (`backIn`): the alternate's own seat kept it and never posted. Once a replacing alternate holds a code, the no-show's code is refused (409) as before.
- Test: `test/wf1489-sm10-federation-3.test.js` (late code at the fifth's block, the alternate before and after it in the advance order).
#### SM-15.1 (change) Owner leave vs. FINAL (kanban #2338)
- A leaving seat owes a round it sits on until the round's `finalAfterMs` (end + W + `FINAL_TOLERANCE_MS`, window.js), not until end + W: it signs FINAL only then, and a head-to-head seat still learning the members (`membersKnown`) may sign its results as late as that. `GET /owner/leave` never answers `freeNow` before every held round's `finalAfterMs`; a paying round with entries stays owed until its settlement is ACCEPTED, as before.

Files: `owner-leave.js` leaveStatus.
#### Entry finality: a SUSPENDED entry's §13C decision is written (kanban #2326)
- When the re-run window closes (end + 1205 s) short of the re-run threshold, `computeFinality` writes the §13C outcome (VOID, or FORFEIT on a proven equivocation) with `putNoQuorum`, as every other §13C door does, and only when asked at the seat's own clock (`nowMs <= round.now()`; a look ahead writes nothing).
- From then on the written record is the entry's outcome at this seat: a proof of two first marks (or a fork) pulled later, even one its peer dated before the deadline, does not turn a VOID into a FORFEIT. `decidedHere` (round.noQuorum) is true, so the finality watch ends and `resumingCloses` does not re-run the close after a restart.
#### SM-10 (change) Leaderboard payout x reserve input lock (reserve-payout.js `leaderboardRound`, `shortStands`, `payerFor`; kanban #2333)
- Invariant: no seat writes, and no seat keeps, a SHORT (leaderboard or funding payout) while another payout of the same federation is in flight (PLANNED, SUBMITTING, SENT or REFUNDING) and holds reserve rows in `reserve_payout_inputs`. A plan holds its whole inputs, not the amount it pays; its change comes back. Such a pass answers "not decided this pass" (as #1259 for an unread federation), `shortStands` refuses with 503, and the turn asks again once that payout landed or expired.
#### SM-TWIN (change) Bound twin group (proposals.js standsFor / counts, #2607) x the tally's decided-once (ballot-tally.js pass): a twin after the outcome (kanban #2629)
- Votes under a twin's id can sit in the voting blocks before any seat holds the twin, so a seat that decided before the twin reached it and a seat that took it before its own pass wrote two final outcomes for one proposal (FAILED at one, PASSED at the other) and two live configs.
- Invariant: the outcome of a twin group is one function of the chain and the twins a seat holds, the same at every seat that holds them. `add` undecides every decided twin of the group (same deposit, same body, bound) before it keeps a new or restored twin - the outcome held in force through the recount (#1635, `undecided.outcome`) - and the tally counts the group again over every twin id; a crash between the two writes only recounts to the outcome it had. A reopen the store did not take is a 503, the twin not kept.
- Kanban #3605 (sm1-census-1): a twin taken while the deciding pass awaits the chain (the group's census, its phase's blocks) finds the group still COUNTING, so `add` undecides nothing. Invariant: the tally decides a group only on the twin set the seat holds at the decision - it asks `twinIdsOf` again right before `proposals.decide`, and a set that moved since the count began drops the count; the next pass reads the phase again over every twin.

#### SM-I3 (add) Node update: the rollback's keep-or-restore decision (update.js `resumeUpdate`, `failedAfterStop`, `rollBack`)
- The decision whether the backup's node.db goes back (`served` false) or the seat's database is kept (`served` true, or node.db changed since the backup's print, kanban #1227) is made once, before the journal moves to ROLLING_BACK, and persisted there with that move (kanban #2630, audit #1489 sm1-node-3).
- Invariant: a journal at ROLLING_BACK is finished with its persisted `served`; `dbChangedSince` is never asked again there, since the rollback's own partial copy (restoreNode killed mid-copy) changes the print. A rollback that decided to put the backup back (served false) ends ROLLED_BACK with node.db equal to the backup, whatever restarts between: the resume copies the backup again from the start.
#### SM-TWIN (change) Bound twin group (proposals.js standsFor / counts, #2607) x the tally's decided-once (ballot-tally.js pass): a twin after the outcome (kanban #2629)
- Votes under a twin's id can sit in the voting blocks before any seat holds the twin, so a seat that decided before the twin reached it and a seat that took it before its own pass wrote two final outcomes for one proposal (FAILED at one, PASSED at the other) and two live configs.
- Invariant: the outcome of a twin group is one function of the chain and the twins a seat holds, the same at every seat that holds them. `add` undecides every decided twin of the group (same deposit, same body, bound) before it keeps a new or restored twin - the outcome held in force through the recount (#1635, `undecided.outcome`) - and the tally counts the group again over every twin id; a crash between the two writes only recounts to the outcome it had. A reopen the store did not take is a 503, the twin not kept.
#### SM-E4 (change) Which entry of a player key a round stakes (stake_locks / fee_locks / stake_seen across seats, #1215 one-key rule) (kanban #2477)
- The key's entry is the one with the LOWEST entry id among the entries of that key whose locks a seat verified, at every seat alike - not the entry whose lock came first at each seat. A lock of a higher entry is refused as before ("one player key stakes one entry"); a lock of a lower entry that comes second takes the key from the higher one (stake-lock-signer-node.js `otherStakedUnderKey`, at the write with no await before it), whose stake lock, fee lock, stake seen (and its tick) and donation rows go in one transaction (round.js `yieldEntryLocks`).
- The higher entry yields only while nothing was built on it at this seat: no lock fate of its locks, no settlement row of the round, no forfeit of it and no result of it signed here. Otherwise the lower entry's lock is refused, as before.
- Invariant: all seats of a round stake the same entry of a player key once each seat was handed the locks of both (the page hands every seat, the entry relay and takeEntryParts hand them on), so they build one settlement. Before: two entries of one key (a reload mid-join, the seed on two devices, or on purpose) whose locks crossed were staked one at seat 0 and the other at seat 1, each seat rebuilt another settlement and the 2-of-2 round never settled (every stake waited for its expiry). A yielded entry's locks are no longer held at that seat; they come back as a lock that staked nothing (refused lock, or at expiry).
#### SM-F22 (change) Client evacuation: ARENA_EVACUATE -> safeFederation -> evacuatePlayerWallet -> migrateFromDraining (kanban #2433)
- Invariant: an automatic evacuation never makes an invoice in a federation that takes no new money. safeFederation's fallback (no OPEN named successor) picks only among federations that take deposits and open new rounds (known-federations takesDeposits / takesNewRounds, kanban #807) and whose checked status does not refuse a deposit (`allows.deposit` false, a mainnet load >= 1); none -> null, the notes stay and the next status read tries again. evacuatePlayerWallet refuses a target that takes no new deposits before a wallet is opened in it. The guardians' named successor is the one exception on both.
#### SM6 (change) Retiring: a consent short of its threshold does not freeze the record (kanban #1665)
- Invariant: while fewer guardians' owners than the threshold consented to retire, the federation's record still moves (a guardian gone is DRAINING, CRITICAL, HALTED); CLOSED is one more body, never the only one a guardian seat signs.
- A consenting seat (retire.json, `retiringOf`, no successor) signs its CLOSED body and, as `alt`, the plain body every guardian seat builds (GET /federation-record, both asks). Its leave statement is over the plain body's id.
- A consenting gatherer tries the CLOSED body first and keeps it at a threshold of signatures; else the plain body. A gatherer whose owner did not consent tries the plain body only (it signs no retirement), taking a consenting seat's `alt` signature.
- Not changed: a consent still has no revoke or expiry, and a 4th/5th consent still needs an empty audit.
#### SM-M (change) Round kind POOL/BOOK: undecided while a batch holding orders is pending (kanban #1666)
- Invariant: a market round has three kinds at a seat, not two: BOOK (a certified batch holds an order), POOL (no batch holding an order is certified or pending here), and UNDECIDED (no certificate yet, but a batch this seat signed that holds an order is still pending - it can still be certified, `order-batch.js kindPending`). While UNDECIDED no door acts by either rule: `#attestedPlan` refuses the pool settlement (409 "not yet"), `mayRelease` keeps a plain pick's stake secret sealed (`standing` answers `kindPending`), and forfeit `#marketRefund` gives no "nobody picked it" refund (a VOID refund still goes). So no threshold of seats settles a round as a pool whose plain picks a later certificate turns into returned stakes.
- A pool settlement built (`built`/`byPlan`, marked `pool`) is dropped, never signed, once a certificate makes the round a book; the book's plan is built instead.
#### SM-I3 (add) Node update: the rollback's database copy (kanban #1646, sm1-node-3)
- `served` is decided once, before ROLLING_BACK is written (the new release answered, or `dbChangedSince` the backup). A resume of an open ROLLING_BACK that carries `served` never asks `dbChangedSince` again: the rollback's own copy of node.db is what changed the print.
- A rollback that puts node.db back notes `dbRestoring` on the journal before the first copy and `dbRestored` once every file is back and the stale WAL/SHM dropped (before the old release starts).
- Resume of ROLLING_BACK {served: false}: without `dbRestored` the whole backup is put back again (over a half copy); with `dbRestored` the database is kept (the old release may have run on it) and the journal ends `dbKept: false`.
- Invariant: a rollback that decided to put the backup back ends with node.db equal to the backup, whatever restarts in between. A ROLLING_BACK with no `served` field (an older updater) is read as before.
#### SM-R (change) Head-to-head membership gate x close at the end (server.js `afterClose`, `headToHeadReadyAt`; kanban #1649)
- No close logic decides a round before `headToHeadRound` and `membersKnown` stand. A close fired while the server is still being set up (the start's own synchronous close sweep over rounds that ended while the seat was down, or `resumingCloses`) waits for `headToHeadReadyAt`, then a head-to-head round runs `membersKnown` first, as at any other close. A seat that holds only some of a round's entries never signs VOID for the one it holds before it has fetched the rest; it signs what the threshold signs.

#### Entry finality x objection intake: not yet is 503, not a refusal (kanban #7788)
- An auditor takes a 4xx (but 404, 408, 425, 429) as the seat's verdict and does not send again. So a seat that cannot judge an objection yet answers 503, only for one that arrived before the round's final_after (`beforeFinalAfter`): no signed result here and nothing decided (answered before any pending row or check); no beacon yet, or a hosted core that did not load (`later` from `checkObjection`; the pending row goes at once, no replay). The entry is not held for it. After final_after, for a round no beacon can seed and for a game this node does not host it stays 422.
- An entry with no quorum and no agreed re-run yet: 503 while it is SUSPENDED, 409 once it is VOID or FORFEIT.
- What an auditor sends is what it checked: a bundle that does not replay sends it to the entry's next seat, and a bundle read again for the objection is used only when its bytes are the ones it replayed or its own check gives the same run; an answer about the auditor's own node (no beacon, no core, not ready) ends the asking. The whole run counts, not a beginning of it (kanban #7829): when the first bundle that replays gives another run than the signed one, the seats vote, one vote a node key: a run counts, and displaces its beginnings, only when more seats than can be dishonest handed it (three of seven); of those left the signed one, else the one with most votes, else the one with more marks. When no run has that many, the best there is (votes, then marks) counts, unless more seats neither answered nor refused than can be faulty: then the entry is not decided and the next pass takes it again.

#### Entry finality x objection intake: a cut piece of the run the signed result is over (kanban #2596)
- An objection that would be taken is first held against the transcript the signed result names (this seat's own, or any seat's bytes of that hash): when it is a true beginning of that transcript and that transcript replays to the signed result, it is refused (422) and suspends nothing. The entry stays SUSPENDED (pending) while those bytes are asked for, at most 60 s once per entry and result and never past the window of the objection's arrival (half way from final_after to the re-run deadline). Every seat is asked at least once before such an objection is taken, also when its check starts after that moment, and an unanswered ask is not kept: each further objection asks once more (10 s a seat, the seats 1.5 s apart). Past three quarters of the way there is no time for an ask: the answer is 503, nothing is suspended and the signed result stands. Unanswered after a whole ask, the objection is judged on its own. Once that transcript is proven, a further beginning of it is refused before its own replay. An auditor's objection runs beside its pass, and the objections of all rounds leave by one line: at most 4 bodies at a time over all rounds, one per seat, the round that closes first and its own committee first. A body that was read to its end, or fell behind, gives its place on while its post waits for the answer (180 s). A body that cannot arrive before the end does not start while others leave. Each seat is on its own: its verdict ends its part only; a seat that gave none (no answer, 404, 408, 425, 429, 5xx) is sent to again after 5 s, doubled up to 60 s, until the window and its 5 s tolerance are over by the node's clock. Then unfinished bodies end and only answers are waited for. An objection no seat answered ends as not taken and is counted once in the owner area. Closing the seat ends the posts, and the next start audits the round again.

#### SM-R (change) Entry finality: the second objection is checked against the agreed re-run (server.js `objectionIntake`, POST /objection; kanban #2429)
- An objection is stored as the second objection (`objectRerun`) only when the run its check was made against (`against`, read at POST /objection before the check queued) is the agreed re-run's runId. A copy of the first objection that waited in the entry's check queue was checked against the first run; once a re-run is agreed it is answered 200 'already objected' and nothing is stored, so it never voids a re-run it did not contradict nor files re-run slash proofs.
#### Census: reserve seating certificate -> onSeated write-in (seating-agent.js `keepCert`, `replaySeated`; server.js `onSeated`, round.js `seatDrawFree`) - kanban #1940
- A settlement certificate held in seat_certs is never left without its write-in: at the agent's first tick of each life, every kept settlement certificate of a held round whose signer nodes are not its seated is handed to `onSeated` again. A seat killed between keeping the certificate and writing its seated in (or whose `onSeated` threw) names the certified 7 after the restart, as every other seat does. `onSeated` stays idempotent: `seatDrawFree` writes nothing when the contract and signer nodes already name the seated.
#### SM-19 / SM-19b (change) Faucet pending row: decided only by the payers that were asked
- A `pending` row and an `unsure` row name each asked payer by its own FAUCET_PAYERS entry (`payerIds`: `lnddir|rpcserver`) beside the old indexes; the sweep resolves the payers by that entry, never by position. A payer no longer listed gives no answer (null), so the row stays pending (or unsure) and is never removed on another lnd's "not initiated" (kanban #1926). Rows from before keep their indexes.
#### SM-22 (invariant) Feedback reward link: one payment, one reward (#1925)
- A payment hash is held by at most one reward in paying or paid: `claim` refuses an invoice whose hash another reward holds ("that invoice was used for another reward"), inside the open -> paying compare-and-set, and the partial unique index `rewards_by_payment` (payment_hash, states paying and paid) refuses a second holder too.
- `settle` credits a hash only to the reward that holds it paid, or took it first (earliest `tried_ms`): any other paying reward on that hash goes back to open, its report stays accepted. A file from before that already holds two on one hash opens without the index.
#### Seat e-cash exchange (ecash-exchange.js, kanban #1936): a row is booked by its own notes
- receiving -> taken books `in_msat` = what the row's own notes carried: the tool's `carried_msat` (`e.amount()`), on a Success as on an AlreadyReceived of this row's own earlier ask. The tool's `msat` (the client's balance after the run less before) is never booked: a reissue left by an earlier, killed run finishes in the next run and counts in, and a balance that has not risen yet counts 0.
- A Success without `carried_msat` (a tool from before #1936) books nothing: the row stays RECEIVING (503, ask again); the retry's AlreadyReceived says the amount.
- A row TAKEN with `in_msat` 0 (booked before the fix) is not refused for good: the tool is asked again, and an AlreadyReceived with earlier Success and `carried_msat` > 0 sets `in_msat` once (guarded on state taken and in_msat 0); anything else holds it (503).
- Invariant: what the seat pays out for exchanges never exceeds what the notes handed in carried, and notes taken on a Success are paid.
#### SM-F (change) Page federation status: the pick among seats' records (kanban #1937)
- federations.js `pageRecord` (was arena-protocol `newestRecord`, height only, first answer wins a tie): of the verified records gathered from the seats, the newest height; at one height CLOSED (final), else the worse status (OPEN < DRAINING < CRITICAL < HALTED); last the lower record id.
- Invariant: the status a page takes from verified records does not depend on the order the seats answered in; a CRITICAL (or HALTED) record its census' threshold signed at the newest height is not hidden by an OPEN one of that height. The seats' own pick (recordStep, a mirror never worsens, kanban #1157) is unchanged.
#### SMB-1 (add) Order replay into a CERTIFIED batch: its locks are not refused for the blocks since (kanban #1992)
- Invariant: every order of a batch this seat holds CERTIFIED has its verified stake and fee locks here, however late the seat caught up, as long as the federation still holds them unexpired.
- `replayOrder` takes a certified batch's order's locks with `certified: true` (`verifyStakeLock` / `verifyFeeLock`): every field is checked with the federation as at POST /lock and /fee-lock, but freshness is asked at the lock's own height (its expiration less the round's stake_expiry_blocks), not at the replaying seat's height - the threshold already verified that lock in time. A lock the federation holds with no block left is refused.
- A batch not yet held is replayed only when its certificate carries the threshold of the round's seats' signatures (`#signedByThreshold`), so a set no threshold signed cannot lift the freshness rule.
- `ReplayGate` marks an order "not asked again" only for an expired lock, no longer for the freshness rule's text. The first verification at a door (POST /lock, /fee-lock) and a head-to-head entry's parts (`takeEntryParts`) keep the 12-block rule.
#### SM-21/SM-22 (change) Feedback reward row and report row (feedback-store.js, kanban #1984)
- Invariant: a reward is `paid` exactly when its report is `paid`; a reward is `void` by a rejection exactly when its report is `rejected`.
- `paidNow` (the reward's `paid`, the report's `accepted -> paid`, its `report_moves` line) and `move(rejected)` (the link's `open -> void`, the report's move, its line) each run in one `BEGIN IMMEDIATE ... COMMIT`: a crash between them leaves both rows as they were.
- Repair: at `openFeedbackStore` and before every `settle` pass, every `accepted` report whose reward is `paid` moves to `paid` (changed at the reward's `paid_ms`, logged `by = 'repair'`) - a file written before the fix heals on its first open.
#### SM-C5 (change) Page evacuation after the succession drain clock (kanban #1982)
- The seats close a drain by its clock (server.js `closedOf`: DRAIN_MS, 28 days, and no open round naming it), never by the players' notes being out. A player who did not open the page during the drain comes back to a CLOSED record with notes still in it.
- Invariant: a federation this browser holds notes in is emptied into a safe federation, its OPEN successor first (`safeFederation`), while its record says DRAINING, CRITICAL **or CLOSED**: `safeFederation`, `evacuatePlayerWallet`, `migrateFromDraining` and the page's `ARENA_EVACUATE` all take CLOSED. Nothing else changes for a CLOSED federation (no deposit, no join; Withdraw and Move stay).
- Known gap: the seat side is unchanged - halts.js `observe` still skips a CLOSED federation and roster.js `guardiansFor` stops the drain share at CLOSED (a shared fee-table rule). The move works only while the closed federation's guardians still answer.
#### SM-6 (change) Drawn attestor round: combined, delivering, held (kanban #1989)
- Per round at a drawn seat: no word -> word -> combined -> DELIVERING -> HELD. The combined attestation is held at this seat once (`holdOutcome`); then every settlement and drawn seat of the round that has not answered 200/201 is posted to again on every pass (10 s) while the round is due (window end + 30 min). The round is HELD (never looked at again) only once every one of them took it.
- Invariant: a settlement seat that is up and reachable while a drawn-attestation round is due ends up holding its attestation; it does not stay OPEN and turn VOID (deadline) while the seats that took the first push are FINAL. A seat restarting, slower than 8 s or answering 404/409 at the first push is handed it on a later pass.
#### SM-P (add) Wallet store packing (`packWallets`, `walletStoreFor`, `lockStoreFor`; kanban #1978)
- Invariant: one wallet key is held in one row. A `put` under the packed key removes the raw row of the same key (`prefix + k`) once the packed write took, as `remove` already removes both.
- A packing pass that meets a raw row whose packed key already exists keeps the packed row (the newer value, the wallet's own write) and only removes the raw row; it never writes the raw (older) value over it. A pass stopped by a full browser, followed by wallet writes and another pass, so never rolls a wallet key back.
#### SM-21 x SM-22 (add) Feedback report and its reward link are written together (kanban #2020)
- Invariant: a reward link is `void` only when its report is `rejected`; an `accepted` report's link is `open`, `paying` or `paid`. A `paid` link and a `paid` report land together.
- Every write that touches a report and its link, or a row and its `report_moves` line (`move`, `approve`, `createReward`, `paidNow`), runs in one `BEGIN IMMEDIATE ... COMMIT` (inside a caller's transaction, as part of that one). A kill between the link's void and the report's `rejected` leaves neither: after the restart the report is accepted and its link open, and the admin's rejection can be made again.
- **Faucet queues: a bounty payment never holds a welcome (kanban #2023).** tools/faucet.mjs runs three queues: `one()` for the players' grants
  (welcome, gift, pay), `oneAdmin()` for the admin's doors (#1419), and `oneBounty()` for every payment on the bounty payer - a reward's LNURL-withdraw
  callback (`claim`) and the admin's pay-to-address (`payToAddress`). Invariant: no payinvoice on the bounty payer runs in the players' queue, so a
  welcome asked while a reward payment hangs (75 s lncli, 20 s more for a pay-to-address) is answered within the page's 45 s. Two claims of one link
  stay apart through claim()'s `open -> paying` compare-and-set, not through a queue. Test: test/wf1489-sm6-faucet-3.test.js.
#### SM-P3 (change) Head-to-head move: kept before the entry goes out (kanban #2025)
- Invariant: no entry is at a seat with its commitment unless the tab's sessionStorage (`HIDDEN_KEY`) holds its move and salt. The join writes the record (round, entry id made locally with `entryId(entry)`, move, salt, nodes, entry close, end) before `submitPick` sends anything, and writes it again with the seats' entry id once they answered; a reload anywhere in the wait on the seats can still reveal.
- An entry no seat took (no 201) has its record taken out again (`forgetHidden`), so the round is not counted as the tab's.
- Not covered: a reload after the stake lock is made but before the move is drawn; no entry exists then, so no reveal is owed.
#### SM-P3 (change) Head-to-head move: where the salt is kept (kanban #2037)
- A hidden move (`{ move, salt }` with its entry, round, nodes, entryCloseMs, endMs) is kept in localStorage `arena.h2h.moves`, tagged with the phrase's first 16 hex (`phrase16`), as the phrase itself (`arena.seeds`), its stake lock and its collect are; `readHidden` answers only the entries of the tab's phrase (plus any the tab kept in sessionStorage). Invariant: a committed, not yet revealed entry of a phrase kept in this browser has its salt readable by every later tab holding that phrase, so closing the tab before the close no longer forfeits the stake.
- An entry is dropped an hour after its endMs (the result stands by then); a tab with no phrase, or a browser refusing localStorage, keeps the move in the tab as before.
#### SM6 PAGE-3 (change) History ledger: the winnings/refund row of a collect (kanban #2038)
- `collectIntoPlayerWallet` books its 'winnings' (or 'refund') row from what the redeems of that call report, never from the player wallet's balance difference across the collect: per accepted payout, stake-back and refunded lock, its own `balance_after - balance_before` when the lock client gave one no larger than the contract, else the contract's amount; an answer read from the tab's note (`kept`) adds nothing.
- The row is keyed by the round, the phrase's refund key, the order and the contracts redeemed (`col-<hash>`), so a second collect over the same contracts writes no second row.
- Invariant: the deposit, merge and welcome rows and the collect rows together book what the wallet received; an inflow landing in the player wallet while a collect runs is in its own row only.
#### SMB-1 (add) Entry stake: donation output binding (`donation_outputs`, kanban #2092)
- One donation (or reserve) output is one entry's, also when two /lock hand-overs naming it are in flight together: `verifyStakeLock` reads `donationOutputAt` for every row again in its synchronous block at the write (no await between it and `putStakeLock`), and keeps the rows (`putDonationOutputs`) only there, after every re-check passed. A hand-over refused at that block keeps no donation row, so it never relabels another entry's outputs.
#### SM-19 (change) Players' grant book x the page's welcome flag (kanban #2100)
- An ok answer is never taken back silently. A grant whose payment is final (SUCCEEDED) is answered `{ ok, sats }` and booked; a grant whose payment is still in flight is booked `pending` (#1421) and answered `{ ok, sats, pending: true, hash }`, because the sweep removes that row when every payer's final word is FAILED.
- The page (welcomeSats) removes `arena.welcome.pending` only on a final answer, a refusal of a non-pending flag, or the welcome offer's claim. On a pending answer it keeps the flag as `pending:<hash>`, asks again after 3 min and at the next load; "already has its welcome" while the row is pending does not remove that flag, and once the sweep dropped the row the ask is granted.
#### SM-24 Screenshot store (`<shots>/<sha256>.<kind>`, faucet.mjs POST /feedback/screenshot) (kanban #2101)
- Invariant: a file named `<h>.<kind>` holds the image whose SHA-256 is h. Each upload is written to a temp name (`<h>.<kind>.<pid>.new`) and renamed into place, so a crash mid-write leaves at most a temp file, which no read names and the hourly sweep takes.
- An upload whose hash already has a file reads it back: bytes that do not hash to h (a cut file from before this rule) are written again; an intact file is kept and its mtime refreshed, so the sweep counts its unclaimed time from the last upload.
#### SM-F7 (change) Reserve move record (`reserve_payouts` kind 'move', `knownMoves`, `reserve_payout_inputs`)
- A move this seat holds PLANNED, SUBMITTING, SENT, REFUNDING or PAID stays known across a restart (kanban #2095): `moveOf` reads it from the listed moves, then from `knownMoves`, then from this seat's own row of it (drained federation, destination, its key, drain height as the plan names them; that row was written only after this seat checked the plan against its records). Held inputs read spent, so `moves()` no longer lists the move; a restarted seat still signs, sends and claims the move it holds, and the coordinator's own `commitHere` does not refuse it.
#### SM-h2h-members (change) Head-to-head membership wait (server.js `membersKnown`, `takeAcceptedEntry`, entry-relay.js `lookAtMembers`, kanban #2096)
- A seat short of an entry takes it past its door once `needed` (the round's threshold) of its peers' views hold it, or once `needed` checked signed results name it. The bytes still hash to the id of this round, the handout to the stake point and the locks with the federation, as before.
- Invariant: a short seat's own signature never waits on signatures of other seats that are short of an entry. Every entry held by at least `needed` seats is a member at every seat, so seats short of different entries (A at 1 seat, B at 2 of 7, 5 of 7) all sign and the round reaches its quorum (test wf1489-sm7-h2h-1).
#### SM7-NODE-2 (#2098) Bond lifecycle on an installed node (state.json bond / bonds vs the chain)
- Invariant: the bond outputs state.json names (`bond`, `bonds`) are outputs the chain still holds unspent. A withdrawal on the owner page (POST /owner/bond-withdraw, ARENA_HOME set) takes the spent outpoints out of `bonds` / `bond` (the first left or null) and keeps them in `withdrawn` with the spending txid (state.js withoutSpentBonds).
- A record that missed it (a crash after the send, an older seat) is caught where it matters: firstBond and addBond ask each recorded output of the chain (chainKit.txOut, gettxout with the mempool); a definite "spent" is not counted, an all-spent record is no bond (first-bond posts a new one, add-bond refuses), and the action that posts drops the spent outputs from the record (`drop-bonds` op). An unknown answer (Electrum, an error) keeps the output.
- **Owner binding against the installer's owner step (kanban #2099).** node.db.owner.json is the seat's owner record (owner.js: pubkey,
  claimedAtMs, leaving, settings). The wizard (POST /api/owner, and POST /api/start for a Nostr node) leaves it unchanged when it already
  names the same owner key: the owner's signed Leave and store settings change only through /owner/leave, /owner/stay and /owner/settings,
  so a rerun (#734) never makes a node that left take new rounds after its next restart. Only a new owner key writes a new file, and then
  atomically (temp file + rename).
#### SM-L2 (invariant) Collect record per order and the 24 h scan (kanban #2106)
- Every order of a round that pays a kept phrase ends with a collect record (`arena.collect.<round>.<seed16>[.oN]`), whether the join wrote it or the 24 h scan found it. The scan is told which records are kept by round AND order (`knownBySeed` entries `<round>:<order>`; a plain round id is its order 0), and `findOwedRounds` skips only a kept (round, order) pair - a kept order 0 no longer hides a lost order 2 of the same round. A `saveCollect` the browser refuses at the join is logged.
#### SM-W1 (change) Send attempt rows: the gateway of a re-send (kanban #2094)
- Attempt N+1 of an entry goes through the lowest live gateway key that attempts 0..N of that entry did not use; once every live gateway was used, through the lowest live key among those whose last attempt for the entry is the oldest (`resendGateways` in arena-node winnings-send.js). The proposer (`proposeResend`) and each peer (`checkResend`, through `sendPlanStands`) apply the same rule over the same rows, so they meet on the same attempt.
- Invariant: a send whose latest attempt expired unpaid always has a next attempt while any gateway on the round's federation is live; it is never left in an expired contract under the committee key because each live gateway was tried once.
#### SM-15-2207 Book or pool per market round x forfeit/return per lock (fee kind)
- A plain pick that a certified batch makes no entry of a book (`wrongType`, §0A.7b as #1417) gets its fee lock back at once with its stake, as §23.2 REFUSED: `GET /forfeit?...&lock=fee` signs it (forfeit.js `message`, kanban #2207). The book's settlement never claims it (it claims fee locks only for its table's orders); the lock-fate guard (#1184) still decides first.
#### SM-19 (change) Faucet grant per invoice / refill: the last payment line decides (kanban #2206)
- lncli payinvoice (table output) prints every update of the payment, so a payment that FAILED within the wait shows an IN_FLIGHT line first. The faucet reads only the last `Payment status:` line printed (`lastPayStatus`, as `paymentFinal` does since #1430): SUCCEEDED -> paid; FAILED, or an exit that was not a timeout without SUCCEEDED -> not paid, and the next payer is asked; a timed-out lncli whose last line is IN_FLIGHT -> sent (booked `pending` for the sweep); a timed-out one with no line -> `paymentSent` reads lnd. Invariant: a welcome or refill is never answered ok, booked or counted on a payer whose own payinvoice ended with FAILED. /refill reads the same rule.
#### SM-19 (invariant) Faucet book: only a missing book is empty
- `readBook` answers an empty book (`{ paid: [] }`) only when FAUCET_BOOK does not exist (ENOENT). Any other read error (EMFILE, EIO, EACCES) or a book that does not parse throws: the request is refused ("try again", 500/503), nothing is decided on it and `saveBook` never runs, so no welcome, address or cap is decided against a book that is not the one on disk and the real book is never replaced by an empty one (kanban #2205). A failed re-read after a payment leaves the booked row as it is (never fewer rows).
#### SM-N2182 (change) Advertisement in force on a hand-set seat (kanban #2182)
- Every advertisement update of a seat set up by hand (ARENA_BOND_CLI) is built on the newest update SENT while that one is unconfirmed, not only on the newest mined (add-bond-wallet.js `advertInForce`): the update this process sent last, and the owner's roles change kept in `owner_actions` (passed to the advert worker as `ownerRoles`).
- Invariant: an update broadcast after the owner's roles change carries that change's roles and custody; the seat's own check never undoes it on the chain.
- The roles door refuses while advert-self's own update (`.advert-self.json` txid) is in the mempool (`waitFor`); the same roles asked again while the owner's update is unconfirmed is answered "already" from `owner_actions` before the "already advertises" check.
#### SM-9 (change) Faucet process and its day limits (kanban #2284)
- No request ends the faucet process: the request target is parsed once in a try at the top of the listener (400 "not a request target" when `new URL()` refuses it, e.g. `//[`), and `uncaughtException` / `unhandledRejection` are logged, not fatal - so no grant, refill or reward claim in flight is cut between its payment and its record by a caller.
- The day's limits hold across a restart: every counted report (per address, `FEEDBACK_PER_IP_PER_DAY`), bounty-address check (#1511) and screenshot upload (count and bytes, #1405) is appended to the day-limits file beside the book (`FAUCET_DAY_LIMITS`, default `<FAUCET_BOOK>.day-limits.jsonl`); at start today's lines are read back into `REPORTS`, `ADDR_CHECKS` and `SHOT_UPLOADS` and the file is written again with only today's lines. `LN_ASKS` (10 min) and `NODE_CHECK_ASKS` (an hour) stay in memory.
#### SM-22 (change) Feedback reward link: what the budget counts
- `budget().openRewards` ("links not yet claimed") counts only links in state `open`; `payingRewards` counts the links in `paying` on their own line; a `void` link (its report rejected) is in neither, since it can never pay (#2287).
#### SM-C5 (change) Page evacuation: a federation set aside as empty (kanban #2289)
- `evacuatedEmpty` holds a DRAINING/CRITICAL federation only when `migrateFromDraining` answered `state: 'moved'` with `empty: true` (withdrawable at or below dust, nothing moved). A move that stopped (`state: 'stopped'`, the gateway refunded or made no invoice `retries + 1` times) or was refused before the loop is not empty, and the federation is moved out again at the next status read.
#### SM-G2 (change) Gateway watch per guardian: one federation's state at a time (kanban #2290)
- The watch's epochs, volumes, contract-stream cursor, seatedBy and `loaded` flag belong to the federation `federationId()` answered last. When it answers another id (the guardian dir retired and refounded in the same process), all of them start empty and that federation's own kept rows and state are loaded; a probe or load whose federation changed while it ran writes nothing.
- A row is ranked (and loaded back) only when its claim's `federationId` is the federation being ranked. Invariant: a federation's gateway seats are gateways that claim THAT federation and answered routing_info for it; another federation's contract stream index is never used against its stream.
State machine audit round 9 (#1489, base f64efd1bb). Each machine as it stands after its fix; the ticket that fixed it in brackets.

#### SM-2 (change) Order / book event placement + book ledger: a cancel is final for its entry
- cancelId is one id per entry, so an entry's cancel is one event and one batch carries it. From the moment a seat holds an entry's cancel (waiting or batched), POST /sell of that entry is refused (409), and a cancel already in a batch is answered 409 "already carried by batch k", never 200 inNextBatch (#2283).
- A leader leaves out of its set every sell of an entry cancelled in the certified book or in the set itself, and a seat refuses a batch that carries one: no sell of a cancelled entry ever rests, so nothing rests that no door could take out (#2283).
#### SM-9 (change) Round settlement row, its moves and its winners' shares (kanban #2277)
- Every txid of the history (`lock_settlement_txids`) keeps the winners' shares it pays (`shares`, written by `keepMoves`). Once the row is ACCEPTED on a txid, `lock_settlement_moves` and `lock_settlement_shares` are both that txid's: `putLockSettlement(ACCEPTED)` and the open-time repair (`repairAcceptedMoves`) put back the moves and the shares together. A txid kept before the column has no shares; the round's shares are then marked unknown (`'null'`) and `lateMessage` derives them from this seat's own plan only when it pays as many as the landed txid's moves, never from the txid that did not land.
#### SM-2313 Fee proposal outcome (funding-book.js decideFees / fee_outcomes, feeFold, feesAt) - kanban #2313
- A row in `fee_outcomes` keeps only what does not depend on the other fee proposals: `passed` (its signal and its vote passed) and `devs` (the protocol developers' majority, asked whenever the proposal moves any donation fee). The decide-time `fees` and `why` are kept for the page only.
- Invariant: the fees in force at a height are a pure function of the outcomes held. `feeFold` starts at FEES_TODAY and applies each passed proposal's own changes in activation order (ties by proposal id); a proposal is in force only when the folded set stands (`feeSetStands`) and every donation fee it moves against the set folded before it has `devs`. `feesAt(h)` = the set after the last fold step with activation <= h.
- So the order a seat decided in (live, restarted, caught up 64 blocks a pass) never changes `feesAt`; a reorg that reopens one outcome re-folds every later one. A decision written before #2313 (no `passed`) stands as it was decided.
#### SM3 (add) Federation record history: one reserve in force per height (kanban #2314)
- A seat signs or keeps one reserve per (federation, record height): the first it signs (`mySignature`, `mySignatureWithGone`) or keeps there (its history, read back from the store after a restart). A gather at that height names that reserve, not a fresh reading; a body naming another reserve at that height is refused. A fresh reserve goes into the next height's record.
- The history never replaces the record at a height with one naming another reserve (`remember`); a same-height record with the same reserve (a status move, CLOSED) still replaces it. So `recordAt(fid, censusHeight)` - the pressure weights of `signerNodesFor` - gives every signer seat of a round the same reserve, cap and nominal.
#### SM3 (change) Federation record history after a restart (kanban #2315)
- `recordAt(fid, h)` reads `federation_record_history` back from the store once per federation per process (`historyLoaded`), whatever memory already holds (restore() keeps the newest record first). The record in force at a census height is the same before and after a restart, so every seat weighs a round's guardians and gateways from the same record.
#### SM-L1 (change) Guardian process: wanted until the owner stops it (kanban #2336)
- Each slot (`guardian`, `next`) carries `wanted`: true when the node holds its plan (keyed or setup) and the owner page's "at boot" switch is on; the owner's stop clears it, the owner's start sets it.
- Invariant: a wanted guardian that does not run is started again. exitWatch retries it the same way as one whose process exited (at most once a minute per slot, one start in flight per slot), whether its boot start or an earlier restart gave up on a bitcoind that did not answer for its minute of tries. The guardian-next is retried once the own guardian runs.
- A start that finishes after the owner stopped the slot, or after its plan went away (retire), is halted at once.
- The retire check (server.js) is armed for a keyed guardian that did not run when the node was served, reading `<store>.guardian` (`guardianControl.dir()`); the owner's retire consent is spent (`retireBook.done`) only when `retire()` answered ok.
#### SM-N2 (change) update.lock survives a clock step (kanban #2334)
- update.lock names the kernel's id of this boot (`bootId`: Linux /proc/sys/kernel/random/boot_id, macOS kern.bootsessionuuid) and the holder's uptime (`up`). When the lock and the reader both have one, only a different boot id makes the lock "from before the machine started", and its age is read from the uptime; no wall-clock step (NTP) turns a live, fresh lock into a taken-over one. Without a boot id (Windows, a lock from an older updater) the boot minute and `atMs` decide as before (#1166).
- Invariant: while the holder of update.lock is alive and its lock is fresh, no second updater holds the node. A waiting updater counts its own sleeps, so a clock stepped back never makes it wait forever.
#### Liquidation payout collect (kanban #2320)
- A liquidation payout (`arena-liquidation-paid-<txid>:<idx>`) is final once the guardians accepted this seed's refund, or once they hold no contract at that outpoint any more (accepted false, `stored_before` null: spent by this seed's key, the only key that can). Either is answered ok and noted; the note is written through `putRoomy`, and a note that still cannot be written does not turn an accepted refund into a failure - the next pass finds the contract spent and notes it then. A collected payout is never reported as refused on later passes.
#### Reserve payout record (reserve_payouts) + reserve input lock (kanban #2330)
- A guardian seat that missed a record (SENT, PAID, REFUNDED) is not left behind for good. Records are pushed once (`broadcast`, fire-and-forget), so a co-signer that refuses a commit because its record is further along ("that payout is PAID here", "its transaction is accepted already") hands back its own signed record (`record`). The asking seat checks it with `learn`, as it checks any record: a guardian's signature, the plan's transaction rebuilt, the inputs spent in the federation, the preimage for PAID. It then moves PLANNED or SENT on to SENT, PAID or REFUNDED and keeps the change or refund row in the same step.
- Invariant: when the payout is PAID or REFUNDED in the federation, a seat holding it PLANNED or SENT reaches that state on its next own turn. It does not drive a dead plan on every pass, and it does not count the spent inputs as held.
#### Reserve payout record: a coordinator left SUBMITTING (reserve-payout.js submit, recordFromCoSigners; kanban #4077, sm1-settle-5)
- A coordinator holding its own SUBMITTING attempt asks no commit, so #2330's record-on-refusal never reached it. When its hand-in is refused and output 0 of its txid is not held, or past the cutoff an input of the plan is spent ("waits for the record"), it now asks each co-signer an `auth` commit over the plan's txid. A co-signer that holds the payout PAID, REFUNDED (or SENT, for a `tx` ask) refuses with its signed record, and `learn` checks it as any record (a guardian's signature, the plan's transaction, the inputs spent, the preimage) and moves SUBMITTING on with the change row in the same step. An `auth` ask never opens a plan at a co-signer.
- Invariant (#2330 extended to SUBMITTING): when the payout is PAID or REFUNDED in the federation, a seat holding it PLANNED, SUBMITTING or SENT reaches that state on its next own turn, keeps the change row and no longer counts the proposal in flight.
#### H2H identity per seat (kanban #1851, sm3-h2h-1)
- Every seat of a head-to-head round books an entry to the same identity once the player's signed, consenting name record stood at any seat before the entry close. A seat that missed the record at its /name door (refused after the close, #1263) carries it at the close: `carryReveals` reads each peer's GET /names while a player's consent is not held here and takes a record only when the round key's signature and the identity's consent both verify, it names this round and a player of it, and its signed `atMs` is at or before the entry close. An entry counts as fully held only with its reveal and, where its player's consent is held, its identity, so the peer's /reveals is still read for an identity the reveal door dropped.
#### Donation-key / reserve output index per ACCEPTED settlement (`donation_outputs`, settlement.js, kanban #2279)
- Every path that makes a lock settlement row ACCEPTED on a landed txid indexes that txid's donation-key and reserve payouts (`indexRecovered`): the refused submit that finds another txid in, the kept-SUBMITTING pass, and recover()'s REFUSED loop ("found in the federation after a REFUSED row").
- The once-per-start backfill (`backfillDonationKeys`) visits every ACCEPTED row whose why starts "found in the federation" and that has no donation output indexed, so a seat that stopped between the ACCEPTED write and the index catches up.
#### SM-R1 (change) Roster census cache (roster.js `censusFor`: memory `censuses`, store `census_kept`, `REFUSED_AT_BLOCK`)
- A kept census is served only to a round whose every derivation input is the one it was derived for (kanban #1970). A round of no series is keyed by network, protocol version, `bond_min`, `census_confirmations`, view start, census height and the block at that height; a round of a series by its series id, which hashes the whole template. Two rounds at one census height with different bond floors never share a census, so the verdict on a round does not depend on which round a seat was asked first. Rows kept under the old key are no longer read; the census is derived again once.
#### Lock binding page <-> seat: a lock named in an entry the seats hold (kanban #1839, sm3-entry-1)
- The page never lets go of a lock named in an entry (#1254, changed by #7814): the very bytes of that entry go out again. One an older page named, with no press kept, is not used again in that round, whatever the seats answer: the player is told, no other stake is made beside it, and it comes back at its lock's end. A later entry naming that lock is still refused at every seat (#1489-1: a lock stakes the entry that named it first).
#### SM-C6 (change) Merge runs x the empty mark: notes still being issued after a send (kanban #3222, sm1-page-6, gap in #3140)
- A kept phrase's wallet is marked empty (`arena.wallet.empty.<fed>.<phrase>` = its entry count) only when it reads 0 spendable AND 0 being issued (`issuingMsat`), both on the first read and after its spendable notes were sent. One that reads 0 with notes still being issued keeps its remembered balance (`arena.wallet.known`, the issuing amount), is not marked, and is opened again by the next merge pass - so tidyStorage never removes its database while its issuance is unfinished.
- `arena.recover.tried.<fed>.<phrase>` is written only by the recovery open: the phrase had no wallet entries in that federation before the open (read before it). An ordinary open never spends the phrase's recover-once.
#### SM-22 (invariant) Feedback reward link: open -> paying takes the amount it checked (kanban #3219, #1489 sm1-faucet-21)
- `claimFor` checks the invoice against the `amount_sats` it read before `await decode`; the compare-and-set open -> paying carries that amount (`WHERE k1 = ? AND state = 'open' AND amount_sats = ? AND NOT EXISTS (...)`). A link lowered meanwhile by the admin's reward action (`createReward` capSats, kanban #2756, another queue) is not taken: the claim answers "the reward changed: scan the link again" and the link stays open at the lower amount. What is paid is never more than the row's `amount_sats`, so `paidSatsOf`, the pot and the paid log count what went out.
#### SM-21 x Season 2 approval (add) A report's state and its Season 2 approval are one decision in two files (feedback.db `reports.state`, season2.db `approvals.state`, kanban #3220)
- A report accepted (or paid) by the Season 2 rules has its approval `approved`; a rejected or duplicate report has none that is `approved`, `waiting` or `approving`. `s2Approve` writes the plan to season2.db first as an intent (`approving`, keeping the row it replaced in `intent_prior`), then approves the report, then settles the intent (`approved`; refused: the earlier row back, `dropped` when there was none). A failed write between the two files leaves an intent or a stale row, which `s2Reconcile` settles by the report's state: accepted/paid + approving -> approved; new + approving -> the earlier row back; rejected/duplicate + approved/waiting/approving -> rejected. It runs at faucet start, before each Season 2 sweep and before the admin's Season 2 approve, reject and duplicate, so the admin's refused retry still brings the pair together.
#### Departure anchor record (departure-anchor.js createDepartureAnchors + installerAnchorWallet, kanban #3217)
- A record's `sinceHeight` is taken from the wallet's build tip, not from the tip when the record is written. The installer wallet keeps the build tip in its on-chain action's result and hands it back with an `already` answer (`builtAt`), so a seat that stopped between the broadcast and the record write (or whose action another process of the wallet finished) scans from below the block that mined the anchor while it was away. A wallet that says it sent the anchor but gives no build tip looks back SCAN_MAX blocks.
- Invariant: an anchor transaction confirmed on this node's chain is found (record CONFIRMED, then PUBLISHED with its notice), never left SENT for good.
#### SM-21 x SM-22 (change) An approved report's open link of another network is made again on the payout network (kanban #2452, after #1784)
- Invariant: an `accepted` report can reach `paid`. Its reward link is payable on the faucet's payout network, or is `paying`/`paid`, or the report leaves `accepted` by a move that says why. A link left `open` on testnet4 by the payout switch is no longer stuck: `createReward(id, { network })` (the admin's reward action) with another network moves the open row to that network under a new k1, by one compare-and-set from `open` on the old network. The old k1 is dead (no such reward) and was never paid. Failed tries (`invoice`, `payment_hash`, `tried_ms`, `address`, `why`) are cleared, and `report_moves` notes "reward link made again". The answer is `made: true`.
- Unchanged: a `paying` row of another network stays `paying` and is decided only by its own network's payer (`settle`, #1784/#2177). A `paid` or `void` row is never moved. A report that is not `accepted` gets no new link. A node bounty's accepted report is paid on the new network and frees nothing early: it holds its bounty as a paid one.
#### SM-D3 (change) Drained-federation reserve move (reserve-move.js moveIdOf, reserve-payout.js currentMove/moveRound) - kanban #2435
- Invariant: a draining (or critical) federation that holds unspent reserves either has a move under way or says why it waits - a finished move never ends the moving. The move id is per (X, destination, sequence): sequence 0 is the id as before, and a seat moves under the lowest sequence whose record is not REFUNDED, SHORT or CLAIMED. A move refunded after a gateway outage, or a reserve output reaching X after its move was claimed (a round already open in X settling while it drains), is moved under the next sequence. PAID is not finished: the claim comes first. Each input is still spent once (the spent set); co-signers derive the same current sequence from the records that go round (`moveOf`).
#### SM-N2 (add) First bond and custody agent (add-bond.js `firstBond`, `agentIfMissing`; wizard.js `POST /api/bond/post`)
- The first bond (or a later custody's advertisement update) is an on-chain action BUILT -> SENT -> DONE that records `state.bond`; the custody agent's install (`custodyAgent.installedMs`) is a separate, later step, so a crash or a failed install can fall between them (kanban #2464, audit #1489 sm1-node-4).
- Invariant: a custody or liquidity node with a recorded bond either has `custodyAgent.installedMs` or the next ask installs the agent. `firstBond` installs a missing agent on every ask that finds a bond recorded (plan or post) before it answers `done`; the wizard's bond post does the same before "posted already". A failed install is kept as `{ why }` with no `installedMs` and is tried again at the next ask. Not before a custody added later has its advertisement update recorded (`custodyLater` with no `bond.custodyAdvert`).

#### SM-L1 (change) Stake lock record: an intent handed on and never answered is found again, never orphaned blind (kanban #2459)
- `page-lock.js keptLockStake`: the intent is v3 and carries `submitTag`; `submitting: true` is written into it before `lockSubmit` is asked (a browser that cannot write it submits nothing), and the tag goes to the lock client as the submission's operation-log key (2.0 lock client: `lockSubmit(..., tag)`, `lockSubmittedFor(tag)`, the counterpart of `sendEcash(msat, key)` / `sentEcash(key)`). Edge: intent (not failed, older than `LOCK_INTENT_LIVE_MS`, no txid, submitting or older than v3) --(the wallet's log names the submission)--> its txid/operation written into the intent and its orphan copy, then the new intent; --(the log holds none)--> orphaned with nothing named (nothing was handed on); --(the wallet cannot say)--> the PLAY is refused by name, the intent stays.
- Invariant: every transaction the page asked the lock client to submit is named (txid) in a lock record of the browser, or no further stake lock is made for that round and player.
#### Settlement moves of an any-federation round (lock_settlement_moves, txid `federations`) vs fed_lock_settlements (kanban #1661)
- Invariant: a seat that holds any federation row of an any-federation round ACCEPTED keeps the round's moves (every claimed lock over all federations, the payout count, the winners' shares), whether or not it combined the round. The combining seat writes them before its first submit (keepFederationMoves); every other seat writes them from its own plan when a federation row moves to ACCEPTED (checkScoped, recordScopedSubmit), and recover() fills a round already ACCEPTED here with none kept. They are written only when, for every ACCEPTED federation, the plan claims exactly the locks and pays as many payouts as the transaction this seat kept for that row's txid; kept moves are never rewritten. So lockAfterSettlement, forfeit.js's attested returns and lateMessage read the same record at every seat of the committee.
#### SM6 + SM3 (change) Retirement record only over an empty federation (kanban #1980)
- A retirement record (CLOSED, no successor) is built and signed only while the reserve its body names is 0 (`bodyFor`: `retiringOf` and `reserveSats === 0`). The owners' consents are checked once when given and kept; money paid in before the next gather leaves the record OPEN at its reserve, and the retirement goes on once the federation is empty again.
- The retire timer sets a guardian aside only over a CLOSED record naming reserve 0.
#### SM-I3 (add) Node update: update.lock taken over (kanban #1975)
- A stale update.lock (from before the boot, its pid gone, or older than `staleMs`) is taken over by `renameSync(update.lock, update.lock.taking-<pid>-<ms>-<rand>)`, never by removing it. Of two updaters that judged the same dead holder, one rename succeeds; the other finds no file and reads again.
- The moved file must be byte for byte the lock that was judged stale. When it is, it is kept as `update.lock.stale` (the last one taken over) and the updater creates its own lock with `wx`. When it is not (another updater made its lock in between), it is put back by `linkSync`, which never lands over a newer lock, and this updater waits for that holder.
- Invariant: at most one updater returns from `takeUpdateLock` holding a node's lock, and the lock on disk names that one, so its `release()` frees the node (#809: one update of a node at a time).
#### SM-P (add) Wallet store packing and storage-full handling (page-lock.js `keptValue`, `putRoomy`, `packWallets`; kanban #1977)
- Every wallet entry `^<id>` names a blob `arena.walletblob.<id>` that is in storage. A blob is written before the entry naming it; from `keptValue` until that entry's write returns or throws, the blob's id is held (`blobsWriting`) and `packWallets`' sweep of long values named by no wallet spares it, also when the sweep runs inside the storage-full handler of that same entry write.
#### SM-3 / SM-7 (add) An ACCEPTED round's sends are driven from the txid that landed (kanban #1988)
- Invariant: every send of a round whose settlement row is ACCEPTED on txid T is asked against an output of T, and is carried to PAID (or re-sent from T's contract) - after any restart of any seat.
- keepMoves keeps, with every settlement txid it records, where each payout output sends (`lock_settlement_payout_keys`: kind, payment hash, donation send id per output, in order). Once the row is ACCEPTED, `sendsBuilt` drives the sends (the winnings sweep, settle() on an ACCEPTED row, and the peers' `/send-commit`, `/send-share`, `/resend-sends`) from the row's txid and those keys, never from `message()` - a rebuild that a restart may make on other bytes (the guardians' fee rule read again) or refuse. A round with no kept keys (rows from before the fix) still takes the rebuild.
- Late settlements (`sendLate`, `lateMessage`) still take their rebuild.
#### Entry finality x objection intake: no §13C outcome while an in-time objection is checked (kanban #2272)
- While an objection that reached this seat before final_after is still being checked (a `pending_objections` row with `arrived_ms < final_after`, younger than `PENDING_OBJECTION_MS` or with a check still queued or running in `objectionChecks`), `computeFinality` writes no no-quorum record in its no-objection branch (the late transcript posting's VOID, the not-FINAL-by-the-re-run-window VOID/FORFEIT): the entry reads SUSPENDED with `pendingObjection` until the check answered. Taken, the re-run decides it; refused, the branch decides as before.
- An objection's intake never takes an objection as in time over a no-quorum record this seat already holds for the entry: like one over a kept FINAL, it is stored dated at final_after (late, evidence) and the §13C outcome stands. So `noQuorum(entry)` and a SUSPENDED entry from an in-time objection never stand side by side.
- **Entry: outage Void, then two first marks (kanban #2318).** An entry this seat holds ENTRY_VOID (§16) and later decided
  FORFEIT on two first marks (no_quorum FORFEIT, or the pair held) is FORFEIT everywhere it is read: the forfeit door
  (forfeit.js), the settlement's `entriesOnRecord` (settlement.js, `atTheDoor` when the equivocation is proven) and the
  standing (standing.js). The Void stays as history; ENTRY_VOID is read only when no such record or pair is held. So a seat
  with the Void and a seat without it list the same entry the same way, and the equivocator's lock is claimed like a
  walk-away's (ruling 2026-10-04 (b)), never left to return to him at expiry.
#### Node services' run state across an update (update.js moveNode / rollBack / resumeUpdate, kanban #3606, sm1-node-1)
- The update restores the run state it found. Before anything stops, the units of `moving` and their PartOf companions that systemd answers `inactive` are written to the journal (`oldStopped`). The move's start, the stop-failed restart, the rollback and the resume after a crash start every unit except those; the seat always starts (the update verifies it). A liquidity provider, gateway or LND the owner stopped on the owner page stays stopped after an auto update; its unit file still names the new release. Where no run state can be read (launchd, Windows) the list is empty and everything starts as before.
#### Zap collect marks shared by tabs (identity.js collectZaps, `arena.zaps.collecting` / `arena.zaps.collected`, kanban #3607, sm1-page-8)
- Every write of these browser-wide lists reads the stored list again right before it (no await between read and write) and changes only the pass's own entries: `arena.zaps.collected` gains the outpoints this pass settled; `arena.zaps.collecting` gains the marks this pass began and loses only the marks of outpoints this pass settled. A pass never writes its start-of-pass copy whole.
- Invariant: a refund mark written before its refund was sent (#2319) stays on disk until a pass settles that outpoint, whatever other tabs (other phrases) write meanwhile; a refund the guardians accepted in a pass that never ended is booked by the next pass, never filed `spent`.
#### Stake lock per entry at one seat x key ownership (stake-lock-signer-node.js verifyStakeLock, yieldEntryLocks; kanban #3608, sm1-entry-1)
- verifyStakeLock reads the fee gate (`roundMintsFees`, which awaits the federation's fee rule) before the re-checks at the write, so no await stands between the last re-check (`otherStakedUnderKey` with `yieldNow`, #2477) and `putStakeLock` / `putStakeSeen`. A lower entry of the same player key verified while the higher entry's /lock waits on the gate is now seen by the higher entry's re-check, which refuses it (409); before, the higher entry was written SEEN after its rows had been let go.
- Invariant: a `stake_seen` row always has its `stake_locks` row, and one player key has at most one seen entry in a round at a seat (#1215).
#### A claimed entry takes its stake lock back x a refused hand-over (stake-lock-signer-node.js claimTakesBack / verifyStakeLock, yieldEntryLocks; kanban #3808, sm1-entry-5)
- claimTakesBack (#1603) lets a holder's rows go (`stake_locks`, `fee_locks`, `stake_seen`, donation rows) only at verifyStakeLock's last re-check, with no await before `putStakeLock`, after the federation, `lockFieldsMatchEntry`, `lockMatchesEntry`, the donation outputs and the one-key rule (`otherStakedUnderKey`, which no longer counts the holder being taken back) all passed. The first guard only asks whether the holder could be let go. A stake lock is taken back only by an entry with the holder's own stake point (the holder's lock was verified with that point as its payment image); a copy under another stake point with its own claim is refused and moves nothing.
- Invariant: a POST /lock that is refused writes nothing and lets no other entry's rows go; an entry staked by a valid lock and holding a kept claim stays staked at every seat while no other entry is verified for that lock.
#### SM-19 (change) Faucet refill row: decided only by the payers that were asked (faucet.mjs POST /refill, sweepPayments; kanban #3810, sm1-faucet-31)
- A refill row is booked with `payerIds` (lnddir|rpcserver, as the players' rows since #1926) next to its indexes; the door narrows both to the payers asked when the payment is IN_FLIGHT, timed out or unclear. The sweep resolves a pending refill row by its `payerIds` only: a payer no longer in FAUCET_PAYERS, or a row from before (no `payerIds`), answers nothing, so the row stays pending. Before, the sweep read `payers` as indexes, and a restart with a payer added in front asked another lnd, which answered "not initiated": the row was dropped, the day cap stopped counting it, and the same invoice was paid again by the other lnd.
- Invariant: a pending refill row is removed only on the word of every lnd that was really asked to pay it; while it is on the book its invoice is refused at /refill and its sats count toward REFILL_DAY_CAP_SATS.
#### Round row x close logic after a restart (server.js resumingCloses, afterClose / membersKnown; kanban #3811, sm1-round-1)
- The close sweep writes rounds.state = CLOSED before its close logic runs, and a head-to-head seat's close logic (membersKnown) may pull the entries from its peers until the result window's end. At start, resumingCloses also runs afterClose again for every closed paying head-to-head round this seat is a signer node of that holds no entry here and is still before its `finalAfterMs`. It does not await that run (membersKnown can wait on slow peers), and afterClose runs one close per round at a time.
- Invariant: a seat killed between its close write and its close logic still learns the members of a head-to-head round it held no entry of and signs its results, as long as the result window is open. CLOSED with nothing taken is no resting state inside that window.
#### Pending credit row x kept phrases in one collect pass (page-lock.js landPendingCredits, `arena.credit.pending.<fed16>.<row>`; kanban #3812, sm1-page-9, after #3783)
- A waiting row names the wallet that made its refund or redeem (`wallet`: sha256 of `walletSecretFor(seed, federation)`, 16 hex). collectIntoPlayerWallet hands landPendingCredits that tag for the record it collects, and landPendingCredits skips every row of another wallet: only the wallet whose issuingDetail can list the txid decides that its notes landed. A row written before this names no wallet and lands as before.
- Invariant: a history row for a kept phrase's refund is written only after that phrase's own wallet issues nothing more for it, whatever record of another phrase of the same federation the pass collects first.
#### SM-L1 (change) Guardian handle per slot: the owner's Stop survives the seat's restart (node-start.js guardianControl / wanted, service-settings.js; kanban #3814, sm1-node-12, gap in #3606)
- The owner page's Stop of the guardian now also writes `service_owner_stops(guardian, stopped = 1)` in the node's store, and the owner's Start writes `stopped = 0`. startNode's `wanted.guardian` is `plan.own && atBoot('guardian') && !stoppedByOwner('guardian')`; before, it read the "at boot" switch alone, so the seat's restart (every auto update moves the seat unit, a crash, "restart node") spawned fedimintd again and the page showed it running. A guardian not started for this reason is served as `stopped: true`, as one the owner stopped in this process.
- Invariant: a guardian the owner stopped stays stopped until the owner starts it, across any number of seat restarts and updates (#2336, #3606).
#### Add to bond on a hand-set seat x the advertisement in force (add-bond-wallet.js addBondFromWallet, advertInForce; kanban #3815, sm1-node-1, gap in #2182)
- The added output's body is the advertisement in force as advertInForce reads it (the update this process sent last while it is in the mempool, and the owner's roles change in `owner_actions` while it is in the mempool), not inForceOf's mined body. Add to bond is refused while the seat's own advertisement update (`.advert-self.json` txid, `waitFor`) is in the mempool, as the roles door is.
- Invariant (#2182's own, now for every advertisement the seat sends): a bond output or update broadcast after the owner's roles change and before it is mined carries that change's roles and custody, so the census never reads the old roles or guardian_capable under a newer timestamp.
#### Entry at one seat x refused-lock return x pullPickLocks: a pool pick's lock a peer took before the close (server.js POST /refused-lock; kanban #4115, sm1-entry-1204-1)
- #4079's peer ask runs for every round, not only a head-to-head one: for a plain pick held here unseen (plainPickRound) the door runs takeEntryParts first - for a pool (attested) round with pullPickLocks' `{ pick: { closeMs } }` (the threshold and #2199 rules intact), for a relayed round as membersKnown does. An order is passed over (the order book replays it). Measured, 3-seat MARKET pool, a pick's locks at seats 0 and 1 only, the hand-on cut: before, the post past the close + grace answered 201 and seat 2's close pull was refused (seen [true, true, false]); now 409 and seen [true, true, true].
- Invariant: a pool pick's lock a threshold of seats verified before the close is never kept as refused at a seat that missed it; every seat stakes the pick and rebuilds one settlement table.

#### SM-1 (change) Entry at one seat x refused-lock return: kept only on every peer's answer (server.js POST /refused-lock, takeEntryParts `reached`; kanban #4116, sm1-entry-1204-2)
- The #4079 ask counts its peers: takeEntryParts' GET /order-locks read fills `reached` { asked, answered }, a peer answering 200 with its locks or 404 (it verified none) counting as answered; no connection, a timeout, any other status or an unreadable body does not. When the ask took nothing and not every peer of the round answered (or the ask threw before it asked), the door answers 503 "try again" and keeps nothing. Before, an ask that reached no peer (seat 0 out of seat 1's reach for one moment) took nothing, the door fell through and kept the lock as refused (201), and returnedHere refused the close's repair once seat 0 was back: seat 0 DELIVERED, seat 1 VOID, settlement NONE for good.
- Invariant: a lock is kept for its return at a seat only when every other seat of the round answered that it holds no such lock taken in time (#4079's invariant no longer fails open on an unreachable peer). Test: `packages/arena-node/test/wf1489-sm1-entry-4116.test.js`.

#### Config proposal COUNTING past its activation x config serving (ballot-tally.js live/spans/undecidedFrom, server.js configRefusal; kanban #4076, sm1-census-1)
- A COUNTING proposal of a network that is counted (its deposit backs it alone) and keeps no outcome (no #1635 hold from an undecide) leaves the history unknown from its activation height on, for serving as for historyAt: `live(net)` answers null (GET /config 503) while such a proposal activates at or below the tip, and `spans(net)` ends the known history at the lowest such activation with an unknown span. configRefusal answers "ask again" for a round whose census height is at or above it (POST /round 503; offerRefusal does not list, enter or lock it). A recount after a reorg keeps its held outcome and still answers.
- Invariant: one seat never gives two answers for one height - a round created after an activation this seat has not decided is neither served nor named in GET /config until the proposal is decided here, so it is never taken here under the config a PASSED outcome then refuses.
#### SM-7 (change) Send attempt: the gateway's late claim of an expired send ends it PAID (winnings-send.js gatewayClaimed / #paidByClaim, round.js roundsWithUnpaidSends; kanban #4104, sm1-settle-1)
- A gateway may claim attempt N's outgoing contract with the preimage after its expiration, until the refund is taken (LNv2). Before, a claim that landed while attempt N+1 was agreed (PLANNED) left the re-send refused (input spent), then read as FUNDING with a GONE input and marked SENDING "went in before" over a contract that was never made; expired() read GONE, so there was no attempt N+2, attempt N stayed SENDING, and every sweep signed an auth and asked the gateway to pay a contract the federation does not hold.
- Now the proposer's pass reads the federation's claim (port.sendClaimed, #1185) whenever a contract reads GONE: before signing an unfunded re-send whose input (attempt N's contract) is gone, at a FUNDING re-send whose fate is GONE (attempt N's contract and its own), and at a SENDING attempt whose contract is spent. A claim with a preimage whose sha256 is that attempt's payment hash marks that attempt PAID (keepPaid) and tells the peers (/winnings-paid). A later attempt of a send whose earlier attempt is PAID is left as it stands (never signed, funded or moved to SENDING), and roundsWithUnpaidSends counts that send as paid.
- Invariant: once the federation holds a gateway's claim of a send attempt's contract, that attempt ends PAID; only a GONE contract with no gateway claim (a refund) moves a re-send from FUNDING to SENDING.
- Test: `packages/arena-node/test/wf1489-sm1-settle-1.test.js`.
#### Entry at one seat x refused-lock return: a lock a peer took before the close (server.js POST /refused-lock, takeEntryParts; kanban #4079, sm1-entry-1)
- POST /refused-lock on a head-to-head round, for a lock that an entry of the round held here names as its stake or fee lock, that fits it (the entry player's refund key; for a stake, the entry's stake point as the image) and that the entry does not hold here yet: the door first runs the close's own repair for that entry (takeEntryParts against the round's peers, with all its rules - the round's threshold of peers that verified it by the lock close, or #2483's signed "taken before the close" word in a 2-of-2). A lock it takes is staked here and the door answers 409; only a lock no seat took in time is kept as refused. After the federation's awaits the door reads stakeLockAt/feeLockAt again before it writes.
- Invariant: a lock one seat verified for an entry before the close, of an entry every seat holds, is settled with the round at every seat; it is never kept for its return (returnedHere, #1639) at one of them, so the seats never sign different verdicts for that entry and a 2-of-2 round settles.

#### SM-C5 (change) Page evacuation: "found empty" expires (index.html ARENA_EVACUATE `evacuatedEmpty`; kanban #4070, sm1-federation-7)
- `evacuatedEmpty` is a map fid -> { status, at } (was a Set kept for the page's life). A federation found empty is skipped at a status read only while its record's status is the one it was found empty under, for at most 10 min since, and while the wallet the page already keeps open there (`ARENA_WALLETS`, no extra open) reads nothing above dust (MIGRATE_DUST_MSAT); a status change (DRAINING -> CRITICAL / CLOSED), the time limit or a balance above dust ends the mark and the wallet is moved out again.
- Invariant: notes that land in a DRAINING / CRITICAL / CLOSED federation after it was found empty (a pre-drain round's payout or stake refund collected there, §23A.6 step 2; a pre-drain deposit paid late) are moved out at a later status read - at the latest at the next status change or 10 min on, at once when the open wallet reads them - never left there for the life of the tab into HALTED.

#### SM-C5 Move/swap legs x SM-MA1 balance sum: a paid leg stays moving whatever arrives in the paying federation (page-lock.js movesInFlight `paid`, index.html ARENA_SUM_BALANCES; kanban #4071, sm1-page-12, gap in #3561)
- movesInFlight marks a pending move leg `paid` when the paying federation `from` holds a history row with that leg's invoice hash (the out row `out-<invoiceHash>` swapForRound writes once the send ended Success). ARENA_SUM_BALANCES counts a paid leg as `moving` in its target federation without comparing balances; only a leg with no out row is still decided by `fromNow + msat > beforeMsat` (the leg written ahead of its payment, or refunded).
- Invariant: from the out row until the claim in `to` ends, a leg's sats are counted in exactly one federation's part of the balance; an inflow into `from` meanwhile (a payout, a deposit, a zap) adds to the balance and never removes the moving sats from it.

#### SM-C5 x SM-L4 x SM-L5 (change) A Move's claimed leg writes the paying side's out row too (page-lock.js depositEnded / moveOutRowOfClaim; kanban #4072, sm1-page-11, gap in #3561)
- When a pending leg of kind 'move' (moved-in / swapped-in, `row.from` naming the paying federation) ends Claimed - by the live leg or by the next page's `resumeDeposits` - `depositEnded` writes, after the in row, the out row (moved-out / swapped-out) in `row.from`'s history under the invoice's id `out-<invoiceHash>` (`moveOutRowOnce`). The paying tab that saw `from.withdraw` answer Success writes that id first with its exact fee; a row written by the claim alone has no fee (`feeUnknown: true`). Before, a tab closed while the Lightning payment was in flight left the paying federation's balance fallen with no withdrawal, move or fee row.
- Invariant: money that left a federation's wallet for a Move's invoice that was claimed is named by exactly one out row of that federation's history, whichever page saw the claim. (Replaces the SM-C5 #1774 line "the paying side's row is written only by the live leg".)

#### SM-19 (change) Faucet refill row: an IN_FLIGHT line before an error exit is not "not paid" (faucet.mjs POST /refill, sweepPayments; kanban #4078, sm1-faucet-41)
- POST /refill records per payer asked whether its payinvoice ended with a FAILED status line and no timeout (grantPay's #2187 rule). When no payer paid, the pending row is removed only when every payer asked said FAILED; otherwise it stays pending, narrowed to the payers asked (`payers`/`payerIds`), and the sweep decides it by trackpayment (SUCCEEDED books it; FAILED or NONE at every asked payer removes it). Before, an lncli that printed IN_FLIGHT and then exited with an error (its stream to lnd broke) had its row removed, and the payment lnd settled later was neither counted toward REFILL_DAY_CAP_SATS nor refused when the bot asked again.
- Invariant (#1573, #3810): a refill payment that lnd may still settle keeps its row in book.refills; a paid refill always has its row there.

#### Serving / step-out x new bond outputs: a stepped-out node's added, rebonded or first bond keeps serving = false (bond.js advertFor / buildBond `serving`; add-bond.js addBondPlan / firstBond, rebond.js, identity-switch.js, custody-agent.js guardian-of update; kanban #4074, sm1-node-1, gap in #3932)
- advertFor and buildBond take `serving` (default true); false writes the advertisement's serving = false byte, as advertUpdateOf does (#3932). Add to bond, the rebond, the owner area's first bond (after a step-out and a withdrawal), the identity switch's new bond and the custody agent's guardian-of update pass `serving: s.serving !== false`, read from the state inside the on-chain action's build. Before, each built a body with no serving field and a newer timestamp, so the census (newestPerNode) took the node back while state.json, the owner page and auto step-out still said stepped out.
- Invariant (#1836 / #3932, now for every body the node signs): the newest advertisement of a node says serving = false exactly when state.json says `serving: false`; only setServing changes it.

#### Serving / step-out x custody agent tick (guardian_of) and the wizard's custody-advert (kanban #4073)
- Invariant: every advertisement update the installer writes names serving as state.json says. The custody agent's guardian_of update (custody-agent.js step 1) and the wizard's custody-advert set `serving = false` when the state read inside the action's build says `serving === false`, as change-roles advertUpdateOf does (#3932). A node stepped out by its owner or by auto step-out stays out of the census when its guardian is founded later (or founds the next federation after a retire, #577); only setServing(true) brings it back.

#### Hosted switch per app: arena.conf follows the hosted set at every call (hosted-apps.js setAppHosted; kanban #4075, sm1-node-3, gap in #3935)
- The switch writes two records one after the other: state.json (`apps`, `appsOff`), then arena.conf's `apps=`. Every call, a retry with state.json already saying the same included, brings `apps=` to `appsEnvValue(release, hosted)` when it differs, and answers `changed` when either record changed. Before, `changed` was read from state.json alone, so an arena.conf write that failed after state.json was saved (a full disk, a file the seat cannot write, the seat killed between the two) was never written again: the seat kept loading the app the owner took out (its start only adds apps, withReleaseAppVersions) while the owner page and the advertisement said it was not hosted.
- Invariant: after a Hosted switch call that answered ok, arena.conf's `apps=` names exactly the registrations of the apps state.json hosts; a half-done switch is finished by the owner's next press.
- Test: `packages/arena-installer/test/wf1489-sm1-node-3-hosted-4075.test.js`.

#### SM-1 (change) Order batch: a late signature passes a higher batch only signed here (order-batch.js `#signGuard`, `#lateSign`; kanban #4080, sm1-market-5)
- Invariant: every pending batch is decidable while at least `needed` seats are up. Two overlapping leads (k's leader still collecting proposals when k+1's leader starts) may split the seats - some sign k, the rest sign k+1 while k is ABSENT there and refuse k. A void ask for k that carries its record and the signatures of at least n - needed + 1 seats (#lateSign) is now signed at a seat that holds a higher batch only SIGNED: `#signGuard` with `late` refuses on a CERTIFIED batch above k only, and still refuses an order or event of k held in another batch, or a cancel or sell of k on an entry with a cancel or sell in a batch above k. A fresh POST /batch keeps the full rule (no batch below any batch held here). Monotonicity rests on certified batches; k+1 then waits on k as any later batch does. Measured: 4/3 split, both k and k+1 CERTIFIED at all seven seats at the next lead (before: SIGNED/ABSENT x4, DECLINED/SIGNED x3 for good).

## 16. Protocol 42: the pocket, slash claims, certified prices, activation (kanban #5152, base eb92e74d5b)

The release gate's audit of the protocol 42 candidate. Its findings are on the board, and each one is fixed in the candidate with a test:
- F1, F3, F5: fixed as found.
- F2: fixed by spec ruling #5227 and the owner's decision on its point 1.
- F4: fixed by spec ruling #5226, which the owner confirmed.
- F6: fixed by spec ruling #5228.
- The residual risks (the owner, 2026-12-17: "Restrisiken minimieren schon jetzt"): spec ruling #5239 - one global ticket cap (B), a
  probe of off-committee hosters (R2), and the immediate payout in claim order (R3).

#### Pocket ticket at a seat (pocket-door.js, round.js, store.js pocket_tickets)
- States: absent -> signed (a row with hoster, id, round_id, player, claim_key, amount_msat, expiry_ms = the round's entry close,
  issued_ms = the ticket's signed issue time, and signed_ms) -> expired (expiry_ms <= now; the row is kept for claims).
- Transitions: POST /pocket-ticket signs a ticket only when all of these hold:
  - the round is paid, runs 42 or later, and this seat sits on it;
  - entry is open;
  - the amount is exactly the round's: its stake plus fees (#5227);
  - the expiry is the entry close;
  - the issue time (part of the signed ticket, #5226 comment 15743) is within 2 minutes of this seat's clock, unless this seat signed
    this very id before;
  - the player has signed the ticket id;
  - the hoster holds a bond. It need not sit on the round (the owner, 2026-12-17: "Er braucht nur einen Bond, und er wird geslasht
    wenn er Geld klaut.");
  - this seat holds no slashable SERVED_FOREIGN_FILE proof against the hoster;
  - no other ticket exists for this (round, round key). Otherwise the refusal carries the ticket this seat holds (`held`), and the wallet
    frame asks again once with it;
  - the hoster's open tickets of this round stay within the round's WHOLE entry capacity times the amount (#5227 comment 15744: a
    head-to-head table's players, else one lock set's 256);
  - the hoster's open tickets over all rounds, plus this amount, stay within the hoster's bond. "Open tickets" are the ones this seat
    signed and the ones it heard from other census seats (#5239 B, below).
  The same id asked again is the same row. Each caller (an IPv4 address, or an IPv6 /64) gets ARENA_POCKET_TICKETS_PER_MINUTE asks a
  minute (a seat setting); the limiter keeps at most 10,000 callers, least recently seen dropped first.
- Invariant: per hoster, the unexpired tickets this seat knows sum to at most the hoster's census bond. The seat decides and inserts
  synchronously, so two concurrent asks cannot both pass.
- Global cap (#5239 B; pocket-door.js pocketTicketHeard, round.js hearPocketTicket, store.js pocket_tickets_heard):
  - A ticket new at this seat (takePocketTicket answers fresh) is told at once to every other census seat except the hoster: POST
    /pocket-ticket-heard { ticket, seat, sig, contract }. It is told again each pass (ARENA_POCKET_GOSSIP_MS, default 60 s) to the seats that have
    not answered (an answer below 500), until it expires.
  - A heard ticket: absent -> heard by 1 seat -> counted (POCKET_HEARD_SEATS = 2 distinct census seats other than the hoster signed its
    id) -> expired. A seat outside the census, the hoster's own signature, a bad signature, an expired ticket, or one that runs more than
    7 days are refused; so is a ticket whose round contract does not come with it, a seat that does not sit on that round, an amount
    other than the round's, or an expiry other than its entry close (#5247). One row per (hoster, id); at most 16 seats kept per row;
    one seat opens at most 20,000 running rows (first_seat); expired rows are deleted at most once a minute.
  - Invariant: a hoster's tickets known network-wide stay within one bond. Tickets that two committees sign in the same moment, before
    either heard the other, can overshoot it. That overshoot is bounded by the committees signing at once, and it is the only case where
    claims exceed the escrow (paid pro rata at the window's end, below).
- Hoster probe (#5239 R2; pocket-probe.js pocketProbePass, server.js probePocketHoster): each pass (ARENA_POCKET_PROBE_MS, default 60 s),
  the hosters this seat holds an unexpired ticket for (round.js ownOpenPocketHosters, one row per hoster), at most 64 a pass, the next pass
  going on where the last stopped, each for the round whose ticket runs longest:
  - the round's /play client against its manifest (as lookAtHosters does for the committee);
  - /site/index.html and /site/verify-sw.js under their x-arena-served-file signature: a signed file the release does not list is a
    SERVED_FOREIGN_FILE proof, judged and gossiped as a reporter's.
  It stops when the hoster's last ticket here expires; the seat never probes itself.
- Upgrade (F1): a db holding the version-40 table (no claim_key, keyed by hoster, round and player) has that table renamed to
  pocket_tickets_v40 before the schema runs. Its rows are kept, and 42 never counts them. The new table's hoster index is pocket_tickets_open.
- GET /pocket-tickets?claim= returns every row for that claim key, each signed again by this seat.

#### Rounds of another browser (frame-earlier.js, frame-dues.js; localStorage arena.wallet.earlier.<player> and arena.wallet.due.<player>.<round>.<order>, kanban #6892)
- Why: the rows a frame collects by live in the browser that paid. The seed alone finds them again: GET /settled of every node names the payout and refund keys.
- The look: not due -> due (six hours after the last one; a wallet made here counts as looked at) -> running -> not due. It runs in slices of 8 ms and only until 2.5 s after the
  lobby's last ask `earlier`, which the lobby sends while no game runs, no tile or order is under way and nothing was touched for three seconds. A failed look is tried again after a minute.
- A round becomes a row with `found` when more than a third of seven seats list it (each list signed by a node the login page verified), and it is on this wallet's network and in its
  federation. At most 40 found rows at once. A row this browser made itself is never marked `found`.
- A found row: coming (owed or just collected) | waiting (its lock comes back at the expiry, also when another device had the payout) -> over (nothing owed or waiting) -> dropped and remembered for nine days.
- Two devices: the federation pays a contract out once. The device that comes second answers `elsewhere` { what, msat } from its own history, the forfeit the seats keep, or the lock's
  expiry; it never says won here or lost.
- A look counts once two thirds of the nodes answered it and every round found has its contract; else it is made again after 5 minutes, then 10, 20 ... at most six hours.
- A round's contract: its id where that holds the fields, else its series' template, else the same fields from more than half of the seats asked and more than a third of seven.
- Limits: seven days, and the 500 newest rounds of a seat (about six days on the test network). The seats do not name the fee lock, so it comes back only in the browser that made it.

#### Wallet frame pocket (wallet-frame.js; localStorage arena.wallet.pockets and arena.wallet.tickets)
- The pocket per round: none -> funded (the ticket stands at the threshold, the notes are sent, the scope is signed) -> spent (pocket.spent)
  or returned (notes received with the round named). collected is a flag, set after the round key's payout is collected into the main wallet.
- The ticket ledger (F3, F5): ticket id -> funding, funded, unsent or returned, plus paid msat and a hash of the notes sent. It is kept
  in the login origin's localStorage, which every tab and every frame at one node shares, and read fresh on every ask, under
  navigator.locks.
  - funding: written before the notes leave.
  - funded: once they have left.
  - unsent: the send failed, so no notes left the frame.
  - returned: pocket.return took back the very notes sent, and the wallet took them as new (Success).
  The pocket's state, which the node page can set, plays no part in it.
- Invariants:
  - A ticket id is funded at most once at a time. It is funded again only after its notes came back whole, so the notes out on one
    ticket never exceed its amount, which the seats count once.
  - paidMsat <= amountMsat, also across reloads and tabs: the amount is written ahead before nwc.pay and taken back only on a definite failure.
  - NWC pays only while the pocket is funded, before the close, and with the scope standing.

#### Slash claim (served-file.js slashClaimStands, server.js served_file_claims)
- A claim is a ticket with a threshold of seat signatures, a payTo, and a claim-key signature over (slash id, payTo).
- It stands when all of these hold:
  - the ticket's hoster is the slashed node;
  - the ticket was live at T: issued at or before T and expiring after it (#5226 comment 15743). T is the node's signed offence time,
    never later than the median time of the block holding the first SLASH marker (served-file.js slashOffenceT); a seat takes no claim
    and pays nothing until it has read that time;
  - the claim comes within 30 d of the slash's confirmation.
  It pays the amount minus the locked stake.
- One row per slash and ticket id (served_file_claims; the same ticket under a further slash of its hoster in served_file_claims_more). Its claim time is never the claimer's number: the first seat stamps its own time and signs (slash id, ticket
  id, time); a claim keeps the stamp of a census seat other than the slashed node (not before the offence, not ahead of the clock).
- Whose stamp counts (spec ruling on #6149, served-file-census.js): the census at the block holding the first SLASH marker, read by every seat
  alike. A seat of it stamps also after it left; the slashed key never does; a seat that joined later refuses a claim without a stamp ("ask
  another seat"), and the page takes it to the seats GET /slash-seats names. A census not readable yet: 503, ask again. A reorg that moves
  the marker to another block gives another census: every claim held for the slash is then judged again, and a stamp that no longer counts
  is replaced by this seat's own if it is in the new census. Otherwise the claim is void here until a seat of the new census passes on its own.
  The judging gives the loop back every 20 ms. A claim taken while the marker moves is judged again before it is kept (503 if it moves on).
- A seat that does not hold the ticket's round asks a census seat that signed the ticket, and takes it only if the round id binds it (a series
  round: only as a series held here derives it). A seat that heard a ticket keeps its round 61 days past the ticket's expiry (pocket_rounds, at
  most 100,000 rounds per gossiping seat).
- WHOSE SIGNATURES COUNT (ticket-seats.js): nothing in a round names its seating. A table's round sits by the table's first certificate or by any
  check-in up to its own index, whichever stood when its entries came. An honest seat signs only for a round it sits on, so a ticket, and a
  statement, stands where a threshold of ONE seating signed it, and every seating the draw bears counts: the draw's first seats, each one a
  certificate shows, a table's early reseat as this seat drew it. No certificate replaces another, and none is preferred for being newer. A claim
  carries the certificate its ticket stands under, and its statement's where that is another, so every holder judges the same bytes. What a
  holder cannot judge it asks of every drawn seat that signed, each at most once a minute. A round this seat holds itself stands by its row too.
  - LIMIT: a round seated by an early reseat has no certificate: a holder that does not write that table cannot judge its ticket. Nor can it
    judge a ticket signed under one check-in's certificate that a later check-in replaced before the first entry, if the signers it asks name the later. Whoever holds such a ticket,
    the hoster too, can file it on purpose: it costs only that claim (the next point) and one day at the closing, however many such claims there are.
- A CLAIM THE HOLDERS CANNOT JUDGE ALIKE stops no other (claim-words.js, models spec/tla/slash-disputed and slash-grown, spec ruling 20636). Two
  questions with separate answers. IS THE CLAIM REAL: a holder that judged the ticket itself says so with its key: its word is a signature over slash id
  and ticket id (tag ARENA/v1/SlashClaimWord), given at POST /slash-claim to whoever asks with `word: true`. The words of holders with enough shares of
  one census key that holds money of the slash to sign its payout decide the claim for everyone: they are the same shares that could sign any payout, so
  nothing is paid on fewer than before. They say nothing of what was locked, so a statement that grows opens no claim again.
  - WHAT WAS LOCKED, where a holder cannot read the statement: the amount of the statement that holders with one share more than a payout of that key
    can do without attest (3 of 7): of any such holders one is honest and read it. An attestation is a signature over slash id, ticket id, the
    statement's hash (the digest its seats signed) and its amount (tag ARENA/v1/SlashClaimLocked). A holder gives it with its word and in a refusal, only
    of the one statement it holds and read itself. The largest statement so attested counts. Until one is, the holder has the claim without an amount:
    in no list, named, and asked for again like a claim alone.
  - NOBODY SIGNS A CLAIM BELOW THE AMOUNT IT HOLDS, with the words or alone, from the moment it holds it: the settle window is for a claim's version,
    not for what was locked. So a holder that a larger statement reached first refuses an honest asker once. Its refusal hands back
    the statement and its attestation: an asker that reads statements takes the first, one that cannot counts the attestations of all refusals of one
    ask. A ticket locked whole is an amount like any other: the claim stands, nothing is owed, it is in no list, and an asker that names it with a
    smaller statement gets the larger one back, not "does not stand". A statement that grows after a list was signed changes nothing for that payment.
  - States of a stated claim: listed (nobody disputed it) -> borne (with the words: every holder takes it, whether it can judge it or not) or alone
    (asked for, not enough words: in no list, required of nobody, named in `waiting`) -> borne. A larger statement changes neither state.
  - Who asks: the asker, for each claim a refusal names as one that holder cannot judge (`unjudged`, at most 16 a refusal); a holder, once for each claim,
    before it refuses a list that leaves out a claim it holds; and every holder for a claim alone, after a minute and twice as long each time up to an hour. The words
    travel with the claim, in a pass-on, a request and a refusal, so a dishonest holder that gives its word to one asker only splits nobody. A holder that
    took a claim on the words asks which statement the others attest: when it takes the claim, when a list it is asked to sign names an amount it does
    not hold (it shows them the asker's statement), and again by the same times as for a claim alone, the first of them at once after a restart.
  - A claim every honest holder can judge always finds the words while enough of them answer, so no asker can leave it out. While too few answer it can
    be alone for a time.
  - THE CLOSING WAITS ONE DAY FOR THEM (spec ruling 19779), once for a slash however many claims are alone or held on the words without an amount
    (ruling 20636 point 3): while one is, the closing list is built and
    signed only from the block whose median time 144 blocks before it is at or past the window's end. That is read from the chain at the list's own
    cut-off block, so every holder that holds such a claim has the same answer. Then the claims still alone are left out for good and named, and the
    closing goes out. GET /slash-payout says "waiting" of them until a day after the window's end by the seat's clock, and "left out" from then on.
  - LIMIT, the day: only a holder that has such a claim waits. One that cannot judge it and got no words never stored it. Where so many cannot that they
    alone can sign (7 holders, 5 sign, 1 or 2 can judge it), they can close 4 minutes after the window's end and do not name the claim. It could be paid
    only if more holders came to judge it within that day.
  - WHOSE WORDS COUNT AFTER A RESHARE: those of the key's holders at the block of the slash, against the threshold of that same generation, for the
    words and the attestations alike. The payout itself is signed by the holders and the threshold of now. So a holder that has left the census since
    the slash can still give its word. LIMIT: where so many of the holders of then are gone for good that their threshold cannot be reached, a claim
    that some holder cannot judge finds no words: it waits the day and is left out.
  - LIMIT, several census keys: where more than one holds money of the slash, the holders of any one of them decide, each key by its own shares, the
    words and the attested amount alike. An amount attested under any key only raises what counts as locked, so it never pays more. NOT MODELLED, as
    honest holders that stay silent and the stamps under this rule are not (accepted for the test network by ruling 20636 point 5).
- Two claims for one ticket (kanban #6149): the earlier stamped time is kept, and of two stamped at the same time the lower payTo. Every
  seat passes on each claim it keeps, whoever sent it, at most once a second per ticket, so the seats converge and the passing ends.
- A signing request (fallback and every payout) carries the claims the asker's list rests on. A holder takes each through the claim
  door's checks, and requires of its own only what it has held for 2 minutes: a claim shown to it just before it signs does not stop the
  payout. A claim it cannot judge does not end its reading: it names those too. What the asker's list lacks or has worse it hands back in the refusal
  (at most 16 claims, the asker takes them through its own door and asks again next time) and passes on, and does not sign (served-file-claims.js, model spec/tla/slash-claims).
  A request that names a ticket twice or more than 2,001 claims is not signed. A claim under its dust floor is in no
  list and no request, and one spend pays at most 1,000 claims (the rest in the next batch).
- WHAT WAS LOCKED (spec ruling 19517, pocket-locked.js, model spec/tla/slash-locked): a claim is worth the ticket's amount less what the
  round's seats sign as locked by that player. No holder reads it from its own entries.
  - Statement: a threshold of the round's seats (the hoster's key never counts) over one digest of network, round, player and amount,
    tag ARENA/v1/PocketLocked. A seat signs only after the entry close plus its grace, and only what it verified with the federation; 0 is
    a statement too. Of two statements the larger amount counts, whichever claim row wins, so a holder may exchange one without the other.
  - States of a claim: waiting (no statement: in no list, named in `waiting` of GET /slash-payout) -> stated -> paid or shared. Stated with
    all of it locked: nothing is owed, and the row stays, so a repeat is answered the same. Waiting at the closing list: left out, named.
  - What the player reads (pocket-claims.js claimWords, from GET /slash-payout?ticket= at each opening of wallet.html, the state most seats name):
    listed, waiting and not paid yet, left out and not paid, behind another claim, too small, nothing lost, not claimed yet.
  - The page asks at filing; else the seat that took the claim, and each holder that sits on the round, asks at once, then after a minute and
    twice as long each time up to an hour, over restarts too (at most 8 gatherings at once, one started every 0.2 s).
  - A census seat's ask is signed for the seat it asks and counted against its own 1,200 a minute; every other ask against its address (60). 429
    names `againMs`: the seat is busy, not silent, and is asked again then; busy again and again, after twice as long each time up to an hour. A seat that did not answer in 5 s is
    left out of the gatherings of the next 30 s.
  - Seats that verified different things: a seat that signed less is shown the lock of one that signed more, asks the federation itself,
    keeps the amount (pocket_locks_shown) and signs it from then on. Only another seat's signed word starts such a lookup, with that seat's signature
    over the very lock shown (tag ARENA/v1/PocketLockShown), so its word shown again by somebody else with another lock costs it nothing; for each
    showing seat at most 4 at once and 60 failed ones a minute, and for one player and one showing seat not again for a minute after a failure.
  - WHOSE LOCK (spec rulings 19753 and 19760): anybody can lock money that refunds to a player's key, so a seat counts a lock only where the round
    key signed its entry (tag ARENA/v1/PocketEntry, 64 bytes behind the session key's in the entry proof, kept in entry_proofs; a copy that came
    without them is made whole by one that has them). A lock without that signature is in no statement and takes nothing from the claim.
  - THE DOOR: a seat that knows a ticket for a round key takes no paid entry of that key, and no lock of one it holds, without the signature (400,
    with words for the player); and it signs no ticket for a key that has an unsigned lock there (409). It knows a ticket it signed, and one it heard
    with the player's own signature over it: on a seat's word alone two dishonest seats could keep a player out. A seat that knows no ticket takes
    the entry as before. One honest seat never gives both a ticket and an unsigned lock. Both need five of seven, so under ONE seating three seats
    would have to give both, and at most two are dishonest: an unsigned entry never reaches five where a ticket stands.
  - LIMIT, a table seated again between the ticket and the entries (model spec/tla/slash-reseated): five of the older seating can sign the ticket and
    five of the later one take the unsigned lock, with only the two dishonest seats in both. A replaced seat still signs tickets: its own row names
    it until the later certificate reaches it, and stays as it is where it holds an entry. The player then plays and can claim his whole ticket. It
    takes two dishonest seats, a check-in at that moment, and three honest seats that take the entry before they hear of the ticket.
    THE CURE (spec ruling 19779, #7234, not built here): from the next protocol version on every paid entry carries the signature of its player key, and
    every seat asks for it at its door, ticket or not. The pocket is switched on for real entries only at a version that has it in force. Free entries
    stay as they are. A ticket that names its seating would only narrow it: seats the certificate has not reached still sign for the older one.
  - THE FRAME (wallet-frame.js `pocket.entry`) signs without a tap: an entry of the round and round key of a ticket it holds, a stake no larger than
    the ticket, one entry id a ticket. States of a ticket there: none signed -> signed <id> (written before it signs, under the lock all tabs share,
    kept over a reload) and never back. The same id is signed again however often; another is refused and the signed one named.
  - A JOIN TRIED AGAIN sends the same bytes: the tab keeps each entry with its choice and secrets before it asks (pocket-lobby.js `pocketEntries`).
    The frame is asked before the lock is made; where it would sign nothing, nothing is locked. What is lost: a lock the federation refused after
    its entry was signed costs that round, not money. A frame whose storage was cleared between lock and entry, a tab closed for good there, or
    another choice after the first was signed: the stake comes back when its lock runs out.
  - OLD PAGE, NEW SEAT: the entry has no signature, every seat that knows the ticket answers 400, and the stake comes back when its lock runs out.
    NEW PAGE, OLD SEAT: taken; the seat does not read the signature. NEW PAGE, OLD LOGIN FRAME: the frame does not know `pocket.entry`, so the page
    locks nothing and says so. CONDITION for switching the pocket on for real entries (#5092), all four from the pocket's first day: the login page
    serves the frame that signs entries, every game offers a version whose join asks it to, the seats that refuse without it are live, and the
    protocol version in force is one that asks every paid entry for the player's signature (#7234). If 42 is in force without that, it is the next one.
  - LIMIT, silence: three of seven seats silent until the window closes, or two when the hoster itself sat on the round. The claim is left out.
  - LIMIT, amounts below five: three seats state 20,000 and two state 0 while two are silent. No amount has a threshold, so the claim waits and is
    left out at the close, and named. It takes an entry with the player's signature that some seats never saw. A stranger cannot make one. The page
    that made the entry can, and in a hosted game that is the hoster's: the frame signs without a tap, and the page chooses the seats it posts to.
  - LIMIT, split: a lock some seats verified and others did not, already gone from the federation (settled or refunded), with too few seats on
    either amount. The claim waits and is left out at the close.
  - Locks, entries, amounts shown (pocket_locks_shown) and tickets of a round are not pruned while a ticket's round is kept (61 days past its expiry), longer than the 31 days a
    slash can need them.
- THE CLOSING list (window over) is built and signed only from the window's end plus 4 minutes by the seat's own clock, fallback and payout: no
  batch follows it, and the chain's time may run ahead. A wrong clock delays that seat only, by as much as it is wrong. With a claim alone it waits
  the day above as well.
- One claim per claim key and per round key on a slash, across every batch: paid claims are judged first, then the rest in order of
  (claim time, ticket id).
- Payout (#5239 R3): SLASH_PAYOUT_RULE = 'in-order'. A claim: waiting -> paid (in full, in claim order, while the escrow covers it) or
  -> shared (at the window's end, pro rata).
  - Before the window's end: claims are paid in claim order, each in full, while what the escrow still holds covers it. A claim it cannot
    cover waits, and so does every later claim (no claim jumps the queue). Nothing is ever paid in part before the end.
  - Batches: the fallback's escrow is spent at its leaf's CSV; each payout's change escrow once it is SLASH_PAYOUT_BATCH_BLOCKS (6) deep
    (served-file-payout-run.js payoutLegOpens).
  - The fee (#7706): the slash start's own rate, at most 100 sat/vB, times the spend's size, the same at every holder. A holder whose
    node relays nothing so low does not sign. Before the window's end a batch whose fee is over a tenth of what it pays waits for more claims. The escrow bears it: a claim is covered only with
    the fee of its spend. At the end it comes off the reserves' part, and where there is none off every claim alike. A spend pays at most 1,000.
  - A holder that was down for a payout reads it off its own blocks (sf_payouts, `height` once 6 deep) and matches it to the claims it holds. What it
    cannot tell for sure it names in its refusal (`missed`), and the next ask brings those claims and the players' signatures.
  - A hoster slashed on several bonds (#7706): a ticket is paid by the slash whose start is first in the chain. A later slash that owes it too pays
    what is still open, once the earlier one is closed (escrow spent to its end 6 deep, or less in it than a spend costs, or hold back at the owner);
    its closing waits for such a ticket, its fallback never pays one. It waits at most until 6 blocks after the latest of: the
    earlier one's fallback opened, its present leg opened, the ticket was claimed (the stamp against the chain's median time; ruling 21339). What any slash paid a ticket in a block
    comes off what every other owes it. A holder that signed a ticket into a payout that is in no block signs it for no other slash for 6 blocks (sf_payouts.signed_at), and a
    fallback table 3 blocks late leaves out a ticket a later slash owes too.
  - At the window's end: the claims still waiting are paid in full if what is left covers them, else pro rata (rounded down to the msat).
    The rest goes to the reserves.
  - This replaces 'window-end' (#5226, the owner "Anteilig"), which answered the cross-committee dilution that the global cap now closes.
- Residual on testnet (named in the 42 release notes): a hoster can fill its own capacity with tickets it funds itself on keys it holds,
  claim that part of its bond back after a slash, and keep honest players out of that capacity ("this host is full, choose another").
  It still loses the rest of its bond and its census place.
- Mainnet (#5239): the frame makes the round's stake lock itself, so a node page never holds a stake (C). This is required before the
  pocket, or any node-held stake, goes to mainnet. It replaces the earlier "seat-witnessed funding" requirement (#5232).

#### Certified price sample (price-feed.js; protocol 39 and 42+)
- Per (round, tick k): uncertified -> led -> certified.
  - led: the leader, rank sampleLeaderIndex(k, n, attempt), builds the set from all held readings at SERVE_AFTER_MS, persists
    cert:k = id, and signs.
  - certified: the leader's signature plus countersignatures reach the threshold; the set is held via /price-cert. The ends k = 0 and
    kMax are kept in price_cert_ends.
- A seat countersigns only when all of these hold:
  - every reading verifies under a distinct committee key;
  - the set holds every reading this seat holds. If it does not, the seat answers with the readings it lacks, and the leader rebuilds
    the set once (#5228 point 1);
  - this seat signed nothing for the tick, or this very set, or a set of which this one is a STRICT SUPERSET (#5228 point 2). Slot
    cert:k keeps the first id; slot cert:k:set<size> keeps each set of the growing chain.
- The certified set with the most readings stands; a smaller or equal one is refused once a larger one is held (#5228 point 3).
- Attempt a is due at moment + SERVE_AFTER_MS + a * CERT_LEADER_WAIT_MS. Signing two sets for one tick is TWO_CERTIFIED_SAMPLES (the whole bond).
- TWO_CERTIFIED_SAMPLES holds only for two sets of one key that are not nested (#5228 point 4).
- Points 1-4 of #5228 hold for rounds of 42 and on (runsHeldFixes). A round of 39 runs exactly as a 1.9 seat: one signed set per tick, no
  missing readings, the first held set kept, and any second set for the tick is TWO_CERTIFIED_SAMPLES (the slash judge is given the
  round's version, #5246).
- A refusal of POST /price-cert-sign is JSON when it carries `certified` or `missing` (priceRefusalAsJson), else text.
- At 42 and on a batch whose certified sample for a tick has fewer readings than the largest set the seat knows for it (from a batch, or
  the price feed's held sample) is refused; a batch accepted before stands.

#### Activation of 42
- Rounds: gridProtocolOf raises a day of 40/41 to 42 when the nodes listing 42 meet the census minimum and TWO_ZERO_CAPITAL_BPS. The
  census keeps only nodes whose advert lists the round's version.
- Pocket, slash bar and certified prices are round rules (contract.protocolVersion >= 42).
- The rules that belong to no round follow versionInForce at the census height: the gateway's Lightning-key proof per epoch and the
  signed-guardian body.
- Whether the login page hands over a pocket says one word for the test network (verify-pocket.js POCKET_SWITCH): `asked` only for ?pocket=1, `new-chrome` for wallets
  made from then on in Chrome and those that run on one already, `on` for all; the way back is `paused` after `new-chrome` and `all-paused` after `on`: the same wallets, with
  free games only. With a pocket no node gets the seed: a node without a round it can pay is skipped, and where none has one the hand-over says so. Never on mainnet.
- Who still hands the seed over, and until when: under `new-chrome` and `paused` a wallet the relay says has never run on a pocket (made before the switch), and one made in
  another browser than Chrome. It ends with the word `on`. A wallet that runs on a pocket leaves that word at the relay (wallet-point.js pocketWord), and a new one is handed over
  only once the relay keeps it. A browser that does not know a wallet asks, for 15 s: `runs` - a pocket; `none` - as before, and noted here as old; no answer - the player stays at the
  login page and is told to try again, no seed goes and nothing is noted. A wallet noted as old stays that while the relay is silent, and moves when it says `runs`.
- `all-paused` is for after `on` only: before it, it would move every wallet. And after `on` it is the only way back, never `paused` or `new-chrome`: a browser that noted a wallet as
  old earlier does not hear that it went on a pocket elsewhere since, and while the relay is silent it would hand that wallet's seed to a node.

#### The version in force at a height: one read (in-force-read.js; spec ruling on #5939, #3921, #4393)
- There is one version in force at a height, and every rule reads it from the same census: the ROUND census of that height - the census a
  round with that census height is seated from (the network's depth rule, read at version 27 which every build of the line speaks, no
  bond floor of its own; `inForceCensusContract`). The version in force is the highest version listed by nodes that meet the census
  minimum of every role and hold at least 80 % of that census's capital (version-in-force.js).
- Readers, all through `createInForceRead`: the round and series door and the duty poster (`ofRound`, from the round's chain view); the
  new-round tip floor and the served-file slash (`atTip`, at tip - 6: the last answer stands while the next height is read, a first read
  not answered within 5 s is pending); protocol 42's gateway-seating rule (`atHeight`, at an epoch's first block; a height is read once,
  64 kept); the ballot depth rule (`forBallot`, at a proposal's publication height).
- The chain's own census (census.js `chainCensusContract`: the lowest version, the default bond_min per output) decides no version. It
  counts bonds no round is seated from - nodes that do not list the version a round census is read at - and measured on testnet4 at tip
  167174 it read 39 (42 listed by 73.22 % of 6,070,000 sat) while the round census read 42 (81.88 % of 5,520,000 sat): one seat applied
  rounds at 42 and seat rules at 39. Invalid state removed: two rules of one seat reading different versions in force at one height.
- Not read from it: a federation record's signed-guardians list (federation-records.js `signedOnlyAt`) reads the version off the record's
  own basis census, the same census every guardian builds the body from; the page's join floor (committee.js `joinVersionRefusal`) reads
  the round's own checked census.

#### Ballot depth rule by version (ballot.js underDepthRule, proposals.js add/reschedule, ballot-tally.js ruleOf; spec ruling #5242 Q1, #1202)
- On the 2.0 line the #1196 rule switches by version, not by a compiled height (§27A.10 point 4). The rule: decided 3 deep at least,
  a repeal's or host removal's cooldown 2, an activation fewer than 3 blocks after the last voting block invalid on its face.
- Which rule a proposal is under:
  - published at or after its network's BALLOT_DEPTH_HEIGHT (mainnet and regtest 0): under the rule;
  - published lower, and the version in force at its publication height is 42 or later (version-in-force.js, read off the round census there,
    in-force-read.js):
    under the rule (BALLOT_DEPTH_VERSION = 42);
  - published lower, and 41 or no version is in force there: the old rule (depth 1, cooldown 0). Testnet4's BALLOT_DEPTH_HEIGHT stays
    Infinity, kept only as 1.9 history.
- States of that reading, per (network, publication height): not read -> read (a version, or null for none). A read value is kept,
  at most 256 entries; a buried height's census does not move.
- Invariant: no seat decides on a guess.
  - While the census there cannot be read, POST /proposal answers 503.
  - reschedule answers 'pending'.
  - The tally does not decide the proposal and reads it again next pass.
- Test: `packages/arena-node/test/sm5242-ballot-depth-version.test.js`. A proposal published under 41 is decided at depth 1, and a
  repeal there takes cooldown 0. One published under 42 is decided 3 deep, a repeal there needs cooldown 2, and a too-short activation
  is never counted. A census that cannot be read gives a 503 and no decision.

## 17. Seats: a settlement that can never land, a run read for a resume (kanban #1205)

#### A settlement row given up (settlement.js; the round's row, a federation's row, a late entry's row; memory `releasedDead`, `doorAsked`; kanban #8190)

A settlement spends all its claimed locks at once. When one of them is gone and another is still held in a read made after that, it can never land.

| From | Event | To |
|---|---|---|
| SUBMITTING on T | T can never land, no other known txid of the scope can | REFUSED, the reason marked "it can never land"; the gone stake locks are kept |
| SUBMITTING on T | T can never land, another known txid still may | SUBMITTING on that txid |
| SUBMITTING on T | a read fails, or the row or its txids changed during the reads | unchanged, asked again |
| REFUSED, "it can never land" | the same txid is built again | unchanged: not signed, not submitted, no word at a door |
| REFUSED, "it can never land" | another txid is signed | SUBMITTING on that txid |

- A door frees only this seat's own SUBMITTING row, by this seat's own reads, at most once in 10 seconds per scope.
- `releasedDead` keeps the asking going after a release that changed the next build. It is lost in a restart; the row is not.

#### An open run read for a resume (verify.js `catchUpMarks`, resume-read.js; memory `caughtUp`; kanban #8094)

| State | Event | Next |
|---|---|---|
| none | a read signed by the entry's own player | waiting |
| waiting | one second since the last pull, and fewer than four pulls on the seat | pulling |
| waiting | no room, or the round closed | none; the read is answered with the run held |
| pulling | the peers' batches and receipted marks are taken, or the pull fails | none, removed after 5 seconds |

- One pull runs and at most one waits per entry. A read waits at most 8 seconds and is never refused for it.
- Only batches the player signed are taken, and nothing is taken after the round closed. A restart loses only the turn.

#### A forfeit share (forfeit.js)

The signer list is checked before the lock is marked RETURNING: a list that cannot sign moves nothing.

## 18. State added or changed on 31 December 2026

The settlement row given up (kanban #8190) is in section 17.

#### First-mark pulls open for an entry (verify.js `openPulls`, `#provenAfterOpenPulls`; memory; kanban #8051)

| State | Event | Next |
|---|---|---|
| none | a door begins a pull of the peers' first-mark proofs | open |
| open | another door begins a pull for the same entry | open, both counted |
| open | the last pull ends or fails | none |
| open | a close is about to write an ending without a proof | the close waits for the open pulls, then asks once more if a pair is held |

- No no-quorum ending is written while a pull of its entry is open. New pulls are followed for one pull's longest time at most.
- Only a pair whose two marks count inside the evidence window proves anything, whoever pulled it.
- The signatures are counted after the wait, not before. A restart loses the map together with the pulls it names.

#### Sweep of the price tables (price-feed.js; memory `endsSweeping`, `endsSweepCursor`, `endsSweptAt`; kanban #8378)

| State | Event | Next |
|---|---|---|
| idle | a tidy, an hour or more after the last pass began | sweeping from the first round |
| sweeping | a tidy reads a full page of 2048 rounds | sweeping, from the last round read |
| sweeping | a page that is not full, or a read that fails | idle |

- Only a round whose row is not in the store loses its prices. A restart begins a new pass.

#### An app's files in the cache (app-fetch.js `fill`; files on disk; kanban #8393)

- A file counts as there only when its SHA-256 is the pinned one. A content that several paths share is downloaded once and copied.
- A stop between the download and its copies is made good by the next run, which copies from the checked path.

#### Play wallet seeds kept by the login page (stage-pocket-seed.js; localStorage `arena.login.stage.pocket.<player>.<node>`, Web Locks, sessionStorage `arena.login.stage.pocket.tab`; kanban #8110, #8306, #8375)

| State of an entry | Event | Next |
|---|---|---|
| none | a tab needs a pocket, no kept one is free, fewer than 8 are kept | written, read back, then held by that tab |
| free | a tab opens the lobby | held by that tab for the page's life |
| free | another tab without a noted pocket opens the lobby | handed over to be collected, held for 3 minutes |
| held to be collected | the lobby says its tab took this pocket | held for the page's life, noted as this tab's pocket |
| held | the page ends | free |

- No entry is ever removed. A list that cannot be read is not written over, and no pocket is opened then.
- The list is read and written under one lock per player and node. A seed is handed to the frame only after it was read back from storage.
- The tab notes a hash of the seed, never the seed. While other pockets are handed over, the note waits for the lobby's word.
- `born`, the first point of a pocket: none -> n, once, by the page load that made the seed and within 10 minutes; any -> 0 when the player reads everything again. 0 is final.

#### The stage (verify-stage.js, stage-back.js; sessionStorage `arena.login.place`, `arena.login.staged`; kanban #5414, #8110)

| State | Event | Next |
|---|---|---|
| closed | a hand-over of a pocket, without the wallet's seed or connection | shown; the node is kept for this tab |
| shown | the lobby asks for the sign-in | closed, the login page opens |
| shown | the lobby says the player logged out | closed; the kept place and node are forgotten |
| shown | a game begins | shown, the back key moves the login page only |
| shown | a game that took the frame ends | the same, until the stage closes |

- Only messages of the shown frame's own window at the node's own origin count.
- A reload opens the kept node again, after the same checks as any chosen node.

#### A log out that arrives (logout-arrives.js; address `?logout=1`; kanban #8110)

- Both remembered logins are forgotten first, then the word leaves the address. A visit that ends in between forgets on its next load.

#### The tab's pocket and another player (pocket-lobby.js `otherPlayerPocket`; sessionStorage, `arena.seeds`; kanban #8306, #8379, #8261)

| State | Event | Next |
|---|---|---|
| the pocket is this player's, or unnamed | he signs in | his; an unnamed one takes his name |
| the pocket is another player's, or was marked at a log out | a sign-in, on a page of its own | the tab gets a new pocket, kept under the new player; the old entry stays |
| the same | a sign-in, in the stage | back to the login page, once; after that nothing is paid from it |

#### The node a wallet knows (wallet-frame.js `nodesForWallet`, pocket-lobby.js `hosterKnown`; memory; kanban #8415)

- The node the player chose is always in the list his wallet is handed, unless its safety check failed. A later check that passes puts it back.
- A wallet frame that names no node for the page is waited for up to 3 seconds. Then the join stops, before anything is locked.

#### A kept phrase list that does not read (join.js `restoreSeed`; `arena.seeds`, `arena.seeds.broken.<time>`; kanban #8262)

- The unreadable text is copied aside and the copy read back before a new list is written. Without that copy nothing is written over.

#### The wallet frame opens a wallet made just now (wallet-page.js `OPENING_NEW`, `NOTED_NEW`; memory; kanban #8110)

| State, by wallet and federation | Event | Next |
|---|---|---|
| none | a wallet made just now, with no mark of an earlier open and nothing kept of it, is opened | opening as new |
| opening as new | the frame starts again for the same wallet | the second start waits |
| opening as new | the open ends well | marked as opened; the second start opens it again without a full read |
| opening as new | the open fails | none; the second start judges afresh |

- The mark is written only once the wallet is open. An open cut short is read back in full next time.

#### Whose wallet the frame runs (wallet-page.js `topAsk`, `topSeed`; memory; kanban #5414, #8110)

| State | Event | Next |
|---|---|---|
| not named | the login page on top answers with the nonce of this load | named, for this load of the frame |
| named | a sealed wallet or a hand-over of another account | unchanged |
| running from a sealed wallet | the page on top names another account | the named account runs |

- The page on top is asked only when the lobby is itself a frame in it, with the login page's own origin as target.

#### A hand-over in the login page's frame (verify-sw.html; sessionStorage `arena.player.seed*`, localStorage `arena.seeds`; kanban #5414, #8110, #8375)

- Only a pocket's hand-over is taken in a frame. One with the wallet's seed or a wallet connection is refused before anything is kept.
- A different pocket held by the tab goes into the kept list before the handed one replaces it. If the list cannot be written, the tab keeps the one it holds.
- Other pockets handed over are marked to be read back from the federation before they are listed. If the list is not written, the marks are taken back.
- The guard is registered, and once more afresh if the first registration does not take the list. The second try asks its own registration.

#### The lobby in the login page's frame (index.html `ARENA_TO_LOGIN`; memory; kanban #5414, #8337)

| State | Event | Next |
|---|---|---|
| none | the lobby needs a sign-in, or the player logs out | asked |
| asked | the same is asked again | asked, no second message |
| asked | the login page says yes | none; that page takes the frame away |
| asked | it says no, or nothing for 2 s | none; a link to the login page is shown |

- The lobby makes no seed in this frame.

#### The guard is gone under an open page (index.html `ARENA_GUARD_ASK`; kanban #8372)

| State | Event | Next |
|---|---|---|
| guarded | the browser removes the guard | a line with the way to sign in; no further file is loaded late |
| that line is shown | the page is about to load itself again | the load is stopped and the words cover the page |

- What is under way in the page goes on. When the tab's phrase lock was taken, its wallets are shut first.
