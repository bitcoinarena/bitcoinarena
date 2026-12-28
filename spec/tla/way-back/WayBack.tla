------------------------------ MODULE WayBack ------------------------------
(* One round, one player, two tabs over one storage: a stake lock kept from before a reload, and the entry sent under it (kanban #7814).
   A step is what the page does between two waits. A reload takes a tab's memory and the browser locks it held; storage, wallet and posts stay. *)
EXTENDS Naturals, FiniteSets, TLC
CONSTANTS Tabs, MaxPress, MaxReload, MaxDrop,
  Orders,       \* TRUE: every press has its own order number, so its own lock record; FALSE: the round's one record
  PressIn,      \* "intent": the press is kept with the intent, before any sats move, so its room is known; "none": not kept
  LooksAll,     \* a reload looks at every record of the round; FALSE: at order number 0 only
  ReloadLocks,  \* a reload that finds no lock makes one
  SaysUnclear,  \* a lock being handed over when its page closed: the player is told that nobody can tell, and nothing is locked over it; FALSE: it counts as not made
  Naming,       \* "bytes": the entry's bytes are written into the lock's record before the post, and only they are sent; "id": its id alone; "no": nothing
  BrowserLock,  \* reading and writing that name is one step (navigator.locks)
  GoesOn,       \* a join that has ended goes on with the next kept lock of the round
  SameLock,     \* an entry is named only on the very lock it was made for: the record may hold a newer one, after a refusal. "entry": the entry's own lock is compared;
                \* "lock": only the lock the tab holds; "no": nothing
  Releases,     \* a named entry no seat holds is let go of (#1254)
  Slow,         \* a lock still on its way may be read "not stored" and its record be called refused (#1584); the guardians may accept it later
  SeesAside,    \* such a lock is still seen when it is asked whether anything was locked
  MaxLate,      \* a run's entry names the tick it joins at: this many entries run out of time, and no seat takes one as new after that
  LateFirst,    \* that an entry is out of time is known before the seats are asked whether they have it; FALSE: looked at after their answer
  OwnRefusal    \* a refusal by every seat ends the press of the entry they refused; FALSE: of whatever record the player has by then
VARIABLES rec, nav, wallet, fed, sent, net, held, tab, npress, nentry, nre, ndrop, open, told, lie, aside, late
vars == <<rec, nav, wallet, fed, sent, net, held, tab, npress, nentry, nre, ndrop, open, told, lie, aside, late>>

Slots == 1..MaxPress
None == [p |-> 0, n |-> 0, l |-> 0]                                       \* no entry; an entry is [the press it was made of, its number, its lock]
Empty == [st |-> "none", lock |-> 0, press |-> 0, entry |-> None, over |-> FALSE]
Idle == [free |-> FALSE, pc |-> "idle", slot |-> 1, press |-> 0, lock |-> 0, ent |-> None, back |-> FALSE]
Locks == DOMAIN wallet                                                     \* locks that hold sats: number -> [press, slot]
Mine(s) == {l \in Locks : wallet[l].slot = s}
Go(t, pc) == tab' = [tab EXCEPT ![t].pc = pc]
With(t, l) == tab' = [tab EXCEPT ![t].pc = "fed", ![t].lock = l, ![t].ent = rec[tab[t].slot].entry]   \* the join goes on with that lock: its own copy of it, and of the entry named on it
Found(t) == wallet[tab[t].lock].press # tab[t].press                       \* kept from before, not made by this very join
Tell(t, ls) == told' = told \cup ls /\ Go(t, "told")
Unsettled(s) == rec[s].st \in {"intent", "kept"} /\ (IF rec[s].lock = 0 THEN TRUE ELSE rec[s].lock \notin told /\ held[rec[s].lock] = None)

Init == /\ rec = [s \in Slots |-> Empty] /\ nav = [s \in Slots |-> 0] /\ wallet = <<>> /\ fed = <<>> /\ sent = {} /\ net = {} /\ held = <<>>
        /\ tab = [t \in Tabs |-> Idle] /\ npress = 0 /\ nentry = 0 /\ nre = 0 /\ ndrop = 0 /\ open = TRUE /\ told = {} /\ lie = FALSE /\ aside = {} /\ late = {}

(* ---- the player and the world *)
Press(t) == /\ tab[t].pc \in {"idle", "told", "done"} /\ npress < MaxPress /\ open /\ npress' = npress + 1
            /\ tab' = [tab EXCEPT ![t] = [Idle EXCEPT !.pc = "look", !.press = npress + 1, !.slot = IF Orders THEN npress + 1 ELSE 1]]
            /\ UNCHANGED <<rec, nav, wallet, fed, sent, net, held, nentry, nre, ndrop, open, told, lie, aside>>
Reload(t) == /\ tab[t].pc # "idle" /\ nre < MaxReload /\ nre' = nre + 1
             /\ tab' = [tab EXCEPT ![t] = [Idle EXCEPT !.back = TRUE]] /\ nav' = [s \in Slots |-> IF nav[s] = t THEN 0 ELSE nav[s]]
             /\ UNCHANGED <<rec, wallet, fed, sent, net, held, npress, nentry, ndrop, open, told, lie, aside>>
Open(t) == /\ tab[t].pc = "idle" /\ npress > 0 /\ (tab[t].back \/ nre < MaxReload) /\ Go(t, "find")   \* the round's address, with no press; also in a tab that was never there
           /\ nre' = (IF tab[t].back THEN nre ELSE nre + 1) /\ UNCHANGED <<rec, nav, wallet, fed, sent, net, held, npress, nentry, ndrop, open, told, lie, aside>>
Close == open /\ open' = FALSE /\ UNCHANGED <<rec, nav, wallet, fed, sent, net, held, tab, npress, nentry, nre, ndrop, told, lie, aside>>
Decide == \E l \in Locks, d \in {"yes", "no"} : fed[l] = "open" /\ (d = "no" => held[l] = None) /\ fed' = [fed EXCEPT ![l] = d]
          /\ UNCHANGED <<rec, nav, wallet, sent, net, held, tab, npress, nentry, nre, ndrop, open, told, lie, aside>>
Arrive == \E x \in net : /\ net' = net \ {x} /\ held' = [held EXCEPT ![x.l] = IF open /\ @ = None /\ fed[x.l] # "no" /\ x.e \notin late THEN x.e ELSE @]   \* one lock is one entry, at the seats too
          /\ UNCHANGED <<rec, nav, wallet, fed, sent, tab, npress, nentry, nre, ndrop, open, told, lie, aside>>
Drop == \E x \in net : ndrop < MaxDrop /\ ndrop' = ndrop + 1 /\ net' = net \ {x} /\ UNCHANGED <<rec, nav, wallet, fed, sent, held, tab, npress, nentry, nre, open, told, lie, aside>>

Lapse == \E s \in Slots : rec[s].entry \notin late \cup {None} /\ Cardinality(late) < MaxLate /\ late' = late \cup {rec[s].entry}
         /\ UNCHANGED <<rec, nav, wallet, fed, sent, net, held, tab, npress, nentry, nre, ndrop, open, told, lie, aside>>

(* ---- the join *)
Look(t) == LET s == tab[t].slot IN
  /\ tab[t].pc = "look"                 \* a press: what is kept under its own key
  /\ CASE rec[s].st \in {"none", "refused"} -> Go(t, "intent") /\ UNCHANGED <<rec, told, aside>>
       [] rec[s].st = "unclear" -> Tell(t, Mine(s)) /\ UNCHANGED rec
       [] rec[s].st = "intent" -> Go(t, "ask") /\ UNCHANGED <<rec, told, aside>>
       [] rec[s].st = "kept" -> /\ rec' = IF rec[s].entry = None THEN [rec EXCEPT ![s].press = IF PressIn = "none" THEN 0 ELSE tab[t].press] ELSE rec
                                /\ With(t, rec[s].lock) /\ UNCHANGED told   \* the newest press goes in with the lock that is out
  /\ UNCHANGED <<nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, lie, aside>>
Find(t) ==
  /\ tab[t].pc = "find"                                         \* no press: the round's kept records
  /\ LET at == {s \in (IF LooksAll THEN Slots ELSE {1}) : Unsettled(s)} IN
     IF at # {} THEN \E s \in at : /\ tab' = [tab EXCEPT ![t].slot = s, ![t].lock = rec[s].lock, ![t].ent = rec[s].entry, ![t].pc = IF rec[s].st = "intent" THEN "ask" ELSE "fed"] /\ UNCHANGED <<told, lie, aside>>
     ELSE IF ReloadLocks THEN Go(t, "intent") /\ UNCHANGED <<told, lie, aside>>
     ELSE IF \E s \in Slots : rec[s].st = "unclear" THEN Tell(t, UNION {Mine(s) : s \in {x \in Slots : rec[x].st = "unclear"}}) /\ UNCHANGED lie
     ELSE IF SeesAside /\ aside # {} THEN Tell(t, aside) /\ UNCHANGED lie
     ELSE /\ Go(t, "told") /\ told' = told                               \* "nothing was locked" may be said only when no lock of the round is open
          /\ lie' = (lie \/ \E l \in Locks : fed[l] # "no" /\ held[l] = None /\ l \notin told)
  /\ UNCHANGED <<rec, nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, aside>>
Intent(t) == LET s == tab[t].slot IN
  /\ tab[t].pc = "intent"             \* keptLockStake: one browser lock a record, never waited for; the record read again inside it
  /\ IF nav[s] # 0 \/ rec[s].st \in {"intent", "unclear", "kept"} \/ ~open THEN Tell(t, {}) /\ UNCHANGED <<rec, nav>>
     ELSE /\ nav' = [nav EXCEPT ![s] = t] /\ rec' = [rec EXCEPT ![s] = [Empty EXCEPT !.st = "intent", !.press = IF PressIn = "intent" THEN tab[t].press ELSE 0]]
          /\ Go(t, "submit") /\ UNCHANGED told
  /\ UNCHANGED <<wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, lie, aside>>
Submit(t) == LET l == Cardinality(Locks) + 1 IN
  /\ tab[t].pc = "submit"  \* the wallet hands the transaction on and logs it
  /\ wallet' = wallet @@ (l :> [press |-> tab[t].press, slot |-> tab[t].slot]) /\ fed' = fed @@ (l :> "open") /\ held' = held @@ (l :> None) /\ Go(t, "save")
  /\ UNCHANGED <<rec, nav, sent, net, npress, nentry, nre, ndrop, open, told, lie, aside>>
Newest(s) == CHOOSE l \in Mine(s) : \A m \in Mine(s) : m <= l
Save(t) == LET s == tab[t].slot IN
  /\ tab[t].pc = "save" /\ nav' = [nav EXCEPT ![s] = 0]
  /\ rec' = [rec EXCEPT ![s] = [@ EXCEPT !.st = "kept", !.lock = Newest(s), !.press = IF PressIn = "none" THEN 0 ELSE tab[t].press]] /\ With(t, Newest(s))
  /\ UNCHANGED <<wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, told, lie, aside>>
Ask(t) == LET s == tab[t].slot IN
  /\ tab[t].pc = "ask"                    \* an intent: another tab is at it (it holds the browser lock), or its page closed while the lock was handed over
  /\ IF nav[s] # 0 THEN Tell(t, {}) /\ UNCHANGED rec
     ELSE IF rec[s].st # "intent" THEN (IF rec[s].st = "kept" THEN With(t, rec[s].lock) ELSE Go(t, "find")) /\ UNCHANGED <<rec, told, aside>>
     ELSE IF SaysUnclear THEN rec' = [rec EXCEPT ![s].st = "unclear"] /\ Tell(t, Mine(s))   \* the lock client cannot find its own submission again
     ELSE rec' = [rec EXCEPT ![s] = Empty] /\ Go(t, IF tab[t].press = 0 /\ ~ReloadLocks THEN "find" ELSE "intent") /\ UNCHANGED told
  /\ UNCHANGED <<nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, lie, aside>>
Fed(t) == LET s == tab[t].slot IN LET l == IF Found(t) /\ rec[s].st = "kept" THEN rec[s].lock ELSE tab[t].lock IN
  /\ tab[t].pc = "fed"                    \* refused by the guardians: no stake. A run waits for their yes, the other ways do not: both orders are here
  /\ \/ /\ fed[l] # "no" /\ tab' = [tab EXCEPT ![t].pc = "build", ![t].lock = l] /\ UNCHANGED <<rec, told, aside>>   \* the lock is read again: what was named on it was read before
     \/ /\ fed[l] = "no" \/ (Slow /\ Found(t) /\ fed[l] = "open" /\ rec[s].st = "kept" /\ rec[s].lock = l)
        /\ rec' = (IF rec[s].lock = l THEN [rec EXCEPT ![s].st = "refused"] ELSE rec) /\ aside' = (IF fed[l] = "no" THEN aside ELSE aside \cup {l})
        /\ IF Found(t) /\ tab[t].press # 0 THEN Go(t, "look") /\ UNCHANGED told ELSE Tell(t, {l})      \* the press goes on to a lock of its own
  /\ UNCHANGED <<nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, lie>>
Gone(t) == LET s == tab[t].slot IN                                          \* the record holds another lock now, or was called refused
  rec[s].st = "refused" \/ (SameLock # "no" /\ rec[s].lock # tab[t].lock) \/ (SameLock = "entry" /\ tab[t].ent # None /\ tab[t].ent.l # rec[s].lock)
Build(t) == LET s == tab[t].slot IN LET p == IF tab[t].press # 0 THEN tab[t].press ELSE rec[s].press IN
  /\ tab[t].pc = "build"
  /\ IF ~open \/ Gone(t) THEN Tell(t, {tab[t].lock}) /\ UNCHANGED nentry
     ELSE IF rec[s].entry # None THEN /\ UNCHANGED nentry
        /\ IF rec[s].entry \in late \/ ~LateFirst THEN Go(t, "seats") /\ UNCHANGED told
           ELSE IF (Naming = "bytes" /\ ~Releases) \/ tab[t].ent = rec[s].entry THEN tab' = [tab EXCEPT ![t].ent = rec[s].entry, ![t].pc = "post"] /\ UNCHANGED told
           ELSE IF Releases THEN Go(t, "seats") /\ UNCHANGED told ELSE Tell(t, {tab[t].lock})
     ELSE IF Naming = "bytes" /\ tab[t].ent # None /\ ~Releases THEN Go(t, "bind") /\ UNCHANGED <<nentry, told, aside>>   \* the entry read with the record goes out as it was
     ELSE IF p = 0 /\ PressIn # "none" THEN Tell(t, {tab[t].lock}) /\ UNCHANGED nentry        \* a lock of an older version: its choice is not known
     ELSE nentry' = nentry + 1 /\ tab' = [tab EXCEPT ![t].ent = [p |-> p, n |-> nentry + 1, l |-> tab[t].lock], ![t].pc = "bind"] /\ UNCHANGED told
  /\ UNCHANGED <<rec, nav, wallet, fed, sent, net, held, npress, nre, ndrop, open, lie, aside>>
Seats(t) == LET s == tab[t].slot IN
  /\ tab[t].pc = "seats"                                                  \* the seats are asked whether they have the entry named on the lock
  /\ tab' = [tab EXCEPT ![t].pc = "free", ![t].ent = rec[s].entry, ![t].free = held[tab[t].lock] = None /\ (Releases \/ ~LateFirst \/ rec[s].entry \in late)]
  /\ UNCHANGED <<rec, nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, told, lie, aside>>
Free(t) == LET s == tab[t].slot IN
  /\ tab[t].pc = "free"                                                   \* releaseUntakenEntry: every seat answered
  /\ IF tab[t].free /\ rec[s].entry = tab[t].ent /\ (Releases \/ tab[t].ent \in late)
     THEN rec' = [rec EXCEPT ![s].entry = None] /\ tab' = [tab EXCEPT ![t].pc = "build", ![t].ent = None] /\ UNCHANGED told ELSE Tell(t, {tab[t].lock}) /\ UNCHANGED rec
  /\ UNCHANGED <<nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, lie, aside>>
Bind(t) == LET s == tab[t].slot IN
  /\ tab[t].pc = "bind"
  /\ IF Naming # "no" /\ (rec[s].entry # None \/ Gone(t)) THEN Go(t, "build") /\ UNCHANGED rec
     ELSE IF Naming # "no" /\ BrowserLock THEN rec' = [rec EXCEPT ![s].entry = tab[t].ent] /\ Go(t, "post")
     ELSE Go(t, IF Naming = "no" THEN "post" ELSE "write") /\ UNCHANGED rec
  /\ UNCHANGED <<nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, told, lie, aside>>
Write(t) ==
  /\ tab[t].pc = "write" /\ Go(t, "post") /\ rec' = [rec EXCEPT ![tab[t].slot].entry = tab[t].ent]
  /\ UNCHANGED <<nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, told, lie, aside>>
Post(t) == LET x == [l |-> tab[t].ent.l, e |-> tab[t].ent] IN
  /\ tab[t].pc = "post"
  /\ IF open THEN sent' = sent \cup {x} /\ net' = net \cup {x} /\ Go(t, "wait") /\ UNCHANGED told ELSE Tell(t, {x.l}) /\ UNCHANGED <<sent, net>>
  /\ UNCHANGED <<rec, nav, wallet, fed, held, npress, nentry, nre, ndrop, open, lie, aside>>
Answer(t) == LET x == [l |-> tab[t].ent.l, e |-> tab[t].ent] IN LET s == tab[t].slot IN
  /\ tab[t].pc = "wait" /\ x \notin net
  /\ IF held[x.l] = x.e THEN Go(t, "done") /\ UNCHANGED told ELSE IF held[x.l] # None \/ fed[x.l] = "no" \/ ~open \/ x.e \in late THEN Tell(t, {x.l}) ELSE Go(t, "post") /\ UNCHANGED told
  /\ rec' = IF held[x.l] = None /\ fed[x.l] = "no" /\ rec[s].st = "kept" /\ (OwnRefusal => rec[s].entry = x.e) THEN [rec EXCEPT ![s].over = TRUE] ELSE rec   \* every seat refuses it
  /\ UNCHANGED <<nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, lie, aside>>

More(t) ==
  /\ GoesOn /\ tab[t].pc \in {"told", "done"} /\ \E s \in Slots : Unsettled(s) /\ nav[s] = 0 /\ \A u \in Tabs : tab[u].slot = s => tab[u].pc \in {"idle", "told", "done"}
  /\ tab' = [tab EXCEPT ![t] = [Idle EXCEPT !.pc = "find", !.back = TRUE]]
  /\ UNCHANGED <<rec, nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, told, lie, aside>>
Page(t) == More(t) \/ Look(t) \/ Find(t) \/ Intent(t) \/ Submit(t) \/ Save(t) \/ Ask(t) \/ Fed(t) \/ Build(t) \/ Seats(t) \/ Free(t) \/ Bind(t) \/ Write(t) \/ Post(t) \/ Answer(t)
Next == Lapse \/ (UNCHANGED late /\ (Close \/ Decide \/ Arrive \/ Drop \/ \E t \in Tabs : Press(t) \/ Reload(t) \/ Open(t) \/ Page(t)))
Spec == Init /\ [][Next]_vars /\ WF_vars(Arrive /\ UNCHANGED late) /\ WF_vars(Decide /\ UNCHANGED late) /\ \A t \in Tabs : WF_vars(Page(t) /\ UNCHANGED late) /\ WF_vars(tab[t].back /\ Open(t) /\ UNCHANGED late)

(* ---- what must hold *)
Lost(x) == x.e \in late /\ held[x.l] # x.e                                 \* no seat has it, and none will take it
OneEntryALock == \A x, y \in sent : x.l = y.l => x.e = y.e \/ Lost(x) \/ Lost(y)
OneLockAPress == \A l \in Locks : wallet[l].press # 0 /\ \A m \in Locks : wallet[l].press = wallet[m].press => l = m
OnlyWhatWasPressed == \A x \in sent : x.e.p # 0
NoLie == ~lie
KnowsItsPress == \A s \in Slots : rec[s].st = "kept" => rec[s].press # 0
OverIsItsOwn == \A s \in Slots : rec[s].over => fed[rec[s].lock] = "no"
OnItsOwnLock == \A s \in Slots : rec[s].entry = None \/ rec[s].entry.l = rec[s].lock
EnteredOrTold == \A l \in 1..MaxPress : (l \in Locks) ~> (l \in Locks /\ (held[l] # None \/ l \in told \/ fed[l] = "no"))
(* reached: each must fail *)
NeverSlowAccepted == ~(\E l \in aside : fed[l] = "yes" /\ \E m \in Locks : m > l /\ held[m] # None)
NeverMadeAgain == ~(\E l \in Locks : held[l] # None /\ \E x \in sent : x.l = l /\ Lost(x))
NeverResentByAnother == ~(\E x \in sent : \E t, u \in Tabs : t # u /\ tab[t].pc = "wait" /\ tab[u].pc = "wait" /\ tab[t].ent = x.e /\ tab[u].ent = x.e)
NeverInAfterReload == ~(\E l \in Locks : held[l] # None /\ nre > 0 /\ npress = 1 /\ \A t \in Tabs : tab[t].press = 0 /\ tab[t].pc = "done")
NeverSecondOrderIn == ~(\E l \in Locks : wallet[l].slot = 2 /\ held[l] # None /\ \A t \in Tabs : tab[t].press = 0)
=============================================================================
