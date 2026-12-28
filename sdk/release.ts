// Makes the SDK's files for the site, once the commit they need is public: node sdk/release.ts [folder]
// Both belong in the server's site/data, from where each build of the site takes them, and for now in dist/site too: the newest, and
// the same under its commit's name. That one has to stay for good, as projects and their lock files name it.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contents, pack, publicCommit } from "./pack.ts";
import { FILE, fileOf, SDK } from "./src/project.ts";

const folder = process.argv[2] ?? join(import.meta.dirname, "../site/data");
mkdirSync(folder, { recursive: true });
const commit = publicCommit();
let file = pack(commit);
const stays = join(folder, fileOf(commit));
const url = SDK.replace(FILE, fileOf(commit));
const served = await fetch(url, { signal: AbortSignal.timeout(20_000) });
if (!served.ok && served.status !== 404) throw new Error(`${url} answers ${served.status}, so nobody knows whether it is there already`);
const before = [...(served.ok ? [Buffer.from(await served.arrayBuffer())] : []), ...(existsSync(stays) ? [readFileSync(stays)] : [])];
if (before.some((one) => contents(one) !== contents(file))) throw new Error(`${fileOf(commit)} is there with other contents, and projects may use it`);
// The very same bytes again, as lock files go by them.
file = before[0] ?? file;
for (const path of [stays, join(folder, FILE)]) {
  // Whole or not at all.
  writeFileSync(`${path}.new`, file);
  renameSync(`${path}.new`, path);
}
console.log(`${stays} and ${FILE} take the crates from ${commit}${served.ok ? ", and are what the site has" : ""}`);
