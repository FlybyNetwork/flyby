import assert from "node:assert/strict";
import { test } from "node:test";
import { Lobstr } from "./lobstr.ts";

const page = Object.assign(new EventTarget(), { postMessage: (_: unknown, _at: string) => {} });
Object.assign(globalThis, { window: page, location: { origin: "https://here" }, addEventListener: page.addEventListener.bind(page) });

/** An extension that answers what `answers` has, and stays silent on the rest. */
function extension(answers: Record<string, object>) {
  const asked: Record<string, unknown>[] = [];
  const say = (data: object, source: unknown = page) => page.dispatchEvent(Object.assign(new Event("message"), { source, data }));
  page.postMessage = (data) => {
    const { source, messageId: messagedId, type, ...rest } = data as { source: string; messageId: number; type: string };
    assert.equal(source, "LOBSTR_EXTERNAL_MSG_REQUEST");
    asked.push({ type, ...rest });
    const answer = { source: "LOBSTR_EXTERNAL_MSG_RESPONSE", messagedId, ...answers[type] };
    queueMicrotask(() => {
      say(data as object);
      say({ ...answer, messagedId: 1, publicKey: "another answer", signedData: "another answer" });
      say({ ...answer, publicKey: "another window", signedData: "another window" }, {});
      if (type in answers) say(answer);
    });
  };
  return asked;
}
test("LOBSTR gives its account, and signs with it", async () => {
  const asked = extension({
    REQUEST_CONNECTION_STATUS: { isConnected: true },
    REQUEST_ACCESS: { publicKey: "GABC", connectionKey: "key" },
    SIGN: { signedData: "signed", signerAddress: "GABC" },
  });
  const wallet = new Lobstr();
  assert.equal(await wallet.isAvailable(), true);
  assert.deepEqual(await wallet.getAddress(), { address: "GABC" });
  assert.deepEqual(await wallet.signTransaction("xdr"), { signedTxXdr: "signed" });
  assert.deepEqual(asked, [
    { type: "REQUEST_CONNECTION_STATUS", version: 1 },
    { type: "REQUEST_ACCESS", version: 1 },
    { type: "SIGN", version: 1, dataToSign: "xdr", connectionKey: "key", signType: "transaction" },
  ]);
});

test("on a page opened later LOBSTR is connected again before it signs", async () => {
  const asked = extension({ REQUEST_ACCESS: { publicKey: "GABC", connectionKey: "new key" }, SIGN: { signedData: "signed" } });
  await new Lobstr().signTransaction("xdr");
  assert.deepEqual(asked.map(({ type, connectionKey }) => [type, connectionKey]), [["REQUEST_ACCESS", undefined], ["SIGN", "new key"]]);
});

test("without LOBSTR's extension it is shown as missing, and its refusal is passed on", async () => {
  extension({ REQUEST_ACCESS: { error: "refused" } });
  const start = performance.now();
  assert.equal(await new Lobstr().isAvailable(20), false);
  assert(performance.now() - start < 500, "it waits no longer than it's told");
  await assert.rejects(new Lobstr().getAddress(), (why) => why === "refused");
});
