import { AsyncLocalStorage } from "node:async_hooks";

const context = globalThis as typeof globalThis & { __lhRestrictedProviderLogs?: AsyncLocalStorage<boolean> };
const restricted = context.__lhRestrictedProviderLogs ??= new AsyncLocalStorage<boolean>();

export function withRestrictedProviderLogs<T>(run: () => T): T {
	return restricted.run(true, run);
}

export function logProviderError(message: string, ...details: unknown[]): void {
	if (restricted.getStore()) console.error(message);
	else console.error(message, ...details);
}
