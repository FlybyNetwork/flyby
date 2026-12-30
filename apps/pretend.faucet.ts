import type { TestContext } from "node:test";
import { NETWORKS, openFlyby } from "@flyby/sdk";

/** The SDK's own client of a session whose faucet answers this, or nothing at all. */
export async function answering(t: TestContext, status?: number, text?: string) {
  t.mock.method(globalThis, "fetch", async (at: string, request?: RequestInit) => {
    if (String(at).endsWith("/faucet")) return status ? new Response(text, { status }) : Promise.reject(new TypeError("Failed to fetch"));
    if (String(at).endsWith("/status")) return Response.json({ network: NETWORKS.local, hub: "HUB", operator: 3, block: 1, blockMs: 10 });
    const { id, method } = JSON.parse(String(request!.body));
    const says: Record<string, object> = {
      getVersionInfo: { implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getServerLimits", "faucet_requestAirdrop"] },
      getNetworkInfo: { networkHash: "1".repeat(32) },
      getServerLimits: { maxSimulationGas: "25000000", maxSimulationCalldataBytes: "1000", maxEventsPerPage: 1, maxTransactionsPerPage: 1, maxCursorBytes: "1" },
    };
    return Response.json({ jsonrpc: "2.0", id, result: says[method] });
  });
  return openFlyby("http://faucet.test", { background: true });
}
