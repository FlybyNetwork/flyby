import { councilNow } from "./council.ts";
import { GATEWAY, onSession } from "./pulse.ts";

let told = 0;
onSession((session) => {
  if (!session || Date.now() < told + 60_000) return;
  told = Date.now();
  councilNow(GATEWAY, session.status).catch(() => (told = 0));
});
