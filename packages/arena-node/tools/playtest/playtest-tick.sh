#!/bin/bash
# SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
# Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
# kanban #5112: one tick of the daily play test on the test laptop (launchd io.bitcoinarena.playtest5112, every 10 min): daily.mjs decides whether
# a run is due (00:20Z daily, after a seat roll, after a page publish, load under 19) and runs it, one Chrome at a time (the canary's lock).
# Install: this directory's files to ~/arena-playtest-5112, the plist to ~/Library/LaunchAgents + launchctl bootstrap gui/$(id -u) <plist>.
# PLAYTEST_PUSH (user@test-host:blwp-testnet4/ops/playtest-5112.json) in ~/arena-playtest-5112/env: where the health watcher reads the result.
DIR=${PLAYTEST_DIR:-$HOME/arena-playtest-5112}; export PLAYTEST_DIR=$DIR
export PATH=$HOME/.nvm/versions/node/v24.22.3/bin:/usr/bin:/bin:/usr/sbin:/sbin
[ -f "$DIR/env" ] && set -a && . "$DIR/env" && set +a
cd "$DIR" || exit 2
exec >> "$DIR/tick.log" 2>&1
caffeinate -i node "$DIR/daily.mjs" --tick
