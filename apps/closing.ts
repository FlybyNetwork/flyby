import type { Flyby } from "@flyby/sdk";

/** Says so on top of the page once the session is about to end, as what is left in it then stays there. */
export function whenClosing({ url }: Pick<Flyby, "url">) {
  const check = async () => {
    const now = await fetch(`${url}/status`)
      .then((r) => r.json() as Promise<{ closing?: boolean }>)
      .catch(() => undefined);
    if (!now?.closing) return;
    clearInterval(timer);
    const bar = document.createElement("p");
    bar.setAttribute("role", "alert");
    bar.textContent = "This session is about to end and takes no more deposits. Finish what you are doing, then cash out: what is left in it cannot be paid out later.";
    // Every app looks different, so this brings its own look.
    Object.assign(bar.style, { margin: "0", padding: "0.75rem 1rem", background: "#14231f", color: "#fff", font: "600 1rem/1.4 system-ui, sans-serif", textAlign: "center", position: "relative", zIndex: "10" });
    document.body.prepend(bar);
  };
  const timer = setInterval(check, 60_000);
  void check();
}
