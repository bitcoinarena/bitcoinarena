---------------------------- MODULE OrderBatch ----------------------------
(***************************************************************************)
(* The seats' order book of one Up or Down window: two crossing orders, A  *)
(* (Up, two shares of budget) and B (Down, one share), from their locks to *)
(* the money.  File and line of every rule: README.md; here "ob" is        *)
(* packages/arena-node/src/order-batch.js, "ff" forfeit.js, "st"           *)
(* settlement.js, "sv" server.js.                                          *)
(*                                                                         *)
(* Time counts batch intervals (0.5 s) up to the close and only the order  *)
(* of the later limits: cutoff(k) = k + 1.  The outcome is taken as agreed *)
(* (module MarketOutcome).                                                 *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  Seats, T,      \* seats, threshold (7 and 5 live; 4 and 3 keep "two thresholds share more than may be faulty")
  L0, L1,        \* who leads batch 0 and 1
  K,             \* batches 0 .. K-1; the market closes at K
  Lag,           \* a set is signed in time up to cutoff + Lag                       (ob:304 #limitOf, 4 intervals live)
  Lapse,         \* an undecided batch lapses at cutoff + Lapse                       (ob:167, 20 intervals live)
  Outcome,       \* "UP", "DOWN" or "VOID"
  WithCancel,    \* the player of A cancels at some moment
  ExpB,          \* B's own expiry (0: none)                                          (book-ledger.js step 3)
  LastB,         \* A is placed at 0, B at 0 .. LastB
  LateLocks,     \* how many (seat, order) pairs may still lack the locks of a placed order when time moves on
  MaxDead, MaxRestart,
  Timely,        \* TRUE: time moves only when nothing between living seats is still on its way
  LastSlot,      \* TRUE: the market closes one interval earlier, batch K-1 is the last one that may be signed   (ob:2089 lastSlot, ruling 15989 B)
  LateProps,     \* how many proposals may reach a leader after it built its set: their seats refuse that set    (ob:915 "leaves out this seat's proposal")
  TwoSetsOff     \* mutation: a seat signs a batch though an earlier one is undecided (proves the guard is needed)

N      == Cardinality(Seats)
Leads  == <<L0, L1>>
Sym    == Permutations(Seats \ {L0, L1})      \* the seats that lead no batch are alike
Ks     == 0..(K - 1)
Orders == {"A", "B"}
Close  == IF LastSlot THEN K - 1 ELSE K
Fin    == K + Lapse            \* the outcome is final; every batch still open has lapsed (live: close + 11 min against 10 s)
G      == Fin + 1              \* final_after + 30 min (round-g.js)
End    == G + 1
None   == 99
Leader(k) == Leads[k + 1]      \* ob:294
Cut(k)    == k + 1             \* ob:301

VARIABLES
  now, up, dead, restarts,
  lock,      \* lock[s][o]: when the seat verified both locks of o (its door time), None: not yet
  can,       \* can[s]: when the seat took A's cancel
  bst,       \* bst[s][k]: "A" absent, "S" signed, "C" certified, "D" declined, "V" void       (ob:121)
  rec,       \* rec[k]: the one set its leader made: [o, c, no, nc] (orders, cancel, how many proposals name each,
             \* x: the seats that answered with a proposal it does not carry), t = "none" or "skip": no set
  rep,       \* rep[s][o]: the first batch for which the seat reported o                 (ob:570 market_reported)
  fate       \* fate[s][o]: "N", "CL" claiming, "RT" returning                          (ff:163)
vars == <<now, up, dead, restarts, lock, can, bst, rec, rep, fate>>

NoSet(t) == [t |-> t, o |-> {}, c |-> FALSE, no |-> [o \in Orders |-> 0], nc |-> 0, x |-> {}]
Made(k)  == rec[k].t = "set"
Lapsed(k) == now >= Cut(k) + Lapse
PastG    == now >= G

(* ---- what a seat holds ---- *)
CertAt(s) == {k \in Ks : bst[s][k] = "C"}
SigAt(s)  == {k \in Ks : bst[s][k] = "S"}
InBatch(s, o)  == {k \in CertAt(s) \cup SigAt(s) : o \in rec[k].o}
CanBatch(s)    == {k \in CertAt(s) \cup SigAt(s) : rec[k].c}
Min(S) == CHOOSE x \in S : \A y \in S : x <= y
\* the ledger over a set of certified batches: both orders in, A not cancelled before, B not expired: they cross and one share fills
Has(CS, o)  == \E k \in CS : o \in rec[k].o
Where(CS, o) == Min({k \in CS : o \in rec[k].o})
Filled(CS) == /\ Has(CS, "A") /\ Has(CS, "B")
              /\ LET a == Where(CS, "A")  b == Where(CS, "B")  m == IF a > b THEN a ELSE b IN
                 /\ ~\E k \in CS : rec[k].c /\ k <= m
                 /\ (ExpB = 0 \/ ExpB > Cut(m))
Cancelled(CS) == \E k \in CS : rec[k].c

Init ==
  /\ now = 0 /\ up = [s \in Seats |-> TRUE] /\ dead = 0 /\ restarts = 0
  /\ lock = [s \in Seats |-> [o \in Orders |-> None]]
  /\ can = [s \in Seats |-> None]
  /\ bst = [s \in Seats |-> [k \in Ks |-> "A"]]
  /\ rec = [k \in Ks |-> NoSet("none")]
  /\ rep = [s \in Seats |-> [o \in Orders |-> None]]
  /\ fate = [s \in Seats |-> [o \in Orders |-> "N"]]

(* ---- the player and the lock doors (sv:18305, 18347; market.js submitPick: the open tab posts to every seat) ---- *)
Placed(o) == \E s \in Seats : lock[s][o] # None
\* one step for the seats that get it at once (their order among each other changes nothing); M: living seats that do not have it yet
Place(o, M) == /\ ~Placed(o) /\ now <= (IF o = "A" THEN 0 ELSE LastB) /\ Cardinality(M) <= LateLocks /\ \A s \in M : up[s]
               /\ lock' = [s \in Seats |-> [lock[s] EXCEPT ![o] = IF up[s] /\ s \notin M THEN now ELSE None]]
               /\ UNCHANGED <<now, up, dead, restarts, can, bst, rec, rep, fate>>
Lock(s, o) == /\ up[s] /\ Placed(o) /\ lock[s][o] = None /\ now <= K
              /\ lock' = [lock EXCEPT ![s][o] = now]
              /\ UNCHANGED <<now, up, dead, restarts, can, bst, rec, rep, fate>>
\* POST /cancel, before the close only (ob:455); proposed once the order is in the book there (ob:564)
Cancel(s) == /\ WithCancel /\ up[s] /\ can[s] = None /\ now < Close /\ \E x \in Seats : lock[x]["A"] # None
             /\ can' = [can EXCEPT ![s] = now]
             /\ UNCHANGED <<now, up, dead, restarts, lock, bst, rec, rep, fate>>

(* ---- a proposal (ob:547): what the seat names for batch k ---- *)
Limit(k) == IF Cut(k) < Close THEN Cut(k) ELSE Close
Names(s, k, o)  == lock[s][o] < Limit(k) /\ InBatch(s, o) = {}
NamesCan(s, k)  == can[s] < Limit(k) /\ CanBatch(s) = {} /\ lock[s]["A"] # None

(* ---- the leader (ob:1885 lead, 1919 #leadOnce) ---- *)
Skip(k) == /\ rec[k].t = "none" /\ now >= Cut(k) /\ up[Leader(k)] /\ bst[Leader(k)][k] = "A"
           /\ rec' = [rec EXCEPT ![k] = NoSet("skip")]
           /\ UNCHANGED <<now, up, dead, restarts, lock, can, bst, rep, fate>>

AllLate == Cardinality(UNION {rec[j].x \X {j} : j \in Ks})
Build(k, Q, X) ==
  LET L == Leader(k)
      last == LastSlot /\ k = K - 1
      no == [o \in Orders |-> Cardinality({s \in Q : Names(s, k, o)})]
      nc == Cardinality({s \in Q : NamesCan(s, k)})
      held == {o \in Orders : \E s \in Q, j \in Ks : j < k /\ bst[s][j] = "S" /\ o \in rec[j].o}     \* ob:2161 giveUp: the undecided set's orders stay in it
      heldC == nc < T /\ \E s \in Q, j \in Ks : j < k /\ bst[s][j] = "S" /\ rec[j].c /\ Lapsed(j)            \* ob:2242 heldOutEvent, its cancel too
      ok(o) == no[o] >= T /\ Names(L, k, o) /\ o \notin held
      both == Cardinality({s \in Q : Names(s, k, "A") /\ Names(s, k, "B")}) >= T                      \* ob:2223, one threshold lists the set whole
      os == IF ok("A") /\ ok("B") /\ ~both THEN {"A"} ELSE {o \in Orders : ok(o)}
      cc == nc > 0 /\ ~heldC /\ lock[L]["A"] # None /\ CanBatch(L) = {} /\ (Has(CertAt(L), "A") \/ "A" \in os)
  IN
  /\ up[L] /\ rec[k].t = "none" /\ bst[L][k] = "A" /\ now >= Cut(k) /\ now <= Cut(k) + Lag
  /\ L \in Q /\ Cardinality(Q) >= T /\ \A s \in Q : up[s]
  \* asked, answered too late: it has written down what it reported, so it signs no set without its proposal (ob:570, 915)
  /\ X \cap Q = {} /\ (X # {} => AllLate + Cardinality(X) <= LateProps)
  /\ \A s \in X : up[s] /\ (NamesCan(s, k) \/ \E o \in Orders : Names(s, k, o))
  \* every pending batch first: certified, void or lapsed (ob:2090 plan); the last batch of the round goes on without the undecided one's orders
  \* (ob:2177, ruling 15989 B), unless the leader itself signed that one (ob:875)
  /\ TwoSetsOff \/ \A s \in Q, j \in Ks : (j < k /\ bst[s][j] = "S") => (Lapsed(j) \/ (last /\ bst[L][j] # "S"))
  /\ ~\E j \in Ks : j > k /\ bst[L][j] \in {"S", "C"}
  \* k-1's set is held, or none can still come (ob:2033 prevHeld)
  /\ IF TwoSetsOff \/ k = 0 THEN TRUE
     ELSE (rec[k - 1].t = "skip" \/ now > Cut(k - 1) + Lag \/ (\E s \in Q : bst[s][k - 1] \in {"S", "C", "V"})) = TRUE
  /\ os # {} \/ cc
  \* a cancel fewer than f + 1 proposals name is refused by the leader's own check: no set (ob:922)
  /\ cc => nc >= N - T + 1
  /\ (nc >= T /\ CanBatch(L) = {}) => cc
  \* its own signature is held to its own rules (ob:842 #signGuard, 954 #omitted)
  /\ \A o \in Orders : (no[o] >= T /\ (rep[L][o] <= k \/ Names(L, k, o)) /\ InBatch(L, o) = {}) => o \in os
  /\ rec' = [rec EXCEPT ![k] = [t |-> "set", o |-> os, c |-> cc, no |-> no, nc |-> nc, x |-> X]]
  /\ bst' = [bst EXCEPT ![L][k] = "S"]
  /\ rep' = [s \in Seats |-> [o \in Orders |-> IF s \in Q \cup X /\ Names(s, k, o) /\ rep[s][o] = None THEN k ELSE rep[s][o]]]
  /\ UNCHANGED <<now, up, dead, restarts, lock, can, fate>>

(* ---- a seat's signature (ob:765 #check, 842 #signGuard, 891 #reportsShown) ---- *)
Fits(s, k, late) ==
  LET r == rec[k]  below == {j \in CertAt(s) : j < k} IN
  /\ s \notin r.x                                                                                    \* ob:915
  /\ \A o \in r.o : lock[s][o] < Limit(k) /\ InBatch(s, o) = {}
  /\ r.c => /\ CanBatch(s) = {} /\ (Has(CertAt(s), "A") \/ "A" \in r.o)                              \* ob:829
  /\ (~r.c /\ r.nc >= T) => CanBatch(s) # {}
  /\ \A o \in Orders \ r.o : (rep[s][o] <= k /\ r.no[o] >= T) => \E j \in below \cup SigAt(s) : j < k /\ o \in rec[j].o
  /\ ~\E j \in Ks : j > k /\ (bst[s][j] = "C" \/ (~late /\ bst[s][j] = "S"))
  /\ (late /\ r.c) => ~\E j \in SigAt(s) : j > k /\ rec[j].c                                          \* ob:867
  /\ TwoSetsOff \/ ~\E j \in SigAt(s) : j < k /\ ~Lapsed(j)

\* POST /batch while the set is fresh: from its leader, who may die with some posts sent (ob:985 accept, 311 #pastLimit)
Sign(s, k) == /\ up[s] /\ Made(k) /\ bst[s][k] = "A" /\ now <= Cut(k) + Lag /\ Fits(s, k, FALSE)
              /\ bst' = [bst EXCEPT ![s][k] = "S"]
              /\ UNCHANGED <<now, up, dead, restarts, lock, can, rec, rep, fate>>
\* a living seat that holds the set pending: the next leaders decide it with a void ask that carries the record (ob:1264, 1320)
Asked(k) == \E p \in Seats : up[p] /\ bst[p][k] = "S"
LateOk(s, k) == up[s] /\ Made(k) /\ bst[s][k] = "A" /\ Asked(k) /\ ~Lapsed(k) /\ Fits(s, k, TRUE)
LateSign(s, k) == /\ LateOk(s, k) /\ now > Cut(k)
                  /\ bst' = [bst EXCEPT ![s][k] = "S"]
                  /\ UNCHANGED <<now, up, dead, restarts, lock, can, rec, rep, fate>>
\* no decline before the next cutoff, and none from a seat that can sign late
DeclineOk(s, k) == up[s] /\ Made(k) /\ bst[s][k] = "A" /\ Asked(k) /\ now >= Cut(k) + 1 /\ ~LateOk(s, k)
Decline(s, k) == /\ DeclineOk(s, k)
                 /\ bst' = [bst EXCEPT ![s][k] = "D"]
                 /\ UNCHANGED <<now, up, dead, restarts, lock, can, rec, rep, fate>>
\* the declines of T seats that signed nothing of k (ob:1550 applyVoid)
VoidOk(s, k) == /\ up[s] /\ Made(k) /\ bst[s][k] \in {"A", "D", "S"}
                /\ Cardinality({x \in Seats \ {Leader(k)} : up[x] /\ bst[x][k] \in {"D", "V"}}) >= T
Void(s, k) == /\ VoidOk(s, k)
              /\ bst' = [bst EXCEPT ![s][k] = "V"]
              /\ UNCHANGED <<now, up, dead, restarts, lock, can, rec, rep, fate>>

(* ---- the certificate (ob:1124 certify): T signatures, the leader's own stands in the record though he is dead (ob:2002) ---- *)
CertOk(s, k) == /\ up[s] /\ Made(k) /\ bst[s][k] \in {"A", "D", "S"} /\ Asked(k) /\ ~(Lapsed(k) /\ PastG)
                /\ Cardinality({x \in Seats : up[x] /\ bst[x][k] \in {"S", "C"}} \cup {Leader(k)}) >= T
\* every signer sends its signature to every seat (ob:1441 #gossipSignature, 1449 takeSignature): one that died since may have been heard, so
\* this may happen, but nothing waits for it (BatchDue asks CertOk)
CertMay(s, k) == /\ up[s] /\ Made(k) /\ ~(Lapsed(k) /\ PastG)
                 /\ Cardinality({x \in Seats : bst[x][k] \in {"S", "C"}} \cup {Leader(k)}) >= T
Certify(s, k) == /\ CertMay(s, k) /\ bst[s][k] = "S"
                 /\ bst' = [bst EXCEPT ![s][k] = "C"]
                 /\ UNCHANGED <<now, up, dead, restarts, lock, can, rec, rep, fate>>
\* POST /batch-certificate, and the read of the other seats' books (ob:2454 sync); an order the seat lacks is replayed with it (ob:2670)
TakeOk(s, k) == up[s] /\ bst[s][k] \in {"A", "D", "S"} /\ (\E p \in Seats : up[p] /\ bst[p][k] = "C") /\ ~(Lapsed(k) /\ PastG)
TakeCert(s, k) == /\ TakeOk(s, k)
                  /\ bst' = [bst EXCEPT ![s][k] = "C"]
                  /\ lock' = [lock EXCEPT ![s] = [o \in Orders |-> IF o \in rec[k].o /\ @[o] = None THEN now ELSE @[o]]]
                  /\ UNCHANGED <<now, up, dead, restarts, can, rec, rep, fate>>

(* ---- the return door (ff:554 #bookReturn over ob:2721 standing) ---- *)
Undecided(s) == \E k \in SigAt(s) : ~Lapsed(k)
WouldHold(s, o) == \E k \in SigAt(s) : Lapsed(k) /\ (o \in rec[k].o \/ Filled(CertAt(s) \cup {k}))
\* a seat that saw no order on the winning side pays everybody back, whatever its batches say (ff:575 #marketRefund, asked first at ff:557)
NobodyWon(s) == \/ Outcome = "UP" /\ lock[s]["A"] = None
                \/ Outcome = "DOWN" /\ lock[s]["B"] = None
ReturnOk(s, o) ==
  /\ up[s] /\ lock[s][o] # None /\ fate[s][o] = "N"
  /\ \/ (Outcome = "VOID" \/ NobodyWon(s)) /\ now >= Fin
     \/ /\ ~Undecided(s) /\ (WouldHold(s, o) => PastG) /\ ~Filled(CertAt(s))
        /\ (o = "A" /\ Cancelled(CertAt(s))) \/ now >= Fin
\* a seat commits first and writes RETURNING only with its share, for a list of T commitments (ff:458 #returning)
ShareOk(s, o) == ReturnOk(s, o) /\ Cardinality({x \in Seats : ReturnOk(x, o) \/ (up[x] /\ fate[x][o] = "RT")}) >= T
Return(s, o) == /\ ShareOk(s, o)
                /\ fate' = [fate EXCEPT ![s][o] = "RT"]
                /\ UNCHANGED <<now, up, dead, restarts, lock, can, bst, rec, rep>>

(* ---- the settlement (st:944 #bookPlan, 2456 #claiming): once T seats' books are read, a lapsed batch passed over ---- *)
SettleOk(s) ==
  /\ up[s] /\ Outcome # "VOID" /\ now >= Fin /\ ~Undecided(s) /\ Filled(CertAt(s))
  /\ \E H \in SUBSET Seats : /\ s \in H /\ Cardinality(H) >= T /\ \A p \in H : up[p] /\ CertAt(p) \subseteq CertAt(s)
  /\ fate[s]["A"] # "RT" /\ fate[s]["B"] # "RT" /\ ~(fate[s]["A"] = "CL" /\ fate[s]["B"] = "CL")
Settle(s) == /\ SettleOk(s)
             /\ fate' = [fate EXCEPT ![s] = [o \in Orders |-> "CL"]]
             /\ UNCHANGED <<now, up, dead, restarts, lock, can, bst, rec, rep>>

(* ---- faults and time ---- *)
Die(s) == /\ up[s] /\ dead < MaxDead
          /\ up' = [up EXCEPT ![s] = FALSE] /\ dead' = dead + 1
          /\ UNCHANGED <<now, restarts, lock, can, bst, rec, rep, fate>>
Back(s) == /\ ~up[s] /\ restarts < MaxRestart
           /\ up' = [up EXCEPT ![s] = TRUE] /\ restarts' = restarts + 1
           /\ UNCHANGED <<now, dead, lock, can, bst, rec, rep, fate>>

BatchDue == \E s \in Seats, k \in Ks :
                                       \/ CertOk(s, k) /\ bst[s][k] = "S"
                                       \/ TakeOk(s, k)
                                       \/ LateOk(s, k) /\ now > Cut(k)
                                       \/ (up[s] /\ Made(k) /\ bst[s][k] = "A" /\ now <= Cut(k) + Lag /\ Fits(s, k, FALSE))
                                       \/ DeclineOk(s, k)
                                       \/ VoidOk(s, k)
MoneyDue == \E s \in Seats : (SettleOk(s) \/ (\E o \in Orders : ShareOk(s, o)))
Missing  == {p \in Seats \X Orders : up[p[1]] /\ Placed(p[2]) /\ lock[p[1]][p[2]] = None}
Tick ==
  /\ now < End /\ Placed("A") /\ (now >= LastB => Placed("B"))
  /\ now <= K => Cardinality(Missing) <= LateLocks
  /\ (Timely \/ now + 1 = G \/ now + 1 = End) => ~BatchDue         \* half an hour before G, with a read every pass
  /\ now + 1 = End => ~MoneyDue
  /\ now' = now + 1
  /\ UNCHANGED <<up, dead, restarts, lock, can, bst, rec, rep, fate>>

Next ==
  \/ Tick
  \/ \E s \in Seats : Die(s) \/ Back(s) \/ Cancel(s) \/ Settle(s)
  \/ \E o \in Orders, M \in SUBSET Seats : Place(o, M)
  \/ \E s \in Seats, o \in Orders : Lock(s, o) \/ Return(s, o)
  \/ \E k \in Ks : Skip(k) \/ \E Q \in SUBSET Seats, X \in (IF LateProps = 0 THEN {{}} ELSE SUBSET Seats) : Build(k, Q, X)
  \/ \E s \in Seats, k \in Ks : Sign(s, k) \/ LateSign(s, k) \/ Decline(s, k) \/ Void(s, k) \/ Certify(s, k) \/ TakeCert(s, k)
Spec == Init /\ [][Next]_vars

(* ======================= the owner's words ======================= *)
Fates(o, f)  == Cardinality({s \in Seats : fate[s][o] = f})
Returned(o)  == Fates(o, "RT") >= T
Claimed      == Fates("A", "CL") >= T /\ Fates("B", "CL") >= T

\* what each player gets of a settled book (book-ledger.js bookSettlement): A put in 202, B 101; one share of each fills at 50c, 1 % fee
StakeOf(o) == IF o = "A" THEN 202 ELSE 101
Fee == 2
Paid(o) == IF Returned(o) THEN StakeOf(o)
           ELSE IF ~Claimed THEN 0
           ELSE IF o = "A" THEN 101 + (IF Outcome = "UP" THEN 200 ELSE 0)       \* the share never spent and its fee come back
           ELSE IF Outcome = "DOWN" THEN 200 ELSE 0

\* every seat signs the same batch and holds the same book: no batch certified here and void there
OneFate == \A k \in Ks : ~((\E s \in Seats : bst[s][k] = "C") /\ (\E s \in Seats : bst[s][k] = "V"))
\* an order is in one certified batch only: it is never matched twice
OneBatch == \A s, p \in Seats : \A j \in CertAt(s), k \in CertAt(p) : j # k => rec[j].o \cap rec[k].o = {} /\ ~(rec[j].c /\ rec[k].c)
\* no order filled that five seats did not hold before the close
NoLateFill == \A s \in Seats : \A k \in CertAt(s) : \A o \in rec[k].o : Cardinality({x \in Seats : lock[x][o] < Close}) >= T
\* a cancel racing with a fill never pays twice, and money is not made: a lock that went back is in no certified fill a living seat settles
ReturnedNotFilled == Outcome # "VOID" => \A o \in Orders : Returned(o) => ~Claimed /\ ~\E s \in Seats : up[s] /\ Filled(CertAt(s))
Conserved == Paid("A") + Paid("B") <= StakeOf("A") + StakeOf("B")
\* at the end every stake a threshold of living seats knows is back or paid out, without waiting a day for the lock's own expiry
KnownTo(o) == Cardinality({s \in Seats : up[s] /\ lock[s][o] # None})
EveryStakeOut == (now = End /\ dead - restarts <= N - T) => \A o \in Orders : KnownTo(o) >= T => (Returned(o) \/ Claimed)
FullBooks == (now = End /\ Claimed) => Paid("A") + Paid("B") + Fee = StakeOf("A") + StakeOf("B")
\* not a money rule: no order is caught in a batch that lapsed (it trades no more, its stake waits for G, 30 min after the result)
NoOrderCaught == \A k \in Ks : (Made(k) /\ Lapsed(k) /\ now <= Fin) => \/ rec[k].o = {} \/ ~Asked(k) \/ \E s \in Seats : bst[s][k] = "C"
\* reach checks: each must be violated, or the model never gets there
CanFill   == ~Claimed
CanCancel == ~(Returned("A") /\ now < Fin)
CanVoid   == ~\E s \in Seats, k \in Ks : bst[s][k] = "V"
===========================================================================
