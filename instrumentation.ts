/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		const { warnIfTailscaleAccessDisabled } = await import("./src/server/tailscale-access.ts");
		warnIfTailscaleAccessDisabled();
		if (process.env.NEXT_PHASE !== "phase-production-build") {
			const { lockDataDirectory } = await import("./src/store/data-directory-lock.ts");
			const { PATHS } = await import("./config.ts");
			try {
				lockDataDirectory(PATHS.data);
			} catch (error) {
				// Next logs instrumentation errors but can keep its listener alive.
				console.error(error instanceof Error ? error.message : error);
				process.exit(1);
			}
		}
		const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
		initializeModelCatalog();
		try {
			const { recoverPendingChatDeletions } = await import("./src/server/chats.ts");
			recoverPendingChatDeletions();
			const { recoverStudyGoalsLaunches } = await import("./src/server/study-goals.ts");
			recoverStudyGoalsLaunches();
		} catch (error) { console.error("[study-goals] Startup recovery failed:", error); }
		const { initializePlugins } = await import("./src/server/plugins.ts");
		try { await initializePlugins(); }
		catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }
	}
}
