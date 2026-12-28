# Rock Paper Scissors: regression list (kanban #5994)

Every fault seen on Rock Paper Scissors that has a card on the board, one line each: the card, what the player
(or the play test, a devnet proof or a seat) saw, the cause, the commit on the 2.0 line that names the
card, and ONE small repeatable check. Rule: CLAUDE.md, "A game version is tested bug by bug" - before a
version of this game is built, every check below is green against the candidate source, and every
MISSING line gets its own check first.

- "Fixed in" lists at most two commits of the 2.0 line (base `abf853f795`) whose message names the card.
  "open" means the card is not done; "- (no commit on this line names the card)" means the fix landed
  elsewhere (the game's own app package, the 1.9 line, operations) or under another card.
- "Check" is a test file in this repo that names the card (in its file name or a comment), or that the
  fix commit added. Checks were mapped, not run: green or red is measured when the list is run against a
  candidate (one file at a time, `timeout 180`, `--test-timeout=120000`, on the test machine).
- **MISSING** means no repeatable check was found in this repo; the note says why when known.

Faults: 68. With a check: 39. MISSING: 29.

| Card | What the player saw | Cause | Fixed in | Check |
|---|---|---|---|---|
| #345 | Paid grid rounds started without a seating (no certificate at start) while a grid was being posted | Per-round seating (PRESENT, SEATING, certificate) did not keep up with 2 tables per 8 s under load | d19ba7bc8a, 1c9fd9ce23 | **MISSING** |
| #350 | Opening RPS showed the Next Block loading screen; Deposit on the main screen did not open | Page kept the last game's loading screen and settings; deposit button handler blocked on the main screen | 7202bb9436, 5395c82f95 | **MISSING** |
| #440 | RPS -> Arena button showed Tick Tock's loading screen, and again when going back | Loading screen picked from the last opened game, not the target | f74697b054 | **MISSING** |
| #472 | RPS join with 0 sat failed; the RPS loading logo did not load | Deposit screen closed at entry close; logo not in the first paint | b9d4c0514b, 11588c5acc | **MISSING** |
| #501 | RPS rounds at protocol 16 could not be read by the live page | Page bundle spoke protocols 1-15 only; not rebuilt for 16 | 9b311b2cda | **MISSING** |
| #573 | RPS animations not smooth on a phone | Signature checks of the lobby ran on the thread the RPS client draws on | 9851b8e609 | `packages/arena-client/test/lobby.test.js` |
| #604 | Paid RPS tables could not be joined | Some seats held no seating certificate for the day's tables; one seat named another committee | 4fcf383a9a, 6fb5538657 | `packages/arena-node/test/seating-table.test.js` |
| #605 | Orders and reveals took about a minute (RPS reveal 37 s) | Seats stalled on some order and reveal answers under load | 8a4ab9017f, ed514762be | **MISSING** |
| #703 | At phone width the wallet bar overflowed: gear cut off, menu off-screen | Wallet bar showed full words at 390 px | 8851f396da | **MISSING** |
| #757 | Games listed 0 open rounds although round adverts were posted | Rounds posted but not seated/listed for the games (several causes over time, see card) | 647f68e8a3, a18356d2ef | `packages/arena-node/test/announced-endpoints-757.test.js` |
| #803 | Paid entries failed; one RPS table was never seated | A seat under the bond floor, so no reserve key for one federation; the table never got a seating | 0b122cbb85, 3f2c0c90d0 | `packages/arena-node/test/reserve-key-cache-803.test.js`<br>`packages/arena-node/test/seated-table-pick-803.test.js` |
| #947 | The house bot came only after 2+ rounds and not in every round | Bot read each round's contract only when a player arrived | 1b5ebc4f7a, c67cf26b57 | `packages/arena-node/test/opponent-watch-5122.test.js` (a wanted round is kept until its close; how fast the bot comes shows in the daily play test) |
| #1360 | The bot sat at the table but made no move; the reveal rarely came | Page kept only hidden moves whose game id matched the tile; moves of another RPS version were dropped | 1c89dc6857 | **MISSING** |
| #1361 | Countdown ran on through reveal and animation; the bot vanished after a round and the score reset | Client countdown and presence did not follow the round phase | 0ccbda4d2c | **MISSING** |
| #1364 | Score board stayed one round behind | Name record sent only after every seat answered the entry, after the close | ab13de244f | **MISSING** |
| #1389 | Paid order refused: 'a seating certificate does not match this client's draw' | Some seats answered with a seating of another draw | a706861859, 92ecfae8d7 | **MISSING** |
| #1393 | Order messages unreadable; RPS lagged on a phone | Raw seat reasons shown; GPU load of the client | fcc0272253, b51bab3be1 | `packages/arena-client/test/reserve-keyless.test.js` |
| #1395 | The reveal took 3-7 s | Time spent in the reveal posts and /reveals reads across seats | fcc0272253 | `packages/arena-client/test/reserve-keyless.test.js` |
| #1416 | Opponent hand spun for 5-10 s when RPS opened or a new round opened | Client replayed a finished round's show up to 30/60 s after its close | - (no commit on this line names the card) | **MISSING** |
| #1481 | One Rock click made two stakes; the VOID one was never refunded | Double stake from one tap; refund collect loop stuck on a client config download | 56cad117d2, 3d804f9986 | `packages/arena-client/test/page-collect-bounded-2785.test.js` |
| #1485 | Order locked 6 s before close, refused as too late, 6 sat lost | Handout reached the seats after the close; page let a paid tap start with less than the lock lead | 0dee45cba6, 59303c97c7 | `packages/arena-node/test/h2h-late-handout-1485.test.js` |
| #2762 | RPS (and Up or Down) could not be loaded | Per-seat games cap 32 below the 41 listed versions cut the newest versions | - (no commit on this line names the card) | `packages/arena-client/test/games-per-seat-064.test.js` |
| #2771 | Player left alone: the house bot skipped paid rounds ('Insufficient funds') | Bot could not be topped up in one federation | eb98067896 | **MISSING** |
| #2782 | RPS tile showed the raw id and a letter icon | Some seats served RPS versions without title and icon | - (no commit on this line names the card) | **MISSING** |
| #2860 | An RPS order took very long and timed out after 30 s | Seat host overloaded; season answers recomputed per request | 0d12b9a24e | `packages/arena-node/test/season-keep-2860.test.js` |
| #2861 | No reveal; round VOID | Opponent bot could not enter a round the player joined 12 s before close | 9ed8c20a74 | `packages/arena-client/test/h2h-lock-set-2561.test.js`<br>`packages/arena-client/test/h2h-lead-3789.test.js` |
| #2869 | After a host reboot the bot got no rounds; 'The next round opens in a moment' for minutes | Bot did not come back after the reboot | 6993b3fe43, 74c387fb17 | `packages/arena-node/test/claim-key-again-2869.test.js` |
| #2901 | Paid RPS rounds did not play | Stake lock accepted by the guardians ~11.7 s after the entry; 0 seats verified it before entry close | f32be853f3, ffb7c56210 | `packages/arena-node/test/lock-set-idle-2901.test.js`<br>`packages/arena-node/test/store-indexes-2901.test.js` |
| #2909 | First paid tap refused ('Move them over with Move') when the sats sat in the other federation | Page refused before moving the sats itself | 2da91831fd | `packages/arena-client/test/join-funding-plan.test.js` (2.0 swaps the stake over at the tap; it has no refusal here) |
| #2914 | About 11 % of two-entry rounds split VOID/FORFEIT across seats | A seat closing at entry close pulled the lock-set certificate once, before it had formed | 7e45582abf | `packages/arena-node/test/lock-set-settle-wait-2914.test.js` |
| #2933 | 'PAID' badge read as a payment; score showed one round; round state mixed two rounds | Badge shows the entry price; client state not reset per round | open | **MISSING** |
| #2941 | A NOT PLAYED round's stake came back ~11 min later while the page said 'at once' | Stake returns by forfeit after the objection window; page text wrong | open | **MISSING** |
| #2966 | Deposit room message shown twice; duplicate RPS grid rows | Grid publications listed twice (committee time off by 1 ms) | open | **MISSING** |
| #3010 | Taps with 7-9 s on the timer refused 'too late for this round' | Order waited at the settlement signer lookup (census read) before going out | acfa4def54, fe575683e4 | `packages/arena-client/test/census-not-waiting-3010.test.js` |
| #3232 | At 320 px the Menu button was pushed off screen while the balance read Loading | Header had no narrow-width rule | - (no commit on this line names the card) | **MISSING** |
| #3234 | Waiting opponent drawn as a rock fist | Client drew the opponent with the rock shape before its move was known | cd9b00cbb9, 8419753bec | **MISSING** |
| #3268 | RPS never opened a round: stuck on 'The next round opens in a moment' | Bundler stripped an import; the series check threw in the page for every round | 3299fd45cd | `packages/arena-client/test/bundle-series-3268.test.js` |
| #3324 | A bonded node was not drawn for RPS v6-v11 | Game versions a node fetches at runtime were never advertised | c11d8b3c89 | `packages/arena-installer/test/installed-games-advertised.test.js` |
| #3564 | Status line 'the seats are signing' covered the cost line | Fixed-position status element over the pick panel | 9df934d926, aacd5bcb9a | **MISSING** |
| #3664 | Paid RPS canary failed twice in a row (no lock, no result) | A stopped run left a spent note; seats split on the entry (shares not accepted) | - (no commit on this line names the card) | `packages/arena-client/test/wallet-stale-spent-3665.test.js` |
| #3789 | RPS again never opened a round ('The next round opens in a moment') | Round lead too long for the client; lead cap missing | 636e6abe04 | `packages/arena-client/test/h2h-lead-3789.test.js` |
| #3791 | Explorer showed rounds refunded but the wallet showed no refund row | Wallet history did not list seat-side refunds | 24066ca3de | `packages/arena-client/test/rescan-owed-scan-3791.test.js`<br>`packages/arena-node/test/settled-refund-3791.test.js` |
| #3794 | Late pick left the 'Placing your order' modal open; presence said alone while playing | Modal and presence not cleared on a late refusal | open | **MISSING** |
| #3804 | Canvas countdown and text timer showed different values; canvas counted up | Two timers read two deadlines | open | **MISSING** |
| #3902 | Devnet: the winner of a settled paid round could not collect | Seats answered ACCEPTED with moved null after an Arena-lock settlement | 53b376b889, afcd543c60 | `packages/arena-node/test/wf1489-fallback-summary-3902.test.js` |
| #4032 | Alone at a paid table: 'Waiting for other players' with a pick countdown looping 0:10 -> 0:02 | Client restarted the countdown per round without a lone-player state | 23a6351507, 9182cd619b | `packages/arena-client/test/rps-alone-calm-4032.test.js` |
| #4033 | Lock client crashed repeatedly while playing ('OperationLogEntryV0 decoding') | Wallet database of one federation left undecodable after a slow open | 8a66d9eaaa, 60d632678f | `packages/arena-client/test/core-version-4033.test.js` |
| #4038 | RPS had 0 rounds in the lobby; 'no joinable rounds (next hour)' | Dead outside nodes still drawn; rounds not seated | - (no commit on this line names the card) | `packages/arena-client/test/version-bump-4044.test.js` |
| #4040 | Devnet: winner of a fallback-claim settled table could not collect | Seats answered moved null after a fallback claim | 7a9830b6d9, 0a53e63017 | `packages/arena-node/test/wf1489-fallback-summary-4040.test.js` |
| #4419 | No joinable rounds after the day start | Fee-bumped publications never taken; RPS primary dropped for an early emergency grid | 93778c7a35, 4768509e87 | `packages/arena-node/test/duty-markers-1168.test.js`<br>`packages/arena-node/test/dup-ask-742.test.js` |
| #4449 | Paid RPS failed: 'claim key confirmed by only 4 of 5 seats' | A claim-key holder gone for good; the table could not form or reseat (fix: early reseat, #4455/#4470) | b9dbff9cb2, 201efdf66c | `packages/arena-node/test/early-reseat-4455.test.js`<br>`packages/arena-node/test/claim-key-epochs-4450.test.js` |
| #4502 | Hosted RPS v16 client refused rounds at protocol 41 with a wrong version list | Client spoke up to protocol 40 only | 99f7bf331e, 2801a134f5 | `packages/arena-node/test/round-version-4502.test.js`<br>`packages/arena-protocol/test/speaks-message-4502.test.js` |
| #4593 | Tables not seated under load; no certificate stood | Members signed different seatings; no convergence grace | 39cc90bf2b, 7f0c77a33c | `packages/arena-node/test/seating-checkin-resign-4593.test.js`<br>`packages/arena-node/test/seating-split-4593.test.js` |
| #5118 | Entry lost: the picked round closed before the stake arrived | Move into the stake federation took ~80 s; the round closed after 52 s | efd0b4b5c8, b50dcee0de | `packages/arena-client/test/paid-move-fits-5118.test.js` |
| #5122 | RPS version had no 3D hands and no bot; extra stake confirm dialog | Hosted client build lacked the hands and the bot watch | 4670f1a6a9, 21e3af91f8 | `packages/arena-node/test/hosted-rps-3d-5122.test.js`<br>`packages/arena-node/test/opponent-watch-5122.test.js` |
| #5209 | Paid joins refused: '12 seats name other seats than this client worked out' | Seats and client derived different seatings (reseat view) | 3a7d146303 | `packages/arena-node/test/playtest-views-5209.test.js` |
| #5366 | Daily play test: no signed result for both players | Clients saw seats naming another game committee; host under load after a suspend | e39a9ae84a | `packages/arena-node/test/early-reseat-same-h-5367.test.js`<br>`packages/arena-node/test/playtest-views-5209.test.js` |
| #5367 | Some seats named another reseat of one table | Seats split between two early reseats at the same height | e39a9ae84a | `packages/arena-node/test/early-reseat-same-h-5367.test.js` |
| #5374 | Page showed 'entered' and a move although every seat refused the entry; stake pending, no result | Page took its own join as entered without the seats' verdict | beec2afd2d, 86c4d1fee1 | `packages/arena-client/test/asked-entry-5374.test.js` |
| #5379 | 'No round open' when every table was full of bots, no wait for the next round | Play picked no round instead of waiting | b0031b1656 | `packages/arena-client/test/nb-no-round-wait-5379.test.js` |
| #5380 | Two players tapping together landed at different tables; a lone entry got no bot -> both VOID | Round pick per tab; bot did not join a lone paid entry | b188bcdf3d | `packages/arena-client/test/hosted-pick-meet-5380.test.js` |
| #5841 | Devnet: a pocket funded after the lobby gave up kept the stake in the pocket | Lobby gave up on pocket.fund after 20 s while the frame was still funding | open | **MISSING** (fix merged into 2.0 per card, no test names it) |
| #5857 | Paid join refused by the page itself | join.js counted a 404 'holds no such round' as a possible seat | 19eda64205, 3906d26a5e | `packages/arena-client/test/handout-5857-no-such-round.test.js` |
| #5866 | Paid play test: 'no signed result in time' on every page | Lock-span cap measured from committee time; the grid names its last round's span | 0ff0765641, 516202bd15 | `packages/arena-protocol/test/lock-expiry-series-5866.test.js` |
| #5937 | No free RPS rounds for more than a day | Free line written at protocol 40 while 41 was in force; every seat refused it | - (no commit on this line names the card) | **MISSING** (no unit test names the written-vs-accepted version source) |
| #5952 | Two RPS tiles in the lobby | Seat listing dropped the handover version v16 when v20 arrived | - (no commit on this line names the card) | **MISSING** |
| #5981 | Paid play test red: 'no seat took the entry in 90 s' | Open; one of the two runs fell in a seat roll | open | **MISSING** (open) |
| #5983 | New players got no welcome sats, so paid RPS could not start | Faucet refill failed NO_ROUTE: the direct channel was drained by the faucet's own payments | open | **MISSING** (operations: channel keeper, no repo check) |
