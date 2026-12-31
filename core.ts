// Puts the core, without the apps, into dist/flyby-core-<version>.tar.gz. It installs, builds and tests by itself.
// Usage: npm run core. Needs Rust, as cargo cuts the lists of its packages to what is left.

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, normalize, relative } from "node:path";
import { gunzipSync } from "node:zlib";
import { WITHOUT_WALLET } from "./apps/renamed.ts";

const root = import.meta.dirname;
const { version, engines, overrides, devDependencies, scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
/** All of these belong to it. From apps/ comes only what they import, and apps/starter, the counter's page. */
const CORE = /^(gateway|sdk\/src|examples|apps\/starter|(engine|stellar)\/.+)\/|^(engine|stellar)\/[^/]+\.toml$|^(engine|stellar)\/Cargo\.lock$|^contracts\/(build\.sh|(engine|stellar)\/)|^(LICENSE|\.gitignore|old-node\.cjs|tsconfig\.json|sdk\/package\.json)$/;
/** Tests that go through an app, or look at what all apps have, and what only they need. */
const LEFT_OUT = [
  ...["auction", "board", "budget", "coinflip", "exchange", "memory", "offer", "predict", "rest", "room", "roulette", "rush", "stream", "tapline", "unsettled"].map((name) => `gateway/test/${name}.test.ts`),
  "gateway/test/crowd.ts", "gateway/scripts/draws.ts", "gateway/scripts/memory.ts", "apps/launch.test.ts", "apps/owed.test.ts", "apps/preview.test.ts", "apps/stale.test.ts", "apps/why.test.ts",
];
const OTHER = "FLYBY_ENGINE names another one.";
/** There it takes any engine that it finds before it fetches one. */
const STILL = "\\`npm start\\` fetches it again once there is no other one.";
/** What goes out of a file that is needed: the wallets, and single tests that use an app. */
const CUTS: Record<string, [from: string | RegExp, to: string][]> = {
  "apps/why.ts": WITHOUT_WALLET,
  // Two tests that look at the pages of all apps.
  "apps/buttons.test.ts": [
    [/import .* from "node:fs";\n/, ""], [/import .* from "\.\/own\.ts";\n/, ""], [/import .* from "\.\/pretend\.buttons\.ts";\n/, ""],
    [/\ntest\("no page has a button that can never be pressed"[^]*?\n\}\);\n/, ""],
    [/\ntest\("a button that is put away is gone at once, [^]*?\n\}\);\n/, ""],
  ],
  // start.ts has that option, and it isn't here.
  "gateway/src/build.ts": [["\\`npm start -- --release\\` takes Thruput's own release.", OTHER], ["They're in engine-patches.", "They're in the repository's engine-patches."]],
  "gateway/src/install.ts": [["`npm start -- --release` takes Thruput's own release.", OTHER], ["again from engine-patches,", "again from the repository's engine-patches,"],
    ["\\`npm start\\` alone fetches it again.", STILL]],
  "gateway/src/node.ts": [["`npm start` without --release fetches", "`npm start` fetches"]],
  "gateway/test/engines.test.ts": [["`npm start -- --release` first: it gets", "`npm run setup` first: it gets"]],
  "gateway/test/install.test.ts": [["`npm start -- --release` takes Thruput's own release.", OTHER], ["\\`npm start\\` alone fetches it again.", STILL]],
  "gateway/test/build.test.ts": [["`npm start -- --release` takes Thruput's own release\\.", OTHER], [/\ntest\("the page for operators [^]*?\n\}\);\n/, ""]],
  "gateway/test/catch-up.test.ts": [[/\ntest\("no contract of ours takes a bet at a price that still looks new [^]*?\n\}\);\n/, ""]],
  "gateway/test/client.test.ts": [
    [/import .* from "\.\.\/\.\.\/apps\/deposit\.ts";\n/, ""],
    [/\ntest\("a deposit that was approved and ran out is told as that, [^]*?\n\}\);\n/, ""],
  ],
  "gateway/test/member-main.test.ts": [[/\ntest\("a member takes the line of [^]*?\n\}\);\n/, ""]],
  "gateway/test/node.test.ts": [[/\ntest\("the engine that a member's image and the operator page name [^]*?\n\}\);\n/, ""]],
  "gateway/test/server.test.ts": [
    [/import .* from "\.\.\/\.\.\/site\/.*\n/, ""],
    [/import .* from "\.\.\/\.\.\/apps\/holdfast\/.*\n/, ""],
    [/\ntest\("a practice counter [^]*?\n\}\);\n/, ""],
    [/\ntest\("behind one address fit eight players of Holdfast [^]*?\n\}\);\n/, ""],
  ],
  "gateway/test/roundtrip.test.ts": [
    [/(import .* from "\.\.\/\.\.\/apps\/.*\n)+/, ""],
    [/test\("those dollars come back to Roulette, [^]*?\n\}\);\n\n/, ""],
  ],
};
/** Throws if the text has nothing to change there, as it was written for an older one. */
export function changed(file: string, text: string, changes = CUTS[file] ?? []) {
  // Not in an import or an address.
  text = text.replace(/(?<![\w./"])live\/(member\.sh|compose\.yaml)/g, "the repository's live/$1");
  for (const [from, to] of changes) {
    const before = text;
    text = text.replace(from, to);
    if (text === before) throw new Error(`${file} has no ${from}, which core.ts takes out`);
  }
  return text;
}

/** Every file of the core, from the names of all that git keeps. Throws if one needs a file that isn't in it. */
export function coreFiles(all: string[], read = (file: string) => readFileSync(join(root, file), "utf8")) {
  const apps = all.flatMap((file) => /^apps\/([^/]+)\/(?:contract|stellar)\/Cargo\.toml$/.exec(file)?.[1] ?? []);
  const isAnApps = new RegExp(`^contracts/.*/(flyby_)?(${apps.join("|")})\\.|^sdk/src/bindings/stellar/(${apps.join("|")})/`);
  const there = new Set(all);
  const files = new Set(all.filter((file) => CORE.test(file) && !isAnApps.test(file) && !LEFT_OUT.includes(file)));
  for (const file of files) {
    if (!/\.(ts|js|cjs)$/.test(file)) continue;
    const text = changed(file, read(file));
    const named = [
      ...[...text.matchAll(/\b(?:from |import |import\(|URL\()"(\.\.?\/[^"?]+)"/g)].map(([, path]) => join(dirname(file), path!)),
      ...[...text.matchAll(/\bjoin\(root, "([^"]+)"\)/g)].map(([, path]) => path!),
      ...[...text.matchAll(/\bengineCode\("(\w+)"\)/g)].map(([, name]) => `contracts/engine/${name}.rv32a`),
      ...[...text.matchAll(/"(flyby_\w+)"/g)].map(([, name]) => `contracts/stellar/${name}.wasm`),
    ];
    for (const needs of named) {
      // It has a package.json of its own.
      if (!there.has(needs) || needs === "package.json") continue;
      // The files right in apps/ come along, but for the wallets and their hundreds of packages.
      if (!files.has(needs) && !/^apps\/(?!wallet)[^/]+$/.test(needs)) throw new Error(`${file} needs ${needs}, which the core's archive doesn't have. See core.ts`);
      files.add(needs);
    }
    // With the test of what came along.
    const test = file.replace(/^(apps\/[^/]+)\.ts$/, "$1.test.ts");
    if (there.has(test) && !LEFT_OUT.includes(test)) files.add(test);
  }
  return [...files].sort();
}

/** What git keeps, without the links to apps/ in engine/ and stellar/. */
export const kept = () => execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter((file) => file && !/^(engine|stellar)\/apps$/.test(file));

const readme = (commit: string) => `# The core of Flyby ${version}

Made from commit ${commit}.

This archive is for reading and building on the core without the apps. It has the two contracts that carry records and tokens
between Stellar and a session (\`stellar/hub\`, \`engine/port\`), the gateway with its council and witness (\`gateway\`), the SDK
(\`sdk\`), and a counter that uses all of it: \`stellar/counter\`, \`engine/counter\` and its page in \`apps/starter\`. The rest is in
[the repository](https://github.com/FlybyNetwork/flyby), and the documentation at <https://flyby.network/docs/>.

It needs Node 22.18 or newer, Rust, and Docker for a Stellar network of its own. The gateway's tests run up to six engines at once
and need 8 GB of memory. On a bare Ubuntu or Debian, first: \`sudo apt install build-essential curl git libdbus-1-3\`.

\`\`\`sh
npm ci
npm run setup      # builds the session's engine into .tools, once. Takes some minutes
npm run stellar    # a private Stellar network, in Docker on port 8400. Give it a minute
npm start          # a session with its gateway. The rest goes into another terminal

npm run example    # takes a counter to the session and back
npm run dev        # deploys a counter and opens its page
\`\`\`

The tests, without a session running, as they use the same ports:

\`\`\`sh
npm run check                  # types
npm test                       # the gateway, its council and witness. Needs the engine and the Stellar network
(cd stellar && cargo test)
(cd engine && cargo test)
\`\`\`

The repository's CI runs the types and the two \`cargo test\` from this archive for every change, and \`npm test\` from it once a night, as that
takes about an hour. Most of the hour are the tests that start an engine: \`npm run test:council -w @flyby/gateway\`, and the same with \`test:engine\`. For every change they run in the repository.

\`npm run contracts\` builds the contracts again. They come out byte for byte the same on a Mac with an Apple chip, Rust 1.99.1 and \`stellar\` 30.0.1. It also needs \`stellar\`, Stellar's command-line tool, version 30 or newer, and
\`rustup target add wasm32v1-none\`.

It is a testnet prototype that nobody has audited: <https://flyby.network/security/>. If you find a hole, press **Report a vulnerability**
under the repository's [Security](https://github.com/FlybyNetwork/flyby/security) tab.
`;

const COMMANDS: Record<string, string> = {
  setup: `node -e "import('./gateway/src/install.ts').then((it) => it.getEngine(console.log))"`,
  stellar: "docker start flyby-stellar || docker run -d --name flyby-stellar -p 127.0.0.1:8400:8000 stellar/quickstart:latest --local --enable rpc",
  start: "node gateway/src/main.ts",
  example: "node examples/counter.ts",
  dev: "npm run dev -w @flyby/starter",
  ...Object.fromEntries(["contracts", "operator", "member", "witness", "backup", "leave"].map((name) => [name, scripts[name]])),
  // A test that CUTS takes out leaves its imports behind.
  check: "tsc --noUnusedLocals false",
  test: `node --test --experimental-test-module-mocks "apps/*.test.ts" && npm test -w @flyby/gateway`,
};
export const SCRIPTS = Object.fromEntries(Object.entries(COMMANDS).flatMap(([name, does]) => [[`pre${name}`, "node old-node.cjs"], [name, does]]));

/** Folders of somebody's own on a Mac, Linux or Windows. A tmp/ inside of a project isn't. */
const OWN = /\/(?:Users|home|root|Volumes)\/[\p{L}\p{N}_][\p{L}\p{N}_.-]*|\/(?:private\/(?:var|tmp)|var\/folders|(?<![\p{L}\p{N}_.-]\/)tmp)\/[\p{L}\p{N}_./-]*|\b[A-Z]:\\+Users\\+[\p{L}\p{N}_.-]+/u;
/** What everybody would get to see of this computer in a .tar.gz: who made it, where, and links that lead out of it. `madeIn` is the folder it was made in. */
export function tracesIn(packed: Buffer, madeIn?: string) {
  const tar = gunzipSync(packed), found: string[] = [];
  // What a header has no room for is in an entry before it: the kinds x and g are pax's, L and K are GNU tar's.
  let more: Record<string, string> = {};
  for (let at = 0; at < tar.length && tar[at]; ) {
    const field = (from: number, length: number) => tar.toString("utf8", at + from, at + from + length).split("\0")[0]!.trim();
    const kind = String.fromCharCode(tar[at + 156]!), size = parseInt(field(124, 12) || "0", 8);
    const body = tar.subarray(at + 512, at + 512 + size);
    const prefix = tar.toString("latin1", at + 257, at + 263) === "ustar\0" ? field(345, 155) : "";
    const name = more.path ?? join(prefix, field(0, 100)), link = more.linkpath ?? field(157, 100);
    const owner = [more.uname ?? field(265, 32), more.gname ?? field(297, 32)].find((who) => who && who !== "root") ?? [field(108, 8), field(116, 8)].find((id) => parseInt(id || "0", 8));
    at += 512 + Math.ceil(size / 512) * 512;
    if (kind === "L" || kind === "K") {
      more[kind === "L" ? "path" : "linkpath"] = body.toString().split("\0")[0]!;
      continue;
    }
    if (kind === "x" || kind === "g") {
      for (let from = 0; from < body.length; ) {
        const length = parseInt(body.toString("latin1", from, from + 20));
        if (!(length > 0)) throw new Error("It has a header that can't be read");
        const [, key, value] = /^\d+ ([^=]+)=([^]*)\n$/.exec(body.toString("utf8", from, from + length)) ?? [];
        if (key) more[key] = value!;
        from += length;
      }
      continue;
    }
    // What a Mac keeps with a file besides what is in it.
    const attribute = Object.keys(more).find((key) => /xattr/i.test(key));
    more = {};
    if (owner) found.push(`${name} belongs to ${owner}`);
    if (link && (link.startsWith("/") || normalize(join(dirname(name), link)).split("/")[0] !== name.split("/")[0])) found.push(`${name} leads to ${link}`);
    const text = body.toString();
    const path = OWN.exec(text)?.[0] ?? (madeIn && text.includes(madeIn) ? madeIn : undefined);
    if (path) found.push(`${name} names ${path}`);
    if (attribute) found.push(`${name} has ${attribute}`);
  }
  return found;
}

/** Throws if everybody would get to see something of that. */
export function checkFor(name: string, packed: Buffer, madeIn?: string) {
  const traces = tracesIn(packed, madeIn);
  if (traces.length) throw new Error(`Everybody would see this in ${name}:\n${traces.join("\n")}`);
}

/** The commit this checkout is at, and whether that is all there is to it. */
function commitHere() {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  return git("rev-parse", "HEAD") + (git("status", "--porcelain", "--untracked-files=no") && ", with changes that are not in it");
}

/** Returns the file it made in `folder`, where none is if it can't be made. */
export function makeCore(commit = commitHere(), folder = join(root, "dist")) {
  const at = mkdtempSync(join(tmpdir(), "flyby-core-"));
  const name = `flyby-core-${version}`, out = join(at, name), file = join(folder, `${name}.tar.gz`);
  rmSync(file, { force: true });
  const run = (command: string, args: string[], cwd = out) => execFileSync(command, args, { cwd, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, COPYFILE_DISABLE: "1" } });
  const change = (file: string, ...changes: [from: string | RegExp, to: string][]) => writeFileSync(join(out, file), changed(file, readFileSync(join(out, file), "utf8"), changes));
  try {
    for (const file of coreFiles(kept())) cpSync(join(root, file), join(out, file), { verbatimSymlinks: true });
    writeFileSync(join(out, "README.md"), readme(commit));
    writeFileSync(join(out, "package.json"), `${JSON.stringify({
      name: "flyby-core", version, private: true, type: "module", license: "Apache-2.0", gitHead: commit, engines, workspaces: ["sdk", "gateway", "apps/*"],
      scripts: SCRIPTS,
      overrides: { axios: overrides.axios }, devDependencies,
    }, null, 2)}\n`);
    change("gateway/package.json", ...LEFT_OUT.filter((file) => /^gateway\/test\/.*\.test\.ts$/.test(file)).map((file): [string, string] => [` ${relative("gateway", file)}`, ""]));
    for (const file of coreFiles(kept())) if (/\.ts$/.test(file)) change(file, ...(CUTS[file] ?? []));
    change("stellar/Cargo.toml", [/# Its test snapshots .*\nexclude = .*\n/, ""]);
    // Tests on Exchange's contract, as the one that renews itself.
    change("stellar/standings/src/test.rs", ["Address as _, Deployer as _, Ledger as _, LedgerInfo,", "Address as _, Ledger as _,"], ["use soroban_sdk::{IntoVal, Symbol, Val};\n", ""], [/\n\/\/\/ Exchange's contract as it is shipped[^]*$/, ""]);
    for (const side of ["engine", "stellar"]) change(`${side}/Cargo.toml`, [/, "apps\/\*\/\w+"\]\n# `apps` .*\n/, "]\n"]);
    // The list of hashes is for our own CI, and needs git.
    change("contracts/build.sh", ["# What a full build writes is in built.sh.\n", ""], [/  apps=\$\(cd apps .*\n/, '  apps=""\n'], [/\nnow=\$\(sh contracts[^]*?> contracts\/sources\.txt\n/, ""]);
    cpSync(join(root, "package-lock.json"), join(out, "package-lock.json"));
    run("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel", "error"]);
    // Takes what is no longer used out of Cargo.lock, and leaves every version as it is.
    for (const side of ["engine", "stellar"]) run("cargo", ["metadata", "--format-version", "1", "--quiet"], join(out, side));
    const made = `${out}.tar.gz`;
    run("tar", ["--owner=0", "--group=0", "--numeric-owner", "--no-xattrs", "-czf", made, name], at);
    checkFor(basename(made), readFileSync(made), at);
    mkdirSync(folder, { recursive: true });
    cpSync(made, file);
    const count = readdirSync(out, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).length;
    console.log(`${relative(process.cwd(), file) || basename(file)}: ${count} files, ${(statSync(file).size / 1e6).toFixed(1)} MB`);
    return file;
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) makeCore();
