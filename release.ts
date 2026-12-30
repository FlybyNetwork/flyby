// Makes a release's files in dist/release: the SDK, the core without the apps, their SHA-256 and the notes. It tags and uploads nothing.
// Usage: npm run release, in a clone of the newest public commit, as the SDK's file leads to that. The version is the one in package.json.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { makeCore } from "./core.ts";
import { pack, publicCommit, release } from "./sdk/pack.ts";
import { fileOf } from "./sdk/src/project.ts";

const root = import.meta.dirname;
const versionIn = (file: string) => JSON.parse(readFileSync(join(root, file), "utf8")).version as string;

/** What the changelog says of a version, as Markdown. */
export function notesOf(version: string, changelog = readFileSync(join(root, "site/docs/changelog/index.html"), "utf8")) {
  const [, text] = changelog.split(`<section id="v${version.replaceAll(".", "-")}">\n`)[1]?.split("</section>")[0]!.match(/<\/h2>\n([^]*)/) ?? [];
  if (!text) throw new Error(`The changelog has no section on ${version}`);
  return text
    .replace(/<a href="(\/?)([^"]+)">(.*?)<\/a>/g, (_, ours, to, what) => `[${what}](${ours && "https://flyby.network/"}${to})`)
    .replace(/<\/?code>/g, "`").replace(/<li>/g, "- ").replace(/<p>/g, "").replace(/<\/p>/g, "\n").replace(/<\/?(ul|li)>\n?/g, (tag) => (tag.startsWith("</li") ? "\n" : ""))
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();
}

/** `rev` is the commit on GitHub that it is a release of. */
export async function makeRelease(rev: string, folder = join(root, "dist/release")) {
  const version = versionIn("package.json");
  if (versionIn("sdk/package.json") !== version) throw new Error("package.json and sdk/package.json name two versions");
  const notes = notesOf(version);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const core = makeCore(), files = [basename(core), fileOf(rev)];
  renameSync(core, join(folder, files[0]!));
  // In a folder of its own, as it also makes one under the name of the newest.
  const made = join(folder, "sdk");
  await release(pack(rev), made);
  renameSync(join(made, files[1]!), join(folder, files[1]!));
  rmSync(made, { recursive: true });
  const sums = files.map((file) => `${createHash("sha256").update(readFileSync(join(folder, file))).digest("hex")}  ${file}\n`).join("");
  writeFileSync(join(folder, "SHA256SUMS"), sums);
  writeFileSync(join(folder, "notes.md"), `${notes}

## Files

- \`${files[0]}\` is for reading and building on the core without the apps.
- \`${files[1]}\` is the SDK: \`npm install https://flyby.network/${files[1]}\`

\`\`\`
${sums}\`\`\`

Made from commit ${rev}.
`);
  return { version, files: [...files, "SHA256SUMS"].map((file) => join(folder, file)), notes: join(folder, "notes.md") };
}

if (process.argv[1] === import.meta.filename) {
  const rev = publicCommit();
  if (execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim() !== rev) throw new Error(`Run this in a clone of ${rev}, the newest public commit`);
  const { version, files, notes } = await makeRelease(rev);
  console.log(`Read ${notes}. Then this tags the commit and puts all of it on GitHub:\n\n  gh release create v${version} --target ${rev} --title "Flyby ${version}" --latest --notes-file ${notes} ${files.join(" ")}`);
}
