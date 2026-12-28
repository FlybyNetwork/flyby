// Makes the SDK's files for the site, once the commit they need is public: node sdk/release.ts <folder>
// Both belong beside the site's index.html: the newest, and the same under its commit's name. That one has to stay there for good,
// as projects and their lock files name it. A later build of the site keeps them all.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pack, publicCommit } from "./pack.ts";
import { FILE, fileOf } from "./src/project.ts";

const folder = process.argv[2] ?? ".";
const commit = publicCommit();
const file = pack(commit);
const stays = join(folder, fileOf(commit));
if (existsSync(stays) && !readFileSync(stays).equals(file)) throw new Error(`${stays} is there with other contents, and projects may use it`);
writeFileSync(stays, file);
writeFileSync(join(folder, FILE), file);
console.log(`${stays} and ${FILE} take the crates from ${commit}`);
