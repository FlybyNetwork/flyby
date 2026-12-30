// The header and footer every page shares. Plain strings, so the build can
// write them into the pages and the browser can add them in development.

import { CELL } from "../../apps/cell.ts";

const MARK = `<svg width="19" height="22" viewBox="9 5 48 56" aria-hidden="true"><circle cx="33" cy="29" r="6.8" /><path pathLength="1" d="M13 57V29a20 20 0 0 1 20-20h20" /></svg>`;

export const HEADER = `<header class="top">
  <a class="skip" href="#main">Skip to the page</a>
  <a class="brand" href="/">${MARK}Flyby</a>
  <nav aria-label="Main">
    <a href="/docs/">Docs</a>
    <a href="/apps/">Apps</a>
    <a href="/use/">Use cases</a>
    <a href="/explorer/">Explorer</a>
    <a href="/security/">Security</a>
    <a class="repo" href="https://github.com/FlybyNetwork/flyby">GitHub</a>
  </nav>
  <a id="clock" href="/explorer/">Looking for the session</a>
</header>`;

export const FOOTER = `<footer class="ground">
  <div class="inner">
    <div class="about">
      <a class="brand" href="/">${MARK}Flyby</a>
      <p>Fast sessions for Stellar contracts. An unaudited testnet prototype, for test money only.</p>
    </div>
    <nav aria-label="Build">
      <h2>Build</h2>
      <a href="/docs/quickstart/">Quickstart</a>
      <a href="/docs/first-app/">Your first app</a>
      <a href="/docs/templates/">Templates</a>
      <a href="/docs/stellar/">On Stellar</a>
      <a href="/docs/session/">On the session</a>
      <a href="/docs/client/">TypeScript SDK</a>
      <a href="/docs/operator/">Run an operator</a>
      <a href="/docs/council/">Join a council</a>
      <a href="/skill.md">For coding agents</a>
    </nav>
    <nav aria-label="Explore">
      <h2>Explore</h2>
      <a href="/docs/concepts/">How a session works</a>
      <a href="/use/">Use cases</a>
      <a href="/explorer/">Explorer</a>
      <a href="/prices/">Live prices</a>
      <a href="/status/">Status</a>
    </nav>
    <nav aria-label="Apps">
      <h2><a href="/apps/">Apps</a></h2>
      <a data-app="tapline">Tapline</a>
      <a data-app="holdfast">Holdfast</a>
      <a data-app="exchange">Exchange</a>
      <a data-app="budget">Budget</a>
      <a data-app="stream">Stream</a>
      <a data-app="auction">Sealed bids</a>
      <a data-app="predict">Up or down</a>
      <a data-app="outgrow">${CELL}</a>
      <a data-app="roulette">Roulette</a>
      <a data-app="coinflip">Coin flip</a>
      <a data-app="dice">Dice</a>
    </nav>
    <nav aria-label="About">
      <h2>About</h2>
      <a href="/docs/project/">The project</a>
      <a href="/security/">Security</a>
      <a href="/security/#unfinished">Known limits</a>
      <a href="/docs/changelog/">Changelog</a>
      <a href="https://github.com/FlybyNetwork/flyby/releases">Releases</a>
      <a href="https://github.com/FlybyNetwork/flyby">GitHub</a>
    </nav>
    <p class="legal">Apache 2.0. Sessions run on <a href="https://github.com/thruputchain">Thruput</a>, also Apache 2.0.</p>
  </div>
</footer>`;

/** What goes with the picture in a link preview, the same on every page. */
export const PREVIEW = `<meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="Build for the real-time economy, over a horizon with a row of fast blocks above Stellar's ledgers" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Flyby" />`;
