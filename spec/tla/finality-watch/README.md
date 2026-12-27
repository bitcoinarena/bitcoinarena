# The finality watch: the loop that closes and settles a finished round at one server

Kanban #5969, #6022, #6059, #6116, #6124. Mirrors commit `a1a8d3a7e8`, the rule `owned`. The runs below are of `7ed0bd5284`: since then #6881 changed only what these functions log and a set that the walk at the start reads (`closedHere`), neither of which is in the model. `merged` is the code before it, from `e96a93c8b0` (PR #590) on.
`node/` = `packages/arena-node/src/`, `protocol/` = `packages/arena-protocol/src/`.

When a round ends, each server closes it once and then starts a watch, also when that close threw. Every few seconds the watch looks at the round's runs
again, asks its peers for what is missing, and runs the close again when something changed. The close is what settles the round,
so a change the watch overlooks is a payout that comes late or not at all. A close too many is not free either: it holds the
server's loop, and players' pages wait.

The runs change while the code awaits a peer. Which change falls into which await decides whether the watch sees it. Four reviews
of #6022 each found one more such order by hand. This model tries all of them, within its bounds.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `P1_ClosedOnNextPass` | A pass that starts while the round can settle, on runs no settlement attempt has seen as they are now, runs the close before it ends. | the winner: paid late |
| `P1_WatchStays` | The watch never ends on such a round, and a round does not become one after the watch has ended. | the winner: not paid by this server's watch |
| `P1_PeersAsked` | A pass past the watch's end time takes the agreed re-run that a peer can hand over for a run read VOID here. | the player whose run counts at the peers and is VOID here |
| `P2_QuietStaysQuiet` | No close when no run changed since the last one and no posting or re-run is outstanding, except the one after 30 minutes. | everyone on the server: its loop is held for nothing |
| `P3_NoReadAfterShutdown` | Once the server is closed, no step reads the store. | whoever runs or tests the server: errors from a closed database |
| `P4_ProcessLives` | The timer of a close that threw never finds its entry gone. | everyone on the server: the process ends |
| `P4_SecondRunsAgain` | A second close of the round that threw keeps its entry and its timer, whatever the watch's own close does. | whoever that close was for: it is not run again |
| `P4_WatchNotHeld` | A watch whose own last close returned is not held back by another close's throw. | the winner: paid late |

**The next pass** is the next `ticked()` that starts after the change. A change that falls into a running pass may be seen by that
pass or by the one after it, not later. "Can settle" means that no run blocks it: `settleWaitsOn` is empty and no
run's objection is still being checked, on which the settlement itself refuses. "Has seen" compares the runs as the settlement
reads them (FINAL, void, or left out) with those of its last attempt.

Weaker forms, used where the full one is known to fail:

- `P2_QuietButN1` leaves out finding N1 below. The merged scenarios use it.
- `P3_PassNotRejected` allows a read inside a `try`. It forbids one that rejects the pass.
- `P2_Literal` drops the words "no posting or re-run is outstanding". It fails by design: a SUSPENDED or unposted run closes on every pass.

## Result

**The payout properties hold for the guarded code** (`G1`, `G2`), also when any close throws, the first one included, and when any store read of a
pass fails. A pass that failed owes no close; the next one does. After a close that threw, a pass may leave the close to a later one.

**They hold for the merged code** with one, two and three runs, in every order within the bounds, provided the
round's first close does not throw (N2) and no store read fails in the pass itself (N4). That includes an objection whose check
is still running: the run stops being waited for, and is waited for again if the check refuses the objection (`W3`). Every known
fault of the earlier versions is found.

