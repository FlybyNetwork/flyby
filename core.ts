// Puts the core, without the apps, into dist/flyby-core-<version>.tar.gz. It installs, builds and tests by itself.
// Usage: npm run core. Needs Rust, as cargo cuts the lists of its packages to what is left.

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { WITHOUT_WALLET } from "./apps/renamed.ts";

const root = import.meta.dirname;
const { version, engines, overrides, devDependencies } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
/** All of these belong to it. From apps/ comes only what they import, and apps/starter, the counter's page. */
const CORE = /^(gateway|sdk\/src|examples|apps\/starter|(engine|stellar)\/.+)\/|^(engine|stellar)\/[^/]+\.toml$|^(engine|stellar)\/Cargo\.lock$|^contracts\/(build\.sh|(engine|stellar)\/)|^(LICENSE|\.gitignore|old-node\.cjs|tsconfig\.json|sdk\/package\.json)$/;
/** Tests that go through an app, or look at what all apps have. */
const LEFT_OUT = [
  ...["auction", "budget", "coinflip", "exchange", "memory", "offer", "predict", "rest", "room", "roulette", "stream", "tapline", "unsettled"].map((name) => `gateway/test/${name}.test.ts`),
  "gateway/scripts/draws.ts", "apps/launch.test.ts", "apps/owed.test.ts", "apps/preview.test.ts", "apps/stale.test.ts", "apps/why.test.ts",
];
/** What goes out of a file that is needed: the wallets, and single tests that use an app. */
const CUTS: Record<string, [from: string | RegExp, to: string][]> = {
  "apps/why.ts": WITHOUT_WALLET,
  "gateway/test/build.test.ts": [[/\ntest\("the page for operators [^]*?\n\}\);\n/, ""]],
  "gateway/test/client.test.ts": [
    [/import .* from "\.\.\/\.\.\/apps\/deposit\.ts";\n/, ""],
    [/\ntest\("a deposit that was approved and ran out is told as that, [^]*?\n\}\);\n/, ""],
  ],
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
function changed(file: string, text: string, changes = CUTS[file] ?? []) {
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
    for (const [, path] of changed(file, read(file)).matchAll(/\b(?:from |import |import\(|URL\()"(\.\.?\/[^"?]+)"/g)) {
      const needs = join(dirname(file), path!);
      if (!there.has(needs)) continue;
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

const README = `# The core of Flyby ${version}

This archive is for reading and building on the core without the apps. It has the two contracts that carry records and tokens
between Stellar and a session (\`stellar/hub\`, \`engine/port\`), the gateway with its council and witness (\`gateway\`), the SDK
(\`sdk\`), and a counter that uses all of it: \`stellar/counter\`, \`engine/counter\` and its page in \`apps/starter\`. The rest is in
[the repository](https://github.com/FlybyNetwork/flyby), and the documentation at <https://flyby.network/docs/>.

It needs Node 22.18 or newer, Rust, and Docker for a Stellar network of its own.

\`\`\`sh
npm ci
npm run setup      # installs the session's engine into .tools, once. Takes some minutes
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

\`npm run contracts\` builds the contracts again. They come out byte for byte the same on a Mac with an Apple chip, Rust 1.99.1 and \`stellar\` 30.0.1. It also needs \`stellar\`, Stellar's command-line tool, version 30 or newer.

It is a testnet prototype that nobody has audited: <https://flyby.network/security/>. If you find a hole, press **Report a vulnerability**
under the repository's [Security](https://github.com/FlybyNetwork/flyby/security) tab.
`;

/** Returns the file it made. */
export function makeCore() {
  const at = mkdtempSync(join(tmpdir(), "flyby-core-"));
  const name = `flyby-core-${version}`, out = join(at, name);
  const run = (command: string, args: string[], cwd = out) => execFileSync(command, args, { cwd, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, COPYFILE_DISABLE: "1" } });
  const change = (file: string, ...changes: [from: string | RegExp, to: string][]) => writeFileSync(join(out, file), changed(file, readFileSync(join(out, file), "utf8"), changes));
  try {
    for (const file of coreFiles(kept())) cpSync(join(root, file), join(out, file));
    writeFileSync(join(out, "README.md"), README);
    writeFileSync(join(out, "package.json"), `${JSON.stringify({
      name: "flyby-core", version, private: true, type: "module", license: "Apache-2.0", engines, workspaces: ["sdk", "gateway", "apps/*"],
      scripts: {
        setup: `node -e "import('./gateway/src/install.ts').then((it) => it.installEngine(console.log))"`,
        stellar: "docker start flyby-stellar || docker run -d --name flyby-stellar -p 127.0.0.1:8400:8000 stellar/quickstart:latest --local --enable rpc",
        prestart: "node old-node.cjs",
        start: "node gateway/src/main.ts",
        example: "node examples/counter.ts",
        dev: "npm run dev -w @flyby/starter",
        contracts: "contracts/build.sh",
        check: "tsc",
        test: `node --test --experimental-test-module-mocks "apps/*.test.ts" && npm test -w @flyby/gateway`,
      },
      overrides: { axios: overrides.axios }, devDependencies,
    }, null, 2)}\n`);
    change("gateway/package.json", ...LEFT_OUT.filter((file) => file.startsWith("gateway/test/")).map((file): [string, string] => [` ${relative("gateway", file)}`, ""]));
    for (const file of Object.keys(CUTS)) change(file, ...CUTS[file]!);
    change("stellar/Cargo.toml", [/# Its test snapshots .*\nexclude = .*\n/, ""]);
    for (const side of ["engine", "stellar"]) change(`${side}/Cargo.toml`, [/, "apps\/\*\/\w+"\]\n# `apps` .*\n/, "]\n"]);
    // The list of hashes is for our own CI, and needs git.
    change("contracts/build.sh", ["# What a full build writes is in built.sh.\n", ""], [/  apps=\$\(cd apps .*\n/, '  apps=""\n'], [/\nnow=\$\(sh contracts[^]*?> contracts\/sources\.txt\n/, ""]);
    cpSync(join(root, "package-lock.json"), join(out, "package-lock.json"));
    run("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel", "error"]);
    // Takes what is no longer used out of Cargo.lock, and leaves every version as it is.
    for (const side of ["engine", "stellar"]) run("cargo", ["metadata", "--format-version", "1", "--quiet"], join(out, side));
    mkdirSync(join(root, "dist"), { recursive: true });
    const file = join(root, "dist", `${name}.tar.gz`);
    run("tar", ["-czf", file, name], at);
    const count = readdirSync(out, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).length;
    console.log(`${relative(process.cwd(), file) || basename(file)}: ${count} files, ${(statSync(file).size / 1e6).toFixed(1)} MB`);
    return file;
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) makeCore();
