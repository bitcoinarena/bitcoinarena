// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE BACK KEY WHILE A GAME RUNS IN THE STAGE (kanban #8110): the frame's pages and the login page share the tab's history, so a step back moved the FRAME and threw the run away. While
// armed the login page holds STAGE_BACK_STEPS steps of its own above everything: a step back then moves the login page only, which makes them again. It never steps back by itself - what
// lies above its steps may be the frame's, and that would move the frame
// Once a game's own page has taken the frame, the hold stays after the game, above the lobby's step, until off(): a step back would else open the finished game's dead page (kanban #8110)
export const STAGE_BACK_STEPS = 2;

/** `win` the login page's window. say(on, framed): the lobby's word; loaded(): a load of the frame; off(): the stage closes, armed no more. */
export function stageBack({ win }) {
  let armed = false, took = false;   // took: a game's own page has taken the frame since the last off()
  const floorState = () => ({ arenaStage: 0 });
  const fill = () => { for (let n = (win.history.state && win.history.state.arenaStage) || 0; n < STAGE_BACK_STEPS; n++) win.history.pushState({ arenaStage: n + 1 }, '', win.location.href); };
  // The frame may have added steps above an earlier pair, and this page's own state does not say so: the entry it is on becomes the floor and the pair is made anew above all of it
  const raise = () => { win.history.replaceState(floorState(), '', win.location.href); fill(); };
  const popped = () => { if (armed) fill(); };
  const off = () => { armed = false; took = false; win.removeEventListener('popstate', popped); };
  return {
    say(on, framed) {
      if (!on) { if (took) raise(); else off(); return; }
      armed = true;
      win.addEventListener('popstate', popped);
      if (framed) raise();   // a game framed in the lobby: no load of this frame comes. A game's own page: at its load, never before (kanban #6953)
    },
    loaded() { if (armed) { took = true; raise(); } },
    off,
  };
}
