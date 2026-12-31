# Our patches to the engine

A session runs on [Thruput](https://github.com/thruputchain), the work of its developers. These 34 patches are for how a session uses it: a block
about every 10 ms, many small calls, one machine. 25 are for its core (`hogd/`), and 9 for the program around it (`thruput/`).
They are applied in order. Each says at its top what it does, and [the operator page](https://flyby.network/docs/operator/#patches) has a line on each.
Nobody outside our team has reviewed them.

`Dockerfile` builds the engine with them for Linux, and `mac.sh` for a Mac. `npm start` fetches [our finished builds](https://flyby.network/docs/operator/#our-engine).

## Which ones a session needs

A session without a council also runs on Thruput's own release, with `npm start -- --release`. Our tests run on both.

| For | Patches |
| --- | --- |
| A council | `hogd` 24. Members run every block again, and without it one call can make theirs come out differently |
| Any session on our build | `hogd` 25. An earlier build without it lost 3 of 5,751 receipts that it had given out, when a block couldn't be written to the disk |
| Blocks on demand, letting old blocks go, long reads | `hogd` 17 and 22, `thruput` 01 to 03, 06, 08 and 09 |
| Speed | `hogd` 01 to 11 and 13 to 15, `thruput` 05 |
| Less disk and memory | `hogd` 20, 21 and 23, `thruput` 07 |
| Only builds, tests and the API reference | `hogd` 12, 16, 18 and 19, `thruput` 04 |

## New engine versions

We're on Thruput 0.49.1 with core 0.1.38-rc.2, and haven't moved the patches to a newer version yet. This is what a move takes:

1. **Rebase.** Name the new commits in `Dockerfile`, which `mac.sh` reads too, and the new versions there, in `mac.sh` and in `gateway/src/version.ts`.
   Apply the patches in order. Drop those that Thruput no longer needs, and repair those that no longer fit.
2. **Test.** Run the engine's own tests, then ours on Thruput's release and on our build. `gateway/test/engines.test.ts` lets the two take turns on one session's folder.
3. **Name and pin.** Give the build a new name, as in `thruput/09`, and publish it. Its SHA-256 goes into `gateway/src/build.ts`, and `npm start` unpacks nothing else.
   A test fails if the council member's image or the operator page names another one.
4. **Build the contracts again.** They run only on the engine version they were built for, so a session on a new one starts empty.
   [What that means for an app](https://flyby.network/docs/if-thruput-changes/#new-version)

Each patch that Thruput takes in is one less to move. We've offered one so far, `hogd` 02, in [hogd issue 4938](https://github.com/thruputchain/hogd/issues/4938), which is open.
