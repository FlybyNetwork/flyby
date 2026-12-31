// The docs: which pages there are, in which order, and what every one of them has around it.
// Runs at build time. A page in site/docs is its title, description and article, nothing else.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { named } from "../../apps/cell.ts";
import { entries } from "./reference.ts";

const site = join(import.meta.dirname, "..");

export const MANUAL: { group: string; pages: [path: string, name: string][] }[] = [
  {
    group: "Start",
    pages: [
      ["/docs/", "Overview"],
      ["/docs/quickstart/", "Quickstart"],
      ["/docs/first-app/", "Your first app"],
      ["/docs/from-soroban/", "From your Soroban contract"],
      ["/docs/concepts/", "Sessions"],
      ["/docs/local/", "Run it locally"],
      ["/docs/online/", "Put it online"],
    ],
  },
  {
    group: "Build",
    pages: [
      ["/docs/stellar/", "Stellar contract"],
      ["/docs/session/", "Session contract"],
      ["/docs/commits/", "Commits and actions"],
      ["/docs/keys/", "Session keys"],
      ["/docs/timers/", "Timers"],
      ["/docs/random/", "Random values"],
      ["/docs/random/sealed/", "Sealed random numbers"],
      ["/docs/prices/", "Prices"],
      ["/docs/tokens/", "Tokens"],
      ["/docs/client/", "Build the page"],
      ["/docs/testing/", "Test an app"],
    ],
  },
  {
    group: "Templates",
    pages: [
      ["/docs/templates/", "Start from a template"],
      ["/docs/templates/budget/", "A budget for programs"],
      ["/docs/templates/stream/", "Pay by the second"],
      ["/docs/templates/auction/", "Sealed-bid auction"],
      ["/docs/templates/predict/", "Up or down"],
      ["/docs/templates/dice/", "Dice"],
      ["/docs/templates/board/", "One board for everybody"],
    ],
  },
  {
    group: "Reference",
    pages: [
      ["/docs/reference/hub/", "Hub, on Stellar"],
      ["/docs/reference/stellar/", "Your contract on Stellar"],
      ["/docs/reference/port/", "Port and records"],
      ["/docs/reference/services/", "Timers, random values, prices"],
      ["/docs/reference/typescript/", "TypeScript SDK"],
      ["/docs/reference/http/", "Gateway over HTTP"],
      ["/docs/reference/limits/", "Limits"],
      ["/docs/reference/errors/", "Errors"],
    ],
  },
  {
    group: "Operate",
    pages: [
      ["/docs/operator/", "Run an operator"],
      ["/docs/council/", "A council"],
      ["/docs/troubleshooting/", "Troubleshooting"],
      ["/docs/if-thruput-changes/", "If Thruput changes"],
      ["/docs/faq/", "Questions"],
      ["/docs/project/", "The project"],
      ["/docs/changelog/", "Changelog"],
    ],
  },
];

export const PAGES = MANUAL.flatMap(({ group, pages }) => pages.map(([path, name]) => ({ path, name, group })));

export const fileOf = (path: string) => join(site, path, "index.html");

/** The page as written, with what it quotes from the source filled in. */
export const source = (path: string) => fill(readFileSync(fileOf(path), "utf8"));

const fill = (html: string) =>
  named(html).replace(/<source-entries src="([^"]+)" item="([^"]+)">(.*?)<\/source-entries>/gs, (_, src, item, notes) =>
    entries(src, item, notes),
  );

const PARTS = /<section id="([\w-]+)"[^>]*>\s*<h2>(.*?)<\/h2>/gs;

/** The parts of a page a reader can jump to. */
export function parts(html: string) {
  return [...html.matchAll(PARTS)].map(([, id, title]) => ({ id: id!, title: words(title!) }));
}

export const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .trim();

/** A page's title and article, inside the head, contents and links every docs page has. */
export function dress(path: string, html: string) {
  const at = PAGES.findIndex((p) => p.path === path);
  if (at < 0) return html;
  const body = fill(html);
  const title = /<title>(.*?)<\/title>/.exec(body)![1]!;
  const about = /<meta name="description" content="([^"]*)"/.exec(body)![1]!;
  // A narrow line would break an option at its hyphens.
  const article = body.slice(body.indexOf("<article>"), body.indexOf("</article>")).replace(/<code>(--[\w-]+)<\/code>/g, '<code class="option">$1</code>');
  const link = ({ path, name }: { path: string; name: string }, label: string) =>
    `<a href="${path}"><small>${label}</small> ${name}</a>`;
  const [before, after] = [PAGES[at - 1], PAGES[at + 1]];
  const here = parts(article);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>${title}: Flyby docs</title>
    <meta name="description" content="${about}" />
    <meta name="theme-color" content="#08090a" />
    <meta property="og:title" content="${title}: Flyby docs" />
    <meta property="og:description" content="${about}" />
    <meta property="og:image" content="/og.png" />
    <meta name="twitter:card" content="summary_large_image" />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  </head>
  <body>
    <main id="main" class="manual">
      <nav class="contents" aria-label="Docs">
        <button type="button" class="find">Search the docs <kbd>/</kbd></button>
        <details open>
          <summary>All pages</summary>
          ${MANUAL.map(
            ({ group, pages }) =>
              `<h2>${group}</h2><ul>${pages
                .map(([to, name]) => `<li><a href="${to}"${to === path ? ' aria-current="page"' : ""}>${name}</a></li>`)
                .join("")}</ul>`,
          ).join("")}
        </details>
      </nav>
      ${article}
        <nav class="turn" aria-label="Next and previous page">
          ${before ? link(before, "Before") : "<span></span>"}
          ${after ? link(after, "Next") : ""}
        </nav>
      </article>
      ${
        here.length > 1
          ? `<nav class="here" aria-label="On this page"><h2>On this page</h2>${here
              .map(({ id, title }) => `<a href="#${id}">${title}</a>`)
              .join("")}</nav>`
          : ""
      }
    </main>
    <script type="module" src="/src/docs.ts"></script>
  </body>
</html>`;
}

/** Every part of every page, for the search box. */
export function searchable() {
  return PAGES.flatMap(({ path, name }) => {
    const html = source(path);
    const article = html.slice(html.indexOf("<article>"), html.indexOf("</article>"));
    const [intro = "", ...rest] = article.split(/(?=<section id=")/);
    return [
      { to: path, page: name, part: "", text: words(intro) },
      ...rest.map((section) => ({
        to: `${path}#${/id="([\w-]+)"/.exec(section)![1]}`,
        page: name,
        part: words(/<h2>(.*?)<\/h2>/s.exec(section)?.[1] ?? ""),
        text: words(section),
      })),
    ];
  });
}
