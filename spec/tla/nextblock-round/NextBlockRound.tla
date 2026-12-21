-------------------------- MODULE NextBlockRound --------------------------
(***************************************************************************)
(* One paid Next Block entry in a hosted late-join round, from the PLAY    *)
(* tap to the settlement.  One time unit is 5 s.  Every action names the   *)
(* function it mirrors; file:line is given in README.md.                   *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  N, Q,            \* seats of the round, receipts / signatures needed
  Start,           \* absolute time of the round's start
  Lead,            \* join lead: 1 = the old 3 s rule, 6 = HOSTED_JOIN_LEAD_MS
  Window, Grace,   \* START_DEADLINE_TICKS, DOOR_GRACE_MS
  LagBound,        \* MARK_LAG_TICKS + START_DEADLINE_TICKS
  LastEntry,       \* LATE_JOIN_LAST_ENTRY_MS
  OfferUntil,      \* entryOpenUntilMs: the page's own cutoff for a tap
  RunEnd,          \* the round's last tick (BLOCK_TICKS)
  EndAfter,        \* roundEndMs - startTimeMs
  WindowAfter,     \* the result window (scaled down: only its order matters)
  LockTimes,       \* tap -> stake lock made
  AcceptTimes,     \* lock made -> guardians accepted it
  HandTimes,       \* entry in -> the page leaves for the hoster
  FileTimes,       \* tap -> all files of the round are loaded (v15: before any stake)
  Loads,           \* navigation -> the game can record its first tick
  Loads2,          \* the same at the next hoster after a failover
  LoadsR,          \* the same after a reload of the tab
  LockWait,        \* how long the page waits for Q seats to hold the lock
  BackTime,        \* how long a hoster of the fault "stopback" is gone
  Detect,          \* hoster silent -> the tab has left for the next rank
  HandoverWaits,   \* TRUE: the page waits for Q seats to hold the lock
  ProbeAll,        \* TRUE: runBegunOf - every seat asked, nothing begins before Q of them answered
  KeptReload,      \* TRUE: the tab keeps the handoff, a reload loads the game again at the same hoster
  FirstTap,        \* earliest tap considered
  MaxFaults,       \* fault budget of one behaviour
  FaultKinds,      \* subset of the kinds below
  Alike,           \* TRUE: seats in one state stand for one another (only without hoster faults)
  StallTimes, RestartTime, BlindTime,
  FileRule,        \* a file of a running game: "move" = 3 s at the hoster, then the tab moves; "anyseat" = the round's other seats are asked,
                   \* 30 s to the last byte; "bytes" = the same, but only silence counts, no limit while bytes come
  FileMost,        \* "anyseat": how long all of them have for the whole file; "bytes": every seat asked, then 30 s of silence
  LateHeads,       \* does the hoster answer the last ask in 3 s on a slow link: {FALSE} yes, {TRUE} no
  DoorRule,        \* "off" = the model ends at the signed result; the seats' transcript door: "raw" = hash of the bytes, "name" = the rule of the round
  PostBy, RerunAfter   \* scaled: the transcript's deadline after the end; the re-run window

Seats == 1..N
INF   == 1000
FinalAt == Start + EndAfter + WindowAfter
RerunBy == FinalAt + RerunAfter
Done  == IF DoorRule = "off" THEN FinalAt + 1 ELSE RerunBy + 1
Max2(a, b) == IF a > b THEN a ELSE b
None  == -1

VARIABLES
  now,
  pc,        \* idle locking page loading run ended stuck refused
  timer,     \* absolute time of the client's next step
  J,         \* join tick, in units after the start
  tEntry,    \* when the entry went out
  tAccept,   \* when the guardians accept the lock
  hoster,
  pos,       \* round tick of the run the page is playing
  marked,    \* last time unit in which the page took its mark
  forked,    \* the page plays a second run on an entry that has one
  delivered, \* the run's final mark was carried
  entry, stake, void, first, mark, eq, res, nq,   \* per seat, all in its store
  down, blind, link,                              \* per seat: until when
  budget, faulted,
  ask,       \* a file nobody gives whole: when the shell gives up on the seats
  post, fin  \* per seat: its posting of the transcript; its last word on the run

client == <<pc, timer, J, tEntry, tAccept, hoster, pos, marked, forked, delivered>>
store  == <<entry, stake, void, first, mark, eq, res, nq>>
net    == <<down, blind, link>>
vars   == <<now, client, store, net, budget, faulted, ask, post, fin>>
endv   == <<ask, post, fin>>

Up(s)     == now >= down[s]                  \* answers its peers, runs its sweeps
Reach(s)  == Up(s) /\ now >= link[s]         \* and answers this player
Sees(s)   == Up(s) /\ now >= blind[s]        \* and has the round's beacon again
DoorAt    == Start + J + Window + Grace
Count(P(_)) == Cardinality({s \in Seats : P(s)})
\* These steps write only their own seat's cells and never disable one another, so one order of
\* them stands for all: the lowest seat first.  Door sweeps are NOT ordered (they race the mark).
Least(s, P(_)) == P(s) /\ \A o \in 1..(s - 1) : ~P(o)

Init ==
  /\ now = FirstTap /\ pc = "idle" /\ timer = 0 /\ J = 0 /\ tEntry = None /\ tAccept = None
  /\ hoster = 0 /\ pos = 0 /\ marked = None /\ forked = FALSE /\ delivered = FALSE
  /\ entry = [s \in Seats |-> FALSE] /\ stake = [s \in Seats |-> None]
  /\ void  = [s \in Seats |-> FALSE] /\ first = [s \in Seats |-> FALSE]
  /\ mark  = [s \in Seats |-> None]  /\ eq = [s \in Seats |-> FALSE]
  /\ res   = [s \in Seats |-> "none"] /\ nq = [s \in Seats |-> "none"]
  /\ down  = [s \in Seats |-> 0] /\ blind = [s \in Seats |-> 0] /\ link = [s \in Seats |-> 0]
  /\ budget = MaxFaults /\ faulted = {}
  /\ ask = None /\ post = [s \in Seats |-> None] /\ fin = [s \in Seats |-> "none"]

---------------------------------------------------------------------------
\* Without a hoster fault a seat's rank matters to nothing after the hand-over, so of the seats 2..N
\* in one state the lowest acts first.
Twin(o, s) == /\ entry[o] = entry[s] /\ stake[o] = stake[s] /\ void[o] = void[s] /\ first[o] = first[s]
              /\ mark[o] = mark[s] /\ res[o] = res[s] /\ down[o] = down[s] /\ blind[o] = blind[s] /\ link[o] = link[s]
Turn(s) == Alike => \A o \in 2..(s - 1) : ~Twin(o, s)
(* THE PLAYER'S PAGE *)

\* index.html PLAY; late-join.js entryOpenUntilMs
Tap(d) ==
  /\ pc = "idle" /\ now <= Start + OfferUntil
  /\ pc' = "files" /\ timer' = now + d
  /\ UNCHANGED <<now, J, tEntry, tAccept, hoster, pos, marked, forked, delivered, store, net, budget, faulted>>

\* game-prefetch.js loadRound, index.html "THE GAME FIRST, THEN THE STAKE": no stake before every file is here; a round
\* that can no longer be offered by then is left without one
FilesDue == pc = "files" /\ now >= timer
FilesIn(d) ==
  /\ FilesDue
  /\ IF now <= Start + OfferUntil THEN pc' = "locking" /\ timer' = now + d ELSE pc' = "nextround" /\ timer' = timer
  /\ UNCHANGED <<now, J, tEntry, tAccept, hoster, pos, marked, forked, delivered, store, net, budget, faulted>>

\* index.html lateJoinTick(.., HOSTED_JOIN_LEAD_MS) then ARENA_HOSTED_GO -> client.js join;
\* round.js enter: a new entry is refused from start + 37 s
EnterDue == pc = "locking" /\ now >= timer
Enter(a, h) ==
  /\ EnterDue
  /\ IF now >= Start + LastEntry \/ ~\E s \in Seats : Reach(s)
     THEN /\ pc' = "refused"
          /\ UNCHANGED <<timer, J, tEntry, tAccept, entry>>
     ELSE /\ pc' = "page"
          /\ J' = Max2(0, now - Start + Lead)
          /\ tEntry' = now /\ tAccept' = now + a /\ timer' = now + h
          /\ entry' = [s \in Seats |-> Reach(s)]
  /\ UNCHANGED <<now, hoster, pos, marked, forked, delivered, stake, void, first, mark, eq, res, nq, net, budget, faulted>>

\* entry-relay.js: a seat hands a client's entry on, through the same door
RelayEntryDue(s) == ~entry[s] /\ Up(s) /\ now < Start + LastEntry
                    /\ \E o \in Seats : entry[o] /\ Up(o)
RelayEntry(s) ==
  /\ Least(s, RelayEntryDue) /\ entry' = [entry EXCEPT ![s] = TRUE]
  /\ UNCHANGED <<now, client, stake, void, first, mark, eq, res, nq, net, budget, faulted>>

\* client.js #handLocksUntilTaken (only while the login page is open), entry-relay.js for the
\* rest; round.js putStakeSeen + #lateStakeVoid
LockDue(s) ==
  /\ entry[s] /\ stake[s] = None /\ res[s] = "none"
  /\ \/ pc \in {"page", "gaveup"} /\ now >= tAccept /\ now < tEntry + 24 /\ Reach(s)   \* LOCK_HAND_MS
     \/ Up(s) /\ \E o \in Seats : stake[o] # None /\ Up(o)
TakeLock(s) ==
  /\ Least(s, LockDue)
  /\ stake' = [stake EXCEPT ![s] = now]
  /\ void'  = [void EXCEPT ![s] = now > Start + J + Window]
  /\ UNCHANGED <<now, client, entry, first, mark, eq, res, nq, net, budget, faulted>>

\* index.html ARENA_HANDOFF / handoff.js handoffPickHoster: the first rank that answers
FirstRank(from) ==
  LET ok == {s \in Seats : s >= from /\ Reach(s)}
  IN IF ok = {} THEN 0 ELSE CHOOSE s \in ok : \A o \in ok : s <= o
LeaveDue == /\ pc = "page" /\ now >= timer
            /\ HandoverWaits => Count(LAMBDA s : stake[s] # None) >= Q
\* index.html ARENA_HOSTED_GO: "the round's seats did not take this entry's stake lock" - the entry is in, the page stays
GiveUpDue == pc = "page" /\ now >= tEntry + LockWait /\ ~LeaveDue
GiveUp == /\ GiveUpDue /\ pc' = "gaveup"
          /\ UNCHANGED <<now, timer, J, tEntry, tAccept, hoster, pos, marked, forked, delivered, store, net, budget, faulted>>
Leave(l) ==
  /\ LeaveDue
  /\ hoster' = FirstRank(1)
  /\ pc' = IF FirstRank(1) = 0 THEN "stuck" ELSE "loading"
  /\ timer' = now + l
  /\ UNCHANGED <<now, J, tEntry, tAccept, pos, marked, forked, delivered, store, net, budget, faulted>>

\* shell.js boot: GET /transcript at seats[0] only -> ARENA_RESUME or not; arena.jslib net.opened
HasRun  == \E s \in Seats : mark[s] # None
Probed  == IF ProbeAll THEN \E s \in Seats : Reach(s) /\ mark[s] # None
                       ELSE Reach(1) /\ mark[1] # None
Longest == LET m == {mark[s] : s \in {x \in Seats : Reach(x)}}
           IN CHOOSE x \in m : \A y \in m : y <= x
BootDue == /\ pc = "loading" /\ now >= timer /\ now >= Start
           /\ ProbeAll => Cardinality({s \in Seats : Reach(s)}) >= Q
Boot ==
  /\ BootDue
  /\ pc' = "run" /\ marked' = None
  /\ IF Probed THEN pos' = Max2(Longest, J) /\ forked' = forked
               ELSE pos' = J /\ forked' = (forked \/ HasRun)
  /\ UNCHANGED <<now, timer, J, tEntry, tAccept, hoster, delivered, store, net, budget, faulted>>

\* client.js drain + markNow + mark; round.js checkpoint: stake seen, no Void, no own result,
\* two marks at one tick, #markLag
Lag    == (now - Start) - pos
Takers == {s \in Seats : Reach(s) /\ entry[s] /\ stake[s] # None /\ ~void[s]
                          /\ res[s] = "none" /\ Lag <= LagBound}
Holds  == {s \in Seats : Reach(s) /\ entry[s] /\ stake[s] # None}
MarkDue == pc = "run" /\ marked < now
Mark ==
  /\ MarkDue /\ marked' = now
  /\ IF forked
     THEN /\ eq' = [s \in Seats |-> eq[s] \/ (Cardinality(Holds) >= Q /\ s \in Holds /\ mark[s] # None /\ mark[s] >= pos)]
          /\ UNCHANGED <<first, mark, delivered>>
     ELSE /\ eq' = eq
          /\ IF Cardinality(Takers) >= Q
             THEN /\ first' = [s \in Seats |-> first[s] \/ s \in Takers]
                  /\ mark'  = [s \in Seats |-> IF s \in Takers THEN pos ELSE mark[s]]
                  /\ delivered' = (delivered \/ pos >= RunEnd)
             ELSE UNCHANGED <<first, mark, delivered>>
  /\ pc' = IF pos >= RunEnd THEN "ended" ELSE pc
  /\ UNCHANGED <<now, timer, J, tEntry, tAccept, hoster, pos, forked, entry, stake, void, res, nq, net, budget, faulted>>

---------------------------------------------------------------------------
(* THE SEATS *)

\* server.js doorSweep -> verify.js #retryClose / #kept / #neverStarted: no first mark here, every
\* other seat answered and none holds a receipt.  The sweep runs every 5 s.
DoorOk(s) ==
  /\ now >= DoorAt /\ tEntry # None /\ now < Start + EndAfter
  /\ Sees(s) /\ entry[s] /\ stake[s] # None /\ ~void[s] /\ ~first[s] /\ res[s] = "none"
  /\ \A o \in Seats \ {s} : Up(o) /\ ~first[o]
Door(s) ==
  /\ DoorOk(s) /\ Turn(s) /\ res' = [res EXCEPT ![s] = "FORFEIT"]
  /\ UNCHANGED <<now, client, entry, stake, void, first, mark, eq, nq, net, budget, faulted>>

\* server.js close sweep -> verify.js #kept
CloseOk(s) ==
  /\ now >= Start + EndAfter /\ now < Start + EndAfter + WindowAfter
  /\ Sees(s) /\ entry[s] /\ ~void[s] /\ res[s] = "none"
  /\ \/ first[s]
     \/ \A o \in Seats \ {s} : Up(o) /\ ~first[o]
Close(s) ==
  /\ Least(s, CloseOk)
  /\ res' = [res EXCEPT ![s] =
       IF ~first[s] THEN "FORFEIT"
       ELSE IF \E o \in Seats : eq[o] /\ Up(o) THEN "FORFEIT"        \* #forkFromPeers, provenFork
       ELSE IF delivered THEN "PLAYED" ELSE "FAILED"]
  /\ UNCHANGED <<now, client, entry, stake, void, first, mark, eq, nq, net, budget, faulted>>

\* verify.js #unretrievedPastWindow / #noQuorum / shortPastWindow
PastOk(s) == /\ now >= Start + EndAfter + WindowAfter
             /\ Up(s) /\ entry[s] /\ res[s] = "none" /\ nq[s] = "none"
Past(s) ==
  /\ Least(s, PastOk)
  /\ nq' = [nq EXCEPT ![s] = IF \E o \in Seats : eq[o] /\ Up(o) THEN "FORFEIT" ELSE "VOID"]
  /\ UNCHANGED <<now, client, entry, stake, void, first, mark, eq, res, net, budget, faulted>>

---------------------------------------------------------------------------
(* THE END OF THE ROUND: from the signed result to FINAL or VOID.  No objection and no fork evidence is modelled here. *)

Agreed == \E o \in {"PLAYED", "FAILED", "FORFEIT"} : Cardinality({s \in Seats : res[s] = o}) >= Q
Marks  == \E s \in Seats : first[s]          \* the agreed run's transcript holds marks
\* server.js PUT /transcript/<hash>, relay.js read-back, verify.js #transcriptNamed: from protocol 40 a transcript's name leaves out
\* the marks' signatures; a door that hashes the bytes refuses every transcript that holds a mark
DoorKeeps == DoorRule = "name" \/ ~Marks
\* verify.js publish: a seat posts once a relay (a seat of the round that holds the entry) kept the transcript and gave it back
PostOk(s) == /\ DoorRule # "off" /\ now >= Start + EndAfter /\ now < RerunBy /\ Agreed
             /\ Up(s) /\ entry[s] /\ post[s] = None /\ DoorKeeps /\ \E r \in Seats : Up(r) /\ entry[r]
Post(s) == /\ Least(s, PostOk) /\ post' = [post EXCEPT ![s] = now]
           /\ UNCHANGED <<now, client, store, net, budget, faulted, ask, fin>>
PostedBy(t) == Cardinality({s \in Seats : post[s] # None /\ post[s] < t}) >= Q
\* finality.js: five postings in time -> the seat signs FINAL from final_after; short of them the entry goes to the re-run window,
\* and with still no five postings at its end it is VOID
FinalOk == \/ now >= FinalAt /\ PostedBy(Start + EndAfter + PostBy)
           \/ now >= RerunBy /\ PostedBy(RerunBy)
WordOk(s) == /\ DoorRule # "off" /\ Up(s) /\ entry[s] /\ fin[s] = "none" /\ Agreed /\ (FinalOk \/ now >= RerunBy)
LastWord(s) == /\ Least(s, WordOk) /\ fin' = [fin EXCEPT ![s] = IF FinalOk THEN "FINAL" ELSE "VOID"]
               /\ UNCHANGED <<now, client, store, net, budget, faulted, ask, post>>

---------------------------------------------------------------------------
(* FAULTS, each a member of FaultKinds, at most MaxFaults in one behaviour *)

Spend(k) == /\ budget > 0 /\ k \in FaultKinds /\ now < Start + EndAfter
            /\ budget' = budget - 1 /\ faulted' = faulted \cup {k}

GameUp == pc = "run" \/ (pc = "loading" /\ now >= timer)

\* handoff.js handoffHosterFetch -> handoffFailover: the ranks AFTER this hoster
MoveOn(l) ==
  LET nx == {s \in Seats : s > hoster /\ Reach(s)}
      h  == IF nx = {} THEN 0 ELSE CHOOSE s \in nx : \A o \in nx : s <= o
  IN /\ hoster' = h
     /\ pc' = IF h = 0 THEN "stuck" ELSE "loading"
     /\ timer' = now + Detect + l
     /\ UNCHANGED <<now, J, tEntry, tAccept, pos, marked, forked, delivered, store>>

Stay == UNCHANGED <<now, client, store>>
\* shell.js fromHoster -> anySeatFile: a running game's file comes from any seat of the round that answers; the game does not
\* wait for it (ModelStreamer.cs), so the run goes on.  When no other seat answers, the shell gives up after FileMost.
FileMissed(l, gone) ==
  IF FileRule = "move" THEN MoveOn(l) /\ ask' = ask
  ELSE /\ Stay
       /\ ask' = IF ask = None /\ ~\E o \in Seats \ gone : Reach(o) THEN now + FileMost ELSE ask

\* the hoster misses one 3 s answer; its seat goes on
HosterBlip(l) == /\ Spend("blip") /\ GameUp /\ FileMissed(l, {hoster}) /\ UNCHANGED <<net, post, fin>>
\* the hoster's machine is gone for good, seat included
HosterStop(l) ==
  /\ Spend("stop") /\ hoster # 0 /\ down' = [down EXCEPT ![hoster] = INF]
  /\ UNCHANGED <<blind, link, post, fin>>
  /\ IF GameUp THEN FileMissed(l, {hoster})
     ELSE \* before the game is up its files are asked without a failover: shell.js fromHoster, `stop`
          /\ pc = "loading" /\ pc' = "stuck"
          /\ UNCHANGED <<now, timer, J, tEntry, tAccept, hoster, pos, marked, forked, delivered, store, ask>>
\* the hoster, seat included, is silent for a while just when the running game asks it for a file
HosterStall(l, k) ==
  /\ Spend("hstall") /\ GameUp /\ Up(hoster) /\ down' = [down EXCEPT ![hoster] = now + k]
  /\ UNCHANGED <<blind, link, post, fin>> /\ FileMissed(l, {hoster})
\* a big file on a slow link, every seat well.  Old rule: the 3 s end at the answer's headers, the tab stays unless those are late.
\* "anyseat": the 30 s end at the last byte, up to seven downloads share the link, and nobody gives the file whole.
\* "bytes": bytes come, so the seats are never given up and the hoster is not asked again
SlowFile(l) ==
  /\ Spend("slowfile") /\ GameUp /\ UNCHANGED <<net, post, fin>>
  /\ IF FileRule \in {"move", "bytes"} THEN Stay /\ ask' = ask ELSE Stay /\ ask' = IF ask = None THEN now + FileMost ELSE ask
\* shell.js moveOn -> handoffHosterFetch: the hoster is asked once more, 3 s to the headers; no answer moves the tab, and with no
\* later rank nothing is navigated and the game goes on
AskDue == ask # None /\ now >= ask
AskOver(l, late) ==
  /\ AskDue /\ ask' = None /\ UNCHANGED <<net, post, fin, budget, faulted>>
  /\ IF GameUp /\ (late \/ ~Reach(hoster)) /\ \E s \in Seats : s > hoster /\ Reach(s) THEN MoveOn(l) ELSE Stay
\* the hoster's machine is gone for BackTime and comes back; before the game is up the shell stops, as above
HosterStopBack(l) ==
  /\ Spend("stopback") /\ hoster # 0 /\ Up(hoster) /\ down' = [down EXCEPT ![hoster] = now + BackTime]
  /\ UNCHANGED <<blind, link>>
  /\ IF GameUp THEN MoveOn(l)
     ELSE /\ pc = "loading" /\ pc' = "stuck"
          /\ UNCHANGED <<now, timer, J, tEntry, tAccept, hoster, pos, marked, forked, delivered, store>>
\* the hoster's web door does not answer while the game loads; its seat goes on
DoorSilent ==
  /\ Spend("doorload") /\ pc = "loading" /\ ~GameUp /\ pc' = "stuck"
  /\ UNCHANGED <<now, timer, J, tEntry, tAccept, hoster, pos, marked, forked, delivered, store, net>>
\* the player reloads the hosted tab: shell.js replaceState took the handoff out of the address
Reload(l) ==
  /\ Spend("reload") /\ GameUp /\ UNCHANGED net
  /\ IF KeptReload /\ Reach(hoster)
     THEN /\ pc' = "loading" /\ timer' = now + l
          /\ UNCHANGED <<now, J, tEntry, tAccept, hoster, pos, marked, forked, delivered, store>>
     ELSE /\ pc' = "stuck"
          /\ UNCHANGED <<now, timer, J, tEntry, tAccept, hoster, pos, marked, forked, delivered, store>>
Stall(s, k) ==
  /\ Spend("stall") /\ Up(s) /\ Turn(s) /\ down' = [down EXCEPT ![s] = now + k]
  /\ UNCHANGED <<now, client, store, blind, link>>
\* a restart keeps the store; the chain view (beacon) comes back later
Restart(s) ==
  /\ Spend("restart") /\ Up(s) /\ Turn(s) /\ down' = [down EXCEPT ![s] = now + RestartTime]
  /\ blind' = [blind EXCEPT ![s] = now + RestartTime + BlindTime]
  /\ UNCHANGED <<now, client, store, link>>
\* the player's messages to one seat are lost or held; the client sends them again
Link(s, k) ==
  /\ Spend("link") /\ Reach(s) /\ Turn(s) /\ link' = [link EXCEPT ![s] = now + k]
  /\ UNCHANGED <<now, client, store, down, blind>>

---------------------------------------------------------------------------
\* Time moves only when nothing due is left undone.  A door sweep may run in the unit its door
\* opens and has run by the end of the next one.
Urgent ==
  \/ AskDue \/ FilesDue \/ GiveUpDue \/ EnterDue \/ LeaveDue \/ BootDue \/ MarkDue
  \/ \E s \in Seats : \/ RelayEntryDue(s) \/ LockDue(s) \/ CloseOk(s) \/ PastOk(s) \/ PostOk(s) \/ WordOk(s)
                      \/ DoorOk(s) /\ now > DoorAt
Tick ==
  /\ now < Done /\ ~Urgent /\ now' = now + 1
  /\ pos' = IF pc = "run" THEN pos + 1 ELSE pos
  /\ UNCHANGED <<pc, timer, J, tEntry, tAccept, hoster, marked, forked, delivered, store, net, budget, faulted>>

Entry ==
  \/ \E d \in FileTimes : Tap(d)
  \/ \E d \in LockTimes : FilesIn(d)
  \/ GiveUp \/ DoorSilent
  \/ \E a \in AcceptTimes, h \in HandTimes : Enter(a, h)
  \/ \E l \in Loads : Leave(l)
  \/ \E l \in Loads2 : HosterStopBack(l)
  \/ \E l \in LoadsR : Reload(l)
  \/ Boot \/ Mark
  \/ \E s \in Seats : RelayEntry(s) \/ TakeLock(s) \/ Door(s) \/ Close(s) \/ Past(s) \/ Restart(s)
  \/ \E s \in Seats, k \in StallTimes : Stall(s, k) \/ Link(s, k)
  \/ Tick
Next ==
  \/ Entry /\ UNCHANGED endv
  \/ \E l \in Loads2 : HosterBlip(l) \/ HosterStop(l) \/ SlowFile(l) \/ \E k \in StallTimes : HosterStall(l, k)
  \/ \E l \in Loads2, late \in LateHeads : AskOver(l, late)
  \/ \E s \in Seats : Post(s) \/ LastWord(s)
Spec == Init /\ [][Next]_vars

---------------------------------------------------------------------------
(* PROPERTIES.  The modelled player always follows the protocol. *)

Signed(o)  == Cardinality({s \in Seats : res[s] = o}) >= Q
Outcomes   == {"PLAYED", "FAILED", "FORFEIT"}
NoQuorumForfeit == Cardinality({s \in Seats : nq[s] = "FORFEIT" \/ res[s] = "FORFEIT"}) >= Q
Over       == now = Done /\ ~Urgent
Counted    == Cardinality({s \in Seats : stake[s] # None}) >= Q
Taken      == Counted /\ (Signed("FORFEIT") \/ Signed("FAILED") \/ NoQuorumForfeit)

TypeOK == /\ now \in 0..Done /\ budget \in 0..MaxFaults
          /\ pc \in {"idle","files","nextround","gaveup","locking","page","loading","run","ended","stuck","refused"}
\* no two different threshold-signed results
OneResult == \A a, b \in Outcomes : Signed(a) /\ Signed(b) => a = b
\* no entry both played and forfeited
NotBoth   == ~(Cardinality({s \in Seats : first[s]}) >= Q /\ Signed("FORFEIT"))
\* a stake is never taken from a player who then cannot play: played or refunded
HonestNeverLoses == Over => ~Taken
\* with no fault, an entry the seats took is a played run
EntryIsPlayed == Over /\ tEntry # None /\ faulted = {} => Signed("PLAYED")
\* an entry whose first mark the committee carried, played to its end, is signed as played
StartedIsPlayed == Over /\ Cardinality({s \in Seats : first[s]}) >= Q /\ pc = "ended" => Signed("PLAYED")
\* a run the committee took a first mark of never ends FORFEIT, however late the tab came back
StartedNeverForfeit == Over /\ Cardinality({s \in Seats : first[s]}) >= Q => ~Signed("FORFEIT") /\ ~NoQuorumForfeit
\* no stake lock is made for an entry the seats then refuse as too late (it comes back only at its expiry)
LockIsEntered == Over /\ faulted = {} => pc # "refused"
\* v15: no stake for a round whose files were not all here
NoStakeUnloaded == pc \in {"files", "nextround"} => tEntry = None /\ \A s \in Seats : stake[s] = None
\* every accepted stake ends in a result or a return: every seat that holds the entry has spoken
StakeEnds == Over => \A s \in Seats : entry[s] /\ Up(s) => res[s] # "none" \/ nq[s] # "none"
\* the end of the round
Ends(e) == Cardinality({s \in Seats : fin[s] = e}) >= Q
PlayedIsFinal == Over /\ Signed("PLAYED") => Ends("FINAL")
\* the old door: not one played run escapes VOID
PlayedIsVoid  == Over /\ Signed("PLAYED") => Ends("VOID")
\* a result about a run without a mark passes either door
UnplayedIsFinal == Over /\ Signed("FORFEIT") /\ ~Marks => Ends("FINAL")
FinalOrVoid == ~(Ends("FINAL") /\ \E s \in Seats : fin[s] = "VOID")
NeverForfeit == Over => ~Signed("FORFEIT") /\ ~NoQuorumForfeit
\* a running game's tab never leaves its hoster
NeverMoves == hoster \in {0, 1}
\* reachability, each expected violated: a played run although a seat failed; a counted stake that nobody signed for
WitnessPlayed   == ~(Over /\ faulted # {} /\ Signed("PLAYED"))
WitnessReturned == ~(Over /\ Counted /\ ~Taken /\ ~Signed("PLAYED"))
===========================================================================
