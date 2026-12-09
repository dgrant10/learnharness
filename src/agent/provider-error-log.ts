import { AsyncLocalStorage } from "node:async_hooks";

const context = globalThis as typeof globalThis & { __lhRestrictedProviderLogs?: AsyncLocalStorage<boolean> };
const restricted = context.__lhRestrictedProviderLogs ??= new AsyncLocalStorage<boolean>();

export function withRestrictedProviderLogs<T>(run: () => T): T {
	return restricted.run(true, run);
}

export function providerErrorDetailsRestricted(): boolean {
	return restricted.getStore() === true;
}

export function logProviderError(message: string, ...details: unknown[]): void {
	if (providerErrorDetailsRestricted()) console.error(message);
	else console.error(message, ...details);
}

/** Capture the policy for callbacks invoked by child processes or HTTP servers. */
export function captureProviderErrorLogger(): typeof logProviderError {
	const hideDetails = providerErrorDetailsRestricted();
	return (message, ...details) => {
		if (hideDetails) console.error(message);
		else console.error(message, ...details);
	};
}
