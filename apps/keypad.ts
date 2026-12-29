/** The rule of every field whose value moves money: only a press on the button does. Enter, which is also what a number pad's "done"
 * sends, puts that pad away. A form of such fields has no `submit` button, or a browser would press it for them. */
export function onlyCloses(...fields: HTMLInputElement[]) {
  for (const field of fields) field.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    // With a real keyboard the focus stays, and Tab goes on to the button.
    if (matchMedia("(pointer: coarse)").matches) field.blur();
  });
}
