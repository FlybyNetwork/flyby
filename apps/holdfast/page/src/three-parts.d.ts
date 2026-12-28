// The two passes in render/*.js are written in plain JavaScript.
declare module "*/SSGINode.js" {
  export const ssgi: (...nodes: unknown[]) => any;
}
declare module "*/TRAANode.js" {
  export const traa: (...nodes: unknown[]) => any;
}
