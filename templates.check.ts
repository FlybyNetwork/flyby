// Makes an app from every template in a copy of the repository, then builds, tests and typechecks it.
// Usage: npm run check:templates [-- --keep]

import { join } from "node:path";
import { repositoryCopy } from "./copy.ts";

const { copy, run, done } = repositoryCopy("templates");
const apps = { dice: "yahtzee", auction: "gavel", predict: "oracle8", budget: "purse", stream: "payday" };
for (const [from, name] of Object.entries(apps)) {
  run("npm", ["run", "new", "--", name, "--from", from]);
  run("npm", ["run", "contracts", "--", name]);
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
