---------------------------- MODULE SlashLosses ----------------------------
\* Several signers read how a round settled off its seats, build a slash's payout table and sign it (kanban #6109). README.md says what is
\* left out and which code each action is.
EXTENDS Naturals, FiniteSets

CONSTANTS
  Honest, Dishonest,   \* the round's seats
  Signers,
  Fakes,               \* made-up entries, any dishonest seat may list any of them
  Rule,                \* "union" (before #6109), "answered" (a majority of the answers), "round" (a majority of the seats, the rest left out),
                       \* "r1" (4f509cce4e: with all unsure entries or with none), "roundmemory" (the code, remembering the round),
                       \* "allornone" (9e592ed0fe: a run or the proof's rows make it wait, the rest with all or with none), "code"
  Lacks,               \* honest seats that lack the real entry at the start
  Late,                \* a lacking seat may still get it
  Played,              \* five seats signed the real entry's run, and whoever lists the entry shows them
  FinalAtStart,        \* the entry has its FINAL signatures, and whoever lists it shows them
  FinalLate,           \* or they may still arrive
  FakeRun,             \* the made-up entries carry the real entry's signed run
  Named,               \* the proof's rows name the entries' player, so every entry of that player weighs, with a run or without
  Matters,             \* an entry with no run turns the table into another one (a forfeit's), however many there are
  Hiders,              \* made-up entries that give, beside any other, the table there is with no entry (the lost player's first one, of the same stake)
  Gain, Dilute,        \* the harmed player's loss is Gain with the real entry, less Dilute for each made-up one, never under 0
  Loser,               \* the real entry's stake lock must be gone before a table is signed
  Outages              \* how often an honest seat goes down

VARIABLES
  holds,    \* honest seats that hold the real entry
  up,       \* honest seats that answer
  outages,
  final,    \* the real entry has its FINAL signatures
  lock,     \* "held" or "gone": the real entry's stake lock
  heard,    \* [signer -> [seat -> what it answered in this pass]]
  kept,     \* [signer -> it remembers the round's locks as gone]
  signed    \* [signer -> tables it signed]: a signature given is served for good

env == <<holds, up, outages, final, lock>>
vars == <<env, heard, kept, signed>>

Seats == Honest \cup Dishonest
Entries == {"real"} \cup Fakes
NotAsked == {"not asked"}
Silent == {"silent"}
Answers == SUBSET Entries
Majority == Cardinality(Seats) \div 2 + 1

Init ==
  /\ holds = Honest \ Lacks
  /\ up = Honest
  /\ outages = 0
  /\ final = FinalAtStart
  /\ lock = IF Loser THEN "held" ELSE "gone"
  /\ heard = [s \in Signers |-> [k \in Seats |-> NotAsked]]
  /\ kept = [s \in Signers |-> FALSE]
  /\ signed = [s \in Signers |-> {}]

\* ---- the round
GetsEntry(h) == Late /\ h \notin holds /\ holds' = holds \cup {h} /\ UNCHANGED <<up, outages, final, lock, heard, kept, signed>>
Down(h) == h \in up /\ outages < Outages /\ up' = up \ {h} /\ outages' = outages + 1 /\ UNCHANGED <<holds, final, lock, heard, kept, signed>>
Up(h) == h \notin up /\ up' = up \cup {h} /\ UNCHANGED <<holds, outages, final, lock, heard, kept, signed>>
FinalArrives == FinalLate /\ ~final /\ final' = TRUE /\ UNCHANGED <<holds, up, outages, lock, heard, kept, signed>>
LockGone == lock = "held" /\ lock' = "gone" /\ UNCHANGED <<holds, up, outages, final, heard, kept, signed>>

\* ---- a signer's pass: one GET /audit-run a seat, each answered at its own time
HonestAnswer(h) == IF h \notin up THEN Silent ELSE IF h \in holds THEN {"real"} ELSE {}
Ask(s, k) ==
  /\ heard[s][k] = NotAsked
  /\ \E a \in (IF k \in Honest THEN {HonestAnswer(k)} ELSE Answers \cup {Silent}) : heard' = [heard EXCEPT ![s][k] = a]
  /\ UNCHANGED <<env, kept, signed>>

Complete(s) == \A k \in Seats : heard[s][k] # NotAsked
Answered(s) == {k \in Seats : heard[s][k] \in Answers}
Listing(s, e) == {k \in Answered(s) : e \in heard[s][k]}
Yes(s, e) == Cardinality(Listing(s, e))
No(s, e) == Cardinality(Answered(s)) - Yes(s, e)
Heard(s) == IF Rule \in {"union", "answered"} THEN Answered(s) # {} ELSE Cardinality(Answered(s)) >= Majority

Counted(s) == {e \in Entries : Yes(s, e) > 0 /\
  CASE Rule = "union" -> TRUE
    [] Rule = "answered" -> Yes(s, e) > No(s, e)
    [] OTHER -> Yes(s, e) >= Majority \/ (Rule # "round" /\ e = "real" /\ final)}
Unsure(s) == {e \in Entries : Yes(s, e) > 0} \ Counted(s)
Undecided(s) == {e \in Unsure(s) : No(s, e) < Majority}

\* the run goes with an entry; a made-up one has the real entry's, which does not go with it once the real entry counts and accounts for it
HasRun(s, e) == IF e = "real" THEN Played ELSE FakeRun /\ Played /\ (Rule \in {"r1", "roundmemory", "allornone", "code"} => "real" \notin Counted(s))
Weighs(s, e) == Named \/ HasRun(s, e)
Truth == IF Played \/ Named THEN Gain ELSE IF Matters THEN 99 ELSE 0
Loss(s, S) ==
  IF Matters /\ \E e \in S : ~Weighs(s, e) THEN IF S \cap Hiders = {} THEN 99 ELSE 0
  ELSE LET less == Dilute * Cardinality({e \in S \cap Fakes : Weighs(s, e)})
           gain == IF "real" \in S /\ Weighs(s, "real") THEN Gain ELSE 0
       IN IF gain > less THEN gain - less ELSE 0

\* ---- what a pass comes to
OpenWait(s) ==
  CASE Rule \in {"code", "roundmemory"} -> \E e \in Unsure(s) : Weighs(s, e) \/ (Matters /\ Hiders # {})
    [] Rule = "allornone" -> \E e \in Unsure(s) : Weighs(s, e)
    [] Rule \in {"r1", "round"} -> Undecided(s) # {}
    [] OTHER -> FALSE
LocksRead(s) == Heard(s) /\ ~OpenWait(s)                                  \* the pass comes to the lock check
LocksGone(s) == "real" \in Counted(s) => (lock = "gone" \/ kept[s])       \* only a counted entry's lock is looked at
Same(s) == Rule \in {"r1", "roundmemory", "allornone", "code"} => Loss(s, Counted(s)) = Loss(s, Counted(s) \cup Unsure(s))
Signs(s) == Complete(s) /\ LocksRead(s) /\ LocksGone(s) /\ Same(s)
Table(s) == Loss(s, Counted(s))

EndPass(s) ==
  /\ Complete(s)
  /\ signed' = IF Signs(s) THEN [signed EXCEPT ![s] = @ \cup {Table(s)}] ELSE signed
  /\ kept' = IF Rule \in {"r1", "roundmemory"} /\ LocksRead(s) /\ LocksGone(s) THEN [kept EXCEPT ![s] = TRUE] ELSE kept
  /\ heard' = [heard EXCEPT ![s] = [k \in Seats |-> NotAsked]]
  /\ UNCHANGED env

Next ==
  \/ \E h \in Honest : GetsEntry(h) \/ Down(h) \/ Up(h)
  \/ FinalArrives \/ LockGone
  \/ \E s \in Signers : EndPass(s) \/ \E k \in Seats : Ask(s, k)

Fair ==
  /\ WF_vars(FinalArrives) /\ WF_vars(LockGone)
  /\ \A h \in Honest : WF_vars(Up(h)) /\ WF_vars(GetsEntry(h))
  /\ \A s \in Signers : WF_vars(EndPass(s)) /\ \A k \in Seats : WF_vars(Ask(s, k))
Spec == Init /\ [][Next]_vars /\ Fair

\* ---- what must hold
AllSigned == UNION {signed[s] : s \in Signers}
P1_RightTable == \A t \in AllSigned : t = Truth
P4_OneTable == Cardinality(AllSigned) <= 1
\* the same for a signer an honest seat told of the entry
Told(s) == Listing(s, "real") \cap Honest # {}
P5_NotAsIfAbsent == \A s \in Signers : (Signs(s) /\ Told(s)) => Table(s) = Truth
P6_LockWaited == \A s \in Signers : (Signs(s) /\ Told(s)) => lock = "gone"
P3_AllSignOne == <>(\E t \in {0, Gain, 99} : \A s \in Signers : t \in signed[s])
\* a witness: a signer can end a pass without a table
W_NeverWaits == \A s \in Signers : Complete(s) => Signs(s)
=============================================================================
