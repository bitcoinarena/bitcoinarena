// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A SIGNED MANIFEST OF BEFORE 2.0 DOES NOT SAY (kanban #3967, §25A.2): of the games whose rounds the network still plays, the configs
// a game plays as one world per round (seed.js) and whether a series is one table (tableAnchorOf) - consensus facts of those game ids that no
// manifest written before them carries, so they cannot come from the nodes. Taken once from the known-good table (known-games.js) at the 2.0
// branch 54f1ec9da and never extended: it decides nothing about which game is shown, listed or playable (that is the census, game-listing.js,
// and the signed manifest, game-registry.js). By game id only; no game is named.
export const LEGACY_GAME_FACTS = Object.freeze({
  '495516ae59539661062cd72fd8716afbb378bd386297ab09b20aba0a2cd44150': Object.freeze({ sharedWorld: Object.freeze(['2170f25079f5652ba0633f4b44032c1c9b4dac094e6df99dd001e74b5586293d']) }),
  'c693585b01cef147f311e39c304f7b40f99774afc032f58db35ef8094cfa78dc': Object.freeze({ sharedWorld: Object.freeze(['2170f25079f5652ba0633f4b44032c1c9b4dac094e6df99dd001e74b5586293d']) }),
  'a75f54fd4f978a29ab6d39d9ef85c7adbe0576614634c679ae33d3e1c06164ea': Object.freeze({ seatsPerTable: true }),
  '90f462c823bdd382dce3a72c2bf25999575d727e8ea81459b8b4dce80b63339c': Object.freeze({ seatsPerTable: true }),
  '13699356aae534eeb753de4d441dc223698f429f25aeb30ea3e25f4b4e24993e': Object.freeze({ seatsPerTable: true }),
  '62a940ae282fe143b65802e2a36a1dd46618738fb55c12ab1f77e5955637573e': Object.freeze({ seatsPerTable: true }),
  '6bd6c0d1dbbd3a082c509576c6cc8b7d5e1cd3c9d7a739f12875101727aa6459': Object.freeze({ seatsPerTable: true }),
  '1e13b8e3eaffe11884b1a80fa4b004d90c56f136f4c208311ac4ebf1dfda79ff': Object.freeze({ seatsPerTable: true }),
  '045c0d33570f564a5b1a1fa08774e580bce44f9877204d4423703a67920c94da': Object.freeze({ seatsPerTable: true }),
  'e3e5752cf61d753fa790fe86d4c4cc830555d344dc69faa48beb7abd148f4493': Object.freeze({ seatsPerTable: true }),
  // kanban #3919: five ids the 2.0 table at 54f1ec9da missed (1.9's 0a105005d, 71efb5588, 99a1fc952 never ported) - the same facts 1.9 holds
  '147fad8e7a8ff4d4c20c7043a4ad6c2b8f7a00a4c98feccc289122b29d586f42': Object.freeze({ seatsPerTable: true }),
  '05d00dfe326f6941900543a15c828579126934f30a37f6eb2c1195cee602ad0e': Object.freeze({ seatsPerTable: true }),
  '769a47545b1f2316653c3f7d2b88bd1bbdbd6a543960a7c209fc4bccf8ce6c62': Object.freeze({ seatsPerTable: true }),
  '62899c8a8ae6f72f56d2994bb53b07e7cb0d6a6c32d0211c963cfeae0a7a2333': Object.freeze({ seatsPerTable: true }),
  '71036e7a85aad1ed25e549bdcea82ce7479ab349294af74b90f7f827f0904116': Object.freeze({ seatsPerTable: true }),
  'b8b88e233baac6671c8ac6da8193f816d7f552423a3888b184018b7b49839651': Object.freeze({ sharedWorld: Object.freeze(['2170f25079f5652ba0633f4b44032c1c9b4dac094e6df99dd001e74b5586293d']) }),
  '76f505108cfdb664e7f390c2a9390ad21ddb85d46966743695b02be3242bc93b': Object.freeze({ sharedWorld: Object.freeze(['2170f25079f5652ba0633f4b44032c1c9b4dac094e6df99dd001e74b5586293d']) }),
  '09bfe97a6a2b640b69ee9f4a175d25e091ee7229e536f1f3e1adc431f60afb1b': Object.freeze({ sharedWorld: Object.freeze(['2170f25079f5652ba0633f4b44032c1c9b4dac094e6df99dd001e74b5586293d']) }),
  'd325744b4a6b7351a8ba28ae235ef7f72e843eeac6ce5e05d65374aed77f8659': Object.freeze({ sharedWorld: Object.freeze(['2170f25079f5652ba0633f4b44032c1c9b4dac094e6df99dd001e74b5586293d']) }),
  'bb29d4291673b4bd019216bc8da4d749ef3996e6184aa5d1f68a4feea3b0ed8c': Object.freeze({ sharedWorld: Object.freeze(['2170f25079f5652ba0633f4b44032c1c9b4dac094e6df99dd001e74b5586293d']) }),
  'b6f824f777b069a02c56569162440ca935f780b2aef21038c939e24be7d668a6': Object.freeze({ sharedWorld: Object.freeze(['2170f25079f5652ba0633f4b44032c1c9b4dac094e6df99dd001e74b5586293d']) }),
  // kanban #4044 ported (#3918, measured on the mixed devnet's pin compare): 1.9's Next Block 9 and Rock Paper Scissors 15 are their parents
  // under new ids - the same facts as v8 (b6f824f7) and v14 (045c0d33), or a 2.0 seat would seed a v9 world, or seat a v15 table, unlike 1.9
  '9db73c4e7bc71b2ed191997120a695a62095e4c48429fc7f673513e508bbd5f2': Object.freeze({ sharedWorld: Object.freeze(['2170f25079f5652ba0633f4b44032c1c9b4dac094e6df99dd001e74b5586293d']) }),
  'bb105b55f0c539ab3bd943486c93d589ba59fbe2f024c6e8f08379385998bec0': Object.freeze({ seatsPerTable: true }),
});
