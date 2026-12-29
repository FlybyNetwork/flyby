// The explorer's list of random values, each checked in the visitor's own browser.

import { checkRandom, engineAddress, openFlyby } from "@flyby/sdk";
import { FlybyRandom, flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { toBase58 } from "@thruputchain/client";
import { row, short } from "./entries.ts";
import { GATEWAY } from "./pulse.ts";

const { RandomEvent, RandomRequestEvent, RandomSealEvent } = flyby_engine.v0_1;
type Asked = NonNullable<ReturnType<typeof RandomRequestEvent.decode>>;
const SHOWN = 10;
/** Requests that wait for a value; an operator that never answers must not fill the page. */
const WAITING = 1000;

export async function showDraws(list: HTMLElement) {
  const flyby = await openFlyby(GATEWAY, { background: true });
  const address = engineAddress(flyby.status.random);
  const { value: operator } = await FlybyRandom.v0_1.key.view({ client: flyby.client, address });
  const asked = new Map<string, Asked>();
  /** The requests whose number takes a second part. */
  const sealed = new Set<Asked>();
  const forget = (key: string) => {
    sealed.delete(asked.get(key)!);
    asked.delete(key);
  };
  let empty = true;
  flyby.follow({
    contracts: [address],
    take: async (events) => {
      for (const e of events) {
        const request = RandomRequestEvent.decode(e);
        const seal = RandomSealEvent.decode(e);
        const answer = request ?? seal ?? RandomEvent.decode(e);
        if (!answer) continue;
        const key = `${toBase58(answer.topics.app)}/${answer.fields.tag}`;
        if (request) {
          asked.set(key, request);
          if (asked.size > WAITING) forget(asked.keys().next().value!);
          continue;
        }
        const found = asked.get(key);
        if (seal) {
          if (found) sealed.add(found);
          continue;
        }
        const value = RandomEvent.decode(e)!;
        // Asked for before this page was opened, or while its line was down.
        if (found?.fields.count !== value.fields.count) continue;
        const isPart = sealed.has(found);
        forget(key);
        const good = await checkRandom(found, value, operator);
        const hex = Array.from(value.fields.value, (byte) => byte.toString(16).padStart(2, "0")).join("");
        const line = row([
          short(toBase58(value.topics.app)),
          `${hex.slice(0, 16)}…`,
          good ? (isPart ? "Operator's part of a sealed number, fits the key" : "Fits its request and the key") : "Not the value it should have",
          e.block.toLocaleString("en"),
        ]);
        line.title = hex;
        if (empty) list.replaceChildren();
        empty = false;
        list.prepend(line);
        while (list.children.length > SHOWN) list.lastElementChild!.remove();
      }
    },
  });
}
