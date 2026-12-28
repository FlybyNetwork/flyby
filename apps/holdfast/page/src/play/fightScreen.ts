// Online, what the match server said about the fight, over the game: the HUD's hurt arc toward each shot taken,
// fading over HURT_S, and while killed a red-edged grey screen naming the killer,
// the gun and the wait (the death cam's replay, when one runs, in its own frame with the panel below it); the kills
// (the HUD's feed, newest at the bottom); and the score and clock (the HUD's header). The scoreboard is scoreBoard.ts.
// Elements are made once (a feed line once a kill); a style or a text is written only when its value changes.
import { breathBar } from "./breathBar.ts";
import { FEED_S, HURT_S, feedGun, feedHeld, hurtTurn, killedBy, type FightView } from "../net/fight.ts";
import type { VisorHud } from "./visorHud.ts";
import { clock, stripOf, type Scoreboard } from "../net/scoreboard.ts";
import { TICK_RATE } from "../net/protocol.ts";
import { WEAPONS } from "../sim/weapons.ts";
import { confirmOf, type Confirm } from "../audio/cues.ts";
import { gunPicture } from "./visorMath.ts";
import type { Death } from "./scoreBoard.ts";

const DIP_MS = 180;
/** A feed line leaving fades while the lines under it close up into its place (a line, 33 px, and the gap, 4). */
export const FEED_OUT_MS = 180;
// The leaving line rises with the lines closing up under it, gone before it reaches the compass.
/** A new line fades in over this long, while the oldest fades out. */
export const FEED_IN_MS = 100;
const FEED_OUT: Keyframe[] = [
  { opacity: 1, marginBottom: "0px", transform: "none" },
  { opacity: 0, offset: 0.6 },
  { opacity: 0, marginBottom: "-37px", transform: "translateY(-37px)" },
];
// The cut into the death cam: dark, up to full white, then the replay.
const FLASH_MS = 330,
  FLASH: Keyframe[] = [
    { opacity: 0.85, backgroundColor: "#000" },
    { opacity: 1, backgroundColor: "#fff", offset: 0.6 },
    { opacity: 0, backgroundColor: "#fff" },
  ];
