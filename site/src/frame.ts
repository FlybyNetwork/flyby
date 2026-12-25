// The header and footer every page shares. Plain strings, so the build can
// write them into the pages and the browser can add them in development.

const MARK = `<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="21" cy="16" r="5" /><path d="M2 9c8-4 12-4 19-4a11 11 0 0 1 0 22c-7 0-11 0-19-4" /></svg>`;

export const HEADER = `<header class="top">
  <a class="skip" href="#main">Skip to the page</a>
  <a class="brand" href="/">${MARK}Flyby</a>
  <nav aria-label="Main">
    <a href="/docs/">Docs</a>
    <a href="/apps/">Apps</a>
    <a href="/use/">What to build</a>
    <a href="/explorer/">Explorer</a>
    <a href="/security/">Security</a>
  </nav>
  <a id="clock" href="/explorer/">Looking for the session</a>
</header>`;

export const FOOTER = `<footer class="ground">
  <svg class="horizon" viewBox="0 0 1440 90" preserveAspectRatio="none" aria-hidden="true"><path d="M0 90C400 -28 1040 -28 1440 90Z" /></svg>
  <div class="inner">
    <div class="about">
      <a class="brand" href="/">${MARK}Flyby</a>
      <p>A real-time execution platform for Stellar contracts. An unaudited prototype on a test network. Test money only.</p>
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
    <nav aria-label="Look around">
      <h2>Look around</h2>
      <a href="/#flight">Fly a counter</a>
      <a href="/use/">What to build</a>
      <a href="/explorer/">Explorer</a>
      <a href="/prices/">Live prices</a>
      <a href="/status/">Status</a>
    </nav>
    <nav aria-label="Apps">
      <h2><a href="/apps/">Apps</a></h2>
      <a data-app="tapline">Tapline</a>
      <a data-app="overgrow">Overgrow</a>
      <a data-app="exchange">Exchange</a>
      <a data-app="holdfast">Holdfast</a>
      <a data-app="dice">Dice</a>
      <a data-app="auction">Auction</a>
      <a data-app="predict">Up or down</a>
      <a data-app="budget">Budget</a>
      <a data-app="stream">Stream</a>
    </nav>
    <nav aria-label="Decide">
      <h2>Decide</h2>
      <a href="/security/">Security</a>
      <a href="/security/#unfinished">What is unfinished</a>
      <a href="/docs/changelog/">What changed</a>
    </nav>
    <p class="legal">Apache 2.0. Sessions run on <a href="https://github.com/thruputchain">Thruput</a>, also Apache 2.0.</p>
  </div>
</footer>`;

/** What goes with the picture in a link preview, the same on every page. */
export const PREVIEW = `<meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="An orange sun in a ring of ticks, seen from orbit over a dark planet" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Flyby" />`;
