---------------------------- MODULE SeatingPast ----------------------------
\* Past the silent grace the honest seats leave the members that do not sign (kanban #6984, #6985). README.md says what is left out and which code
\* each action is.
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
  Drawn,          \* the drawn seats, numbered in draw order
  Dishonest,
  Down,           \* drawn seats that answer nothing and gave no PRESENT
  Slots, Threshold,
  Lead,           \* how many others' signatures over a seating make a seat join it at once
  Quorum,         \* on how many signatures a reserve joins a seating that lacks only reserves ranked below it (9: never)
  Offers,         \* <<dishonest seat, seating>>: what it may sign, for any honest seat, at any time
  AtClose,        \* the offers every honest seat holds when the grace ends
  Bare,           \* the offers that come without a SEEN
  Early,          \* <<honest seat, seating>>: a seating past the first that it signed at the close and left again
  Shown,          \* <<honest seat, offer>>: what a dishonest seat showed that seat alone before the grace ended
  Rule,           \* "base": commit 70bc968ee5; "code"; "blind": as "code", but others' signatures are handed on over the current seating alone;
                  \* "own": as "code", but a seating signed at the close is due when the grace ends;
                  \* "first": as "code", but of a signer's first signatures a seat keeps the first one it reads alone;
                  \* "hurry": as "code", but a reserve is left although the last member above it has only just signed
  MostWaits       \* how many waits (SILENT_STEP_MS) fit between the end of the grace and the start

VARIABLES
  cur,            \* [honest seat -> the seating it signs now, {} for none]
  mine,           \* [honest seat -> every seating it signed]
  due,            \* [honest seat -> those it signed, and could be asked for, a wait ago or longer]
  sg,             \* [honest seat -> the <<signer, seating>> whose signature it holds]
  old,            \* [honest seat -> those it held a wait ago]
  made,           \* the seatings an honest seat holds every signature and SEEN of
  waits

vars == <<cur, mine, due, sg, old, made, waits>>

\* The(e): e itself. TLC works out an operator's argument or a LET again at each use; a value bound as `The({f(x) : x \in {TLCEval(e)}})` once.
The(s) == CHOOSE x \in s : TRUE

Honest == Drawn \ (Dishonest \cup Down)
Held == Drawn \ Down
Rank(k, s) == Cardinality({x \in s : x <= k})
First(of) == {k \in of : Rank(k, of) <= Slots}
S == TLCEval(First(Held))
At(s, n) == CHOOSE k \in s : Rank(k, s) = n
Before(a, b) == a # b /\ Cardinality(b) >= Cardinality(a) /\ \A n \in 1..Cardinality(a) : At(b, n) <= At(a, n)
Lowest(s) == CHOOSE x \in s : \A y \in s : y <= x

Init ==
  /\ cur = [i \in Honest |-> IF i \in S THEN S ELSE {}]
  /\ mine = [i \in Honest |-> IF i \in S THEN {S} \cup {x[2] : x \in {y \in Early : y[1] = i}} ELSE {}]
  /\ due = [i \in Honest |-> IF Rule = "own" THEN mine[i] ELSE mine[i] \cap {S}]
  /\ sg = [i \in Honest |-> IF i \in S THEN ((Honest \cap S) \X {S}) \cup AtClose \cup Early \cup {x[2] : x \in {y \in Shown : y[1] = i}} ELSE {}]
  /\ old = sg
  /\ made = {}
  /\ waits = 0

Signers(s, g) == TLCEval({x[1] : x \in {y \in g : y[2] = s}})
Lacks(i, s, g) == TLCEval({k \in s \ {i} : <<k, s>> \notin g \/ <<k, s>> \in Bare})

\* ---- what a tick reads: each peer's own signatures, and those it hands on over the seatings it signed
HandsOn(p) == {x \in sg[p] : x[1] = p \/ (IF Rule \notin {"base", "blind"} THEN x[2] \in mine[p] ELSE x[2] = cur[p])}
Reads(i, x, p) == mine[i] = {} \/ x[2] = cur[i] \/ (x[2] \in mine[i] /\ Rule # "base") \/ x = <<p, cur[p]>>
Heard(i) == TLCEval(sg[i] \cup UNION {{x \in HandsOn(p) : Reads(i, x, p)} : p \in Honest \ {i}})

\* ---- keepSig: of a signer's first signatures (no justification: over S, or over itself alone) one is kept, and each over a seating signed here
Plain(x) == x[2] \in {S, {x[1]}}
Keep(i, g, own) ==
  LET plain(k) == TLCEval({x \in g : x[1] = k /\ Plain(x)})
      one(k) == IF {x \in plain(k) : x \in sg[i]} # {} \/ plain(k) = {} THEN {} ELSE {CHOOSE x \in plain(k) : x[2] \in own \/ \A y \in plain(k) : y[2] \notin own}
  IN TLCEval(sg[i] \cup {x \in g : ~Plain(x) \/ (Rule # "first" /\ x[2] \in own)} \cup UNION {one(k) : k \in Drawn})

\* ---- 70bc968ee5: canNeverStand names a #738 reason first and the silent step only without one
BaseTo(i, g) ==
  LET s == cur[i]
      elsewhere == {x \in g : x[1] \in s \ {i} /\ x[2] # s /\ ~Before(x[2], s)}
      onward == {t \in {x[2] : x \in {y \in g : y[1] # i}} : i \in t /\ t \subseteq Held /\ Before(s, t)}
      past == First(Held \ Lacks(i, s, g))
  IN IF elsewhere # {} THEN (IF onward = {} THEN s ELSE CHOOSE t \in onward : TRUE)
     ELSE IF Lacks(i, s, g) # {} /\ i \in past /\ Cardinality(past) >= Threshold THEN past ELSE s

\* ---- pastGrace: from the first seating signed, less whoever did not sign one that is due. A reserve that waits for a missing member ranked above it
\* stays, and past the first step no more are left in all than a seating can lack
Higher(s, t) == Cardinality(s) > Cardinality(t) \/ (Cardinality(s) = Cardinality(t) /\ \E k \in s \ t : \A x \in (s \ t) \cup (t \ s) : k <= x)
Top(i) == CHOOSE s \in mine[i] : \A t \in mine[i] \ {s} : Higher(s, t)
Omitted(s) == {k \in Held \ s : k < Lowest(s)}
RECURSIVE Path(_, _, _, _)
Late(i, g, s, missing, k) == \E m \in s \ {i} : m < k /\ (m \in missing \/ (Rule # "hurry" /\ <<m, s>> \in g \ old[i]))
Onward(i, g, s, gone, less, to) ==
  IF s # Top(i) /\ Cardinality(less \ Omitted(Top(i))) > Slots - Threshold THEN [to |-> s, gone |-> gone]
  ELSE IF i \notin to \/ Cardinality(to) < Threshold THEN [to |-> {}, gone |-> gone]
  ELSE Path(i, g, to, less)
Leaving(i, g, s, gone, lack) ==
  IF lack = {} THEN [to |-> s, gone |-> gone]
  ELSE The({The({Onward(i, g, s, gone, less, to) : to \in {TLCEval(First(Held \ less))}}) : less \in {TLCEval(gone \cup lack)}})
Path(i, g, s, gone) ==
  The({The({Leaving(i, g, s, gone, lack) : lack \in {TLCEval({k \in missing : k \in S \/ ~Late(i, g, s, missing, k)})}})
       : missing \in {TLCEval(IF s \in due[i] THEN Lacks(i, s, g) ELSE {})}})
\* silentStep: a seating signed has a member that did not sign it and that `t` leaves out
Excused(i, t, g) == t \in mine[i] \/ \E s \in mine[i] : Lacks(i, s, g) \ t # {}
Others(i, t, g) == Cardinality(Signers(t, g) \ {i})
Most(all, n(_)) == CHOOSE t \in all : \A u \in all : n(u) <= n(t)
Known(i, g, p) ==
  {t \in {x[2] : x \in g} : /\ i \in t /\ t \subseteq Held /\ Excused(i, t, g)
                           /\ t \cap (IF Others(i, t, g) >= Lead THEN p.gone \ Omitted(Top(i)) ELSE p.gone) = {}}
Taken(i, g, p, known) ==
  LET led == {t \in known \ mine[i] : Others(i, t, g) >= Lead}
      n(t) == Others(i, t, g)
      all(t) == Cardinality(Signers(t, g))
  IN IF p.to \in mine[i] /\ Lacks(i, p.to, g) = {} THEN p.to
     ELSE IF led # {} THEN Most(led, n)
     ELSE IF p.to # {} THEN p.to
     ELSE IF known # {} THEN Most(known, all) ELSE cur[i]
CodeTo(i, g) == The({The({Taken(i, g, p, known) : known \in {TLCEval(Known(i, g, p))}}) : p \in {TLCEval(Path(i, g, Top(i), Omitted(Top(i))))}})

\* ---- joinLate: a reserve signs the seating every other member of it signed, or Quorum others when it lacks only reserves ranked below
Unsigned(i, t, g) == t \ ({i} \cup Signers(t, g))
Joins(i, t, g) == The({lacks = {} \/ (Others(i, t, g) >= Quorum /\ \A k \in lacks : k > i) : lacks \in {Unsigned(i, t, g)}})
JoinTo(i, g) ==
  The({IF all = {} THEN {} ELSE CHOOSE t \in all : \A u \in all : Cardinality(Unsigned(i, t, g)) <= Cardinality(Unsigned(i, u, g))
       : all \in {TLCEval({t \in {x[2] : x \in g} : i \in t /\ t \subseteq Held /\ Cardinality(t) >= Threshold /\ Joins(i, t, g)})}})

To(i, g) == IF cur[i] = {} THEN JoinTo(i, g) ELSE IF Rule = "base" THEN BaseTo(i, g) ELSE CodeTo(i, g)
Kept(i, g, to) == IF to = {} THEN sg[i] ELSE Keep(i, g, mine[i] \cup {to}) \cup {<<i, to>>}
Signed(i, to, kept) == [cur |-> to, mine |-> mine[i] \cup ({to} \ {{}}), sg |-> kept, made |-> {t \in {to} \ {{}} : Lacks(i, t, kept) = {}}]
After(i) ==
  The({The({The({TLCEval(Signed(i, to, kept)) : kept \in {TLCEval(Kept(i, g, to))}}) : to \in {TLCEval(To(i, g))}})
       : g \in {TLCEval(IF cur[i] = {} THEN all ELSE Keep(i, all, mine[i])) : all \in {Heard(i)}}})
Changes(i) == \E a \in {After(i)} : a.cur # cur[i] \/ a.mine # mine[i] \/ a.sg # sg[i] \/ a.made # {}
Tick(i) ==
  /\ made = {}
  /\ \E a \in {After(i)} :
       /\ a.cur # cur[i] \/ a.mine # mine[i] \/ a.sg # sg[i] \/ a.made # {}
       /\ cur' = [cur EXCEPT ![i] = a.cur] /\ mine' = [mine EXCEPT ![i] = a.mine]
       /\ sg' = [sg EXCEPT ![i] = a.sg] /\ made' = made \cup a.made
  /\ UNCHANGED <<due, old, waits>>

\* a wait is longer than the honest seats need to hear each other: it passes once no tick changes anything
Quiet == \A i \in Honest : ~Changes(i)
Asked(i) == TLCEval(IF mine[i] = {} THEN {} ELSE {Path(i, sg[i], Top(i), Omitted(Top(i))).to} \cap mine[i])
Waited == \E i \in Honest : ~(Asked(i) \subseteq due[i]) \/ {x \in sg[i] \ old[i] : x[2] \in Asked(i)} # {}
Wait ==
  /\ made = {} /\ Quiet /\ Waited
  /\ due' = [i \in Honest |-> due[i] \cup Asked(i)] /\ old' = sg /\ waits' = waits + 1
  /\ UNCHANGED <<cur, mine, sg, made>>

\* a seat that signed nothing reads only what is over a seating with itself in it
\* and what another honest seat hands it already is no news: its next tick reads that. Under the code's rule alone, where a seat never stops handing on
Told(o, i) == Rule = "code" /\ \E p \in Honest \ {i} : o \in sg[p] /\ o[2] \in mine[p] /\ Reads(i, o, p)
Offer(o, i) ==
  /\ made = {} /\ o \in Offers \ sg[i] /\ ~Told(o, i)
  /\ (IF mine[i] = {} THEN i \in o[2] ELSE o \in Keep(i, sg[i] \cup {o}, mine[i]))
  /\ sg' = [sg EXCEPT ![i] = @ \cup {o}]
  /\ UNCHANGED <<cur, mine, due, old, made, waits>>

Next == Wait \/ (\E i \in Honest : Tick(i)) \/ (\E o \in Offers, i \in Honest : Offer(o, i))
Spec == Init /\ [][Next]_vars /\ WF_vars(Wait) /\ \A i \in Honest : WF_vars(Tick(i))

\* without fairness, for the large scenarios
SafeSpec == Init /\ [][Next]_vars

\* ---- what the scenarios offer
O_None == {}
O_Dead == {<<3, {1, 2, 3, 4, 5}>>}
O_Moved == {<<4, {1, 3, 4, 5, 6}>>}
O_AnyLater == {<<4, {1, 3, 4, 5, 6}>>, <<2, {1, 2, 3, 5, 6}>>}
O_Lure == {<<2, {2, 4, 6, 7}>>, <<4, {2, 4, 6, 7}>>}
O_Second == {<<4, {1, 3, 4, 5, 6}>>, <<4, {3, 4, 5, 6, 7}>>}
O_Late == {<<4, {1, 3, 4, 5, 6}>>}
O_Shown1 == {<<1, <<4, S>>>>, <<3, <<4, {4}>>>>, <<5, <<4, {4}>>>>}
O_Shown2 == {<<1, <<4, {4}>>>>, <<3, <<4, S>>>>, <<5, <<4, S>>>>, <<1, <<2, S>>>>, <<3, <<2, {2}>>>>, <<5, <<2, {2}>>>>}
O_ShownOne == {<<1, <<4, S>>>>}
O_Shown3 == {<<i, <<4, S>>>> : i \in Honest \cap S}
O_First2 == {<<2, S>>, <<4, {1, 3, 4, 5, 6}>>}
O_First4 == {<<4, S>>, <<2, {1, 2, 3, 5, 6}>>}
O_Alone2 == {<<2, {2}>>, <<2, S>>}
O_Alone4 == {<<4, {4}>>, <<4, S>>}
O_Mixed2 == {x \in O_Shown2 : x[2][1] = 2}
O_Mixed4 == {x \in O_Shown2 : x[2][1] = 4}

\* ---- properties
P1_Certificate == <>(made # {})
\* P1 as an invariant. The same where Rule = "code": mine, sg, due and waits only grow, and while they stand still To(i, g) names one seating, so no seat goes
\* round for ever without a certificate
P1_NeverStuck == made # {} \/ ~Quiet \/ Waited
P2_BeforeStart == waits <= MostWaits
P3_NoneWithoutReason == \A i \in Honest : \A s \in mine[i] \ {S} : i \in S => \E t \in mine[i] : t \ s # {} /\ t \in due[i] \cup {S}
P4_KeepsWhoSigns == \A i \in Honest : \A s \in mine[i] : Honest \cap S \subseteq s
P5_KeepsReserve == \A i \in Honest \cap S : \A s \in mine[i] : \A k \in Honest \ S : (\E x \in s : x > k) => k \in s
\* witnesses
W_OnlyFirst == \A i \in Honest : mine[i] \subseteq {S}
W_ReserveWaitsForAll == \A i \in Honest \ S : \A s \in mine[i] : \A k \in s \cap Honest : s \in mine[k]
W_NoneOffered == \A i \in Honest : \A s \in mine[i] : s \notin {o[2] : o \in O_AnyLater}
W_SeatsTogether == \A i, j \in Honest : cur[i] = {} \/ cur[j] = {} \/ cur[i] = cur[j]
=============================================================================
