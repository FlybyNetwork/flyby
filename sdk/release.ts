// Makes the SDK's files for the site, once the commit they need is public: node sdk/release.ts [folder]
// Both belong in the server's site/data, from where each build of the site takes them, and for now in dist/site too: the newest, and
// the same under its commit's name. That one has to stay for good, as projects and their lock files name it.
// Keep them in site/data here too: live/check.ts looks whether the site still has each.

import { join } from "node:path";
import { checkFor } from "../core.ts";
import { pack, publicCommit, release } from "./pack.ts";
import { FILE } from "./src/project.ts";

const file = pack(publicCommit());
checkFor(FILE, file);
console.log(await release(file, process.argv[2] ?? join(import.meta.dirname, "../site/data")));
