# Next Block round: one paid entry, from the PLAY tap to the settlement

Kanban #5969, #6050 step 4. Mirrors the seats, the client library and the hosted shell at commit `3f59030eb`, and the
join lead of the page line at `6ee870168c` (at `3f59030eb` the page still has the old 3 s lead). Paths below are short:
`node/` = `packages/arena-node/src/`, `client/` = `packages/arena-client/src/`, `protocol/` = `packages/arena-protocol/src/`.

## Next Block v15

The table below names lines of `3f59030eb`. The parts that v15 changed, at `f8ddff3c7d` (page, shell, client; the seats at
`b6ac4a2a07` changed nothing this model mirrors):

| In the model | Code | What is mirrored |
|---|---|---|
| `Tap`, `FilesIn`, `NoStakeUnloaded` | `client/game-prefetch.js:117`; `src/arena-ui/index.html:10853` | every file of the round that is joined is loaded before any stake |
| `LockTimes` with `AcceptTimes = {0}` (V21, V22) | `index.html:5041` (`lockBeforeEntry`) | the lock is accepted, then the join tick (`:6159`) and the entry are made |
| `AcceptTimes` above 0 (V05 to V07) | the page before `4261c0f151` | the acceptance behind the entry |
| `LockWait`, `GiveUp` | `index.html:7754` | 60 s for five seats to hold the lock, then no hand-over |
| `Loads`, `Loads2`, `LoadsR` | `game-prefetch.js:107, 117`; `shell.js:338, 467, 469` | big files: none again (`?files=`); scripts again at another hoster: ~52, 17, 10 s at 100, 300, 500 KB/s; and the game's own start |
| `ProbeAll`, `KeptReload` | `shell.js:281, 314, 570` | every seat asked with the player's signature; the tab keeps the handoff |
| `DoorSilent`, `HosterStopBack` | `shell.js:467`; `index.html:3441` | before the game is up there is no failover, and the lobby does not send the player on |

The game's own start is taken as 10 to 20 s: an assumption, it was never measured alone.

## The file rule of `cc944f4349` and the end of the round (kanban #6055)

**Where the model ends.** Until now it ended at the signed result, so it could not see that a played run was never published and
ended VOID. With `DoorRule` set to "raw" or "name" it goes on to the seats' last word: FINAL or VOID (`X8*`, `X9`). All other
scenarios still end at the signed result (`DoorRule = "off"`). Not modelled after it: objections and what a re-run finds, full
relay stores, the settlement transaction, the payout.

| In the model | Code | What is mirrored |
|---|---|---|
| `FileRule = "anyseat"`, `FileMissed` | `shell.js:182` `anySeatFile`, `:488` `fromHoster` | a file of a running game comes from any seat of the round; the game does not wait for it (`ModelStreamer.cs`), so the run goes on |
| `AskOver` | `shell.js:499` `moveOn`; `client/handoff.js:560` | after 30 s without the whole file the hoster is asked once more, 3 s to the headers; no answer moves the tab to a later rank; with none, nothing is navigated |
| `SlowFile`, `LateHeads` | `lobbyFirst` in `shell.js` (whole body and hash); `handoff.js:566` (headers) | the old limit ended at the headers, the new ones end at the last byte |
| `DoorKeeps` | seats at `418db0bbfe`: `node/published-transcript.js:25`; `node/server.js:20460`; `node/verify.js:2425, 3060`; `node/relay.js:52` | the transcript door, its read-back and the read from a peer |
| `Post`, `LastWord` | `node/verify.js` `publish`; `node/finality.js:26, 496, 161`; `protocol/posting.js:96` | five postings by the end + 120 s: FINAL from final_after; else the re-run window; still not five: VOID |

`PostBy` 1, `WindowAfter` 2 and `RerunAfter` 2 stand for 120 s, 600 s and 600 s: only their order matters. The re-run is assumed to agree.

**The released rule is `FileRule = "bytes"`** (`e2747b39f2`, `shell.js:183, 512, 523`): the next seat is asked after 3 s without a byte or
after 60 s for one file, the losers are ended, and the seats are given up only when all were asked and nothing came for 30 s (`FileMost` 11:
seven asks and 30 s). The model takes from the code that bytes on a slow link never count as silence, so there the hoster is not asked
again and late headers cannot matter; `X5*_bytes` and `X6*_bytes` are as strong as that reading, no stronger.

