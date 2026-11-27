import type { PluginBackendContext } from "learnharness-plugin-api";

export function activate(ctx: PluginBackendContext): () => void {
  const unregisterStatus = ctx.handle("status", () => ({
    id: ctx.manifest.id,
    ready: true,
  }));
  return () => {
    unregisterStatus();
  };
}
