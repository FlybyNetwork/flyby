// Makes a release's files in dist/release: the SDK, the core without the apps, their SHA-256 and the notes. It tags and uploads nothing.
// Usage: npm run release, in a clone of the newest public commit, as the SDK's file leads to that. The version is the one in package.json.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { checkFor, makeCore } from "./core.ts";
import { Stuck, versionOf } from "./gateway/src/build.ts";
import { pack, publicCommit, release } from "./sdk/pack.ts";
import { FILE, fileOf, REPOSITORY, SDK } from "./sdk/src/project.ts";

const root = import.meta.dirname;
const versionIn = (file: string) => JSON.parse(readFileSync(join(root, file), "utf8")).version as string;

/** What the changelog says of a version, as Markdown. */
export function notesOf(version: string, changelog = readFileSync(join(root, "site/docs/changelog/index.html"), "utf8")) {
  const [, text] = changelog.split(`<section id="v${version.replaceAll(".", "-")}">\n`)[1]?.split("</section>")[0]!.match(/<\/h2>\n([^]*)/) ?? [];
  if (!text) throw new Error(`The changelog has no section on ${version}`);
  return text
    .replace(/<a href="(\/?)([^"]+)">(.*?)<\/a>/g, (_, ours, to, what) => `[${what}](${ours && "https://flyby.network/"}${to})`)
    .replace(/<\/?details>\n?/g, "").replace(/<summary>(.*?)<\/summary>/g, "### $1\n")
    .replace(/<\/?code>/g, "`").replace(/<li>/g, "- ").replace(/<p>/g, "").replace(/<\/p>/g, "\n").replace(/<\/?(ul|li)>\n?/g, (tag) => (tag.startsWith("</") ? "\n" : ""))
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();
}

/** Why this checkout can't be released as `version` of `rev`, the newest public commit. */
export async function whyNot(version: string, rev: string, checkout = root, repository = REPOSITORY, site = SDK) {
  // In both places where the core's lists are cut, as each may have a toolchain of its own.
  const cargo = await versionOf("cargo", join(checkout, "engine")).then(() => versionOf("cargo", join(checkout, "stellar"))).then(() => undefined, (e) => (e instanceof Stuck ? e.message : "Install Rust first (https://rustup.rs), as cargo cuts the lists of the core's packages"));
  if (cargo) return cargo;
  if (!existsSync(join(checkout, "node_modules/typescript"))) return "This needs the packages first: npm ci";
  const git = (...args: string[]) => execFileSync("git", args, { cwd: checkout, encoding: "utf8" }).trim();
  if (git("rev-parse", "HEAD") !== rev) return `Run this in a clone of ${rev}, the newest public commit`;
  // GitHub would put the release on that tag's commit, whatever --target says.
  if (git("ls-remote", repository, `refs/tags/v${version}`)) return `There is a tag v${version} already`;
  const url = site.replace(FILE, fileOf(rev));
  const { ok, status } = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(20_000) }).catch(() => ({ ok: false, status: undefined }));
  if (!ok && status !== 404) return `${url} ${status ? `answers ${status}` : "can't be reached"}, so nobody knows whether the SDK's file is there. Try again later`;
  if (!ok) return `${url} answers ${status}, and the notes send people there. Put the SDK's file on the site first: node sdk/release.ts makes two files in site/data, and both go from there into site/data on the site's server, and for now into its dist/site`;
}

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
/** Tags the commit, and puts the files on GitHub. */
export const command = (version: string, rev: string, notes: string, files: string[]) =>
  `gh release create v${version} --target ${rev} --title "Flyby ${version}" --latest --notes-file ${[notes, ...files].map(quoted).join(" ")}`;

/** `rev` is the commit on GitHub that it is a release of. The SDK's file is the site's own, if it's there. The files of the last one stay until all are made. */
export async function makeRelease(rev: string, to = join(root, "dist/release"), site = SDK) {
  const version = versionIn("package.json");
  if (versionIn("sdk/package.json") !== version) throw new Error("package.json and sdk/package.json name two versions");
  const notes = notesOf(version);
  const folder = `${to}.new`;
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const files = [basename(makeCore(rev, folder)), fileOf(rev)];
  // In a folder of its own, as it also makes one under the name of the newest.
  const made = join(folder, "sdk");
  await release(pack(rev), made, site);
  const sdk = readFileSync(join(made, files[1]!));
  rmSync(made, { recursive: true });
  checkFor(files[1]!, sdk);
  writeFileSync(join(folder, files[1]!), sdk);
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
  rmSync(to, { recursive: true, force: true });
  renameSync(folder, to);
  return { version, files: [...files, "SHA256SUMS"].map((file) => join(to, file)), notes: join(to, "notes.md") };
}

if (process.argv[1] === import.meta.filename) {
  const rev = publicCommit(), why = await whyNot(versionIn("package.json"), rev);
  if (why) throw new Error(why);
  const { version, files, notes } = await makeRelease(rev);
  console.log(`Read ${notes}. Then this tags the commit and puts all of it on GitHub:\n\n  ${command(version, rev, notes, files)}`);
}
