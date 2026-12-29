/** The session that a page uses, unless its build names another. */
export const GATEWAY: string = import.meta.env?.VITE_GATEWAY ?? "http://127.0.0.1:8787";
