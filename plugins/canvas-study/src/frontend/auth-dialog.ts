import type {
  PluginDialogProps,
  PluginFrontendContext,
  PluginWidgetHandle,
} from "learnharness-plugin-api";
import type { CanvasPluginState } from "../shared/contracts.ts";

export interface AuthDialogOptions {
  baseUrl: string;
  configFile?: string;
  onConfigured: (state: CanvasPluginState) => void;
}

function createScope(parent: AbortSignal, secondary?: AbortSignal, tertiary?: AbortSignal) {
  const controller = new AbortController();
  const cleanups = new Set<() => void>();
  const parents = [parent, secondary, tertiary].filter((s): s is AbortSignal => Boolean(s));
  const abort = () => {
    if (controller.signal.aborted) return;
    for (const p of parents) p.removeEventListener("abort", abort);
    controller.abort();
    for (const fn of cleanups) fn();
    cleanups.clear();
  };
  for (const p of parents) {
    if (p.aborted) {
      abort();
      break;
    }
    p.addEventListener("abort", abort, { once: true });
  }
  return {
    signal: controller.signal,
    own(fn: () => void) {
      if (controller.signal.aborted) fn();
      else cleanups.add(fn);
    },
    dispose: abort,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function openAuthDialog(
  ctx: PluginFrontendContext,
  parentSignal: AbortSignal,
  options: AuthDialogOptions,
): PluginWidgetHandle<PluginDialogProps> {
  let handle: PluginWidgetHandle<PluginDialogProps>;
  handle = ctx.ui.openDialog(
    {
      title: "Configure Canvas Session",
      content(container, hostSignal) {
        const scope = createScope(parentSignal, hostSignal, ctx.signal);
        const doc = container.ownerDocument;
        const root = doc.createElement("div");
        root.className = "cs-root cs-dialog";

        const heading = doc.createElement("h2");
        heading.className = "cs-dialog-heading";
        heading.textContent = "Paste Canvas cURL or Cookie";

        const instructions = doc.createElement("p");
        instructions.className = "cs-muted cs-dialog-copy";
        instructions.textContent = `Open ${options.baseUrl} in Chrome DevTools → Network, right-click any API request → Copy as cURL, or paste a Canvas session cookie / access token.`;

        const field = doc.createElement("label");
        field.className = "cs-field";
        const label = doc.createElement("span");
        label.className = "cs-label";
        label.textContent = "cURL command, Cookie header, or Token";

        const textarea = doc.createElement("textarea");
        textarea.className = "cs-input cs-textarea";
        textarea.rows = 6;
        textarea.placeholder = "curl 'https://colostate.instructure.com/api/v1/users/self' -H 'Cookie: ...'";
        textarea.setAttribute("aria-label", "cURL command or session cookie");
        field.append(label, textarea);

        const errorEl = doc.createElement("p");
        errorEl.className = "cs-error";
        errorEl.setAttribute("role", "alert");

        const actions = doc.createElement("div");
        actions.className = "cs-actions cs-dialog-actions";

        const saveSlot = doc.createElement("span");
        saveSlot.className = "cs-button-slot";
        const cancelSlot = doc.createElement("span");
        cancelSlot.className = "cs-button-slot";
        actions.append(saveSlot, cancelSlot);

        let pending = false;
        const saveButton = ctx.ui.mountButton(
          saveSlot,
          {
            label: "Save session",
            variant: "default",
            size: "sm",
            onClick: async () => {
              if (pending || scope.signal.aborted) return;
              const rawInput = textarea.value.trim();
              if (!rawInput) {
                errorEl.textContent = "Paste a cURL command, cookie header, or token.";
                return;
              }
              pending = true;
              errorEl.textContent = "";
              saveButton.update({ disabled: true, label: "Saving..." });
              try {
                const nextState = await ctx.call<CanvasPluginState>("configure-curl", {
                  input: rawInput,
                });
                if (scope.signal.aborted) return;
                options.onConfigured(nextState);
                handle?.dispose();
              } catch (error) {
                if (!scope.signal.aborted) {
                  errorEl.textContent = errorMessage(error);
                }
              } finally {
                pending = false;
                if (!scope.signal.aborted) {
                  saveButton.update({ disabled: false, label: "Save session" });
                }
              }
            },
          },
          { signal: scope.signal },
        );
        scope.own(() => saveButton.dispose());

        const cancelButton = ctx.ui.mountButton(
          cancelSlot,
          {
            label: "Cancel",
            variant: "ghost",
            size: "sm",
            onClick: () => {
              handle?.dispose();
            },
          },
          { signal: scope.signal },
        );
        scope.own(() => cancelButton.dispose());

        root.append(heading, instructions, field, errorEl, actions);
        container.replaceChildren(root);

        return () => {
          scope.dispose();
          root.remove();
        };
      },
    },
    { signal: parentSignal },
  );

  if (parentSignal.aborted) {
    handle.dispose();
  } else {
    parentSignal.addEventListener("abort", () => handle.dispose(), { once: true });
  }
  return handle;
}