"anyseat" is the rule between (`cc944f4349`): 3 s and 30 s to the last byte, no download ended. On a virtual clock, seven healthy seats
sharing the link, files of 2.9 MB and more were not here after 30 s at 300 KB/s. With "bytes" the same files all come (0.05 to 1 MB/s).

**What can still move the tab, outside these scenarios (read in the code).** When every ask fails at once (the player's own line is gone for
a moment), the seats are given up without any wait, and the hoster and then the later ranks are asked straight after: a line that comes back
between those two asks moves the tab although every seat is well. The faults of this model hold for at least 5 s, so it does not see that.

## Action to code

| Action | Code | What is mirrored |
|---|---|---|
| `Tap` | `src/arena-ui/index.html` PLAY; `client/late-join.js:41` | the page offers a round until start + 32 s; the lock is made before the entry |
| `Enter` | `client/late-join.js:51`; `index.html:6114` (`6117` on the page line); `index.html:7625`; `client/client.js:795`; `node/round.js:894` | join tick = max(0, now + lead - start), taken after the lock; a new entry is refused from start + 37 s |
| `RelayEntry` | `node/entry-relay.js` | a seat hands a client's entry on, through the same door |
| `TakeLock` | `client/client.js:870`; `node/entry-relay.js`; `node/round.js:3179` | locks are handed only while the login page is open; a stake seen after the start deadline is ENTRY_VOID |
| `Leave` | `index.html:3346`; `client/handoff.js:189` | the first rank that answers |
| `Boot` | `tools/hosted-nextblock/shell.js:481` (`:511` on the page line); the app's bridge `net.opened` | `GET /transcript` at `seats[0]` only decides "resume" or "begin" |
| `Mark` | `client/client.js:3025, 3216, 3245, 1563`; `node/server.js:21844`; `node/round.js:1953, 4449` | no mark before the stake is seen, none for a Void or a signed entry, two marks at one tick are kept as the proof, the lag bound |
| `Door` | `node/server.js:9215`; `node/verify.js:2175, 660, 1083` | FORFEIT only when every other seat answers and none holds a first mark |
| `Close` | `node/server.js:9269`; `node/verify.js:660, 737` | fork proof first (FORFEIT), then played or FAILED |
| `Past` | `node/verify.js:1640, 1720` | past the result window: VOID, or FORFEIT on a proven fork |
| `HosterBlip`, `HosterStop` | `client/handoff.js:125, 539, 559`; `shell.js:333` | 3 s without an answer moves the tab to a later rank; before the game is up there is no failover |
| `Boot` with `ProbeAll`, `Reload` with `KeptReload` | `shell.js` `runBegunOf`, `runState`; `keepHandoff`, `keptHandoff` | the Next Block v15 shell: every seat asked, nothing begun before enough answered; the tab keeps the handoff |
| `Reload` | `shell.js:222`; `index.html:3438` (`moveOn`) | the handoff is gone from the address; the lobby does not send the player back |
| `Stall`, `Restart`, `Link` | - | fault injection; a restart keeps the store (every per-seat variable is a table), and loses only the chain view for a while |

## Constants (one unit = 5 s)

