import type { PluginFrontendContext } from "learnharness-plugin-api";

export function activate(ctx: PluginFrontendContext): () => void {
  const unregisterView = ctx.registerView({
    id: "canvas-study",
    name: "Canvas Study",
    mount(container) {
      const root = container.ownerDocument.createElement("div");
      root.className = "lh-canvas-study";
      root.textContent = "Canvas Study";
      container.replaceChildren(root);
      return () => {
        root.remove();
      };
    },
  });
  return () => {
    unregisterView();
  };
}
