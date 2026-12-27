// Follows /docs/first-app/ word for word in a copy of the repository: makes the app, puts every
// sample where the page says, then builds, tests and typechecks it. Needs what the page needs.
// Usage: npm run check:tutorial [-- --keep]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { repositoryCopy } from "../copy.ts";
import { snippets } from "./src/snippets.ts";

const root = join(import.meta.dirname, "..");
const { copy, run, done } = repositoryCopy("first-app");

run("npm", ["run", "new", "--", "garden"]);
for (const { src, after, instead, code } of snippets(readFileSync(join(root, "site/docs/first-app/index.html"), "utf8"))) {
  if (!src) continue;
  const path = join(copy, src);
  const text = readFileSync(path, "utf8");
  const place = after ?? instead;
  if (place && text.split(place).length !== 2) throw new Error(`${src} does not have this once: ${place}`);
  const put = after ? `${after}\n${code}` : code;
  writeFileSync(path, place ? text.replace(place, () => put) : `${text}${code}\n`);
}
run("npm", ["run", "contracts", "--", "garden"]);
run("npm", ["run", "check"]);
run("cargo", ["test", "-q", "-p", "garden"], join(copy, "engine"));
run("cargo", ["test", "-q", "-p", "flyby-garden"], join(copy, "stellar"));
run("npx", ["vite", "build", "--logLevel", "warn"], join(copy, "apps/garden"));
done();
console.log("The tutorial works as written.");
