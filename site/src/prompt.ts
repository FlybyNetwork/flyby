// The sentence for a coding agent: type what you want, or take one of the ideas it types by itself.

const IDEAS = [
  "a multiplayer snake game",
  "a live poll with instant results",
  "a sealed-bid auction",
  "a tip jar that pays by the second",
  "a two-player chess clock with a stake",
  "an up-or-down game on the XLM price",
];
const still = matchMedia("(prefers-reduced-motion: reduce)");
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

export const sentence = (what: string, origin = location.origin) =>
  `Build me ${what} using flyby.network on Stellar. Read ${origin}/skill.md first.`;

for (const box of document.querySelectorAll<HTMLElement>("[data-prompt]")) {
  const [text, field, foot, note, copy] = [
    document.createElement("p"), document.createElement("input"), document.createElement("div"), document.createElement("span"), document.createElement("button"),
  ];
  field.setAttribute("aria-label", "What to build");
  field.maxLength = 120;
  field.spellcheck = false;
  text.append("Build me ", field, " using flyby.network on Stellar");
  foot.className = "foot";
  note.textContent = "Type your own idea, or copy this one.";
  copy.type = "button";
  copy.className = "main";
  copy.textContent = "Copy for your agent";
  foot.append(note, copy);
  box.replaceChildren(text, foot);

  let idea = IDEAS[0]!;
  const fit = () => box.style.setProperty("--wide", `${Math.max(3, (field.value || field.placeholder).length) * 0.52 + 0.6}em`);
  const show = (text: string) => {
    field.placeholder = text;
    fit();
  };
  field.oninput = fit;
  show(idea);

  let copied: ReturnType<typeof setTimeout> | undefined;
  copy.onclick = async () => {
    const all = sentence(field.value.trim() || idea);
    clearTimeout(copied);
    try {
      await navigator.clipboard.writeText(all);
      copy.textContent = "Copied. Paste it to your agent";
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
      for (let n = old.length; n >= same; n--) await wait(14).then(() => show(old.slice(0, n)));
      for (let n = same; n <= next.length; n++) await wait(38).then(() => show(next.slice(0, n)));
    }
  })();
}
