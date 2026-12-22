---------------------------- MODULE SlashLosses ----------------------------
\* Several signers read how a round settled off its seats, build a slash's payout table and sign it (kanban #6109). README.md says what is
\* left out and which code each action is.
EXTENDS Naturals, FiniteSets

CONSTANTS
  Honest, Dishonest,   \* the round's seats
  Signers,
  Rule,                \* how a signer counts an entry: "union" (before #6109), "answered", "round" (a majority without it leaves it out),
                       \* "code" (FINAL signatures count it; a majority without it makes it unsure, never absent)
  Matters,             \* the offence's loss differs with and without an unsettled entry (a forfeit's does, a contradicted result's does not)
  Lacks,               \* honest seats that lack the real entry at the start
  Played,              \* five seats signed the real entry's run, and a seat that lists it shows them; nobody can show that for a made-up entry
  Proven,              \* the real entry has its FINAL signatures, and a seat that lists it shows them
  Late,                \* a lacking seat may still get the entry
  Outages              \* how often an honest seat goes down

VARIABLES
  holds,    \* honest seats that hold the real entry
  up,       \* honest seats that answer
  outages,
  heard,    \* [signer -> [seat -> what it answered in this pass]]
  signed    \* [signer -> tables it signed]: a signature given is served for good

vars == <<holds, up, outages, heard, signed>>

Seats == Honest \cup Dishonest
Entries == {"real", "fake"}
NotAsked == {"not asked"}
Silent == {"silent"}
Answers == SUBSET Entries
Majority == Cardinality(Seats) \div 2 + 1

Init ==
  /\ holds = Honest \ Lacks
  /\ up = Honest
  /\ outages = 0
  /\ heard = [s \in Signers |-> [k \in Seats |-> NotAsked]]
  /\ signed = [s \in Signers |-> {}]

\* ---- the seats
GetsEntry(h) == Late /\ h \notin holds /\ holds' = holds \cup {h} /\ UNCHANGED <<up, outages, heard, signed>>
Down(h) == h \in up /\ outages < Outages /\ up' = up \ {h} /\ outages' = outages + 1 /\ UNCHANGED <<holds, heard, signed>>
Up(h) == h \notin up /\ up' = up \cup {h} /\ UNCHANGED <<holds, outages, heard, signed>>

\* ---- a signer's pass: one GET /audit-run a seat, each answered at its own time
HonestAnswer(h) == IF h \notin up THEN Silent ELSE IF h \in holds THEN {"real"} ELSE {}
Ask(s, k) ==
  /\ heard[s][k] = NotAsked
  /\ \E a \in (IF k \in Honest THEN {HonestAnswer(k)} ELSE Answers \cup {Silent}) : heard' = [heard EXCEPT ![s][k] = a]
  /\ UNCHANGED <<holds, up, outages, signed>>

Answered(s) == {k \in Seats : heard[s][k] \in Answers}
Listing(s, e) == {k \in Answered(s) : e \in heard[s][k]}
Yes(s, e) == Cardinality(Listing(s, e))
No(s, e) == Cardinality(Answered(s)) - Yes(s, e)

\* "in", "out" or "open" (the signer waits); a listed entry that is "out" is unsure
Counts(s, e) ==
  CASE Rule = "union" -> IF Yes(s, e) > 0 THEN "in" ELSE "out"
    [] Rule = "answered" -> IF Yes(s, e) > No(s, e) THEN "in" ELSE "out"
    [] Rule = "code" /\ e = "real" /\ Proven /\ Yes(s, e) > 0 -> "in"
    [] OTHER -> IF Yes(s, e) >= Majority THEN "in" ELSE IF No(s, e) >= Majority THEN "out" ELSE "open"
Heard(s) == IF Rule \in {"union", "answered"} THEN Answered(s) # {} ELSE Cardinality(Answered(s)) >= Majority
Unsure(s) == {e \in Entries : Counts(s, e) = "out" /\ Yes(s, e) > 0}
Decided(s) ==
  /\ Heard(s)
  /\ \A e \in Entries : Counts(s, e) # "open"
  /\ Rule = "code" => \A e \in Unsure(s) : ~Matters /\ ~(e = "real" /\ Played)
Table(s) == {e \in Entries : Counts(s, e) = "in"}

EndPass(s) ==
  /\ \A k \in Seats : heard[s][k] # NotAsked
  /\ signed' = IF Decided(s) THEN [signed EXCEPT ![s] = @ \cup {Table(s)}] ELSE signed
  /\ heard' = [heard EXCEPT ![s] = [k \in Seats |-> NotAsked]]
  /\ UNCHANGED <<holds, up, outages>>

Next ==
  \/ \E h \in Honest : GetsEntry(h) \/ Down(h) \/ Up(h)
  \/ \E s \in Signers : EndPass(s) \/ \E k \in Seats : Ask(s, k)

Fair ==
  /\ \A h \in Honest : WF_vars(Up(h)) /\ WF_vars(GetsEntry(h))
  /\ \A s \in Signers : WF_vars(EndPass(s)) /\ \A k \in Seats : WF_vars(Ask(s, k))
Spec == Init /\ [][Next]_vars /\ Fair

\* ---- what must hold
AllSigned == UNION {signed[s] : s \in Signers}
P1_NoMadeUpEntry == \A t \in AllSigned : "fake" \notin t
P1_NoEntryLeftOut == \A t \in AllSigned : "real" \in t
\* an honest seat listed the entry, and a table that depends on it is about to be signed without it
P5_NotAsIfAbsent == \A s \in Signers :
  ((Matters \/ Played) /\ (\A k \in Seats : heard[s][k] # NotAsked) /\ Decided(s) /\ Listing(s, "real") \cap Honest # {}) => "real" \in Table(s)
P4_OneTable == Cardinality(AllSigned) <= 1
P3_AllSignOne == <>(\E t \in Answers : \A s \in Signers : t \in signed[s])
\* a witness: a signer can end a pass without a table
W_NeverWaits == \A s \in Signers : (\A k \in Seats : heard[s][k] # NotAsked) => Decided(s)
=============================================================================
