import { afterEach, expect, it, vi } from "vitest";
import { createPubkeyAccount, Ed25519Signer, fromBase58, toBase58 } from "@thruputchain/client";
import { nameMessage, playerOf } from "@flyby/sdk";
import { isSigned } from "../../../../../gateway/src/signature.ts";

let who: object | undefined;
let tell: (who: object | undefined) => void;
let given: { isBusy(): boolean };
vi.mock("../../../../signin.ts", () => ({
  startSignIn: (options: typeof given) => (given = options, { get who() { return who; }, onChange: (told: typeof tell) => (tell = told) }),
}));

afterEach(() => vi.unstubAllGlobals());

it("the menu sets the name before there is a match, and a match in another region has it", async () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) };
  const made: { type?: string; value?: string }[] = [];
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("sessionStorage", storage);
  vi.stubGlobal("location", { hostname: "localhost", search: "" });
  vi.stubGlobal("document", { hidden: false, createElement: () => (made.push({ append() {}, focus() {} } as object), made.at(-1)), querySelectorAll: () => [] });
  const sessions: Record<string, Record<string, string>> = {};
  const sent: { key: string; name: string; at: number; signature: string }[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: { body: string }) => {
    const { host, pathname } = new URL(url);
    expect(pathname).toBe("/names");
    const names = (sessions[host] ??= {});
    if (!init?.body) return Response.json({ names, at: Date.now() });
    const one = JSON.parse(init.body);
    sent.push(one);
    names[playerOf(fromBase58(one.key, 32))] = one.name;
    return Response.json({ name: one.name });
  });
  const { namedIn, player, playing, signing } = await import("./signIn.ts");
  const { claim } = await import("../../../../account.ts");
  const { nameField, nameOf, playAs } = await import("../../../../names.ts");
  signing();
  expect(kept.has("holdfast-test-key"), "one without an account plays with a key too").toBe(true);
  // The region that the page shows, before and after somebody signs in.
  namedIn("http://region");
  const address = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
  who = { address, how: "wallet", id: "xbull" };
  // As the sign-in does, which here is another.
  expect(claim("holdfast", address)).toBe(true);
  kept.set("flyby-signed-in", JSON.stringify(who));
  tell(who);
  const { form, show } = nameField();
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  expect(Object.keys(sessions.region!)).toEqual([player()]);
  show();
  expect(form.hidden).toBe(false);
  made.find(({ type }) => type === "text")!.value = "Ash";
  await form.onsubmit!({ preventDefault() {} } as SubmitEvent);
  expect(sent).toHaveLength(2);
  const { key, name, at, signature } = sent[1]!;
  expect(name).toBe("Ash");
  expect(await isSigned(nameMessage(name, at), fromBase58(signature, 64), fromBase58(key, 32))).toBe(true);
  // As the match does, with the key that is kept.
  const seed = Uint8Array.from(JSON.parse(kept.get(`holdfast-keys-${address}`)!));
  const account = createPubkeyAccount({ signer: Ed25519Signer.fromSeed(seed), nonce: 0n });
  playAs({ url: "http://elsewhere" }, { account });
  expect(nameOf(toBase58(account.address))).toBe("Ash");
  await vi.waitFor(() => expect(sessions.elsewhere).toEqual({ [toBase58(account.address)]: "Ash" }));

  expect(given.isBusy()).toBe(false);
  playing();
  expect(given.isBusy()).toBe(true);
});
