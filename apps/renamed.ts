/** A template's file for a new app: the template's name is replaced where it stands for the package, and not for a word in its code. */
export function renamed(text: string, from: string, name: string) {
  const names = [
    `(?<=@flyby/|flyby[-_]|apps/|bindings/stellar/|\\./|\\./src/|extern crate |name = "|name: "|app: "|\\btype )${from}(?=["/]|\\.ts"|;)`,
    `\\b${from}(?=\\.rv32a|::|\\.v0_1| = \\{ path)`,
    // What its bindings export, wherever that is in the list.
    `(?<=\\bimport (?:type )?\\{[^}]*\\b)${from}(?=\\b[^}]*\\} from "[^"]*/${from}\\.ts")`,
    `(?<=\\bconst \\{[^}]*\\b)${from}(?=\\b[^}]*\\} = await import\\("[^"]*/${from}\\.ts"\\))`,
    // Where its page keeps the players' keys, which have to be each account's own.
    `(?<=")${from}(?=-test-keys?")`,
  ];
  return text.replace(new RegExp(names.join("|"), "g"), name);
}
