// The sentence for a coding agent: type what you want, or take one of the ideas it types by itself.
import { still } from "./still.ts";

const IDEAS = [
  "an order book for XLM and test dollars",
  "a tip jar that pays by the second",
  "a spending limit for my agent",
  "a sealed-bid auction",
  "a live poll with instant results",
  "a multiplayer snake game",
];
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

export const sentence = (what: string, origin = location.origin) =>
  `Using flyby.network on Stellar, build me ${what.replace(/[.\s]+$/, "")}. Read ${origin}/skill.md first.`;

for (const box of document.querySelectorAll<HTMLElement>("[data-prompt]")) {
  const [text, field, foot, note, copy] = [
    document.createElement("label"), document.createElement("textarea"), document.createElement("div"), document.createElement("span"), document.createElement("button"),
  ];
  field.setAttribute("aria-label", "What to build");
  field.maxLength = 300;
  field.rows = 1;
  field.spellcheck = false;
  text.append("Using flyby.network on Stellar, build me", field);
  foot.className = "foot";
  note.textContent = "Click the text to change it.";
  copy.type = "button";
  copy.className = "main";
  copy.textContent = "Copy for your agent";
  foot.append(note, copy);
  box.replaceChildren(text, foot);

  let idea = IDEAS[0]!;
  // As tall as its text.
  const fit = () => {
    field.style.height = "0";
    field.style.height = `${field.scrollHeight}px`;
  };
  const show = (text: string) => {
    if (field.value) return;
    field.placeholder = text;
    fit();
  };
  field.oninput = fit;
  // The idea becomes text to change or to type over. Left as it was, the ideas go on.
  field.onfocus = () => {
    if (field.value) return;
    field.value = field.placeholder = idea;
    fit();
    field.select();
  };
  field.onblur = () => {
    if (field.value.trim() === idea) field.value = "";
    fit();
  };
  field.onkeydown = (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    copy.click();
  };
  new ResizeObserver(fit).observe(text);
  show(idea);

  let copied: ReturnType<typeof setTimeout> | undefined;
  copy.onclick = async () => {
    const all = sentence(field.value.trim() || idea);
    clearTimeout(copied);
    try {
      await navigator.clipboard.writeText(all);
      copy.textContent = "Copied. Paste it into your agent";
    } catch {
      note.textContent = all;
      getSelection()?.selectAllChildren(note);
      copy.textContent = "Selected";
    }
    copied = setTimeout(() => (copy.textContent = "Copy for your agent"), 2500);
  };

  let seen = false;
  new IntersectionObserver(([entry]) => (seen = entry!.isIntersecting)).observe(box);
  const rests = () => !seen || document.hidden || still.matches || Boolean(field.value) || box.contains(document.activeElement) || box.matches(":hover");
  void (async () => {
    for (let at = 1; ; at = (at + 1) % IDEAS.length) {
      await wait(2600);
      while (rests()) await wait(300);
      const [old, next] = [idea, IDEAS[at]!];
      // What is copied meanwhile is a whole idea.
      idea = next;
      let same = 0;
      while (old[same] === next[same]) same++;
      for (let n = old.length; n >= same && !still.matches; n--) await wait(14).then(() => show(old.slice(0, n)));
      for (let n = same; n <= next.length && !still.matches; n++) await wait(38).then(() => show(next.slice(0, n)));
      show(next);
    }
  })();
}
