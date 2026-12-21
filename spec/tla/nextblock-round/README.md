# Next Block round: one paid entry, from the PLAY tap to the settlement

Kanban #5969, #6050 step 4. Mirrors the seats, the client library and the hosted shell at commit `3f59030eb`, and the
join lead of the page line at `6ee870168c` (at `3f59030eb` the page still has the old 3 s lead). Paths below are short:
`node/` = `packages/arena-node/src/`, `client/` = `packages/arena-client/src/`, `protocol/` = `packages/arena-protocol/src/`.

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

| Scenario | Result | States | Distinct | Time | Meaning |
|---|---|---|---|---|---|
| `A1_old_join_rule_5968` | violates `HonestNeverLoses` | 33701 | 13479 | 3 s | the fault of #5968, with the old join lead |
| `A2_live_join_rule` | holds | 5859 | 4689 | 3 s | the live lead, loads up to 40 s: no FORFEIT, every entry is played |
| `A3_live_slow_load` | violates `HonestNeverLoses` | 87593 | 43651 | 13 s | from 45 s of load after a 5 s hand-over, or 50 s after none: at the limit of the door |
| `A4_slow_lock_5173` | violates `LockIsEntered` | 769 | 679 | 2 s | a lock that takes 70 s is made for an entry the seats refuse (#5173) |
| `B1_lock_handed_after_page_left` | violates `EntryIsPlayed` | 7959 | 6342 | 2 s | the page leaves before the guardians accept the lock: no seat ever holds the stake, the run cannot count (known, fix 840d144611 not on this line) |
| `B2_page_waits_for_lock` | holds | 6909 | 4392 | 3 s | the page waits for five seats |
| `C1_hoster_silent_5971` | violates `HonestNeverLoses` | 74447 | 31917 | 5 s | #5971: the second load lands past the door; the live lead does not help |
| `C2_hoster_stops_mid_run` | violates `NotBoth` | 47645 | 42055 | 6 s | NEW: rank 1 dies in a run, rank 2 begins the run again, FORFEIT for two marks at one tick |
| `C3_same_all_seats_probed` | holds | 58904 | 53314 | 7 s | the same with every seat asked whether a run began |
| `C4_long_reload_all_probed` | violates `StartedIsPlayed` | 75612 | 33082 | 5 s | a resumed run is 40 s behind, every later mark is past the lag bound: FAILED |
| `C5_player_reloads_tab` | violates `HonestNeverLoses` | 144912 | 60871 | 8 s | NEW: the reloaded tab cannot play |
| `C6_short_failover` | violates `HonestNeverLoses` | 63507 | 53822 | 9 s | an entry made early (join tick 0): even a 20 s failover at the start is past the door |
| `D1_seat_stall` | holds | 481841 | 420392 | 39 s | one seat silent for 5, 15 or 30 s |
| `D2_seat_restart` | holds | 252332 | 226317 | 21 s | one seat restarts, blind for 30 s more |
| `D3_message_loss` | holds | 469432 | 385939 | 34 s | the player cannot reach one seat for 5, 15 or 30 s |
| `D4_two_seat_faults` | holds | 3851460 | 3549516 | 339 s | any two of them, entries from start + 20 s on |
| `W1_witness_played` | violates `WitnessPlayed` | 205761 | 179746 | 21 s | expected: a played run although a seat failed is reachable |
| `W2_witness_returned` | violates `WitnessReturned` | 46415 | 43062 | 8 s | expected: a counted stake that is returned is reachable |

With the v15 shell (`ProbeAll`, `KeptReload`; run on its branch, line numbers above are of `3f59030eb`):

| Scenario | Result | Distinct | Time | Meaning |
|---|---|---|---|---|
| `E1_fixed_hoster_stops` | holds | 104172 | 11 s | rank 1 dies or is silent in a run, second load up to 15 s: played |
| `E2_fixed_reload` | holds | 70142 | 8 s | the tab is reloaded in a run, load up to 20 s: played |
| `E3_fixed_slow_second_load` | holds | 437833 | 49 s | second load 20, 35 or 40 s: a run with a carried first mark is never FORFEIT |
| `E4_fixed_slow_is_failed` | violates `StartedIsPlayed` | 232905 | 28 s | expected: the same loads can end FAILED, past the 25 s lag bound every later mark is refused |
| `E5_fixed_two_faults` | holds | 2984570 | 306 s | two of: hoster dies, reload, one seat silent 15 s; entries from start + 25 s: never FORFEIT once a first mark is carried |

A second load before the first mark (C1, C6: #5971) is still past the start door: the shell cannot change that.

`D*` use `Alike`: seats in one state stand for one another, which is sound there because no hoster fault is injected.

Traces turned into tests, red before the v15 shell and green with it: `packages/arena-node/test/hosted-nextblock-resume-6050.test.js` (C2, C5) and
`packages/arena-client/test/run-begun-again-6050.test.js` (C2, against a real seat).
