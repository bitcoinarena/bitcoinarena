---------------------------- MODULE PocketBack ----------------------------
(* A stake was locked in tab 1 under its pocket's phrase, "old". Every other tab of the browser has a phrase of its own and may take the old one back at a press (kanban #7940).
   Never may two tabs have a wallet on one phrase: they would spend one note twice. *)
EXTENDS Naturals, FiniteSets
CONSTANTS Tabs,      \* tab 1 locked the stake
          Rule,      \* "none": nothing is taken back; "lock": only with the browser's lock on the phrase, which the tab keeps until it is gone; "look": the lock is looked at and let go
          HasLocks,  \* the browser has locks
          Asks,      \* without locks nothing is taken back
          AtPress,   \* the phrase is written at the press, and not as the page goes
          Ends,      \* a press whose page stays is over after a moment: the lock is given back, and a later way out of the page changes nothing
          AsksLast,  \* what else this tab has under way is asked again as the page goes
          MaxLoad    \* how often a tab may be opened again by the player
VARIABLES pc,        \* "up" | "looked" | "leaving" | "closing" | "loading" | "closed"
          key,       \* the phrase in the tab's own storage; 0: none
          open,      \* the phrases a wallet of this tab may be open on
          lock,      \* phrase -> the tab that holds its lock, 0: nobody
          took,      \* it took the old phrase once
          taking,    \* pressed: the phrase is written as this page goes
          lent,      \* a phrase whose wallet this page reads for a moment under its lock (the merge, a collect), 0: none
          loads,
          own,       \* a stake of the phrase this page runs on is locked, and its entry is not in yet
          left       \* such a stake was left behind: the tab went on with another phrase
vars == <<pc, key, open, lock, took, taking, lent, loads, own, left>>
money == <<own, left>>
Old == 1
Phrases == Tabs                                        \* tab t starts with phrase t
Init == /\ pc = [t \in Tabs |-> "up"] /\ key = [t \in Tabs |-> t] /\ open = [t \in Tabs |-> {t}]
        /\ lock = [p \in Phrases |-> IF HasLocks THEN p ELSE 0] /\ took = [t \in Tabs |-> FALSE] /\ taking = [t \in Tabs |-> FALSE] /\ lent = [t \in Tabs |-> 0] /\ loads = [t \in Tabs |-> 0]
        /\ own = [t \in Tabs |-> FALSE] /\ left = FALSE
Free(p) == lock[p] = 0
LetGo(t) == [p \in Phrases |-> IF lock[p] = t THEN 0 ELSE lock[p]]
MayPress(t) == pc[t] = "up" /\ key[t] # Old /\ ~took[t] /\ (HasLocks \/ ~Asks) /\ Free(Old)

(* takeBack: the lock is asked for and kept; a "no" (another tab has it, or this very page reads that wallet) changes nothing, and the button stays *)
Press(t) == /\ Rule = "lock" /\ MayPress(t) /\ ~taking[t] /\ ~own[t]
            /\ lock' = (IF HasLocks THEN [lock EXCEPT ![Old] = t] ELSE lock) /\ taking' = [taking EXCEPT ![t] = TRUE]
            /\ key' = (IF AtPress THEN [key EXCEPT ![t] = Old] ELSE key)
            /\ pc' = [pc EXCEPT ![t] = "leaving"] /\ UNCHANGED <<open, took, lent, loads, money>>
