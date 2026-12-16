# HARD (owner 2026-12-16): new game versions

New game versions never went live on time after midnight; every time we found bugs. From now on:

1. **Test thoroughly before a version goes live.** A new game version is posted in a day grid only after it is proven to work:
   - its own hosted client opens a real round of that version against a copy of the live seat tree (devnet or MacBook), through the real login page, in Chrome **and** WebKit;
   - a paid stake / order is confirmed, the game is played, and a result is signed by the committee;
   - the daily play test (#5112) is green against it.
   Numbers and screenshots go on the card **before** the version reaches the seats' app list.
2. **No new Bitcoin Arena client and no code change for a new version.** A new version is only the game's own package (manifest, plugin, hosted client built from the *current* client library). If it needs a change to the page/lobby, the login page, or seat code, that change ships first on its own, tested and live, and the version waits for a later day.
3. Only then does the version go on the seats, early enough that the duty posts its day grid at the normal time. No emergency or upgrade grids to rescue a version.
