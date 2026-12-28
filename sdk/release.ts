// Makes the SDK's file for the site, once the commit it needs is public: node sdk/release.ts <folder>
// It belongs beside the site's index.html. A later build of the site keeps it.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { FILE, pack, publicCommit } from "./pack.ts";

const commit = publicCommit();
const path = join(process.argv[2] ?? ".", FILE);
writeFileSync(path, pack(commit));
console.log(`${path} takes the crates from ${commit}`);
