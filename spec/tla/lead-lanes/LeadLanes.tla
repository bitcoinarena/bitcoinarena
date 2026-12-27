----------------------------- MODULE LeadLanes -----------------------------
(* What the leader of batch k sends to ONE other seat (order-batch.js #leadOnce, #decide; kanban #3757): the void asks of lapsed batches,     *)
(* what it decides on them, a lower batch's ask for a late signature, and the set of k. An ask may stay unanswered. README.md has the rest. *)
EXTENDS Naturals, Sequences, FiniteSets
CONSTANTS J,      \* the lapsed batches this lead decides
          C,      \* VOID_CONCURRENCY
          Rule    \* "lane": all in one lane (before #3757); "aside": the code; "loose": posts hold nothing back; "shared": asks and posts share the C slots
VARIABLES ask,    \* J -> "no", "waiting", "flying", "answered"
          post,   \* J -> "no", "waiting", "flying", "there": what was decided on it, on its way to the seat
          main,   \* "late", "set" -> "no", "queued", "there"
          behind, \* "late", "set" -> the posts queued before it
          lane    \* Rule "lane": the order of everything sent
vars == <<ask, post, main, behind, lane>>
M == {"late", "set"}
A(j) == <<"ask", j>>
P(j) == <<"post", j>>
X(m) == <<"main", m>>
Flying(f) == Cardinality({j \in J : f[j] = "flying"})
Room(f) == IF Rule = "shared" THEN Flying(ask) + Flying(post) < C ELSE Flying(f) < C
Turn(x) == Rule # "lane" \/ (lane # <<>> /\ Head(lane) = x)
Queue(x) == lane' = IF Rule = "lane" THEN Append(lane, x) ELSE lane
Pop == lane' = IF Rule = "lane" THEN Tail(lane) ELSE lane

Init == /\ ask = [j \in J |-> "no"] /\ post = [j \in J |-> "no"]
        /\ main = [m \in M |-> "no"] /\ behind = [m \in M |-> {}] /\ lane = <<>>

Decide(j) == ask[j] = "no" /\ main["set"] = "no" /\ ask' = [ask EXCEPT ![j] = "waiting"] /\ Queue(A(j)) /\ UNCHANGED <<post, main, behind>>
SendAsk(j) == ask[j] = "waiting" /\ Turn(A(j)) /\ Room(ask) /\ ask' = [ask EXCEPT ![j] = "flying"] /\ UNCHANGED <<post, main, behind, lane>>
Answer(j) == ask[j] = "flying" /\ ask' = [ask EXCEPT ![j] = "answered"] /\ Pop /\ UNCHANGED <<post, main, behind>>
(* void or certified: the other seats' answers can be enough, so this seat's own answer is not needed *)
Decided(j) == ask[j] # "no" /\ post[j] = "no" /\ post' = [post EXCEPT ![j] = "waiting"] /\ Queue(P(j)) /\ UNCHANGED <<ask, main, behind>>
SendPost(j) == post[j] = "waiting" /\ Turn(P(j)) /\ Room(post) /\ post' = [post EXCEPT ![j] = "flying"] /\ UNCHANGED <<ask, main, behind, lane>>
PostThere(j) == post[j] = "flying" /\ post' = [post EXCEPT ![j] = "there"] /\ Pop /\ UNCHANGED <<ask, main, behind>>
(* the set of k is built at any time (giveUp), the late ask only before it *)
Send(m) == /\ main[m] = "no" /\ main["set"] = "no"
           /\ main' = [main EXCEPT ![m] = "queued"] /\ behind' = [behind EXCEPT ![m] = {j \in J : post[j] # "no"}]
           /\ Queue(X(m)) /\ UNCHANGED <<ask, post>>
Free(m) == /\ main[m] = "queued" /\ Turn(X(m)) /\ (m = "set" => main["late"] # "queued")
           /\ (Rule \in {"aside", "shared"} => \A j \in behind[m] : post[j] = "there")
There(m) == Free(m) /\ main' = [main EXCEPT ![m] = "there"] /\ Pop /\ UNCHANGED <<ask, post, behind>>

Next == \/ \E j \in J : Decide(j) \/ SendAsk(j) \/ Answer(j) \/ Decided(j) \/ SendPost(j) \/ PostThere(j)
        \/ \E m \in M : Send(m) \/ There(m)
Spec == Init /\ [][Next]_vars

(* the seat has what was decided before it was asked for a late signature, and before it is handed the set *)
DecisionsSeenFirst == \A m \in M : main[m] = "there" => \A j \in behind[m] : post[j] = "there"
(* no unanswered ask of a lapsed batch holds up the late ask, the set or a decision: one of them can always go on *)
Busy == (\E m \in M : main[m] = "queued") \/ \E j \in J : post[j] \in {"waiting", "flying"}
NoAskHoldsUp == Busy => \/ \E m \in M : Free(m)
                        \/ \E j \in J : post[j] = "flying" \/ (post[j] = "waiting" /\ Turn(P(j)) /\ Room(post))
Bounded == Flying(ask) <= C /\ Flying(post) <= C
(* partners: each must be violated, so the states the properties speak of are reached *)
NeverSetBehindPost == ~(main["set"] = "queued" /\ main["late"] = "there" /\ \E j \in behind["set"] : post[j] # "there")
NeverFullOfAsks == ~(Flying(ask) = C /\ (\E j \in J : ask[j] = "waiting") /\ main["set"] = "there")
=============================================================================