Four findings in the merged code. N2, N3 and N4 are fixed in `guarded` (kanban #6116, #6124), N1 is open. The lines below are those of `31d452b6b6`. Each one was reproduced on the real code, at `31d452b6b6` and at `250556847f`, so none came
with #6022.

- **N1, a quiet round that is not quiet.** Objected run, agreed re-run, transcript posted, watch past its end time: the close runs
  on every pass until the re-run's own window has closed (+ 5 s). `resultFinality` answers PROVISIONALLY_FINAL there without
  `published` (`node/finality.js:583`), and `postingShort` takes a missing value for "not posted". Measured: 10 closes in 10 passes.
  Players lose nothing.
- **N2, no watch after a first close that throws.** `watchFinality` is called only when `settleTheStakes` has returned
  (`node/server.js:7429`). Measured with a store error, "database is locked": no pass, no further close, not paid.
  `retryUnsettled` may still settle such a round, see below.
- **N3, a pass that is rejected at shutdown.** The server is closed while a pass awaits one run's FINAL signatures and another run
  follows: `decidedHere()` (`node/server.js:7330`) reads the store outside every `try`. Measured: "statement has been finalized".
  With one run the pass is not rejected, but it still reads the store once inside a `try` (seen in the model only).
- **N4, a watch that ends on one failed store read.** `watchNoQuorum()`, `decidedHere()`, `notFinalYet()` and `moved()` stand outside
  every `try` of the pass (`node/server.js:7268`, `:7291-7294`, `:7330`, `:7340`, `:7350`). If one throws, `ticked` rejects before it
  sets its next timer, and nobody holds its promise. It breaks `P1_WatchStays`. Measured with one "database is locked": 5 passes a
  second before, none after, no close, not paid. That is so while the process lives on. By default Node ends a process on such a
  rejection, and the restart closes the round again.

**#6059**, a SUSPENDED run that turns FINAL between two passes after the watch's end time: at the base the watch ends with no
close (`Q1`), at the merged code it does not (`Q2`). The real code answers the same at both versions. At the base a check that was
running at the last close and then refused the objection is enough (second `Q1`, in the model only).

**The jump of HOLD 4 is not a regression of r4.** The base fails on the same property, one step earlier: the objection alone is
enough there. Before its end time the base's watch does not look for such a change.

**A second close of the round beside its watch** (`S1` to `S3`): the start's walk, or a `close` on the socket. `guarded` kept one entry for the round,
whichever of its closes threw, and a timer beside it. When the watch's close returned, or the watch was left after a day, the entry went and the
timer stayed: held by the hour's count, it read the missing entry, and the process ended. Reproduced on the real code at `c9ad85f262`. `owned` gives
each close an entry of its own and all entries one timer. In all the watch itself does the two rules are one, so `N2` to `N4`, `G1` and `G2` stand for both.

## Action and definition to code

| In the model | Code | What is mirrored |
|---|---|---|
| `t`, `Close` .. `GraceEnd` | `protocol/window.js:23` `windowsOf`; `protocol/constants.js:174` | the ends of the windows, in order; the 60 s grace |
| `Evidence`, `ObjectedView` | `node/finality.js:273` `computeFinality`, read through `:240` `resultFinality` | state, `published`, `closesAtMs`, `holdsRound` of a run |
| `View`: `pend` | `node/finality.js:186` `finalityStep`, `:211` `pendingObjectionAt` | SUSPENDED while an objection that came in time is being checked, with the closing time of the run's own window |
| `NoQuorumView` | `node/finality.js:87` `noQuorumWindow` | the same for a run without a quorum, or short of its postings |
| `Blocks`, `CanSettle` | `node/server.js:836` `settleWaitsOn` | which runs the settlement waits on |
| `Table`, `Refused` | `node/settlement.js:462` `entriesOnRecord`, `:500` | what a settlement is made on, and its refusal while a check runs |
| `Reading`, `Moved` | `node/server.js:843` `openReading`; `:7373` `moved` | how a run is compared with the last close's reading |
| `Unposted`, `SuspendedShort`, `NotFinalYet`, `PostingShort` | `node/server.js:7376`, `:7378`, `:7387`, `:7396` | the watch's other questions |
| `Tick` | `node/server.js:7445` `ticked` to its first await; `:7403` `stretch` | the watch's end time, its two ways to end, `pastWindow` |
| `Breathed`, `FinalGathered` | `node/server.js:7511-7522`; `:7184` `gatherFinal` | one run after the other; the VOID runs are kept for later |
| `CloseDue`, `AfterRuns` | `node/server.js:7524` `closeDue` | when the close is due |
| `AskPeers`, `PeersAsked` | `node/server.js:7528-7536`; `:6540` `rerunAndFile` | a VOID run's peers are asked when no close runs |
| `StartClose`, `CloseReads` | `node/server.js:7638` `settleTheStakes`; `:7707` `read` | re-runs are gathered, then every run is read in one step |
| `SettleDone` | `node/server.js:7772`; `node/settlement.js:3472` `settle` | the await in which more may arrive |
| `PassThrows` | `node/server.js:7420` `tick`; `:7448`, `:7473-7476`, `:7513`, `:7524`, `:7535` | a store error in the pass itself: `tick` catches it and sets the next timer |
| `CloseThrows` | `node/server.js:7330` `tryClose`; `:7631` `closeLogic`'s catch | a close that throws leaves no reading; a first one may throw before its watch stands |
| `CloseAgain` | `node/server.js:7633` `closeLogic`'s catch; `:7581` `afterClose` | such a first close runs again from its start |
| `Threw` | `node/server.js:7526` `held`; `:865` `closesRunAgain` | after a throw a pass may leave the close to a later one |
| `second`, `waits`, `SecondStep`, `WatchLeft` | `node/server.js:865` `closesRunAgain`; `:7633` | a close that threw keeps its own entry until it returns or its day is over |
| `WatchStarts` | `node/server.js:7591` `closeLogic` | the watch starts after the first close, returned or thrown |
| `HalfHour` | `node/server.js:849` `CLOSE_AGAIN_MS` | the close that runs whatever changed |
| `FinalSigned` | `node/server.js:20881` POST `/final-sig`; `gatherFinal` | the FINAL signatures reach their threshold |
| `ObjectionComes`, `Refuse`, `Objected`, `ObjectedAgain` | `node/server.js:20978` POST `/objection`; `:965` `withPendingObjection`; `:971` `objectionIntake` | the arrival is kept, the check runs, and its answer comes at any later await |
| `RerunAgreed` | `node/server.js:7263` `watchRerun` | the re-run's own watch, which runs beside this one |
| `OutcomeWritten` | `node/server.js:6556`, `:6603`; `node/finality.js:470`, `:507`, `:557` | §13C's outcome, written by the re-run watch or by any read that decides |
| `Posted`, `PeerBack` | the server's other handlers | what a player or a peer sends |
| `Shutdown`, `AfterShutdown` | `node/server.js:22295` `shuttingDown` | what the step that was awaiting still does |

`Rule` switches the watch between the code versions: `base` `250556847f`, `r1` `8702c413a9`, `r2` `5c40073a50`, `r3` `91388363d8`,
`r4` `8acd2e6302`, `r5` `69c049b7c6`, `merged` `e96a93c8b0`, `guarded` `c9ad85f262`, `owned` `7ed0bd5284`. The names are the review rounds of #6022, and so are HOLD 1 to 4.

## Bounds

- One round, one server, 1 to 3 runs. With 3 runs the kinds a run may start as are fewer, see each `.cfg`.
- The clock has 9 phases: only the order of the windows' ends counts, not their length. Any number of passes fits in a phase.
- `Arrivals` limits how many pieces of evidence come, 6 with one run, 3 or 4 with more. Their order and the await they fall into are
  free. The answer of an objection's check is not counted.
- A close may throw any number of times (`Throws`), but not in `M2c`. The first one only in `N2`, `G1` and `G2`. A read in the pass fails only in `N4`, `G1` and `G2`.
- The large two-run scenarios are split by the kind of run 1 (`FirstKinds`).

## Assumptions

- Every run was signed here at the close, and this server's result signatures are gathered. `retryClose`, the `unsigned` list and
  `shortPastWindow` have no step of their own.
- What the code runs between two awaits is one step, because Node runs it without a break.
- The re-run watch of a run without a quorum takes an agreed re-run up to the end of the grace. After that only this watch does, by
  asking. Its own outcome is written only inside the grace.
- That outcome may be written at any await, also just before or after a step that reads the run. The code writes it inside that read.
  The settlement reads VOID and a written outcome alike, so the two orders cover it.
- One objection per run is checked at a time. The code can hold several arrivals, and the earliest counts.
- FINAL is never taken back, and the evidence a FINAL run no longer reads is dropped.
- The watch's end time is a phase (`OwnUntil`), the last one for a 10-minute window and an earlier one for a 60 s window (`M1h`).
- When the turn of a close that threw comes is free: any pass may run it or leave it. The turns are tested on a simulated clock (`close-turns.test.js`).
- One second close at a time, and a second one that returns changes nothing for the first watch.
- A pass that throws before its first await leaves `until` as it was. The next pass works it out again from the same last close.

## Not modelled

- **`retryUnsettled`** (`node/settlement.js:3413`). It is a second way to a settlement, on a timer of its own: a round with stake
  locks, closed for at least 15 minutes, in this server's slot of the clock. It could pay some of the rounds this watch misses,
  late. A model with it in would hide the watch's faults, so P1 speaks of the watch alone.
- What `settle` does: the other signers, the federation, the transaction. An attempt counts as made, whether it is accepted or not.
- A restart, which closes the round again and starts a new watch. The scenarios that start late stand for its first close.
- What the process does after a rejected pass (N4, `merged` and before).
- `turned`, a quorum of result signatures that a pass gathers and a later pass closes on. A node test holds it (`watch-fails.test.js`).
- The day after which a round whose every close threw is left to the next start: its watch ends there although the round can settle.
- Late objections and slashing (`fileLateObjection`), and a result of FORFEIT, which the watch treats like VOID.
- Liveness. The model does not show that a pass comes, only what a pass that starts does.

## Run

TLC 1.7.4, from this folder: `java -cp tla2tools.jar tlc2.TLC -config M1_merged_one_run.cfg FinalityWatch.tla`. The first line of
each `.cfg` says what to expect. A run stopped by a time limit proves nothing. `COVERS` lists the code this model mirrors: when
one of those pieces changes, the model is checked against it again.

## Results

TLC 1.7.4 with 2 workers. Every "holds" is a complete search. "Steps" is the length of the shown bug path, or the depth of the
complete search. Time is TLC's own. In a violated scenario the counts, and now and then the path, differ a little between two runs.
M: the merged code. H: a known fault of an earlier version, with its control at the base. B: the fault #6022 was opened for.
Q: #6059. N: a finding in the merged code, and its `guarded` partner that holds. G: the guarded code with every failure switched on.
S: a second close beside the watch.
The guarded scenarios ran with 1 worker. L: a limit by design. W: a witness, violated when the state it asks for is reached.

"Reached" beside a merged scenario has the same constants and must fail: a settlement is attempted on a FINAL run and the watch ends,
so the scenario above it does not pass empty. Every merged scenario also reaches a quiet pass, a close that is due, a peer to ask and
a running check, with two exceptions. In `M3a` `P1_PeersAsked` is empty, because all runs are posted in time. In `M3b` no check
runs, because the round starts after every window.

| Scenario | Result | States | Distinct | Steps | Time | Meaning |
|---|---|---|---|---|---|---|
| `M1_merged_one_run` | holds | 6,320,403 | 1,796,536 | 33 | 30 s | the merged code, one run: every order of everything that can arrive |
| `M1_reached` | violates `W_NeverPaidAndEnded` | 2,260 | 1,448 | 4 | <1 s | witness for M1: a settlement is attempted with a FINAL run and the watch ends |
| `M1h_merged_one_run_head_to_head` | holds | 6,321,683 | 1,798,453 | 33 | 31 s | the same with a 60 s window, whose watch passes its end time before the grace ends |
| `M1h_reached` | violates `W_NeverPaidAndEnded` | 2,213 | 1,423 | 4 | <1 s | witness for M1h: a settlement is attempted with a FINAL run and the watch ends |
| `M2a_merged_two_runs_from_the_end` | holds | 5,403,103 | 1,620,916 | 33 | 29 s | the merged code, two runs, closed at the round's end, run 1 posted in time |
| `M2a_reached` | violates `W_NeverPaidAndEnded` | 11,393 | 5,687 | 7 | 1 s | witness for M2a: a settlement is attempted with a FINAL run and the watch ends |
| `M2b_merged_two_runs_from_the_end` | holds | 6,728,257 | 2,025,358 | 37 | 36 s | the same, run 1 not posted, run 2 posted in time or objected |
| `M2b_reached` | violates `W_NeverPaidAndEnded` | 16,165 | 7,989 | 7 | <1 s | witness for M2b: a settlement is attempted with a FINAL run and the watch ends |
| `M2c_merged_two_runs_from_the_end` | holds | 10,535,351 | 3,247,837 | 37 | 54 s | the same, neither run posted, no close throws |
| `M2c_reached` | violates `W_NeverPaidAndEnded` | 15,460 | 7,267 | 7 | 1 s | witness for M2c: a settlement is attempted with a FINAL run and the watch ends |
| `M2d_merged_two_runs_from_the_end` | holds | 4,280,118 | 1,384,626 | 37 | 25 s | the same, run 1 objected |
| `M2d_reached` | violates `W_NeverPaidAndEnded` | 44,680 | 20,712 | 9 | 1 s | witness for M2d: a settlement is attempted with a FINAL run and the watch ends |
| `M2e_merged_two_runs_reopened` | holds | 3,583,335 | 1,194,105 | 33 | 24 s | the merged code, two runs, first closed in the re-run window, run 1 posted in time or objected |
| `M2e_reached` | violates `W_NeverPaidAndEnded` | 4,125 | 2,548 | 5 | <1 s | witness for M2e: a settlement is attempted with a FINAL run and the watch ends |
| `M2f_merged_two_runs_reopened` | holds | 7,068,767 | 2,243,689 | 32 | 42 s | the same, run 1 not posted |
| `M2f_reached` | violates `W_NeverPaidAndEnded` | 6,127 | 3,490 | 5 | 1 s | witness for M2f: a settlement is attempted with a FINAL run and the watch ends |
| `M2g_merged_two_runs_reopened` | holds | 4,180,417 | 1,393,818 | 32 | 28 s | the same, run 1 without a quorum in time |
| `M2g_reached` | violates `W_NeverPaidAndEnded` | 21,892 | 11,502 | 7 | 1 s | witness for M2g: a settlement is attempted with a FINAL run and the watch ends |
| `M2h_merged_two_runs_after_the_grace` | holds | 4,131,948 | 1,178,154 | 31 | 24 s | the merged code, two runs, first closed past the re-run window: a restarted seat |
| `M2h_reached` | violates `W_NeverPaidAndEnded` | 14,009 | 6,453 | 5 | 1 s | witness for M2h: a settlement is attempted with a FINAL run and the watch ends |
| `M3a_merged_three_runs_from_the_end` | holds | 4,393,374 | 1,274,837 | 32 | 27 s | the merged code, three runs, closed at the round's end |
| `M3a_reached` | violates `W_NeverPaidAndEnded` | 16,281 | 7,415 | 8 | <1 s | witness for M3a: a settlement is attempted with a FINAL run and the watch ends |
| `M3b_merged_three_runs_reopened` | holds | 1,367,258 | 489,838 | 42 | 12 s | the merged code, three runs, first closed after the grace |
| `M3b_reached` | violates `W_NeverPaidAndEnded` | 19,908 | 7,599 | 6 | 1 s | witness for M3b: a settlement is attempted with a FINAL run and the watch ends |
| `M3c_merged_three_runs_in_the_rerun_window` | holds | 1,752,325 | 596,835 | 36 | 14 s | the merged code, three runs, first closed in the re-run's own window |
| `M3c_reached` | violates `W_NeverPaidAndEnded` | 38,431 | 16,569 | 6 | 1 s | witness for M3c: a settlement is attempted with a FINAL run and the watch ends |
| `H1_r1_direct_final` | violates `P1_WatchStays` | 61 | 46 | 10 | <1 s | HOLD 1: one ask takes the agreed re-run and its FINAL signatures, no close, and the watch ends |
| `H2_control_base` | holds | 435 | 213 | 19 | <1 s | HOLD 2's pushed FINAL at the base, which closes on every pass |
| `H2_r2_pushed_final` | violates `P1_ClosedOnNextPass` | 522 | 346 | 16 | <1 s | HOLD 2: a FINAL is POSTed for one run while the other run's peers are asked |
| `H2_r2_shutdown_one_run` | violates `P3_PassNotRejected` | 51 | 39 | 7 | <1 s | HOLD 2, second point: the ask loop reads the store before it looks at shuttingDown |
| `H3_control_base_P7b` | holds | 20,110 | 6,125 | 20 | 1 s | HOLD 3's P7b at the base, once the watch is past its end time (as in the probe, a watch of 500 ms) |
| `H3_r3_P3_close_throws` | violates `P1_WatchStays` | 1,644 | 1,046 | 23 | <1 s | HOLD 3, P3: a close throws, then the other run takes its re-run and FINAL in one ask |
| `H3_r3_P7b_second_objection` | violates `P1_ClosedOnNextPass` | 17,735 | 5,806 | 13 | 1 s | HOLD 3, P7b: a waiting re-run turns VOID on a second objection after its own window closed |
| `H4_base_jump_to_a_rerun` | violates `P1_ClosedOnNextPass` | 171 | 132 | 5 | <1 s | HOLD 4's jump at the base, which fails too, at the objection alone: r4 did not bring the fault in |
| `H4_base_late_posting_alone` | violates `P1_PeersAsked` | 103 | 64 | 7 | <1 s | HOLD 4's late posting with no other run, at the base: never asked for either |
| `H4_control_base_beside_a_quiet_run` | holds | 846 | 534 | 26 | <1 s | HOLD 4's late posting beside a quiet run, at the base |
| `H4_r4_jump_to_a_rerun` | violates `P1_ClosedOnNextPass` | 348 | 237 | 6 | <1 s | HOLD 4: objected and re-run between two passes, the run reads the same as before |
| `H4_r4_late_posting` | violates `P1_PeersAsked` | 617 | 385 | 10 | <1 s | HOLD 4: a run posted late is not asked for, beside a quiet one |
| `H5_r5_grace_ends` | violates `P1_ClosedOnNextPass` | 6,275 | 3,124 | 10 | <1 s | found at r5: the grace ends on a waiting run whose window has closed (holdsRound) |
| `B1_base_closes_every_pass_6022` | violates `P2_QuietStaysQuiet` | 21 | 13 | 5 | <1 s | the card: a seat that first looks after the grace closes a VOID run on every pass |
| `Q1_base_check_refused_then_final` | violates `Q6059_SuspendedThenFinal` | 4,438 | 2,545 | 12 | <1 s | #6059 at the base, SUSPENDED only because an objection was being checked |
| `Q1_base_suspended_then_final_6059` | violates `Q6059_SuspendedThenFinal` | 38,020 | 19,745 | 21 | 1 s | #6059 at the base: SUSPENDED at the last close, FINAL before the next pass, the watch past its end time |
| `Q2_merged_suspended_then_final_6059` | holds | 264,942 | 102,952 | 28 | 2 s | #6059 at the merged code |
| `N1_merged_objected_rerun_closes_every_pass` | violates `P2_QuietStaysQuiet` | 11,181 | 5,530 | 12 | 1 s | finding N1: an objected run on its posted re-run runs the close on every pass past the watch's end time |
| `N2_merged_first_close_throws` | violates `P1_WatchStays` | 57 | 40 | 3 | <1 s | finding N2: the round's first close throws, no watch starts |
| `N2_guarded_first_close_throws` | holds | 269,529 | 92,884 | 29 | 8 s | the same constants at the guarded code: the watch starts, or the close runs again from its start |
| `N2_guarded_reached` | violates `W_NeverPaidAfterAThrow` | 3,850 | 1,924 | 9 | 1 s | witness for it: a settlement is attempted on a FINAL run after a close or a pass threw |
| `N3_merged_any_read_after_shutdown` | violates `P3_NoReadAfterShutdown` | 16 | 14 | 2 | <1 s | property 3 to the letter: the step that was awaiting reads the store once more, inside a try |
| `N3_merged_shutdown_one_run` | holds | 1,247,647 | 715,562 | 33 | 7 s | with one run the merged code's pass is never rejected |
| `N3_merged_shutdown_rejects_the_pass` | violates `P3_PassNotRejected` | 48 | 37 | 5 | <1 s | finding N3: closed while a pass awaits one run, the next run's decidedHere() reads the store outside a try |
| `N3_guarded_shutdown_two_runs` | holds | 80 | 66 | 12 | <1 s | the same at the guarded code: `shuttingDown` is read after every await |
| `N4_base_store_error_in_the_pass` | violates `P1_WatchStays` | 126 | 90 | 4 | <1 s | finding N4 at the base |
| `N4_merged_store_error_in_the_pass` | violates `P1_WatchStays` | 108 | 76 | 4 | <1 s | finding N4: a store read fails in the pass itself, outside every try: the pass rejects and the watch ends |
| `N4_guarded_store_error_in_the_pass` | holds | 228,370 | 74,351 | 27 | 3 s | the same constants at the guarded code: the next pass comes |
| `N4_guarded_reached` | violates `W_NeverPaidAfterAThrow` | 8,189 | 3,701 | 11 | 1 s | witness for it: a settlement is attempted on a FINAL run after a close or a pass threw |
| `G1_guarded_one_run` | holds | 12,917,332 | 5,361,373 | 35 | 156 s | the guarded code, one run: any close throws, any read of a pass fails, the server may be closed |
| `G1_reached` | violates `W_NeverPaidAfterAThrow` | 40,953 | 21,195 | 7 | 1 s | witness for G1: a settlement is attempted on a FINAL run after a close or a pass threw |
| `G2_guarded_two_runs` | holds | 11,133,507 | 2,471,121 | 37 | 143 s | the guarded code, two runs, closed at the round's end: any close throws, any read of a pass fails |
| `G2_reached` | violates `W_NeverPaidAfterAThrow` | 141,796 | 51,723 | 10 | 2 s | witness for G2: a settlement is attempted on a FINAL run after a close or a pass threw |
| `S1_guarded_timer_without_its_entry` | violates `P4_ProcessLives` | 1,079 | 590 | 6 | <1 s | a second close waits beside the watch, whose close returns or is left: the timer finds no entry, and the process ends |
| `S1_owned_second_close` | holds | 1,478,500 | 633,659 | 30 | 15 s | the same constants: each close that threw has an entry of its own |
| `S1_owned_reached` | violates `W_NeverAgainAfterTheWatch` | 715 | 420 | 6 | <1 s | witness for S1: the second close runs again after the watch's own close returned or was left |
| `S2_guarded_second_close_forgotten` | violates `P4_SecondRunsAgain` | 376 | 225 | 5 | <1 s | the watch's close takes the second close's entry with it |
| `S3_guarded_watch_held_by_the_other` | violates `P4_WatchNotHeld` | 70 | 54 | 4 | <1 s | a second close that threw holds back a watch whose own close returned |
| `L1_merged_not_quiet_by_design` | violates `P2_Literal` | 72 | 57 | 3 | <1 s | by design: a SUSPENDED or unposted run closes on every pass |
| `W1_witness_settled_after_late_rerun` | violates `W_NeverSettledOnLateRerun` | 111 | 75 | 12 | <1 s | expected: a round settles on a re-run that arrived after the grace |
| `W2_witness_quiet` | violates `W_NeverQuiet` | 33 | 20 | 7 | <1 s | expected: a pass over a quiet round asks the peers and runs no close |
| `W3_witness_check_refused` | violates `W_NeverRefusedAgain` | 384 | 264 | 6 | <1 s | expected: a run a close listed SUSPENDED for a running check blocks the settlement again once the check refused it |
