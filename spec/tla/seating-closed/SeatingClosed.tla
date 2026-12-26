--------------------------- MODULE SeatingClosed ---------------------------
\* What a seat may sign and take of a round's seating once entry is closed (kanban #5211, #5216). README.md says what is left out and which code
\* each action is.
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
  Drawn,          \* the drawn seats
  Dishonest,      \* they sign what they may at any time and name any entry as held
  Old,            \* honest seats on the build before: Rule "base" whatever Rule says
  SeatsE, SeatsL, \* who the two seatings seat; SeatsL = {} for a round with one. Of the two complete L stands
  Signed0,        \* <<honest seat, seating>>: the signatures given before entry close
  Down,           \* honest seats that were away since then and come back after entry close
  Needed,         \* how many keys must name an entry as held
  Table,          \* TRUE: the seating seats a later round too, whose entries are open
  Rule            \* "built": the rule in the code (kanban #5211, the ruling of 2026-12-26); "own": as "built", but an entry the seat holds itself is proof enough;
                  \* "moves": as "built", but on a table a held certificate is replaced after the close of its last round as before it;
                  \* "base": the code before it; "ruled": the ruling of kanban #5206 and #5216; "same": as "ruled", and a seat counts only while it also names
                  \* that seating as the one it holds; "any": one seat's word is enough; "drawn": seats the certificate does not seat count too;
                  \* "gate": as "same", and after entry close no certificate held is replaced without an entry (wave 3);
                  \* "early": as "ruled", but entry close is read when the tick begins alone

VARIABLES
  time,           \* "open", "grace" (entry closed, a door still takes an entry on its way), "over"
  up,             \* honest seats that run
  begun,          \* honest seats in a tick that read the clock before entry close
  signed,         \* <<seat, seating>>
  has,            \* [honest seat -> the seating whose certificate it holds, "none"]
  lists, later,   \* honest seats that hold an entry of the round, of a later round of its table
  last,           \* of the table's last round: "open", "grace", "over", as `time`
  proved,         \* <<seat, seating>>: it found the entry named by `Needed` of the seats that seating seats, each naming that seating as its own
  stood,          \* the seatings an honest seat held the certificate of before entry close
  late,           \* <<seat, seating>>: signed after entry close
  took            \* <<seat, seating, did anyone honest hold an entry>>: a certificate taken by a seat that held none, after entry close

vars == <<time, up, begun, signed, has, lists, later, stood, late, took, last, proved>>
Honest == Drawn \ Dishonest
New == Honest \ Old
Seatings == {"E"} \cup (IF SeatsL = {} THEN {} ELSE {"L"})
Seats(c) == IF c = "E" THEN SeatsE ELSE SeatsL

Init ==
  /\ time = "open" /\ up = Honest \ Down /\ begun = {}
  /\ signed = Signed0
  /\ has = [i \in Honest |-> "none"]
  /\ lists = {} /\ later = {} /\ stood = {} /\ late = {} /\ took = {} /\ last = (IF Table THEN "open" ELSE "over") /\ proved = {}

Complete(c) == \A k \in Seats(c) : <<k, c>> \in signed
Built == Rule \in {"built", "own", "moves", "voice"}
Base(i) == Rule = "base" \/ i \in Old

\* ---- who counts as naming an entry held: `of` the honest holders; `lies`: the dishonest name it too
Counting(of, c, lies) ==
  LET all == of \cup (IF lies THEN Dishonest ELSE {})
      seated == IF Rule = "drawn" THEN all ELSE all \cap Seats(c)
  IN IF Built \/ Rule \in {"same", "gate"} THEN {k \in seated : k \in Dishonest \/ has[k] = c} ELSE seated
\* "voice": the late seat's own signature over the seating counts as one of those that name it
OwnVoice(i, c) == IF Rule = "voice" /\ has[i] = "none" /\ <<i, c>> \in signed THEN 1 ELSE 0
Enough(i, of, c, lies) == Cardinality(Counting(of, c, lies) \ {i}) + OwnVoice(i, c) >= (IF Rule = "any" THEN 1 ELSE Needed)
Evidence(i, c, lies) == i \in lists \cup later \/ Enough(i, lists, c, lies) \/ (Table /\ Enough(i, later, c, lies))

TableOpen == Table /\ last = "open"
Guarded == Built /\ time # "open" /\ (IF Rule = "moves" THEN ~Table ELSE ~TableOpen)      \* the certificate held stays unless another is proved
EntriesOpen == time = "open" \/ (Built /\ TableOpen)      \* some round this seating covers is still open for entries
Proof(i, c, lies) == Enough(i, lists, c, lies) \/ (Table /\ Enough(i, later, c, lies))

MaySign(i) == time = "open" \/ Base(i) \/ (Rule = "early" /\ i \in begun)
MayTake(i, c, lies) ==
  \/ time = "open" \/ Base(i) \/ (Rule = "early" /\ i \in begun)
  \/ IF Built THEN TableOpen \/ <<i, c>> \in proved \/ (Rule = "own" /\ i \in lists \cup later) ELSE Evidence(i, c, lies)

\* ---- a member that has not signed yet signs a seating the others signed
Sign(i, c) ==
  /\ i \in up /\ i \in Seats(c) /\ <<i, c>> \notin signed /\ has[i] = "none" /\ MaySign(i)
  /\ signed' = signed \cup {<<i, c>>}
  /\ late' = IF time = "open" THEN late ELSE late \cup {<<i, c>>}
  /\ UNCHANGED <<time, up, begun, has, lists, later, stood, took, last, proved>>

DishonestSigns(k, c) ==
  /\ k \in Seats(c) /\ <<k, c>> \notin signed
  /\ signed' = signed \cup {<<k, c>>}
  /\ UNCHANGED <<time, up, begun, has, lists, later, stood, late, took, last, proved>>

\* ---- the ask: who names the seating and an entry as held; the entry is kept before the certificate is judged again
ProveIf(i, c, lies) == Built /\ i \in New /\ i \in up /\ time # "open" /\ has[i] # c /\ Complete(c) /\ ~TableOpen /\ <<i, c>> \notin proved /\ Proof(i, c, lies)
Prove(i, c) ==
  /\ ProveIf(i, c, TRUE)
  /\ proved' = proved \cup {<<i, c>>}
  /\ lists' = IF Enough(i, lists, c, TRUE) /\ lists # {} THEN lists \cup {i} ELSE lists
  /\ later' = IF Table /\ Enough(i, later, c, TRUE) /\ later # {} THEN later \cup {i} ELSE later
  /\ UNCHANGED <<time, up, begun, signed, has, stood, late, took, last>>

\* ---- a seat that holds no certificate makes one of the signatures or takes a peer's: a dishonest seat can always hand it. The entry pulled is kept
TakeIf(i, c, lies) == i \in up /\ has[i] = "none" /\ Complete(c) /\ MayTake(i, c, lies)
Take(i, c) ==
  /\ TakeIf(i, c, TRUE)
  /\ has' = [has EXCEPT ![i] = c]
  /\ stood' = IF EntriesOpen THEN stood \cup {c} ELSE stood
  /\ took' = IF EntriesOpen THEN took ELSE took \cup {<<i, c, lists \cup later # {}>>}
  /\ lists' = IF ~Built /\ Enough(i, lists, c, TRUE) /\ lists # {} THEN lists \cup {i} ELSE lists
  /\ later' = IF ~Built /\ Table /\ Enough(i, later, c, TRUE) /\ later # {} THEN later \cup {i} ELSE later
  /\ UNCHANGED <<time, up, begun, signed, late, last, proved>>

\* ---- with a certificate held: the seating that stands of the two, unless entries are held; then only toward the one most drawn seats hold
MoveIf(i, lies) ==
  /\ i \in up /\ has[i] = "E" /\ SeatsL # {} /\ Complete("L") /\ ~(Guarded /\ i \in New)
  /\ \/ /\ i \notin lists \cup later
        /\ \/ time = "open" \/ Base(i) \/ Rule # "gate" \/ Evidence(i, "L", lies)
     \/ 2 * (Cardinality({k \in Honest : has[k] = "L"}) + (IF lies THEN Cardinality(Dishonest) ELSE 0)) > Cardinality(Drawn)
Move(i) ==
  /\ MoveIf(i, TRUE)
  /\ has' = [has EXCEPT ![i] = "L"]
  /\ stood' = IF EntriesOpen THEN stood \cup {"L"} ELSE stood
  /\ UNCHANGED <<time, up, begun, signed, lists, later, late, took, last, proved>>
\* after the close, on a table that of its last round: only to the seating proved, and from one that is not
ReplaceIf(i) == Guarded /\ i \in New /\ i \in up /\ has[i] # "none" /\ <<i, has[i]>> \notin proved /\ \E c \in Seatings : c # has[i] /\ <<i, c>> \in proved
Replace(i) ==
  /\ ReplaceIf(i)
  /\ has' = [has EXCEPT ![i] = CHOOSE c \in Seatings : c # has[i]]
  /\ UNCHANGED <<time, up, begun, signed, lists, later, stood, late, took, last, proved>>

\* ---- the entry door: a seat with a certificate, up to 15 s after entry close; anyone hands the entry in
Enter(i) ==
  /\ i \in up /\ has[i] # "none" /\ time # "over" /\ i \notin lists
  /\ lists' = lists \cup {i}
  /\ UNCHANGED <<time, up, begun, signed, has, later, stood, late, took, last, proved>>
EnterLater(i) ==
  /\ Table /\ last # "over" /\ i \in up /\ has[i] # "none" /\ i \notin later
  /\ later' = later \cup {i}
  /\ UNCHANGED <<time, up, begun, signed, has, lists, stood, late, took, last, proved>>

\* ---- entry close, the end of the door's grace, and the seats that were away
Close == time = "open" /\ time' = "grace" /\ begun' = up /\ UNCHANGED <<up, signed, has, lists, later, stood, late, took, last, proved>>
Over == time = "grace" /\ time' = "over" /\ begun' = {} /\ UNCHANGED <<up, signed, has, lists, later, stood, late, took, last, proved>>
LastCloses == Built /\ Table /\ time = "over" /\ last # "over" /\ last' = (IF last = "open" THEN "grace" ELSE "over") /\ UNCHANGED <<time, up, begun, signed, has, lists, later, stood, late, took, proved>>
Return(i) == time # "open" /\ i \in Honest \ up /\ up' = up \cup {i} /\ UNCHANGED <<time, begun, signed, has, lists, later, stood, late, took, last, proved>>

Next ==
  \/ Close \/ Over \/ LastCloses
  \/ \E i \in Honest : Return(i) \/ Move(i) \/ Replace(i) \/ Enter(i) \/ EnterLater(i) \/ (\E c \in Seatings : Sign(i, c) \/ Take(i, c) \/ Prove(i, c))
  \/ \E k \in Dishonest, c \in Seatings : DishonestSigns(k, c)
Spec == Init /\ [][Next]_vars

\* ---- all are back, and no honest seat has anything left to do that needs no dishonest one
Holds(c) == \E i \in Honest : has[i] = c
Quiet == /\ time = "over" /\ last # "grace" /\ up = Honest
         /\ \A i \in Honest : ~MoveIf(i, FALSE) /\ ~ReplaceIf(i) /\ \A c \in Seatings : ~(Holds(c) /\ (TakeIf(i, c, FALSE) \/ ProveIf(i, c, FALSE)))
By(of, c) == {k \in of \cap Seats(c) : has[k] = c}
Entered == \E c \in Seatings : Cardinality(By(lists, c)) >= Needed \/ Cardinality(By(later, c)) >= Needed

P1_NoneSignedLate == \A x \in late : x[1] \in Old
P2_NoneWithoutEntry == \A x \in took : x[1] \in Old \/ x[3]
P3_OneStood == \A x \in took : x[1] \in Old \/ stood # {} \/ (~Built /\ later # {})
P4_ThatOneStood == \A x \in took : x[1] \in Old \/ stood = {} \/ x[2] \in stood \/ (~Built /\ later # {})
P5_EnteredIsServed == Quiet /\ Entered => \A i \in New : has[i] # "none"
P6_NoNewSplit == Quiet /\ Entered /\ Cardinality(stood) <= 1 => Cardinality({has[i] : i \in Honest} \ {"none"}) <= 1
P9_IdleMeets == Quiet /\ (Built /\ Table => TableOpen) /\ stood = Seatings /\ lists \cup later = {} => Cardinality({has[i] : i \in Honest} \ {"none"}) <= 1
P7_StoodIsServed == Quiet /\ stood # {} => \A i \in New : has[i] # "none"

P8_NeverEntered == ~Entered
P10_OpenTableIsServed == Quiet /\ TableOpen /\ stood # {} => \A i \in New : has[i] # "none"
P11_NoneTurnsLate == \A i \in New : has[i] \in stood \cup {"none"}
P12_EnteredMeets == Quiet /\ ~TableOpen => \A c \in Seatings : Cardinality(By(lists, c)) >= Needed \/ Cardinality(By(later, c)) >= Needed => \A i \in New : has[i] = c
W_NoneApart == ~(Quiet /\ Table /\ last = "over" /\ \A c \in Seatings : Holds(c))
W_NotAllHoldLater == ~(Cardinality(later) = Cardinality(Honest) /\ TableOpen)
W_NoneReplaced == \A i \in Honest : ~(time # "open" /\ has[i] # "none" /\ stood # {} /\ ReplaceIf(i))
W_NoneRefusedLast == ~(Quiet /\ Table /\ last = "over" /\ \E i \in New : has[i] = "none" /\ stood # {})
W_NoneLeftOut == ~(Quiet /\ Cardinality(lists) = Needed - 1 /\ \E i \in New : has[i] = "none")
W_NoneTook == \A x \in took : x[1] \in Old
W_NoneLeftUnsigned == ~(Quiet /\ \E i \in New \cap SeatsE : <<i, "E">> \notin signed /\ \A k \in SeatsE \ {i} : <<k, "E">> \in signed)
W_NoneRefused == ~(Quiet /\ \E i \in New : has[i] = "none" /\ \E c \in Seatings : Complete(c))
W_NotServed == ~(Quiet /\ Entered /\ took # {})
W_NoIdleTwo == ~(Quiet /\ stood = Seatings /\ SeatsL # {} /\ lists \cup later = {})
W_NoTwo == ~(Quiet /\ Entered /\ Complete("E") /\ SeatsL # {} /\ Complete("L") /\ took # {})

\* ---- the signatures given before entry close: SignAll of the honest members but some
O_All == ((SeatsE \ Dishonest) \X {"E"}) \cup ((SeatsL \ Dishonest) \X {"L"})
O_Not1 == O_All \ {<<1, "E">>}
=============================================================================
