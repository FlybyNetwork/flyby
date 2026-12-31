// Makes an app from every template in a copy of the repository, then builds, tests and typechecks it.
// Usage: npm run check:templates [-- --keep]

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repositoryCopy } from "./copy.ts";

const { copy, run, done } = repositoryCopy("templates");
// Most are also names in the SDK of the session's contracts.
const apps = { dice: "stats", auction: "block", predict: "event", budget: "storage", stream: "payday", board: "tally" };
for (const [from, name] of Object.entries(apps)) {
  run("npm", ["run", "new", "--", name, "--from", from]);
  run("npm", ["run", "contracts", "--", name]);
}
for (const [from, name] of Object.entries(apps)) {
  for (const file of readdirSync(join(copy, "apps", name, "src"))) {
    // Under the old name its players' keys would be the browser's, and not each account's.
    if (readFileSync(join(copy, "apps", name, "src", file), "utf8").includes(`"${from}-test-key`)) throw new Error(`${name}/src/${file} keeps its keys as ${from}`);
  }
}
run("npm", ["run", "check"]);
const names = Object.values(apps);
run("cargo", ["test", "-q", ...names.flatMap((name) => ["-p", name])], join(copy, "engine"));
run("cargo", ["test", "-q", ...names.flatMap((name) => ["-p", `flyby-${name}`])], join(copy, "stellar"));
for (const name of names) {
  run("npx", ["vite", "build", "--logLevel", "warn"], join(copy, "apps", name));
  run("npm", ["test", "--if-present", "-w", `@flyby/${name}`]);
}
done();
console.log("Every template works under another name.");
