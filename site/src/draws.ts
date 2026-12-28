// The explorer's list of random values, each checked in the visitor's own browser.

import { checkRandom, engineAddress, openFlyby } from "@flyby/sdk";
import { FlybyRandom, flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { toBase58 } from "@thruputchain/client";
import { row, short } from "./entries.ts";
import { GATEWAY, outOfReach } from "./pulse.ts";

const { RandomEvent, RandomRequestEvent } = flyby_engine.v0_1;
type Asked = NonNullable<ReturnType<typeof RandomRequestEvent.decode>>;
const SHOWN = 10;
/** Requests that wait for a value; an operator that never answers must not fill the page. */
const WAITING = 1000;

export async function showDraws(list: HTMLElement) {
  const flyby = await openFlyby(GATEWAY, { background: true });
  const address = engineAddress(flyby.status.random);
  const { value: operator } = await FlybyRandom.v0_1.key.view({ client: flyby.client, address });
  const asked = new Map<string, Asked>();
  let empty = true;
  const why = row([outOfReach(true)]);
  why.firstElementChild!.setAttribute("colspan", "4");
  flyby.onCrowded((is) => (is ? list.prepend(why) : why.remove()));
  flyby.follow({
    contracts: [address],
    take: async (events) => {
      for (const e of events) {
        const request = RandomRequestEvent.decode(e);
        const answer = request ?? RandomEvent.decode(e);
        if (!answer) continue;
        const key = `${toBase58(answer.topics.app)}/${answer.fields.tag}`;
        if (request) {
          asked.set(key, request);
          if (asked.size > WAITING) asked.delete(asked.keys().next().value!);
          continue;
        }
        const found = asked.get(key);
        // Asked for before this page was opened.
        if (!found) continue;
        asked.delete(key);
        const value = RandomEvent.decode(e)!;
        const good = await checkRandom(found, value, operator);
        const hex = Array.from(value.fields.value, (byte) => byte.toString(16).padStart(2, "0")).join("");
        const line = row([
          short(toBase58(value.topics.app)),
          `${hex.slice(0, 16)}…`,
          good ? "The only value it could have" : "Not the value it should have",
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
