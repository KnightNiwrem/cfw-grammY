// Preloaded by `npm test`. Node.js cannot resolve "cloudflare:workers", which
// both the bundle and the source files import, so provide the part they use.
import { registerHooks } from "node:module";

const source = `
  export class DurableObject {
    constructor(ctx, env) {
      this.ctx = ctx;
      this.env = env;
    }
  }
`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier !== "cloudflare:workers") {
      return nextResolve(specifier, context);
    }
    return {
      url: `data:text/javascript,${encodeURIComponent(source)}`,
      format: "module",
      shortCircuit: true,
    };
  },
});