// Ragged red spots, out of focus, about the sides of a 160 by 90 picture: x, y, radii.
const SPOTS = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90" preserveAspectRatio="none"><filter id="f" x="-20%" y="-20%" width="140%" height="140%"><feTurbulence type="fractalNoise" baseFrequency=".11" numOctaves="3" seed="5"/><feDisplacementMap in="SourceGraphic" scale="17" xChannelSelector="R" yChannelSelector="G"/><feGaussianBlur stdDeviation="1.3"/></filter><g filter="url(#f)">${[
    [8, 32, 8, 5],
    [17, 8, 4, 6],
    [27, 53, 4, 2.5],
    [4, 78, 9, 7],
    [22, 74, 3, 2],
    [148, 11, 10, 7],
    [136, 24, 4, 3],
    [155, 45, 7, 9],
    [141, 63, 5, 4],
    [153, 80, 6, 4],
    [54, 4, 4, 2],
    [110, 87, 5, 2],
  ]
    .map(
      ([x, y, a, b]) =>
        `<ellipse cx="${x}" cy="${y}" rx="${a}" ry="${b}" fill="#841505" fill-opacity=".42"/><ellipse cx="${x}" cy="${y}" rx="${a * 0.5}" ry="${b * 0.5}" fill="#c43e14" fill-opacity=".36"/>`,
    )
    .join("")}</g></svg>`,
)}`;
const CSS = `
.hf-fs bdi{display:inline-block;max-width:16em;overflow:hidden;text-overflow:ellipsis;white-space:pre;vertical-align:bottom}
.hf-fs .made{opacity:.75}
.hf-dead small{font-size:13px;letter-spacing:.14em;text-transform:uppercase;color:#aab3bd}
.hf-fs{position:fixed;inset:0;z-index:6;pointer-events:none;overflow:hidden;font:600 13px/1 system-ui,-apple-system,'Segoe UI',sans-serif;color:#eef1f4;font-variant-numeric:tabular-nums}
.hf-dead{position:absolute;left:50%;bottom:5vh;transform:translateX(-50%);display:none;min-width:240px;padding:10px 32px 12px;background:rgba(12,15,19,.88);border-top:2px solid #eb483c;border-radius:4px;box-shadow:0 12px 40px rgba(0,0,0,.45);text-align:center}
.hf-dead small{display:block}
.hf-dead bdi{display:block;max-width:18em;margin:4px auto 0;font-size:28px;line-height:1.2;font-weight:700}
.hf-dead span{display:block;margin-top:6px;font-size:15px}
.hf-dead span:empty,.hf-dead bdi:empty{display:none}
/* The own death: soft red spots about the sides over a view darkened only at its
   corners, its middle clear. */
.hf-dim{position:absolute;inset:0;display:none;background:url("${SPOTS}") 0 0/100% 100%,radial-gradient(ellipse at center,transparent 55%,rgba(58,8,3,.5))}
.hf-dim.plain{background:rgba(0,0,0,.55)}
/* A kill's card stands at the left over the health block, before
   and after the cut alike: no hold of any gun reaches there. It is as wide as what it says. */
.hf-dead.kill{left:4.2vw;bottom:16.5vh;transform:none;min-width:0;padding:calc(11px*var(--hf-s,1)) calc(22px*var(--hf-s,1)) calc(12px*var(--hf-s,1));text-align:left}
.hf-dead.kill small{font-size:max(12px,calc(15px*var(--hf-s,1)))}
.hf-dead.kill bdi{margin:calc(3px*var(--hf-s,1)) 0 0;max-width:11em;font-size:calc(30px*var(--hf-s,1))}
.hf-dead.kill em,.hf-dead.kill span{margin-top:calc(4px*var(--hf-s,1));font-size:max(13px,calc(18px*var(--hf-s,1)));white-space:nowrap}
.hf-dead.kill.pic{padding-left:calc(150px*var(--hf-s,1))}
body.hf-dying canvas{filter:grayscale(.45) brightness(.78)}
body.hf-dying canvas,body.hf-cut canvas{transition:none}
/* Under the HUD (z 4): the killer's health and ammo stay readable in the black corners. */
.hf-vig{position:fixed;inset:0;z-index:3;pointer-events:none;display:none;background:radial-gradient(ellipse at center,transparent 55%,rgba(0,0,0,.8) 80%,#000 95%)}
.hf-veil{position:absolute;inset:0;background:#000;opacity:0}
.hf-dead img{position:absolute;left:calc(14px*var(--hf-s,1));top:50%;transform:translateY(-50%);width:calc(120px*var(--hf-s,1));height:calc(60px*var(--hf-s,1));object-fit:contain;object-position:right center;margin:0}
.hf-dead img[hidden]{display:none}
body.hf-dying #hf-v-map,body.hf-dying #hf-v-top,body.hf-replay #hf-v-map,body.hf-replay #hf-v-top{display:none}
.hf-dead em{display:block;margin-top:6px;font-size:15px;font-style:normal;letter-spacing:.08em;text-transform:uppercase;color:#c3cad2}
.hf-dead em:empty{display:none}
/* The replay's labels: a title and rule top left, a red Replay under it, then
   the victim, on the left: the kill feed holds the top right. */
.hf-kc{position:absolute;inset:0;display:none;font:800 calc(22px * var(--hf-s,1))/1 system-ui,-apple-system,'Segoe UI',sans-serif;letter-spacing:.14em;text-transform:uppercase;text-shadow:0 1px 3px rgba(0,0,0,.8)}
.hf-kc b{position:absolute;left:2vw;right:2vw;top:2vh;padding-bottom:1vh;border-bottom:1px solid rgba(238,241,244,.5)}
.hf-kc u{position:absolute;inset:13vh 3vw 14.5vh;opacity:.6;--l:linear-gradient(#eef1f4,#eef1f4);background:var(--l) 0 0/7vw 1px,var(--l) 0 0/1px 9vh,var(--l) 100% 0/7vw 1px,var(--l) 100% 0/1px 9vh,var(--l) 0 100%/7vw 1px,var(--l) 0 100%/1px 9vh,var(--l) 100% 100%/7vw 1px,var(--l) 100% 100%/1px 9vh;background-repeat:no-repeat}
.hf-you{position:absolute;left:0;top:0;display:none}
.hf-you b{position:absolute;transform:translate(-50%,-100%);padding:calc(2px*var(--hf-s,1)) calc(9px*var(--hf-s,1));background:#f4c95d;color:#15120a;border-radius:99px;font:700 max(11px,calc(13px*var(--hf-s,1)))/1.25 system-ui,-apple-system,'Segoe UI',sans-serif;letter-spacing:.04em}
.hf-kc i{position:absolute;left:4.2vw;top:16vh;font-style:normal;font-size:calc(17px * var(--hf-s,1));color:#eb483c}
.hf-kc span{position:absolute;left:4.2vw;top:calc(16vh + 28px * var(--hf-s,1));max-width:30vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;font-size:calc(15px * var(--hf-s,1));letter-spacing:.08em}
.hf-kc bdi{letter-spacing:.02em;text-transform:none}
canvas{transition:filter .35s}
`;

