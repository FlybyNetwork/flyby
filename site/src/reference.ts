// Turns an item of a Rust or TypeScript file into its reference entries, at build time.

import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "../..");
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
/** Doc comments use back quotes for code, and [`X`] for links. */
const prose = (text: string) => escape(text).replace(/\[?`([^`]+)`\]?/g, "<code>$1</code>");

export interface Entry {
  name: string;
  /** What to type, without attributes. */
  signature: string;
  doc: string;
  kind: "reads" | "changes" | "value" | "function" | "type";
  /** The number of an error. */
  code?: string;
}

/** The text from `start` to the bracket that closes the first one opened after it. */
function block(text: string, start: number) {
  const open = text.indexOf("{", start);
  for (let i = open, depth = 0; i < text.length; i++) {
    if (text[i] === "{") depth++;
    if (text[i] === "}" && --depth === 0) return text.slice(open + 1, i);
  }
  throw new Error("Unclosed block");
}

const dedent = (text: string) => {
  const lines = text.replace(/^\n+|\s+$/g, "").split("\n");
  const by = Math.min(...lines.filter((l) => l.trim()).map((l) => /^ */.exec(l)![0].length));
  return lines.map((l) => l.slice(by)).join("\n");
};

function rust(text: string, item: string): Entry[] {
  const found = new RegExp(`^(?:pub )?(trait|struct|enum|impl) ${item}\\b`, "m").exec(text);
  if (!found) throw new Error(`No ${item}`);
  const body = block(text, found.index);
  const list: Entry[] = [];
  let doc: string[] = [];
  let effect = "";
  const lines = body.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (line.startsWith("///")) doc.push(line.slice(3).trim());
    else if (line.startsWith("#[")) effect += line;
    else if (/^(pub )?fn /.test(line)) {
      // The signature ends at its body or its semicolon, whichever is there.
      let signature = lines[i]!;
      while (!/[;{]\s*$/.test(signature)) signature += `\n${lines[++i]}`;
      const name = /fn (\w+)/.exec(line)![1]!;
      const inside = functionBody(body, name);
      const reads = effect ? effect.includes("readOnly") : !/require_auth|save\(|\.set\(|transfer/.test(inside);
      list.push({
        name,
        signature: dedent(signature).replace(/\s*[;{]\s*$/, ""),
        doc: doc.join(" "),
        kind: !effect && !inside ? "function" : reads ? "reads" : "changes",
      });
      doc = [];
      effect = "";
    } else {
      // Four spaces in is the item itself; anything deeper is a function's body.
      const value = /^ {4}\w/.test(lines[i]!) && /^(?:pub )?(\w+)(?:: (.+)| = (\d+)),$/.exec(line);
      if (value) {
        const [, name, type, code] = value;
        list.push({ name: name!, signature: type ?? "", doc: doc.join(" "), kind: "value", ...(code && { code }) });
      }
      if (line) {
        doc = [];
        effect = "";
      }
    }
  }
  return list;
}

const functionBody = (body: string, name: string) => {
  const at = body.search(new RegExp(`fn ${name}\\b`));
  return /^[^;{]*;/.test(body.slice(at)) ? "" : block(body, at);
};

/** Everything a TypeScript file exports by itself, or one member of `item`. */
function typescript(text: string): Entry[] {
  const pattern = /(?:\/\*\*((?:(?!\*\/).)*)\*\/\n)?export (async function|function|interface|class|const) (\w+)/gs;
  return [...text.matchAll(pattern)].map((found) => {
    const [, doc = "", what, name] = found;
    const start = found.index + found[0].lastIndexOf("export ");
    const rest = text.slice(start);
    let signature: string;
    if (what === "interface") signature = `${rest.slice(0, rest.indexOf("{"))}{${block(text, start)}}`;
    else if (what === "const") signature = rest.slice(0, rest.indexOf(";"));
    else signature = rest.slice(0, rest.search(/ \{\n/));
    return {
      name: name!,
      signature: signature.replace(/^export /, ""),
      doc: doc.replace(/^\s*\*? ?/gm, "").replace(/\s+/g, " ").trim(),
      kind: what === "interface" || what === "class" ? "type" : "function",
    };
  });
}

export function read(src: string, item: string): Entry[] {
  const text = readFileSync(join(root, src), "utf8");
  return src.endsWith(".rs") ? rust(text, item) : typescript(text).filter((e) => item === "*" || item.split(" ").includes(e.name));
}

const TAGS = { reads: "Reads", changes: "Changes state", value: "", function: "", type: "Type" };

/** `notes` holds `<p data-for="name">…</p>` for what the source leaves unsaid. */
export function entries(src: string, item: string, notes = "") {
  const extra = new Map([...notes.matchAll(/<p data-for="(\w+)">(.*?)<\/p>/gs)].map(([, name, text]) => [name!, text!]));
  const list = read(src, item);
  const unknown = [...extra.keys()].filter((name) => !list.some((e) => e.name === name));
  if (unknown.length) throw new Error(`${src} ${item} has no ${unknown.join(", ")}`);
  const said = (e: Entry) => [e.doc && prose(e.doc), extra.get(e.name)].filter(Boolean);
  if (list.every((e) => e.kind === "value")) {
    const codes = list.every((e) => e.code);
    const rows = list.map(
      (e) =>
        `<tr>${codes ? `<td>${e.code}</td>` : ""}<td><code>${e.name}</code></td>${codes ? "" : `<td><code>${escape(e.signature)}</code></td>`}<td>${said(e).join(" ")}</td></tr>`,
    );
    const head = codes ? "<th>Code</th><th>Name</th><th>Meaning</th>" : "<th>Field</th><th>Type</th><th>Meaning</th>";
    return `<div class="wide" tabindex="0" role="region" aria-label="${item}"><table class="plain${codes ? " coded" : ""}"><thead><tr>${head}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
  }
  return list
    .map(
      (e) => `<section id="${src.endsWith(".rs") ? `${item}-` : ""}${e.name}" class="entry"><h2><code>${e.name}</code></h2>${TAGS[e.kind] && `<p class="effect">${TAGS[e.kind]}</p>`}
<pre data-src="${src}"><code>${escape(e.signature)}</code></pre>${said(e)
        .map((text) => `<p>${text}</p>`)
        .join("")}</section>`,
    )
    .join("\n");
}
