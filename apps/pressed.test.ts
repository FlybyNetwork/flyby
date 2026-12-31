import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseSync } from "vite";
import { OWN } from "./own.ts";

type Node = { type: string; [key: string]: unknown };
const isNode = (one: unknown): one is Node => !!one && typeof (one as Node).type === "string";
const inside = (node: Node) => Object.values(node).flat().filter(isNode);
const isFunction = ({ type }: Node) => /Function(Expression|Declaration)$/.test(type);
const nameOf = (node: Node) => (node.type === "MemberExpression" ? (node.property as Node).name : node.name) as string;

/** What takes a function that runs only when a person presses something. */
const TAKES = ["on", "layTable", "choices", "signInFirst"];
const PRESSES = /^(on)?(click|keydown|pointerdown|submit)$/;

/** Whether this page can get to a call of this name on `signIn` without a press: from its top level it follows every function that is named or handed
 * on, but for those that wait for a press. */
function asksUnpressed(code: string, name = "moneyAgain") {
  const { program, errors } = parseSync("page.ts", code);
  assert.deepEqual(errors, []);
  const named = new Map<string, Node[]>();
  const collect = (node: Node) => {
    const [id, body] = node.type === "FunctionDeclaration" ? [node.id, node] : node.type === "VariableDeclarator" ? [node.id, node.init] : [];
    if (isNode(id) && isNode(body) && isFunction(body)) named.set(id.name as string, [...(named.get(id.name as string) ?? []), body]);
    inside(node).forEach(collect);
  };
  collect(program as unknown as Node);
  const seen = new Set<Node>();
  let isFound = false;
  const run = (node: Node): void => {
    if (seen.has(node) || node.type.startsWith("TS")) return;
    seen.add(node);
    if (node.type === "FunctionDeclaration" || (node.type === "VariableDeclarator" && isNode(node.init) && isFunction(node.init))) return;
    if (node.type === "Identifier") return named.get(node.name as string)?.forEach((one) => inside(one).forEach(run));
    if (node.type === "MemberExpression" && nameOf(node) === name && nameOf(node.object as Node) === "signIn") isFound = true;
    if (node.type === "AssignmentExpression" && isNode(node.left) && node.left.type === "MemberExpression" && PRESSES.test(nameOf(node.left))) return;
    if (node.type === "CallExpression") {
      const [callee, all] = [node.callee as Node, node.arguments as Node[]];
      const waits = TAKES.includes(nameOf(callee)) || (nameOf(callee) === "addEventListener" && PRESSES.test(String(all[0]?.value)));
      if (waits) return [callee, ...all.filter((one) => !isFunction(one) && one.type !== "Identifier")].forEach(run);
    }
    // The name of a property is not that of a function here.
    if (!node.computed && node.type === "MemberExpression") return run(node.object as Node);
    if (!node.computed && node.type === "Property") return run(node.value as Node);
    inside(node).forEach(run);
  };
  run(program as unknown as Node);
  return isFound;
}

test("a gift that is late is asked for again on a person's press only, and on every page that gives XLM", () => {
  // What the check itself can tell.
  const has = "async function has() { await signIn.moneyAgain(say); }\n";
  for (const code of [`${has}on("bid", "", () => has());`, `${has}$("a").onclick = has;`, `${has}$("a").addEventListener("click", () => has());`, `${has}map.has(1);`]) assert(!asksUnpressed(code), code);
  for (const code of [
    `${has}has();`, `${has}signIn.onChange(has);`, `${has}const prepare = () => again().then(() => has());\nsetInterval(prepare, 9);`,
    "signIn.moneyAgain();", `${has}$("a").addEventListener("focus", () => has());`,
    `${has}watch({ show: has });`,
  ]) assert(asksUnpressed(code), code);

  // The first gift may come by itself, and `returning.test.ts` opens each of these as somebody who had it.
  const first = "const prepare = () => again().then(() => signIn.money(say));\n";
  assert(asksUnpressed(`${first}signIn.onChange(prepare);`, "money"));
  assert(!asksUnpressed(`${first}on("bid", "", () => prepare());`, "money"));
  const returning = readFileSync(join(import.meta.dirname, "returning.test.ts"), "utf8");
  const pages: string[] = [], unasked: string[] = [];
  for (const main of globSync(`{${OWN}}/src/main.ts`, { cwd: import.meta.dirname })) {
    const src = join(import.meta.dirname, main, "..");
    const files = globSync("*.ts", { cwd: src }).filter((file) => !file.endsWith(".test.ts")).map((file) => [file, readFileSync(join(src, file), "utf8")] as const);
    const code = Object.fromEntries(files)["main.ts"]!;
    assert(!asksUnpressed(code), `${main} asks again without a press`);
    for (const [file, text] of files) {
      assert.doesNotMatch(text, /isPressed/, `${main}: ${file} says that something was pressed. Only the sign-in does`);
      if (file !== "main.ts") assert.doesNotMatch(text, /moneyAgain/, `${main}: ${file} is not looked through for presses`);
    }
    // The two that give dollars ask in their own way.
    const isXlm = files.some(([, text]) => /extends Account\b/.test(text)) && !/tapline|roulette/.test(main);
    if (isXlm) {
      const app = main.split("/")[0]!;
      pages.push(app);
      if (asksUnpressed(code, "money")) unasked.push(app);
      assert.ok(returning.includes(`"${app}"`), `${main}: no test opens it as somebody who had their money`);
      assert.match(code, /signIn\.moneyAgain/, `${main}: once a gift is lost, no press gets another`);
    }
  }
  assert.deepEqual(unasked.sort(), ["auction", "coinflip", "exchange"]);
  assert.deepEqual(pages.sort(), ["auction", "budget", "coinflip", "exchange", "outgrow", "predict", "stream"]);
});
