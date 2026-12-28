// The one layout of the screens drawn over play: the scoreboard (Tab) and the match summary.
// Every size is in --u (6 px + 0.85 vmin), never em, so a heading's smaller font cannot shift its column. Past the root
// class each shared selector sits in :where(), so a screen's own rule for the same element always wins.

/** What a screen over play lays on the game and its HUD behind it, so no line of either reads past the screen's edge. */
const VEIL =
  "background:linear-gradient(90deg,rgba(6,8,11,.82),rgba(6,8,11,.62) 50%,rgba(6,8,11,.82));-webkit-backdrop-filter:blur(10px) saturate(.7);backdrop-filter:blur(10px) saturate(.7)";
const CSS = `
.hf-scr{--u:calc(6px + .85vmin);--w:min(96vw,calc(104 * var(--u)));--gap:calc(1.1 * var(--u));--pad:calc(.8 * var(--u));--head:calc(2 * var(--u));--row:calc(2.1 * var(--u));--rgap:calc(.25 * var(--u));--acc:#dcab55;--ink:#e6eaee;--ink2:#aab3bd;--panel:rgba(18,22,28,.72);--t-title:calc(1.7 * var(--u));--t-num:calc(1.45 * var(--u));--t-small:max(12px,calc(.88 * var(--u)));--t-label:max(11px,calc(.8 * var(--u)));position:fixed;inset:0;display:none;z-index:30;flex-direction:column;align-items:center;gap:var(--gap);padding:max(calc(2 * var(--u)),7vh) 0 calc(1.6 * var(--u));box-sizing:border-box;overflow:hidden;${VEIL};font:500 var(--u)/1.25 BS,system-ui,sans-serif;color:var(--ink);-webkit-font-smoothing:antialiased;user-select:none;font-variant-numeric:tabular-nums}
.hf-scr>:where(*){flex:none;width:var(--w);box-sizing:border-box}
.hf-scr :where(.scr-top){display:flex;align-items:flex-end;gap:calc(1.4 * var(--u));border-bottom:1px solid rgba(255,255,255,.12)}
.hf-scr :where(.scr-top h2){margin:0 0 -1px;padding:0 calc(.3 * var(--u)) calc(.75 * var(--u));font:600 var(--t-title)/1 BS,sans-serif;letter-spacing:.14em;text-transform:uppercase;border-bottom:2px solid var(--acc)}
.hf-scr :where(.scr-top>:not(h2)){display:flex;gap:calc(.4 * var(--u));align-items:center;padding-bottom:calc(.75 * var(--u));font-size:var(--t-small);letter-spacing:.06em;color:var(--ink2)}
.hf-scr :where(.end){margin-left:auto}
.hf-scr :where(.scr-cols){display:grid;gap:var(--gap);align-items:stretch;min-height:0}
.hf-scr :where(.scr-panel){min-width:0;padding:var(--pad);background:var(--panel);border:1px solid rgba(255,255,255,.07);box-sizing:border-box}
.hf-scr :where(.scr-head){display:flex;align-items:center;gap:calc(.6 * var(--u));height:var(--head);margin:0;font:600 var(--t-label)/1 BS,sans-serif;letter-spacing:.16em;text-transform:uppercase;color:var(--ink2);white-space:nowrap}
.hf-scr :where(.scr-row){box-sizing:border-box;margin-top:var(--rgap);background:rgba(255,255,255,.045)}
.hf-scr :where(.scr-hints){display:flex;flex-wrap:wrap;gap:calc(.5 * var(--u)) calc(1.6 * var(--u));align-items:center;min-height:calc(2.6 * var(--u));padding:calc(.4 * var(--u)) calc(.9 * var(--u));background:var(--panel);border:1px solid rgba(255,255,255,.07);font-size:var(--t-small);color:#c3cad1}
.hf-scr :where(.scr-hints>span){display:flex;gap:calc(.45 * var(--u));align-items:center}
.hf-scr :where(.scr-hints .sep){width:1px;height:calc(1.2 * var(--u));background:rgba(255,255,255,.15)}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.hf-scr{background:rgba(6,8,11,.88)}.hf-scr :where(.scr-panel,.scr-hints){background:rgba(18,22,28,.96)}}
body.hf-board-up #hf-cross,body.hf-sum-up #hf-cross{visibility:hidden!important}`;

/** Puts the shared rules in the page once, then a screen's own (`id`) after them so they may override. */
export function screenStyle(id: string, css: string) {
  for (const [i, c] of [
    ["hf-scr-css", CSS],
    [id, css],
  ]) {
    if (document.getElementById(i)) continue;
    const s = document.createElement("style");
    s.id = i;
    s.textContent = c;
    document.head.append(s);
  }
}
