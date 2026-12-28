// Makes the SDK's files for the site, once the commit they need is public: node sdk/release.ts [folder]
// Both belong in the server's site/data, from where each build of the site takes them, and for now in dist/site too: the newest, and
// the same under its commit's name. That one has to stay for good, as projects and their lock files name it.
// Keep them in site/data here too: live/check.ts looks whether the site still has each.

import { join } from "node:path";
import { pack, publicCommit, release } from "./pack.ts";

console.log(await release(pack(publicCommit()), process.argv[2] ?? join(import.meta.dirname, "../site/data")));
