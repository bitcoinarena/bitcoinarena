# Game regression lists: summary (kanban #5994)

One list per game of every fault seen that has a card on the board, each with ONE small repeatable check
(CLAUDE.md, "A game version is tested bug by bug"). Compiled from the board and mapped against the 2.0 line
at `abf853f795`; no test was run and no code was changed for this list.

| Game | List | Faults | With a check | MISSING |
|---|---|---|---|---|
| Rock Paper Scissors | [rock-paper-scissors.md](rock-paper-scissors.md) | 68 | 39 | 29 |
| Bitcoin Up or Down | [up-or-down.md](up-or-down.md) | 88 | 49 | 39 |
| Tick Tock Next Block | [next-block.md](next-block.md) | 62 | 32 | 30 |
| Orange Pill Run | [orange-pill-run.md](orange-pill-run.md) | 31 | 24 | 7 |
| **All** | | **249** | **144** | **105** |

## How the lists were made

- Cards: every board card whose title names the game (or whose feature is the game's), read in full, kept
  when it describes a fault that was seen - by a player, the owner's playtest, a feedback report, the daily
  play test (#5112), a devnet proof or a seat. A card that names several games is listed under each.
- Left out on purpose: feature and design requests, early demo polish (the first RPS demo rounds),
  attacker, bypass and state-machine audit findings (found by review, not seen in play; they carry their
  own failing tests under #1489), spec questions, reviews, and cards closed as not a bug or not reproduced
  (#1446, #458, #2772, #3337, #2886, #4505) or obsolete in 2.0 (#3716).
- Fixed in: commits of the 2.0 line whose message names the card.
- Check: a test file in this repo that names the card in its file name or a comment, or that the fix commit
  added. Where only an older or later card's test covers the fault, that file is named.
- MISSING: no such file in this repo. Common reasons: the fix lives in the game's own app package (Unity
  client, hosted client source), the fault was operations (faucet, wallet load, service route), the fix or
  its test is still on an unmerged branch, or the card is open.

## Next steps (not done here)

1. Run every listed check against the candidate source on the test machine and write green/red per line.
2. Give each MISSING line its own small check (unit test or scripted devnet step), red before the fix.
3. Keep the lists current: every new fault gets its line and check before its fix.

## MISSING lines per game

### Rock Paper Scissors (29)

- #345: Paid grid rounds started without a seating (no certificate at start) while a grid was being posted
- #350: Opening RPS showed the Next Block loading screen; Deposit on the main screen did not open
- #440: RPS -> Arena button showed Tick Tock's loading screen, and again when going back
- #472: RPS join with 0 sat failed; the RPS loading logo did not load
- #501: RPS rounds at protocol 16 could not be read by the live page
- #605: Orders and reveals took about a minute (RPS reveal 37 s)
- #703: At phone width the wallet bar overflowed: gear cut off, menu off-screen
- #947: The house bot came only after 2+ rounds and not in every round
- #1360: The bot sat at the table but made no move; the reveal rarely came
- #1361: Countdown ran on through reveal and animation; the bot vanished after a round and the score reset
- #1364: Score board stayed one round behind
- #1389: Paid order refused: 'a seating certificate does not match this client's draw'
- #1416: Opponent hand spun for 5-10 s when RPS opened or a new round opened
- #2771: Player left alone: the house bot skipped paid rounds ('Insufficient funds')
- #2782: RPS tile showed the raw id and a letter icon
- #2909: First paid tap refused ('Move them over with Move') when the sats sat in the other federation - (the 2.0 line has no tap refusal on this path; the 1.9 test was not ported)
- #2933: 'PAID' badge read as a payment; score showed one round; round state mixed two rounds
- #2941: A NOT PLAYED round's stake came back ~11 min later while the page said 'at once'
- #2966: Deposit room message shown twice; duplicate RPS grid rows
- #3232: At 320 px the Menu button was pushed off screen while the balance read Loading
- #3234: Waiting opponent drawn as a rock fist
- #3564: Status line 'the seats are signing' covered the cost line
- #3794: Late pick left the 'Placing your order' modal open; presence said alone while playing
- #3804: Canvas countdown and text timer showed different values; canvas counted up
- #5841: Devnet: a pocket funded after the lobby gave up kept the stake in the pocket - (fix merged into 2.0 per card, no test names it)
- #5937: No free RPS rounds for more than a day - (no unit test names the written-vs-accepted version source)
- #5952: Two RPS tiles in the lobby
- #5981: Paid play test red: 'no seat took the entry in 90 s' - (open)
- #5983: New players got no welcome sats, so paid RPS could not start - (operations: channel keeper, no repo check)

### Bitcoin Up or Down (39)

- #436: The game could not be loaded after a reload
- #438: Buy Up did nothing: no order, no error, no progress
- #444: Up or Down orders listed in Tick Tock's lobby; backup banner under the FPS meter
- #451: My orders columns shifted with the side (Down wider than Up)
- #453: History totals wrapped onto two lines on a phone
- #457: Leaderboard empty ('Nobody is ahead') while players won
- #459: Closed orders stayed 'waiting for the result' for 1-2 min after a load
- #464: Old closed orders flashed as 'waiting for the result' (looked like other players' orders)
- #472: An order took 27 s before the deposit screen
- #610: The game slid a few pixels up after loading
- #615: Bet refused: the whole balance stayed 'merging', never spendable
- #961: Bot orders refused; the chance stayed at 50 %
- #2836: Quote 'Buy Up 2c / To win 4,950 sats' with no asks; 50 % placeholder shown as a price
- #2908: The '-' stepper collapsed 101 / 1,001 sats to 1 sat
- #2919: Orders stuck: no market rounds listed or settled
- #2922: One unverifiable seat blocked the result
- #2929: Quotes ignored the ask depth; sell quote had no no-buyer guard; stake above the balance accepted
- #3074: An unmatched order showed 'waiting for the result'
- #3075: Round shown as tradeable before the seats had it ready; order refused 'not open yet'
- #3079: 'The window starts in X' while the window ran
- #3611: 'Price to beat' showed the previous window's value for ~1 min
- #3614: A double tap on Buy made two orders
- #3709: Buy showed a disabled 'Opening...' with no reason while the window counted down
- #3710: An order past its expiry still showed as open; Cancel vanished
- #3721: Summary said 'net -0 sats' for +49 / -50
- #3787: 'Price to beat' showed '...' for ~1 min mid-window
- #3792: Limit buy of 10 shares at 60c showed 11 shares; decimals accepted
- #5190: Amounts stuck as 'waiting' in the wallet - MISSING on this line (lapsed-return-door-5190 is not on the 2.0 line)
- #5217: WebKit: the second order after a cancel got the cancelled entry back - MISSING on this line (order-race-5217 only on its fix branch; fix not in the 2.0 line)
- #5223: Rounds of a dead grid took paid orders that could never be seated - MISSING on this line (dead-grid-closed-5223 not on the 2.0 line)
- #5843: Two crossing quick orders both came back unfilled - (devnet step wanted: two crossing 60 s orders, one batch names both within 15 s)
- #5845: Winner read 'No payout' the moment the round was final; the money came minutes later - MISSING on this line (pocket-payout-shown-5845 on unmerged fix branch)
- #5854: Rounds died at the seating close - MISSING on this line (seating-blind-close-5854 not on the 2.0 line)
- #5946: An Up buy and a Down buy in one window never matched - MISSING on this line (updown-fixed-orders-5949 on unmerged fix branch)
- #5949: Pocket mode: winner's balance never grew after settlement - MISSING on this line (frame-collect-market-5949 and devnet collect-check on unmerged fix branch)
- #5951: Every round VOID for hours - (needs a second price venue)
- #5958: A round got no attestation at all and went VOID - (open)
- #5973: New players got no welcome sats; the play test could not start - (operations: faucet pool alert, card #5940)
- #5977: No order placed: wallet open and welcome merge took 180 s - (open)

### Tick Tock Next Block (30)

- #435: Lobby: 'Signer nodes did not answer in 10 s' over PLAY
- #446: Backup warning overflowed the header on a phone
- #515: Header missing balance, deposit and withdraw
- #516: Shop: second click did not return; title twice; footer missing
- #789: Backup notice wider than the frame; header cut the frame
- #915: Tile showed 0 rounds after the seats hosted a new version
- #962: Truck drove through grey tanks - (open)
- #968: Spectator zoom-out showed only grey
- #977: Paid run: 'socket did not open', run not reaching the signer nodes
- #1123: Release test tool could not play a version; a stop after the deposit lost it
- #1461: Feedback link outside the game opened Next Block behind the dialog
- #1467: Any unknown address parameter opened Next Block
- #2887: No exit during PLAY - (Unity app; no check in this repo)
- #2896: Tooltips used decimal commas while tiles used points - (Unity app; no check in this repo)
- #2897: Bottom bar said '1 parcels' - (Unity app; no check in this repo)
- #2898: No result screen after a paid round; balance changed silently - (Unity app; no check in this repo)
- #2911: 17 of 24 spawn bays earned exposure from the start - (core score test lives with the game package, not in this repo)
- #2943: Cargo never counted while the run did not reach the signer nodes
- #2945: Seats held different end states for one round (FAILED vs VOID)
- #2974: Some seats served one game fewer (a version missing)
- #2979: First PLAY refused 'no proven endpoint / not on this round committee'
- #3035: PLAY joined a closing round, not the one shown: 'too late for this round' - (Unity app fix; no check in this repo)
- #5150: Perfect runs of two versions earned no badge - MISSING on this line (badge fix on another branch)
- #5173: Paid: the stake arrived after the entry closed - (open)
- #5945: Protocol-42 version: 'the seats refused the session: Failed to fetch' - (needs a new game version with the fixed door; no client check)
- #5947: Play test passed on 'client loaded' while the browser had no WebGL - (play test must assert play, not load)
- #5957: Stake return reads failed in the browser (CORS) - (open)
- #5970: Client requests to one committee seat failed CORS - (open)
- #5971: Hoster failover after the start lost the run (FORFEIT) - (open)
- #5982: Paid FORFEIT with the entry on every seat - (open)

### Orange Pill Run (7)

- #3270: On a phone the play field was cut: runner and ground not in view
- #3329: Round loaded and joined slowly (5+ s) - (operations: service route)
- #3530: Board replays said 'wrong game version'
- #3532: The house X account could be saved as a player X - MISSING on this line (the house-handle test was on the retired 1.9 service)
- #3701: Round stuck 'being prepared': level not posted - (operations: wallet auto-load)
- #5218: Entry opened the round at a private address - (open)
- #5529: A seat outside the committee answered 'the day round is VOID' - (open)