/** `hud` draws the score header, the feed and the hurt arcs. */
export function fightScreen(hud: Pick<VisorHud, "strip" | "feedLine" | "fitFeed" | "feedBox" | "hurt">) {
  const el = (tag: string, cls = "", text = "") => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  };
  const style = el("style");
  style.textContent = CSS;
  document.head.append(style);
  const root = el("div", "hf-fs");
  const dim = el("div", "hf-dim"),
    dead = el("div", "hf-dead");
  const how = el("small"),
    by = el("bdi"),
    gun = el("em"),
    wait = el("span"),
    vig = el("div", "hf-vig"),
    veil = el("div", "hf-veil");
  const kc = el("div", "hf-kc"),
    kcVictim = el("bdi"),
    kcLine = el("span", "", "Victim: ");
  const kcTitle = el("b", "", "Killcam");
  kcLine.append(kcVictim);
  kc.append(el("u"), kcTitle, el("i", "", "Replay"), kcLine);
  // Over the player's own body in the replay.
  const you = el("div", "hf-you");
  you.append(el("b", "", "You"));
  let youAt = "";
  const gunPic = el("img") as HTMLImageElement;
  gunPic.alt = "";
  gunPic.hidden = true;
  let picShown = "";
  dead.append(how, by, gun, wait, gunPic);
  const air = breathBar();
  // The return shield, in the breath bar's place, or to the right of that bar when both are up (the captions are right below).
  const shield = el("div", "hf-breath shield"),
    shieldLabel = el("span"),
    shieldTrack = el("i"),
    shieldFill = el("b");
  shieldTrack.append(shieldFill);
  shield.append(shieldLabel, shieldTrack);
  document.body.append(shield);
  let shieldKey = "",
    aside = false;
  root.append(dim, you, dead, kc, veil);
  document.body.append(vig, root);
  // Each line shown, oldest first, and when it was put up; `out`: since when it has been leaving, stepped by update's clock.
  // `waited`: lines once held, shown whenever they are let go; `gone`: lines that have left while the server still lists
  // them (the window fits fewer), never put up again.
  // `room`: pushed out for room when the window fitted that many lines; `parked`, out of the page since, still live.
  // `in`: the fade in; `out.keep`: where a leave for room had got to (ms) when the window grew back, run back from there;
  // `out.o`: the opacity it left from.
  type Fed = {
    d: HTMLElement;
    at: number;
    in?: { at: number; a: Animation };
    out?: { at: number; a: Animation; o: number; keep?: number };
    room?: number;
    parked?: boolean;
  };
  const fed = new Map<number, Fed>(),
    waited = new Set<number>(),
    gone = new Set<number>();
  /** Fades `e` in from opacity `o`, a line put up or put back. */
  const fadeIn = (e: Fed, now: number, o = 0) => {
    const a = e.d.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FEED_IN_MS, fill: "forwards" });
    a.pause();
    if (o) a.currentTime = o * FEED_IN_MS;
    e.in = { at: now - o * FEED_IN_MS, a };
  };
  let seen: FightView | null = null,
    marks = 0,
    text = "",
    death: Death | null = null,
    deadUp = false,
    dimUp = false;
  let replay = false;
  let topBoard: object | null = null,
    topHeard = -1,
    topSeat = -1,
    topUp = false,
    topKey: string | null = null;
  // 0 alive, 1 dead in the player's own eyes, 2 in the death cam: the cut into the death cam is a flash to white, the cut
  // from it back to play is hard; the others but the first (the hit itself) come up out of black.
  let phase = 0,
    cut = false,
    dyingUp: boolean | null = null;
  // The dip out of black, stepped by update's clock, so a stepped capture shows each moment of it as play does.
  let dip: Animation | null = null,
    dipAt = 0,
    dipMs = DIP_MS;
  return {
    /** Whether the killer's replay is shown: it puts the map and compass away, cuts in with the flash and cuts back hard.
     *  Call before update(). */
    killerCam(on: boolean) {
      replay = on;
    },
    /** Where over the player's body in the replay the "You" stands, CSS px (tagOver), or null for none. Call after update(). */
    victimTag(at: { x: number; y: number } | null) {
      const to = at && phase === 2 ? `translate(${Math.round(at.x)}px,${Math.round(at.y)}px)` : "";
      if (to === youAt) return;
      if (!to !== !youAt) you.style.display = to ? "block" : "none";
      youAt = to;
      if (to) you.style.transform = to;
    },
    /** The strip at the top from the scoreboard as last heard, hidden while `boardUp` or with none. Worked out again only
     *  when a new scoreboard is heard (`heard`, about once a second), the seat changes or the board opens or closes; a
     *  cell's text or class is written only when it changes. */
    strip(
      b: Pick<Scoreboard, "scores" | "over" | "ticksLeft" | "killLimit" | "heard"> | null,
      seat: number,
      boardUp: boolean,
    ) {
      const heard = b ? b.heard : -1;
      if (b === topBoard && heard === topHeard && seat === topSeat && boardUp === topUp) return;
      topBoard = b;
      topHeard = heard;
      topSeat = seat;
      topUp = boardUp;
      const s = b && !boardUp ? stripOf(b, seat, TICK_RATE) : null;
      const key = s ? JSON.stringify(s) : "";
      if (key === topKey) return;
      topKey = key;
      hud.strip(s);
    },
    /** Feed lines heard at or after `heldFrom` (ms) wait until `reached`, the server tick the death cam's replay has
     *  reached, passes the tick of each one's death (feedHeld). A line's time runs from when it is put up. */
    /** One frame: `viewYaw` is the way the view faces, `now` in ms; `marked` runs once for each frame of new Hits, with their best confirmation. `deathDone`: the summary has
     *  followed this death (summaryOrder), and nothing of it is shown again. With `boardUp` the
     *  dead panel gives way to the scoreboard, which shows `deathLine`. */
    update(
      f: FightView,
      viewYaw: number,
      now: number,
      marked: (kill: boolean, confirm: Confirm | null) => void,
      boardUp = false,
      heldFrom = Infinity,
      reached = -Infinity,
      deathDone = false,
    ) {
      for (const l of f.feed) {
        if (fed.has(l.n) || gone.has(l.n)) continue;
        if (feedHeld(l, heldFrom, reached)) {
          waited.add(l.n);
          continue;
        }
        if (now - l.at < FEED_S * 1000 || waited.has(l.n)) {
          const e: Fed = { d: hud.feedLine(l), at: now };
          fadeIn(e, now);
          fed.set(l.n, e);
          hud.feedBox.append(e.d);
          hud.fitFeed(e.d);
        }
      }
      // Past the lines the window fits (the HUD's data-n), the oldest leave as an old line does.
      let staying = 0;
      const leaving = (e: { out?: { keep?: number } }) => !!e.out && e.out.keep === undefined;
      for (const e of fed.values()) if (!leaving(e) && !e.parked) staying++;
      const fits = Number(hud.feedBox.dataset.n) || Infinity,
        live = (n: number, e: { at: number }) => now - e.at < FEED_S * 1000 && f.feed.some((x) => x.n === n);
      // A window grown past the room a line was pushed out for puts it back, newest first, in its place: never one it still has no room for.
      const back = [...fed].reverse();
      for (const [i, [n, e]] of back.entries()) {
        if (staying >= fits) break;
        if (leaving(e) && e.room !== undefined && fits > e.room && live(n, e)) {
          e.out!.keep = Math.min(now - e.out!.at, FEED_OUT_MS);
          e.out!.at = now;
          e.d.classList.remove("out");
          staying++;
          continue;
        }
        if (!e.parked || fits <= e.room! || !live(n, e)) continue;
        e.parked = false;
        staying++;
        hud.feedBox.insertBefore(
          e.d,
          back
            .slice(0, i)
            .reverse()
            .find(([, x]) => !x.parked)?.[1].d ?? null,
        );
        hud.fitFeed(e.d);
        fadeIn(e, now);
      }
      for (const [n, e] of fed) {
        if (e.parked) {
          if (!live(n, e)) {
            fed.delete(n);
            gone.add(n);
          }
          continue;
        }
        if (e.in) {
          if (now - e.in.at >= FEED_IN_MS || leaving(e)) {
            e.in.a.cancel();
            e.in = undefined;
          } else e.in.a.currentTime = now - e.in.at;
        }
        if (!leaving(e) && (staying > fits || !live(n, e))) {
          // From where it is: a line running back leaves from where it had got to, one fading in from its opacity.
          const from = e.out ? Math.max(0, e.out.keep! - (now - e.out.at)) : 0,
            seen = e.out ? e.out.o : e.in ? Math.min(1, (now - e.in.at) / FEED_IN_MS) : 1;
          e.in?.a.cancel();
          e.in = undefined;
          e.out?.a.cancel();
          if (live(n, e)) e.room = fits;
          staying--;
          // Sent out the frame it was put up (a burst let go past the room), never seen: out at once, taking no room to leave.
          if (!seen) {
            e.out = undefined;
            e.d.remove();
            if (live(n, e)) e.parked = true;
            else {
              fed.delete(n);
              gone.add(n);
            }
            continue;
          }
          e.d.classList.add("out");
          // A line hidden past the lines the window fits shows again to leave: fitted to its room now.
          hud.fitFeed(e.d);
          e.out = {
            at: now - from,
            o: seen,
            a: e.d.animate(seen < 1 ? [{ ...FEED_OUT[0], opacity: seen }, ...FEED_OUT.slice(1)] : FEED_OUT, {
              duration: FEED_OUT_MS,
              easing: "ease-out",
              fill: "forwards",
            }),
          };
          e.out.a.pause();
        }
        if (!e.out) continue;
        if (e.out.keep !== undefined) {
          const t = e.out.keep - (now - e.out.at);
          if (t > 0) e.out.a.currentTime = t;
          else {
            const o = e.out.o;
            e.out.a.cancel();
            e.out = undefined;
            e.room = undefined;
            if (o < 1) fadeIn(e, now, o);
          }
          continue;
        }
        const t = now - e.out.at;
        if (t < FEED_OUT_MS) {
          e.out.a.currentTime = t;
          continue;
        }
        e.d.remove();
        // A paused animation keeps its element for as long as the page lives.
        e.out.a.cancel();
        if (e.room !== undefined && live(n, e)) {
          e.out = undefined;
          e.d.classList.remove("out");
          e.parked = true;
        } else {
          fed.delete(n);
          gone.add(n);
        }
      }
      for (const n of waited) if (fed.has(n) || !f.feed.some((x) => x.n === n)) waited.delete(n);
      for (const n of gone) if (!f.feed.some((x) => x.n === n)) gone.delete(n);
      // A new session starts its own counts.
      if (f !== seen) {
        seen = f;
        marks = f.marks;
      }
      if (f.marks > marks) {
        marks = f.marks;
        marked(f.mark === "kill", confirmOf(f.mark === "kill", f.markHead));
      }
      for (let i = 0; i < f.hurts.length; i++) {
        // No arc toward a shot once it has killed: the screen says who. Turned in whole degrees, so a still view writes nothing.
        const h = f.hurts[i],
          k = f.dead ? 0 : h.life / HURT_S;
        hud.hurt(i, k, k > 0 ? Math.round((hurtTurn(h.from, viewYaw) * 180) / Math.PI) : 0);
      }
      air(f.breathUsed, f.dead);
      const shielded = f.shield > 0 && !f.dead,
        key = shielded ? `${Math.ceil(f.shield / TICK_RATE)}|${Math.ceil((f.shield / f.shieldFrom) * 100)}` : "";
      if (key !== shieldKey) {
        shieldKey = key;
        shield.style.display = key ? "block" : "none";
        const [seconds, left] = key.split("|");
        if (key) {
          shieldLabel.textContent = `Shielded ${seconds} s · firing ends it`;
          shieldFill.style.transform = `scaleX(${Number(left) / 100})`;
        }
      }
      const beside = shielded && f.breathUsed > 0;
      if (beside !== aside) {
        aside = beside;
        shield.style.left = beside ? "calc(50% + 140px)" : "50%";
        shield.style.transform = beside ? "none" : "";
      }
      // While dead: how, by whom, and the wait, in a panel clear of the crosshair; with the board up, as its last line.
      const left = f.waitLeft(now);
      const [cause, who, made] = killedBy(f);
      const gunText = who ? feedGun({ weapon: f.killWeapon, head: f.killHead }) : "";
      // The replay outlasts the wait's whole seconds, and it is the Back that ends it.
      const parts =
        !f.dead || deathDone
          ? null
          : [
              cause,
              who,
              f.nextMatch !== null
                ? `Next match in ${clock(f.nextMatch)}`
                : f.killer === undefined
                  ? ""
                  : left > 0
                    ? `Back in ${left} s`
                    : replay
                      ? "Back after this"
                      : "Coming back",
            ];
      const line = parts ? `${parts.join("\n")}\n${made}\n${gunText}` : "";
      if (line !== text) {
        text = line;
        if (!parts) death = null;
        if (parts) {
          death = { how: parts[0], by: parts[1] ? { text: parts[1], made } : null, gun: gunText, wait: parts[2] };
          [how.textContent, by.textContent, wait.textContent] = parts;
          by.className = made ? "made" : "";
          gun.textContent = gunText;
          const pic = gunText ? gunPicture(WEAPONS[f.killWeapon].id) : "";
          dead.classList.toggle("kill", f.killer !== undefined);
          gunPic.hidden = !pic;
          dead.classList.toggle("pic", !!pic);
          if (pic && picShown !== pic) gunPic.src = picShown = pic;
        }
      }
      const next = !line ? 0 : replay ? 2 : 1,
        inReplay = next === 2;
      // The grey ends at the cut: the canvas's filter transition is held off for the frame the class goes.
      if (cut) {
        cut = false;
        document.body.classList.remove("hf-cut");
      }
      if (next !== phase) {
        // The hard cut back also ends a flash still running: no white over live play.
        if (phase === 2 && next === 0) {
          dip?.cancel();
          dip = null;
        } else if (phase || inReplay) {
          dip?.cancel();
          dip = inReplay
            ? veil.animate(FLASH, { duration: FLASH_MS, fill: "forwards" })
            : veil.animate([{ opacity: 0.5 }, { opacity: 0 }], {
                duration: DIP_MS,
                easing: "ease-out",
                fill: "forwards",
              });
          dip.pause();
          dipAt = now;
          dipMs = inReplay ? FLASH_MS : DIP_MS;
        }
        if (dyingUp) {
          cut = true;
          document.body.classList.add("hf-cut");
        }
        phase = next;
        vig.style.display = kc.style.display = inReplay ? "block" : "none";
        document.body.classList.toggle("hf-replay", inReplay);
      }
      const title = f.finalKill ? "Final kill" : "Killcam";
      if (inReplay && kcTitle.textContent !== title) kcTitle.textContent = title;
      if (inReplay && kcVictim.textContent !== f.victimName) kcVictim.textContent = f.victimName;
      if (inReplay && kcVictim.className !== (f.victimMade ? "made" : ""))
        kcVictim.className = f.victimMade ? "made" : "";
      if (dip) {
        const t = now - dipAt;
        if (t >= dipMs) {
          dip.cancel();
          dip = null;
        } else dip.currentTime = Math.max(0, t);
      }
      // Dead with no kill heard (joined between matches) is a wait, not a death: no grey, no red.
      const dying = phase === 1 && f.killer !== undefined;
      if (dying !== dyingUp) {
        dyingUp = dying;
        document.body.classList.toggle("hf-dying", dying);
        dim.classList.toggle("plain", !dying);
      }
      // The death cam's replay is not darkened: it is what the player is shown.
      const dimmed = phase === 1;
      if (dimmed !== dimUp) {
        dimUp = dimmed;
        dim.style.display = dimmed ? "block" : "none";
      }
      const up = !!line && !boardUp;
      if (up !== deadUp) {
        deadUp = up;
        dead.style.display = up ? "block" : "none";
      }
    },
    /** While dead: how, by whom, the gun and the wait, for the scoreboard; null alive. */
    deathLine: () => death,
  };
}
