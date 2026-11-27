import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import type { PluginBackendContext, PluginFrontendContext, PluginView } from "learnharness-plugin-api";
import { activate as activateBackend } from "../src/backend.ts";
import { activate as activateFrontend } from "../src/main.ts";

// Linkedom's declarations conflict with modern lib.dom when skipLibCheck is false.
const { parseHTML } = createRequire(import.meta.url)("linkedom") as { parseHTML(html: string): { document: Document } };

test("frontend stub registers view, mounts body, and cleans up", async () => {
  const views: PluginView[] = [];
  let unregistered = 0;
  const cleanup = activateFrontend({
    registerView(view: PluginView) {
      views.push(view);
      return () => { unregistered++; };
    },
  } as unknown as PluginFrontendContext);

  assert.equal(views.length, 1);
  const view = views[0]!;
  assert.equal(view.id, "canvas-study");

  const { document } = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
  const container = document.getElementById("root") as unknown as HTMLElement;
  const unmount = await view.mount(container, new AbortController().signal);
  assert.equal(container.querySelector(".lh-canvas-study")?.textContent, "Canvas Study");

  if (typeof unmount === "function") await unmount();
  assert.equal(container.querySelector(".lh-canvas-study"), null);

  cleanup();
  assert.equal(unregistered, 1);
});

test("backend stub registers status handler and cleans up", async () => {
  const handlers = new Map<string, (input: unknown) => unknown>();
  let unregistered = 0;
  const cleanup = activateBackend({
    manifest: {
      apiVersion: 1,
      id: "canvas-study",
      name: "Canvas Study",
      version: "0.1.0",
      minAppVersion: "0.7.0",
    },
    handle(name: string, handler: (input: unknown) => unknown) {
      handlers.set(name, handler);
      return () => {
        handlers.delete(name);
        unregistered++;
      };
    },
  } as unknown as PluginBackendContext);

  const status = handlers.get("status");
  assert.equal(typeof status, "function");
  assert.deepEqual(await status!(undefined), { id: "canvas-study", ready: true });

  cleanup();
  assert.equal(handlers.size, 0);
  assert.equal(unregistered, 1);
});
