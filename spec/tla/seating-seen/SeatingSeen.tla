---------------------------- MODULE SeatingSeen ----------------------------
\* The drawn seats sign one seating and make its certificate, and a member may hold back its signature or its SEEN (kanban #6174). README.md says
\* what is left out and which code each action is.
EXTENDS Naturals, FiniteSets

CONSTANTS
  Present,        \* the drawn seats that sent a PRESENT, numbered in draw order
  Dishonest,      \* those of them that are dishonest
  Slots, Threshold,
  Rule,           \* "sig" (2.0: a member is silent while its signature is not held), "code" (or while its SEEN is not held; a SEEN is kept with
                  \* every signature), "own" (as "code", but a SEEN is kept over the seat's own seating only, as in 2.0),
                  \* "eager" (as "code", without the grace)
  SigFirst,       \* the dishonest members that hand everyone their signature from the start
  MayGiveSig, MayGiveSeen,   \* the dishonest members that may hand their signature, their SEEN, to any seat at any time
  StartsLate,     \* the model starts when the grace ends, every honest member having signed and heard the others
  InTime,         \* what the honest members signed has reached every honest member when the grace ends
  Hands,          \* to how many seats a dishonest member hands its SEEN, alone or in a certificate
  Split,          \* a tick's reads and what it does with them are two steps
  Misses,         \* how many reads fail to reach one seat
  Lost            \* how many honest seats stop between writing their signature and writing their SEEN

VARIABLES
  late,           \* seating_close + the silent grace has passed
  cur,            \* [honest seat -> the seating it signs now, {} for none]
  sg, sn,         \* [honest seat -> the <<signer, seating>> whose signature, whose SEEN it holds]
  cert,           \* [honest seat -> the seating of the certificate it holds, {} for none]
  box,            \* [honest seat -> what its running tick read]
  gaveSig, gaveSeen,         \* <<dishonest member, honest seat>>: handed over
  misses, lost,
  left            \* the silent steps made: <<seat, member left, it held that member's signature, late>>

vars == <<late, cur, sg, sn, cert, box, gaveSig, gaveSeen, misses, lost, left>>

Honest == Present \ Dishonest
Rank(k, s) == Cardinality({x \in s : x <= k})
First(of) == {k \in of : Rank(k, of) <= Slots}
S == First(Present)
At(s, n) == CHOOSE k \in s : Rank(k, s) = n
Before(a, b) == a # b /\ Cardinality(b) >= Cardinality(a) /\ \A n \in 1..Cardinality(a) : At(b, n) <= At(a, n)
Replaces(a, b) == b \ a # {} /\ \A k \in a \ b : \A x \in b : k > x
Subset(a, b) == a # b /\ (a \subseteq b \/ b \subseteq a)
\* a pair that names nobody (kanban #6477): a pure subset comes before the larger one in the draw's order
Ordered(a, b) == a = b \/ Subset(a, b) \/ Replaces(a, b) \/ Replaces(b, a)
\* of two certificates the one that stands, the same at every seat: of a subset pair the smaller, which the silent step led to (seatingLater)
Stands(a, b) == IF a = {} THEN b ELSE IF b = {} \/ a = b THEN a ELSE IF Subset(a, b) THEN a \cap b ELSE IF Replaces(a, b) THEN a ELSE b
RECURSIVE StandsOf(_, _)
StandsOf(c, all) == IF all = {} THEN c ELSE LET x == CHOOSE x \in all : TRUE IN StandsOf(Stands(c, x), all \ {x})

Empty == [read |-> FALSE, own |-> {}, relay |-> {}, seen |-> {}, certs |-> {}]

Init ==
  /\ late = StartsLate
  /\ cur = [i \in Honest |-> IF StartsLate /\ i \in S THEN S ELSE {}]
  /\ sg = [i \in Honest |-> IF StartsLate /\ i \in S THEN ((Honest \cap S) \cup SigFirst) \X {S} ELSE {}]
  /\ sn = [i \in Honest |-> IF StartsLate /\ i \in S THEN (Honest \cap S) \X {S} ELSE {}]
  /\ cert = [i \in Honest |-> {}]
  /\ box = [i \in Honest |-> Empty]
  /\ gaveSig = SigFirst \X Honest
  /\ gaveSeen = {}
  /\ misses = 0 /\ lost = 0
  /\ left = {}

\* ---- what a seat answers
Own(p) == IF cur[p] = {} THEN {} ELSE {<<p, cur[p]>>}
Relay(p) == {x \in sg[p] : (x[1] # p /\ x[2] = cur[p] /\ cert[p] = {}) \/ (x[1] = p /\ x[2] # cur[p])}
Reading(i, away) ==
  LET from == Honest \ ({i} \cup away)
      d == {x \in Dishonest \cap S : <<x, i>> \in gaveSig}
  IN [read |-> TRUE,
      own |-> UNION {Own(p) : p \in from} \cup {<<x, S>> : x \in d},
      relay |-> UNION {Relay(p) : p \in from},
      seen |-> UNION {sn[p] \cap (Own(p) \cup Relay(p)) : p \in from} \cup {<<x, S>> : x \in {y \in d : <<y, i>> \in gaveSeen}},
      certs |-> {cert[p] : p \in from} \ {{}}]

\* ---- what a tick does with it: keepCert, keepSig and keepSeen, joinLate or signMine, resign, certify
Lacks(i, k, s, g, n) == <<k, s>> \notin g \/ (Rule # "sig" /\ <<k, s>> \notin n)
Signers(s, g) == {x[1] : x \in {y \in g : y[2] = s}}
Some(all, else) == IF all = {} THEN else ELSE CHOOSE s \in all : TRUE
Over(i, s) == IF s = {} THEN {} ELSE {<<i, s>>}
\* (\E x \in {value} : a name for a value TLC works out once)
Do(i, read) ==
  \E b \in {read} : \E c0 \in {StandsOf(cert[i], b.certs)} :
  IF c0 # {} THEN cert' = [cert EXCEPT ![i] = c0] /\ UNCHANGED <<cur, sg, sn, left>>
  ELSE
  \E s0 \in {cur[i]} : \E heard \in {b.own \cup b.relay} :
  \E s1 \in {IF s0 # {} THEN s0 ELSE IF i \in S THEN S ELSE Some({s \in {x[2] : x \in heard} : i \in s /\ s \ {i} \subseteq Signers(s, heard)}, {})} :
  \E g1 \in {sg[i] \cup (IF s1 = {} THEN {} ELSE b.own \cup {x \in b.relay : x[2] = s1}) \cup Over(i, s1)} :
  \E n1 \in {sn[i] \cup {x \in b.seen : x \in g1 /\ (Rule \in {"sig", "own"} => x[2] = s1)} \cup (IF s0 = {} THEN Over(i, s1) ELSE {})} :
  \E elsewhere \in {{x \in g1 : x[1] \in s1 \ {i} /\ x[2] # s1 /\ ~Before(x[2], s1)}} :
  \E onward \in {{s \in {x[2] : x \in {y \in g1 : y[1] # i}} : i \in s /\ Before(s1, s)}} :
  \E silent \in {{k \in s1 \ {i} : Lacks(i, k, s1, g1, n1)}} :
  \E past \in {First(Present \ silent)} :
  \E steps \in {s0 # {} /\ elsewhere = {} /\ silent # {} /\ (late \/ Rule = "eager") /\ <<i, s1>> \in n1 /\ i \in past /\ Cardinality(past) >= Threshold} :
  \E s2 \in {IF s1 = {} THEN {} ELSE IF elsewhere # {} THEN Some(onward, s1) ELSE IF steps THEN past ELSE s1} :
  \E g2 \in {g1 \cup Over(i, s2)} : \E n2 \in {n1 \cup (IF s2 = s1 THEN {} ELSE Over(i, s2))} :
    /\ cur' = [cur EXCEPT ![i] = s2]
    /\ sg' = [sg EXCEPT ![i] = g2]
    /\ sn' = [sn EXCEPT ![i] = n2]
    /\ cert' = [cert EXCEPT ![i] = IF s2 # {} /\ s2 \subseteq Signers(s2, g2) /\ s2 \subseteq Signers(s2, n2) THEN s2 ELSE {}]
    /\ left' = left \cup {<<i, k, <<k, s1>> \in g1, late>> : k \in {x \in silent : steps}}

Away(m) == IF m < Misses THEN {{}} \cup {{p} : p \in Honest} ELSE {{}}
Tick(i) ==
  /\ ~Split
  /\ \E away \in Away(misses) : Do(i, Reading(i, away)) /\ misses' = misses + Cardinality(away)
  /\ UNCHANGED <<late, box, gaveSig, gaveSeen, lost>>
Read(i) ==
  /\ Split /\ ~box[i].read
  /\ \E away \in Away(misses) : box' = [box EXCEPT ![i] = Reading(i, away)] /\ misses' = misses + Cardinality(away)
  /\ UNCHANGED <<late, cur, sg, sn, cert, gaveSig, gaveSeen, lost, left>>
Act(i) ==
  /\ Split /\ box[i].read
  /\ Do(i, box[i])
  /\ box' = [box EXCEPT ![i] = Empty]
  /\ UNCHANGED <<late, gaveSig, gaveSeen, misses, lost>>

\* signSeatingOf writes seat_sigs, then seat_seen: a seat that stops between them never signs that SEEN
StopsBetween(i) ==
  /\ lost < Lost /\ cur[i] = {} /\ i \in S
  /\ cur' = [cur EXCEPT ![i] = S] /\ sg' = [sg EXCEPT ![i] = {<<i, S>>}] /\ lost' = lost + 1
  /\ UNCHANGED <<late, sn, cert, box, gaveSig, gaveSeen, misses, left>>

\* ---- the dishonest members
GivesSig(d, i) == d \in MayGiveSig /\ gaveSig' = gaveSig \cup {<<d, i>>} /\ UNCHANGED <<late, cur, sg, sn, cert, box, gaveSeen, misses, lost, left>>
GivesSeen(d, i) == d \in MayGiveSeen /\ <<d, i>> \in gaveSig /\ Cardinality(gaveSeen) < Hands /\ gaveSeen' = gaveSeen \cup {<<d, i>>}
  /\ UNCHANGED <<late, cur, sg, sn, cert, box, gaveSig, misses, lost, left>>
\* every honest member handed out its signature and SEEN over S, so a dishonest one can complete S and post it to a seat
CanStand(s) == \A k \in s \ Dishonest : <<k, s>> \in sg[k] /\ <<k, s>> \in sn[k]
Posts(d, i) == d \in MayGiveSeen /\ Dishonest \cap S \subseteq MayGiveSeen /\ CanStand(S) /\ (<<d, i>> \in gaveSeen \/ Cardinality(gaveSeen) < Hands)
  /\ cert' = [cert EXCEPT ![i] = Stands(@, S)] /\ gaveSeen' = gaveSeen \cup {<<d, i>>}
  /\ UNCHANGED <<late, cur, sg, sn, box, gaveSig, misses, lost, left>>

Heard == \A i, p \in Honest \cap S : <<p, S>> \in sg[i] /\ (<<p, S>> \in sn[p] => <<p, S>> \in sn[i])
GraceEnds == ~late /\ (InTime => Heard) /\ late' = TRUE /\ UNCHANGED <<cur, sg, sn, cert, box, gaveSig, gaveSeen, misses, lost, left>>

Next == \/ GraceEnds
        \/ \E i \in Honest : Tick(i) \/ Read(i) \/ Act(i) \/ StopsBetween(i)
        \/ \E d \in Dishonest \cap S, i \in Honest : GivesSig(d, i) \/ GivesSeen(d, i) \/ Posts(d, i)
Spec == Init /\ [][Next]_vars /\ WF_vars(GraceEnds) /\ \A i \in Honest : WF_vars(Tick(i)) /\ WF_vars(Read(i)) /\ WF_vars(Act(i))

\* ---- properties
\* every honest seat ends with the same certificate
P1_OneCertificate == <>[](\E s \in SUBSET Present : s # {} /\ \A i \in Honest : cert[i] = s)
\* no two seatings that can be certified are a pair today's rules call an equivocation
Signed == UNION {{x[2] : x \in sg[i]} : i \in Honest}
Certifiable == {s \in Signed : CanStand(s)}
P2_Ordered == \A a, b \in Certifiable : Ordered(a, b)
\* no member is left before the silent grace has ended
P3_NotSooner == \A x \in left : x[4]
\* an honest member that wrote its SEEN is not left by a seat that holds its signature: 2.0 would have kept it
P4_HonestKept == \A x \in left : x[2] \in Honest /\ x[3] => <<x[2], S>> \notin sn[x[2]]
\* witnesses
W_NobodyLeft == left = {}
W_NoTwoCertifiable == Cardinality(Certifiable) < 2
W_NoSignedLeft == \A x \in left : ~x[3]
W_NoHonestLeft == \A x \in left : x[2] \notin Honest
W_NoneHeldAcross == \A i, j \in Honest : cert[i] = {} \/ cert[j] = {} \/ cert[i] = cert[j]
=============================================================================
