/** Bounded cleanup for a POSIX process group created by this smoke's detached spawn.
 * Never discovers processes by name, and never equates leader exit with group exit.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

function inside(parent, target) {
	const relative = path.relative(parent, target);
	return relative !== "" && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

function profilePath(profile, filename) {
	if (!filename || !path.isAbsolute(filename)) throw new Error("Smoke data and auth paths must be absolute");
	let canonical;
	try {
		canonical = fs.realpathSync(filename);
	} catch (error) {
		if (error.code !== "ENOENT" || fs.lstatSync(filename, { throwIfNoEntry: false })) throw error;
		canonical = path.join(fs.realpathSync(path.dirname(filename)), path.basename(filename));
	}
	if (!inside(profile, canonical)) throw new Error(`Smoke path must be inside its temporary profile: ${filename}`);
	return canonical;
}

export async function freeSmokePort() {
	const listener = net.createServer();
	listener.listen(0, "127.0.0.1");
	await once(listener, "listening");
	const { port } = listener.address();
	await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
	return port;
}

/** Launch a loopback app server in a dedicated temp profile. The PID file is
 * diagnostic only. Shutdown uses the actual child handle captured here. */
export async function startOwnedSmokeServer({ profile, cwd, env, args, runtime = process.execPath }) {
	const root = fs.realpathSync(profile);
	if (!inside(fs.realpathSync(os.tmpdir()), root)) throw new Error(`Smoke profile must be under the temp directory: ${profile}`);
	const data = profilePath(root, env.LH_DATA_DIR);
	const auth = profilePath(root, env.LH_AUTH_FILE);
	if (fs.statSync(data, { throwIfNoEntry: false })?.isDirectory() === false) throw new Error(`Smoke data path is not a directory: ${data}`);
	if (fs.statSync(auth, { throwIfNoEntry: false })?.isFile() === false) throw new Error(`Smoke auth path is not a file: ${auth}`);
	const port = await freeSmokePort();
	const pidFile = path.join(root, "smoke-server.pid");
	fs.closeSync(fs.openSync(pidFile, "wx", 0o600));
	let child;
	const detached = process.platform !== "win32";
	let stopping;
	const stop = () => stopping ??= (async () => {
		if (child?.pid) {
			if (detached) await stopOwnedSmokeServer(child);
			else if (child.exitCode === null && child.signalCode === null) {
				const exited = once(child, "exit");
				child.kill("SIGTERM");
				if (!await boundedSmokeOperation(() => exited.then(() => true), 3000, false)) {
					child.kill("SIGKILL");
					if (!await boundedSmokeOperation(() => exited.then(() => true), 3000, false)) {
						throw new Error(`Owned smoke process ${child.pid} survived bounded cleanup`);
					}
				}
			}
		}
		fs.unlinkSync(pidFile);
	})();
	try {
		child = spawn(runtime, args(port), {
			cwd, detached, stdio: ["ignore", "pipe", "pipe"],
			env: { ...env, PORT: String(port), HOSTNAME: "127.0.0.1", LH_DATA_DIR: data, LH_AUTH_FILE: auth },
		});
		if (!child.pid) await once(child, "spawn");
		fs.writeFileSync(pidFile, `${child.pid}\n`);
		return { child, port, origin: `http://127.0.0.1:${port}`, stop };
	} catch (error) {
		await stop();
		throw error;
	}
}

export function startOwnedNextSmoke({ mode, ...options }) {
	return startOwnedSmokeServer({
		...options,
		args: port => ["node_modules/next/dist/bin/next", mode, "--hostname", "127.0.0.1", "--port", String(port)],
	});
}

/** @template T @param {() => Promise<T>} operation @param {number} timeoutMs @param {T} fallback */
export async function boundedSmokeOperation(operation, timeoutMs, fallback) {
	let timer;
	try {
		return await Promise.race([
			Promise.resolve().then(operation).catch(() => fallback),
			new Promise(resolve => { timer = setTimeout(() => resolve(fallback), timeoutMs); }),
		]);
	} finally { clearTimeout(timer); }
}

/** @param {import("node:child_process").ChildProcess} server
 * @param {{ graceMs?: number, killMs?: number }} options
 */
export async function stopOwnedSmokeServer(server, { graceMs = 3000, killMs = 3000 } = {}) {
	if (process.platform === "win32" || !server.pid) throw new Error("Owned smoke cleanup requires a successfully spawned detached POSIX group");
	// The caller must have used detached:true. Retain that exact spawn's group ID.
	const group = -server.pid;
	const signalGroup = signal => {
		try { process.kill(group, signal); return true; }
		catch (error) {
			if (error.code === "ESRCH") return false;
			// A POSIX permission denial on signal 0 still means the group may
			// exist (including a transient shutdown/reaping state). Never call it gone.
			if (signal === 0 && error.code === "EPERM") return true;
			throw new Error(`Cannot signal owned smoke group ${server.pid} with ${signal}`, { cause: error });
		}
	};
	const waitForGroupExit = async timeoutMs => {
		const deadline = performance.now() + timeoutMs;
		while (signalGroup(0)) {
			if (performance.now() >= deadline) return false;
			await delay(Math.min(25, Math.max(1, deadline - performance.now())));
		}
		return true;
	};
	if (!signalGroup("SIGTERM")) return { escalated: false };
	if (await waitForGroupExit(graceMs)) return { escalated: false };
	// Leader exit deliberately does not cancel this escalation.
	const escalated = signalGroup("SIGKILL");
	if (!await waitForGroupExit(killMs)) throw new Error(`Owned smoke group ${server.pid} survived bounded cleanup`);
	return { escalated };
}
