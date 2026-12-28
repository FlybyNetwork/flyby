import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { anything } from "../../pretend.ts";
import * as proof from "./proof.ts";

class Part {
  [key: string]: unknown;
  hidden = true;
  className = "";
  textContent = "";
  children: unknown[] = [];
  append(...children: unknown[]) { this.children.push(...children); }
  replaceChildren(...children: unknown[]) { [this.children, this.textContent] = [children, ""]; }
  getBoundingClientRect = () => ({ top: 0 });
}
const parts = new Map<string, Part>();
const part = (id: string) => parts.get(id) ?? parts.set(id, new Part()).get(id)!;
Object.assign(globalThis, {
  document: { getElementById: part, createElement: () => new Part() }, matchMedia: () => anything({ matches: true }), addEventListener() {}, innerHeight: 900,
});
let is: proof.Held;
mock.module("./proof.ts", { namedExports: { ...proof, openProofs: () => ({
  saw() {}, roundAt: async () => 8,
  prove: async () => ({ round: 8, number: 7, is, digest: "", value: "", all: "", asked: { after: 1, block: 1n }, answered: { after: 2, block: 2n } }),
}) } });
const { startLook } = await import("./look.ts");

test("only a round that is proven is shown as right, and only a proof that fails as wrong", async () => {
  const look = startLook({ status: { network: { passphrase: "Test" } } } as never, { app: "app", home: "home" }, () => true);
  for (const [held, style] of [["only", "right"], ["unseen", ""], ["open", ""], ["wrong", "wrong"]] as const) {
    is = held;
    // Not the newest, so nothing is read from Stellar.
    await look.number(1, { round: 9, numbers: [3, 7] });
    const { verdict, limits } = proof.sayHeld(held, 7);
    assert.deepEqual([part("look-verdict").className, part("look-verdict").textContent, part("look-limits").textContent], [style, verdict, limits]);
  }
});
