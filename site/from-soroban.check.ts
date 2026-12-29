// Follows /docs/from-soroban/ word for word in a copy of the repository, under another name as our offer is there: runs its commands, puts every sample and file
// where the page says, then builds, tests and typechecks it. The contract has to come out as ours. Takes the original from GitHub.
// Usage: npm run check:soroban [-- --keep]
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { put, repositoryCopy } from "../copy.ts";
import { snippets } from "./src/snippets.ts";

const root = join(import.meta.dirname, "..");
const { copy, run, done } = repositoryCopy("from-soroban");
const page = readFileSync(join(root, "site/docs/from-soroban/index.html"), "utf8");
/** What a reader does with a command or path: ours is there already, so theirs has another name. */
const theirs = (text: string) => text.replace(/(?<!single_)\boffer\b/g, "sale");
const rename = () => run("sh", ["-ec", snippets(page).find(({ name }) => name === "In a copy of our repository, with your name")!.code]);
const take = (only = "") => {
  for (const [, file] of page.matchAll(/<a data-file="([^"]+)"/g)) {
    if (!file!.includes(only)) continue;
    const to = join(copy, theirs(file!));
    mkdirSync(dirname(to), { recursive: true });
    cpSync(join(root, file!), to);
  }
  rename();
};

for (const sample of snippets(page)) {
  if (sample.name === "In your project") run("sh", ["-ec", theirs(sample.code)]);
  if (sample.name === "In the folder stellar") run("sh", ["-ec", theirs(sample.code)], join(copy, "stellar"));
  // The others are quotes from files that the page has the reader take whole.
  if (sample.src?.startsWith("apps/offer/stellar/")) put(copy, { ...sample, src: theirs(sample.src) });
}
// Our copy says where it is from, and blank lines are the reader's.
const contract = (app: string) => readFileSync(join(app, "stellar/src/lib.rs"), "utf8").replace(/^[^]*?(?=\/\/! This contract implements)/, "").replace(/\n\s*\n/g, "\n");
assert.equal(contract(join(copy, "apps/sale")), contract(join(root, "apps/offer")));
take("lent.rs");
run("cargo", ["test", "-q", "-p", "flyby-sale"], join(copy, "stellar"));

take();
run("npm", ["run", "contracts", "--", "sale"]);
run("npm", ["run", "check"]);
run("cargo", ["test", "-q", "-p", "sale"], join(copy, "engine"));
run("npx", ["vite", "build", "--logLevel", "warn"], join(copy, "apps/sale"));
// Or it would put our offer on Stellar.
assert.doesNotMatch(readFileSync(join(copy, "apps/sale/deploy.ts"), "utf8"), /offer(\.rv32a|\/|")/);
done();
console.log("The guide works as written.");
