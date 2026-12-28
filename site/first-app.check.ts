// Follows /docs/first-app/ word for word in a copy of the repository: makes the app, puts every
// sample where the page says, then builds, tests and typechecks it. Needs what the page needs.
// Usage: npm run check:tutorial [-- --keep]
import { join } from "node:path";
import { followTutorial, repositoryCopy } from "../copy.ts";

const { copy, run, done } = repositoryCopy("first-app");

run("npm", ["run", "new", "--", "garden"]);
followTutorial(copy);
run("npm", ["run", "contracts", "--", "garden"]);
run("npm", ["run", "check"]);
run("cargo", ["test", "-q", "-p", "garden"], join(copy, "engine"));
run("cargo", ["test", "-q", "-p", "flyby-garden"], join(copy, "stellar"));
run("npx", ["vite", "build", "--logLevel", "warn"], join(copy, "apps/garden"));
done();
console.log("The tutorial works as written.");
