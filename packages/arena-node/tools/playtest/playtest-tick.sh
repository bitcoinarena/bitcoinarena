#!/bin/bash
# SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
# Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
# kanban #6079: the one copy of the play test is tools/playtest
exec "$(dirname "$0")/../../../../tools/playtest/playtest-tick.sh" "$@"
