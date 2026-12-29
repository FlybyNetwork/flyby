// What a member's log says to the person who runs it.

type Event = { kind: string; [name: string]: any };

const HOUR_MS = 3_600_000;
const FIX = "Stop it and start it again with the same command. It keeps its key, and goes on where it was";

/** Turns events into sentences, and leaves out those that say nothing new. */
export function plainly(say: (text: string) => void) {
  let told = "";
  let toldAt = 0;
  /** Once an hour is enough of the same. */
  const once = (what: string, text: string) => {
    if (what === told && Date.now() < toldAt + HOUR_MS) return;
    [told, toldAt] = [what, Date.now()];
    say(text);
  };
  return (event: Event) => {
    const { kind, why } = event;
    switch (kind) {
      case "installing": return say(event.what);
      case "ready":
        say(`This member's key: ${event.key}`);
        return event.signs ? undefined : say("Send that key to whoever runs the session. It is no secret");
      case "line":
        if (event.how === "on") return say("Connected to the session");
        if (event.how === "unknown" && event.signs) return say("The session no longer has this key on its council. If its operator told you so, you can stop this member. If not, ask them");
        if (event.how === "unknown") return say("The session doesn't have this key on its council yet. That's fine while its operator adds it. This member goes on trying");
        return say(`The session can't be reached (${why}). This member goes on trying. If it lasts, look at your own connection first`);
      case "watching": return say(`Watching the session, from block ${event.block}. First it runs all blocks there are, which can take hours`);
      case "progress": {
        const { state, block, more, signed, signs } = event;
        if (state !== "watching") return;
        if (why) return once(why, `Waits at block ${block}: ${why}`);
        if (!signs) return once("no key", `At block ${block}, ${more} more in the last minute. It signs nothing while Stellar doesn't have its key`);
        if (!signed) return once("unasked", `At block ${block}, ${more} more in the last minute. Nobody asked it to sign anything yet`);
        return once("signing", `Watching and signing. At block ${block}. Last signed: ${signed.what === "results" ? "" : "a "}${signed.what}, ${new Date(signed.time).toISOString().slice(0, 19).replace("T", " ")}`);
      }
      case "retrying": return once(why, `Trying again: ${why}`);
      case "disagrees":
        say(`It signs nothing more, as something was wrong: ${why}`);
        return say(event.doubt
          ? `That may be a different version of Flyby here, or a bad connection. Update it and start it again. If it says the same then, tell the operator, and others too`
          : "Tell others who use this session, and ask its operator what happened. Started again, it checks every block from the first");
      case "stuck": return say(`It can sign nothing new: ${why}`);
      case "refused": return say(`Refused to sign something that its own engine did not get: ${why}. ${event.lost ? `It could not be kept: ${event.lost}` : "It is kept with the operator's signature, and --refused shows it"}. Ask the operator about it, and tell others`);
      case "begins": return say(`It begins with the state of block ${event.block}. ${why}`);
      case "feed":
      case "signed":
      case "secret":
      case "unchecked": return say(String(why));
      case "ext4": return say(`Look at this soon: ${why}`);
      case "full": return once("full", `Its disk is nearly full, with ${event.free} GB free. It signs nothing until there are ${event.need}. Make room, and it goes on by itself. If live/member.sh made its disk, run that again as before, with GB= and a larger number in front of sh`);
      case "error": return say(`It stopped: ${why}. ${FIX}`);
      case "stopped": return say("Stopped. It signs nothing while it's off, so start it again soon");
      default: say(JSON.stringify(event));
    }
  };
}
