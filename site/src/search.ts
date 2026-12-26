import parts from "virtual:search";
import { search } from "./match.ts";

const box = document.createElement("dialog");
box.className = "search";
box.setAttribute("aria-label", "Search the docs");
box.innerHTML = `<input type="search" placeholder="commit, OverCap, deposit" aria-label="Search the docs" autocomplete="off" spellcheck="false">
  <p role="status"></p><ul></ul>`;
document.body.append(box);
const input = box.querySelector("input")!;
const list = box.querySelector("ul")!;
const status = box.querySelector("p")!;

export function open(typed: string) {
  if (box.open) return;
  box.showModal();
  input.select();
  if (!typed) return;
  input.value = typed;
  input.dispatchEvent(new Event("input"));
}

box.addEventListener("click", (e) => {
  // The dialog itself is only what lies outside its content, and links leave it.
  if (e.target === box || (e.target as Element).closest("a")) box.close();
});

input.addEventListener("input", () => {
  const found = search(parts, input.value);
  status.textContent = !input.value.trim() ? "" : found.length ? `${found.length} places` : "Nothing says that. Try one word of it.";
  list.replaceChildren(
    ...found.slice(0, 12).map(({ to, page, part, around: [before, hit, after] }) => {
      const row = document.createElement("li");
      const link = document.createElement("a");
      link.href = to;
      const title = document.createElement("b");
      title.textContent = part ? `${page}: ${part}` : page;
      const text = document.createElement("span");
      const mark = document.createElement("mark");
      mark.textContent = hit;
      text.append(before, mark, after);
      link.append(title, text);
      row.append(link);
      return row;
    }),
  );
});

box.addEventListener("keydown", (e) => {
  const links = [...list.querySelectorAll("a")];
  const at = links.indexOf(document.activeElement as HTMLAnchorElement);
  if (e.key === "Enter" && at < 0) links[0]?.click();
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  e.preventDefault();
  const next = at + (e.key === "ArrowDown" ? 1 : -1);
  (links[next] ?? (next < 0 ? input : links.at(-1)))?.focus();
});