(* the browser asks "leave the page?", and the player stays *)
Stay(t) == pc[t] = "leaving" /\ pc' = [pc EXCEPT ![t] = "up"] /\ UNCHANGED <<key, open, lock, took, taking, lent, loads, money>>
(* the page is still there some seconds after the press *)
End(t) == Ends /\ pc[t] = "up" /\ taking[t] /\ taking' = [taking EXCEPT ![t] = FALSE] /\ lock' = [lock EXCEPT ![Old] = IF @ = t THEN 0 ELSE @] /\ UNCHANGED <<pc, key, open, took, lent, loads, money>>
(* the player locks a stake, also in the moment between the press and the end of the page; and its entry goes in *)
Lock(t) == pc[t] \in {"up", "leaving"} /\ key[t] # 0 /\ key[t] # Old /\ ~own[t] /\ own' = [own EXCEPT ![t] = TRUE] /\ UNCHANGED <<pc, key, open, lock, took, taking, lent, loads, left>>
In(t) == pc[t] = "up" /\ own[t] /\ own' = [own EXCEPT ![t] = FALSE] /\ UNCHANGED <<pc, key, open, lock, took, taking, lent, loads, left>>
Look(t) == Rule = "look" /\ MayPress(t) /\ pc' = [pc EXCEPT ![t] = "looked"] /\ UNCHANGED <<key, open, lock, took, taking, lent, loads, money>>
Take(t) == pc[t] = "looked" /\ taking' = [taking EXCEPT ![t] = TRUE] /\ pc' = [pc EXCEPT ![t] = "leaving"] /\ UNCHANGED <<key, open, lock, took, lent, loads, money>>
(* the page reads the wallet of a kept phrase nobody holds, and lets go of it *)
Borrow(t) == /\ HasLocks /\ pc[t] = "up" /\ lent[t] = 0 /\ \E p \in Phrases : Free(p) /\ lent' = [lent EXCEPT ![t] = p] /\ lock' = [lock EXCEPT ![p] = t] /\ open' = [open EXCEPT ![t] = @ \cup {p}]
             /\ UNCHANGED <<pc, key, took, taking, loads, money>>
Return(t) == /\ lent[t] # 0 /\ lent' = [lent EXCEPT ![t] = 0] /\ lock' = [lock EXCEPT ![lent[t]] = 0] /\ open' = [open EXCEPT ![t] = @ \ {lent[t]}] /\ UNCHANGED <<pc, key, took, taking, loads, money>>
(* the page is gone: the phrase and the mark are written, its wallets end with it, and the browser lets go of its locks *)
Writes(t) == taking[t] /\ ~(AsksLast /\ own[t])
Gone(t) == /\ pc[t] \in {"leaving", "closing"} /\ pc' = [pc EXCEPT ![t] = IF pc[t] = "leaving" THEN "loading" ELSE "closed"]
           /\ key' = (IF Writes(t) THEN [key EXCEPT ![t] = Old] ELSE key) /\ took' = [took EXCEPT ![t] = @ \/ Writes(t)] /\ taking' = [taking EXCEPT ![t] = FALSE]
           /\ left' = (left \/ (Writes(t) /\ own[t])) /\ own' = (IF Writes(t) THEN [own EXCEPT ![t] = FALSE] ELSE own)
           /\ open' = [open EXCEPT ![t] = {}] /\ lent' = [lent EXCEPT ![t] = 0] /\ lock' = LetGo(t) /\ UNCHANGED loads
(* the keeper as the page loads: the phrase kept in the tab, else one that is free, else a new one (which harms nobody: not modelled). Held by another tab: dropped, and loaded again,
   or waited for where that is only a page reading it *)
Load(t) == /\ pc[t] = "loading"
           /\ \/ /\ key[t] # 0 /\ (Free(key[t]) \/ ~HasLocks) /\ pc' = [pc EXCEPT ![t] = "up"] /\ open' = [open EXCEPT ![t] = {key[t]}]
                 /\ lock' = (IF HasLocks THEN [lock EXCEPT ![key[t]] = t] ELSE lock) /\ UNCHANGED key
              \/ /\ key[t] # 0 /\ HasLocks /\ ~Free(key[t]) /\ key' = [key EXCEPT ![t] = 0] /\ UNCHANGED <<pc, open, lock, money>>
              \/ /\ key[t] = 0 /\ \E p \in Phrases : Free(p) /\ (HasLocks \/ \A u \in Tabs : p \notin open[u]) /\ key' = [key EXCEPT ![t] = p]
                 /\ UNCHANGED <<pc, open, lock, money>>
           /\ UNCHANGED <<took, taking, lent, loads, money>>
