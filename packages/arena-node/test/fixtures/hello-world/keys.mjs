// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HELLO WORLD FIXTURE'S KEYS (kanban #4026, ruling 13781): made for tests only, from a fixed seed - public in this repository, worth
// nothing, never a seat's or a developer's. The developer key signs the fixture's manifest and its description; the attestor is a public key only.
export const TEST_DEV_SEED_HEX = '4041424242424242424242424242424242424242424242424242424242424242';   // the Ed25519 seed of the fixture's developer key (TEST ONLY)
export const TEST_DEV_PUBKEY = '4a1bc8a710f28892eb9f8f8b048ebac78f1ad091956953e40d6ef2c2e697517d';
export const TEST_ATTESTOR = '49c54e4cbbb598195ee7dcebb0d9202d1a688407b1038f7728add95de1b4f282';   // sha256('hello-world fixture attestor (test only)')
