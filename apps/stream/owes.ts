import type { ContractViewRequest } from "@thruputchain/client";
import { lumens, once, type Owing } from "../owed.ts";
import { stream, Streams } from "./src/stream.ts";

/** What players have in the contract, for --replace and live/owed.ts. */
export const owes: Owing = async (address, { all }) => {
  const ids = once((await all(address, "FundEvent", stream.v0_1.FundEvent)).map((e) => e.stream as bigint));
  return { isXlmOnly: true, parts: ids.map((id) => ({ ask: orShorter(Streams.v0_1.stream.viewRequest({ address, args: { id } })), owes: (s) => lumens(s.over ? 0n : s.left + s.owed) })) };
};

/** Also reads the answer of a contract from before its record got an optional field at the end. */
function orShorter({ request, method }: ContractViewRequest): ContractViewRequest {
  const decodeViewOutcome: typeof method.decodeViewOutcome = (answer) => {
    try {
      return method.decodeViewOutcome(answer);
    } catch (e) {
      const { output } = answer;
      if (!("returnData" in output)) throw e;
      return method.decodeViewOutcome({ ...answer, output: { ...output, returnData: Uint8Array.of(...output.returnData, 0) } });
    }
  };
  return { request, method: { ...method, decodeViewOutcome } };
}
