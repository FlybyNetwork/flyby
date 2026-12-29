import { councilNow } from "./council.ts";
import { GATEWAY, onSession } from "./pulse.ts";

let told = 0;
let was = true;
onSession((session) => {
  if (!!session === was && Date.now() < told + 60_000) return;
  [told, was] = [Date.now(), !!session];
  void councilNow(GATEWAY, session?.status);
});