| Constant | Code | Units |
|---|---|---|
| `Lead` | 30 s `HOSTED_JOIN_LEAD_MS` / 3 s `LATE_JOIN_SESSION_MS` | 6 / 1 (rounded up) |
| `Window` | 900 ticks = 15 s, `protocol/constants.js:577` | 3 |
| `Grace` | 5 s, `node/server.js:9210`; sweep every 5 s, `:1070` | 1; may run one unit late |
| `LagBound` | 600 + 900 ticks = 25 s, `node/round.js:30` | 5 |
| `LastEntry`, `OfferUntil` | 37 s, 32 s | 7, 6 (rounded down) |
| `RunEnd`, `EndAfter` | 82 s; 157 s, `protocol/first-mark.js:117` | 16, 31 |
| `N`, `Q` | 7 seats, 5 receipts / signatures | 7, 5 (not scaled) |
| `WindowAfter` | 600 s result window | 2: only its order matters |
| `Loads` | game load, 35 s measured (#5968) | 1 to 10 |

## Assumptions (not taken from code)

- A seat that is up answers the resume check. The first version of the shell asked unsigned and every seat refused (#4093); the model
  did not see it, because it took the answer for granted.
- The game asks its hoster for a file while a run is on (`HosterBlip` / `HosterStop` move the tab). Seen live in #5971; which
  file and how often is not known.
- The seats' and the player's clocks agree.
- A seat that gathers its peers and signs does so in one step. Interleavings between seats are free, inside one seat they are not.
- A lost message is a late one: every client message is sent again (entry, locks, batches, marks).
- Seats with a first mark agree on the transcript at the close (`#holdBack` and the pulls are not modelled).
- Entry relay is not limited to its three tries.
- FAILED takes the stake, as FORFEIT does; both count for `HonestNeverLoses`.

## Bounds

One entry, one round, one or two faults in a behaviour, 5 s steps. Two events in one unit may come in either order, so a
counterexample that needs a race inside one unit says "at the limit", not "always". Not covered: prices, the settlement
transaction, the payout, two tabs, two players, reorgs, dishonest seats or players, a run that is ahead of the round clock.
A stake lock with no entry comes back at its expiry (144 blocks); that path is not modelled, `LockIsEntered` only shows it is needed.

## Run

    TLA_JAR=<tla2tools.jar> JAVA=<java> OUT=<new directory> sh run.sh [scenario ...]

Each run has its own state directory and a cap of 600 s; exit code 124 is the cap, not a pass. Exit code 12 is a violated
invariant. The results are from TLC 2026.12.16, 2 workers.

## Results

A to D: the code before v15. E: the first v15 shell. V: v15 before `cc944f4349`. X: the file rule and the transcript door of #6055, old and new side by side: `*_old` = "move", `*_new` = "anyseat", `*_bytes` = the released rule.
Only X was run on the model with the round's end; `V01` and `V11` were run again as a check (same results, `V01` same state count).

| Scenario | Result | States | Distinct | Time | Meaning |
|---|---|---|---|---|---|
| `A1_old_join_rule_5968` | violates `HonestNeverLoses` | 33750 | 13528 | 3 s | the fault of #5968, with the old join lead |
| `A2_live_join_rule` | holds | 5874 | 4704 | 3 s | the live lead, loads up to 40 s: no FORFEIT, every entry is played |
| `A3_live_slow_load` | violates `HonestNeverLoses` | 87890 | 43948 | 7 s | from 45 s of load after a 5 s hand-over, or 50 s after none: at the limit of the door |
| `A4_slow_lock_5173` | violates `LockIsEntered` | 777 | 687 | 2 s | a lock that takes 70 s is made for an entry the seats refuse (#5173) |
| `B1_lock_handed_after_page_left` | violates `EntryIsPlayed` | 7962 | 6345 | 3 s | the page leaves before the guardians accept the lock: no seat ever holds the stake, the run cannot count (known, fix 840d144611 not on this line) |
| `B2_page_waits_for_lock` | holds | 6924 | 4407 | 3 s | the page waits for five seats |
| `C1_hoster_silent_5971` | violates `HonestNeverLoses` | 74500 | 31970 | 6 s | #5971: the second load lands past the door; the live lead does not help |
| `C2_hoster_stops_mid_run` | violates `NotBoth` | 47880 | 42290 | 6 s | NEW: rank 1 dies in a run, rank 2 begins the run again, FORFEIT for two marks at one tick |
| `C3_same_all_seats_probed` | holds | 58919 | 53329 | 7 s | the same with every seat asked whether a run began |
| `C4_long_reload_all_probed` | violates `StartedIsPlayed` | 75683 | 33153 | 5 s | a resumed run is 40 s behind, every later mark is past the lag bound: FAILED |
| `C5_player_reloads_tab` | violates `HonestNeverLoses` | 145546 | 60072 | 7 s | NEW: the reloaded tab cannot play |
| `C6_short_failover` | violates `HonestNeverLoses` | 62633 | 52948 | 7 s | an entry made early (join tick 0): even a 20 s failover at the start is past the door |
| `D1_seat_stall` | holds | 482328 | 420789 | 36 s | one seat silent for 5, 15 or 30 s |
| `D2_seat_restart` | holds | 252617 | 226572 | 22 s | one seat restarts, blind for 30 s more |
| `D3_message_loss` | holds | 469919 | 386336 | 40 s | the player cannot reach one seat for 5, 15 or 30 s |
| `D4_two_seat_faults` | holds | 3852815 | 3550309 | 336 s | any two of them, entries from start + 20 s on |
| `E1_fixed_hoster_stops` | holds | 118307 | 104187 | 14 s | v15 shell: rank 1 dies or is silent in a run, second load up to 15 s: played |
| `E2_fixed_reload` | holds | 82691 | 70157 | 10 s | v15 shell: reload in a run, load up to 20 s: played |
| `E3_fixed_slow_second_load` | holds | 790109 | 437848 | 78 s | v15 shell: second load 20 to 40 s, a run with a carried first mark is never FORFEIT |
| `E4_fixed_slow_is_failed` | violates `StartedIsPlayed` | 404721 | 233794 | 56 s | the same loads can end FAILED (25 s lag bound) |
| `E5_fixed_two_faults` | holds | 3339112 | 2984698 | 436 s | two of: hoster dies, reload, one seat silent 15 s; entries from start + 25 s: never FORFEIT after the first mark |
| `V01_v15_no_fault` | holds | 9278 | 6831 | 3 s | v15, no fault: every entry is played |
| `V02_other_hoster_500` | holds | 9278 | 6831 | 4 s | handed to another hoster than the scripts came from, 500 KB/s |
| `V03_other_hoster_300` | holds | 5190 | 4005 | 3 s | the same at 300 KB/s |
| `V04_other_hoster_100` | violates `HonestNeverLoses` | 67931 | 19864 | 6 s | the same at 100 KB/s: FORFEIT |
| `V05_lock_accepted_up_to_20s` | holds | 13306 | 9597 | 5 s | the acceptance behind the entry, up to 20 s |
| `V06_lock_accepted_25_to_55s` | violates `HonestNeverLoses` | 164444 | 78940 | 14 s | the same, 25 to 55 s: FORFEIT (fixed by the lock first) |
| `V07_lock_later_than_the_wait` | violates `HonestNeverLoses` | 124088 | 43982 | 9 s | accepted after the page gave up waiting: FORFEIT with no play (fixed by the lock first) |
| `V08_hoster_dies_in_load` | holds | 49278 | 45185 | 11 s | the hoster stays gone: the stake is returned |
| `V09_hoster_back_after_30s` | violates `HonestNeverLoses` | 263473 | 108787 | 23 s | it comes back after 30 s: FORFEIT |
| `V10_hoster_door_silent_in_load` | violates `HonestNeverLoses` | 67966 | 20041 | 8 s | only its web door is silent: FORFEIT |
| `V11_failover_in_run_fast` | violates `StartedIsPlayed` | 181540 | 137718 | 22 s | failover in a run, second load 10 to 20 s: at 20 s FAILED |
| `V12_failover_in_run_500` | violates `StartedIsPlayed` | 281734 | 165676 | 24 s | failover in a run at 500 KB/s: FAILED |
| `V13_failover_slow_never_forfeit` | holds | 503947 | 283494 | 34 s | failover in a run, any speed: never FORFEIT |
| `V14_failover_before_first_mark` | violates `HonestNeverLoses` | 112388 | 73080 | 13 s | failover before the first mark: FORFEIT possible |
| `V15_reload_cached` | holds | 65738 | 56151 | 10 s | reload in a run, scripts cached: played |
| `V16_reload_scripts_300` | violates `StartedIsPlayed` | 228593 | 117049 | 17 s | reload, scripts loaded again at 300 KB/s: FAILED |
| `V17_reload_slow_never_forfeit` | holds | 353803 | 162956 | 25 s | reload in a run, any speed: never FORFEIT |
| `V18_reload_before_first_mark` | violates `HonestNeverLoses` | 64652 | 55065 | 10 s | reload before the first mark: FORFEIT possible |
| `V19_browser_keeps_nothing` | holds | 5190 | 4005 | 4 s | a browser that keeps nothing, within the page's 20 s limit |
| `V20_seat_faults` | holds | 1222078 | 1024479 | 120 s | one seat stalled, restarted or out of reach |
| `V21_lock_accepted_before_the_entry` | holds | 5742 | 4512 | 4 s | the lock first, accepted after up to 90 s: played or no entry |
| `V22_lock_first_other_hoster_300` | holds | 5296 | 4096 | 4 s | the lock first and another hoster at 300 KB/s |
| `X1_run_500KB_old` | violates `StartedIsPlayed` | 281834 | 165776 | 28 s | hoster silent or gone in a run, second load at 500 KB/s, old file rule: FAILED |
| `X1_run_500KB_new` | holds | 48686 | 38381 | 11 s | the same, new file rule: played, the tab never moves |
| `X2_hoster_stalled_old` | violates `HonestNeverLoses` | 348152 | 259663 | 40 s | the hoster and its seat silent for 5, 15 or 30 s, old rule |
| `X2_hoster_stalled_new` | holds | 97541 | 84886 | 16 s | the same, new rule |
| `X3_hoster_gone_old` | violates `StartedIsPlayed` | 61623 | 55954 | 12 s | the hoster gone for good, old rule |
| `X3_hoster_gone_new` | holds | 41204 | 35243 | 9 s | the same, new rule |
| `X4_web_door_silent_old` | violates `HonestNeverLoses` | 112286 | 72978 | 15 s | only the hoster's web door silent once the game is up, old rule |
| `X4_web_door_silent_new` | holds | 12388 | 6889 | 6 s | the same, new rule |
| `X5_slow_link_old` | holds | 12388 | 6889 | 6 s | a big file on a slow link, old rule: its limit ends at the headers, the tab stays |
| `X5_slow_link_new` | holds | 23775 | 15541 | 7 s | the same, new rule: no file in 30 s, the hoster answers the last ask, the tab stays |
| `X6_slow_link_late_headers_new` | violates `StartedIsPlayed` | 58296 | 43934 | 10 s | new rule, the hoster's headers late on the full link: the tab moves, FAILED |
| `X6_slow_link_never_forfeit_new` | violates `NeverForfeit` | 57204 | 42842 | 9 s | the same: FORFEIT when the 30 s ran before the start |
| `X5_slow_link_bytes` | holds | 12388 | 6889 | 4 s | a big file on a slow link, released rule: played, the tab never moves |
| `X6_slow_link_late_headers_bytes` | holds | 12388 | 6889 | 5 s | the same with late headers allowed: never asked for |
| `X2_hoster_stalled_bytes` | holds | 97541 | 84886 | 14 s | the hoster and its seat silent for 5, 15 or 30 s, released rule |
| `X7_two_faults_new` | holds | 51457 | 35144 | 9 s | new rule, any two of web door silent, hoster gone, hoster stalled; entries from start + 20 s: the tab never moves |
| `X8_played_raw_door` | violates `PlayedIsFinal` | 40447 | 14706 | 7 s | the old transcript door: a played run is not FINAL |
| `X8_raw_door_always_void` | holds | 41998 | 15801 | 7 s | the old door: every played run ends VOID; one without a mark passes |
| `X8_played_name_door` | holds | 55053 | 17327 | 8 s | the new door: every played run ends FINAL |
| `X9_name_door_with_faults` | holds | 513435 | 188758 | 52 s | the new door and the new file rule, one hoster fault: every played run ends FINAL |
| `W1_witness_played` | violates `WitnessPlayed` | 205428 | 179383 | 25 s | expected: a played run although a seat failed is reachable |
| `W2_witness_returned` | violates `WitnessReturned` | 43372 | 40042 | 9 s | expected: a counted stake that is returned is reachable |

`D*` use `Alike`: seats in one state stand for one another, which is sound there because no hoster fault is injected.

Traces turned into tests, red before the v15 shell and green with it: `packages/arena-node/test/hosted-nextblock-resume-6050.test.js` (C2, C5) and
`packages/arena-client/test/run-begun-again-6050.test.js` (C2, against a real seat).
