// The SDK as one file that npm installs from an address: compiled, with types, without the bindings of the apps in this repository, and
// with a project for `npx` to copy.
// The site's build serves it as /flyby-sdk.tgz. Usage: node sdk/pack.ts <folder>

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NAME } from "./src/create.ts";

const root = join(import.meta.dirname, "..");
export const FILE = "flyby-sdk.tgz";

export function pack() {
  const at = mkdtempSync(join(tmpdir(), "flyby-sdk-"));
  try {
    const bindings = "sdk/src/bindings";
    const sources = [bindings, "sdk/src"].flatMap((dir) => readdirSync(join(root, dir)).filter((file) => file.endsWith(".ts")).map((file) => `${dir}/${file}`));
    execFileSync(process.execPath, [
      join(root, "node_modules/typescript/bin/tsc"), "--ignoreConfig", "--strict", "--skipLibCheck", "--declaration", "--rewriteRelativeImportExtensions",
      "--target", "es2024", "--lib", "es2024,dom,dom.iterable,dom.asynciterable", "--module", "nodenext", "--types", "node",
      "--rootDir", "sdk/src", "--outDir", join(at, "dist"), ...sources,
    ], { cwd: root, stdio: ["ignore", "inherit", "inherit"] });
    for (const name of readdirSync(join(root, bindings, "stellar"))) {
      if (!existsSync(join(root, "apps", name))) cpSync(join(root, bindings, "stellar", name), join(at, "dist/bindings/stellar", name), { recursive: true });
    }
    const { private: _, exports: __, ...about } = JSON.parse(readFileSync(join(root, "sdk/package.json"), "utf8"));
    writeFileSync(join(at, "package.json"), JSON.stringify({
      ...about,
      description: "Sessions for Stellar contracts",
      homepage: "https://flyby.network/docs/",
      repository: { type: "git", url: "git+https://github.com/FlybyNetwork/flyby.git", directory: "sdk" },
      engines: { node: ">=22.18" },
      bin: { flyby: "dist/create.js" },
      exports: {
        ".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
        // By the same names as in the repository.
        "./bindings/*.ts": { types: "./dist/bindings/*.d.ts", default: "./dist/bindings/*.js" },
        "./bindings/*": "./dist/bindings/*",
      },
    }, null, 2));
    cpSync(join(root, "LICENSE"), join(at, "LICENSE"));
    execFileSync(process.execPath, [join(root, "new.ts"), NAME, "--out", join(at, "template")], { stdio: ["ignore", "inherit", "inherit"] });
    const made = execFileSync("npm", ["pack", "--ignore-scripts", "--loglevel", "error", "--pack-destination", at], { cwd: at, encoding: "utf8" }).trim();
    return readFileSync(join(at, made));
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
}

if (import.meta.main) writeFileSync(join(process.argv[2] ?? ".", FILE), pack());
