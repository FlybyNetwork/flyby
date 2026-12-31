import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { parseSync } from "vite";
import { OWN } from "./own.ts";

type Node = { type: string; start: number; end: number; [key: string]: unknown };
const isNode = (one: unknown): one is Node => !!one && typeof (one as Node).type === "string";
const nameOf = (node: unknown) => (isNode(node) ? ((node.type === "MemberExpression" ? (node.property as Node).name : node.name) as string) : "");

/** Where a page could show what an error says. That is for the console: `whyNot` has the words for people. An error's text may be compared
 * with something, or go into another error, and what was `Told` is meant to be read. */
function shown(code: string) {
  const { program, errors } = parseSync("page.ts", code);
  assert.deepEqual(errors, []);
  const found: string[] = [];
  const isFine = (node: Node, above: Node[]) => {
    const [parent] = above;
    if (parent!.type === "BinaryExpression" || (parent!.type === "MemberExpression" && /^(startsWith|includes)$/.test(nameOf(parent)))) return true;
    if (parent!.type === "CallExpression" && parent!.callee !== node && /^(test|exec|includes|whyNot)$/.test(nameOf(parent!.callee))) return true;
    return above.some(({ type, test }) => type === "NewExpression"
      || (/^(If|Conditional)/.test(type) && /instanceof (Told|NoPasskeys)\b/.test(code.slice((test as Node).start, (test as Node).end))));
  };
  const walk = (node: Node, above: Node[], caught: string[]) => {
    if (node.type === "CatchClause") caught = [...caught, nameOf(node.param)];
    const isCaught = (one: unknown) => isNode(one) && one.type === "Identifier" && caught.includes(nameOf(one));
    const isRaw = (node.type === "MemberExpression" && nameOf(node) === "message")
      || (node.type === "CallExpression" && nameOf(node.callee) === "String" && isCaught((node.arguments as Node[])[0]))
      || (node.type === "TemplateLiteral" && (node.expressions as Node[]).some(isCaught));
    if (isRaw && !isFine(node, above)) found.push(code.slice(node.start, node.end));
    // `(e as Error).message` is no more than `e.message`.
    const next = /^(TS|Parenthesized)/.test(node.type) ? above : [node, ...above];
    for (const one of Object.values(node).flat()) if (isNode(one)) walk(one, next, caught);
  };
  walk(program as unknown as Node, [], []);
  return found;
}

test("no page shows what an error says, but for what was written for people", () => {
  assert.deepEqual(shown("try {} catch (e) { say(`${(e as Error).message}.`); say(String(e)); say(`No: ${e}`); }"), ["(e as Error).message", "String(e)", "`No: ${e}`"]);
  assert.deepEqual(shown("const why = (e: Error) => e instanceof NotTaken ? e.message : ''"), ["e.message"]);
  assert.deepEqual(shown("try {} catch (e) { if (e.message === 'Closed' || /x/.test(String(e))) say(e instanceof Told ? e.message : 'No.'); throw new Error(e.message); }"), []);
  // Holdfast still shows some. The exchange only compares it, but keeps it in a variable first.
  // owed.ts belongs to the setup, in a terminal.
  const pages = globSync(["*.ts", `{${OWN}}/src/*.ts`, "../site/src/*.ts"], { cwd: import.meta.dirname }).filter((file) => !/test\.ts$|^(why|owed)\.ts$|^(exchange|holdfast)\//.test(file));
  assert.ok(pages.length > 60 && pages.includes("signin.ts") && pages.includes("roulette/src/player.ts") && pages.includes("../site/src/fly.ts"));
  for (const page of pages) {
    const code = readFileSync(new URL(page, import.meta.url), "utf8");
    // Those run in a terminal.
    if (!code.includes('from "node:')) assert.deepEqual(shown(code), [], page);
  }
});