(* the player closes a tab, reloads it, or opens another in its place by the lobby's address, which has no phrase yet *)
Close(t) == pc[t] \in {"up", "looked", "leaving"} /\ pc' = [pc EXCEPT ![t] = "closing"] /\ UNCHANGED <<key, open, lock, took, taking, lent, loads, money>>
Reload(t) == /\ pc[t] = "up" /\ loads[t] < MaxLoad /\ loads' = [loads EXCEPT ![t] = @ + 1] /\ pc' = [pc EXCEPT ![t] = "leaving"] /\ UNCHANGED <<key, open, lock, took, taking, lent, money>>
Reopen(t) == /\ pc[t] = "closed" /\ loads[t] < MaxLoad /\ loads' = [loads EXCEPT ![t] = @ + 1] /\ key' = [key EXCEPT ![t] = 0] /\ took' = [took EXCEPT ![t] = FALSE] /\ own' = [own EXCEPT ![t] = FALSE]
             /\ pc' = [pc EXCEPT ![t] = "loading"] /\ UNCHANGED <<open, lock, taking, lent, left>>
(* the browser opens the closed tab again, or wakes one it had put to sleep: with everything its own storage held, the phrase and the mark among it *)
Restore(t) == /\ pc[t] = "closed" /\ loads[t] < MaxLoad /\ loads' = [loads EXCEPT ![t] = @ + 1] /\ pc' = [pc EXCEPT ![t] = "loading"] /\ UNCHANGED <<key, open, lock, took, taking, lent, money>>
Next == \E t \in Tabs : Press(t) \/ Stay(t) \/ End(t) \/ Lock(t) \/ In(t) \/ Look(t) \/ Take(t) \/ Borrow(t) \/ Return(t) \/ Gone(t) \/ Load(t) \/ Close(t) \/ Reload(t) \/ Reopen(t) \/ Restore(t)
Spec == Init /\ [][Next]_vars
FairSpec == Spec /\ \A t \in Tabs : WF_vars(End(t)) /\ WF_vars(Gone(t))

OneTabAPhrase == \A t, u \in Tabs : t # u => open[t] \cap open[u] = {}
OnePress == \A t, u \in Tabs : t # u => ~(taking[t] /\ taking[u])
Holds == HasLocks => \A t \in Tabs : \A p \in open[t] : lock[p] = t
RunsOnItsKey == \A t \in Tabs : pc[t] = "up" => key[t] \in open[t]
NeverLent == ~\E t \in Tabs : lent[t] = Old /\ pc[t] = "up" /\ ~took[t] /\ t # Old
NothingTaken == \A t \in Tabs : ~took[t]
NeverBack == ~\E t \in Tabs : took[t] /\ pc[t] = "up" /\ key[t] = Old
(* a tab that has the old phrase only in its storage has no wallet on it; two may have it there at once *)
NeverTwiceKept == ~\E t, u \in Tabs : t # u /\ key[t] = Old /\ key[u] = Old /\ pc[t] = "loading" /\ pc[u] = "up"
(* a second reload of the tab for the same phrase needs a tab without the mark *)
Once == [][\A t \in Tabs : took[t] /\ key[t] = Old /\ pc[t] = "up" /\ pc'[t] = "leaving" => loads'[t] > loads[t]]_vars
NothingLeft == ~left
(* no later way out of the page is still that press, and the old phrase is free for another tab *)
PressEnds == \A t \in Tabs : taking[t] ~> ~taking[t]
NeverStayed == ~\E t \in Tabs : pc[t] = "up" /\ taking[t] /\ own[t]
NeverLost == ~\E t \in Tabs : took[t] /\ pc[t] = "loading" /\ key[t] = 0
=============================================================================
