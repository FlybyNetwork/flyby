/** The code samples of a page: their attributes and their text. */
export function snippets(html: string) {
  return [...html.matchAll(/<pre((?:\s+data-\w+="[^"]*")*)><code>(.*?)<\/code><\/pre>/gs)].map(([, attributes, code]) => ({
    ...(Object.fromEntries([...attributes!.matchAll(/data-(\w+)="([^"]*)"/g)].map(([, k, v]) => [k, plain(v!)])) as {
      src?: string;
      name?: string;
      after?: string;
      instead?: string;
      /** `new` if the sample makes it. */
      file?: string;
    }),
    code: plain(code!),
  }));
}

const plain = (text: string) =>
  text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&nbsp;", "\u00a0").replaceAll("&amp;", "&");
