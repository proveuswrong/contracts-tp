import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { writeJsonAtomic } from "./json-file.ts";
import {
	createProcessSupervisor,
	isProcessAlive,
	isProcessGroupAlive,
	listRecordedProcesses,
	processRecordPath,
} from "./process-manager.ts";

const SHORT_GRACE_MS = 150;
const RUNNER_SHUTDOWN_WAIT_MS = 300;
const ROOT_UID = 0;
const KEEPALIVE_INTERVAL_MS = 10_000;
const FILE_POLL_INTERVAL_MS = 20;
const FILE_WAIT_TIMEOUT_MS = 3_000;
const DEAD_SENTINEL_PID = 999_999_999;
const READ_ONLY_DIR_MODE = 0o555;
const WRITABLE_DIR_MODE = 0o755;
const SIGTERM_EXIT_CODE = 143;

const KEEPALIVE_STATEMENT = `setInterval(() => {}, ${KEEPALIVE_INTERVAL_MS});`;

async function waitForFileMatch(
	filePath: string,
	pattern: RegExp,
): Promise<string> {
	const deadline = Date.now() + FILE_WAIT_TIMEOUT_MS;
	let lastContent = "";
	while (Date.now() < deadline) {
		try {
			lastContent = await fs.readFile(filePath, "utf8");
			if (pattern.test(lastContent)) {
				return lastContent;
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
				throw error;
			}
		}
		await new Promise((resolve) => setTimeout(resolve, FILE_POLL_INTERVAL_MS));
	}
	throw new Error(
		`Timed out waiting for ${pattern} in ${filePath}; saw: ${JSON.stringify(lastContent)}`,
	);
}

describe("process-manager", () => {
	it("starts a child, records metadata and logs, and stops it cleanly", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tp-pm-"));
		const stateDir = path.join(tmpDir, "state");
		const logsDir = path.join(tmpDir, "logs");
		const supervisor = createProcessSupervisor({
			stateDir,
			logsDir,
			graceMs: SHORT_GRACE_MS,
		});
		const disposeSignals = supervisor.installSignalHandlers();

		try {
			const child = await supervisor.start({
				name: "ticker",
				command: process.execPath,
				args: ["-e", `console.log('ready'); ${KEEPALIVE_STATEMENT}`],
			});

			assert.equal(child.name, "ticker");
			assert.equal(supervisor.get("ticker")?.pid, child.pid);
			assert.equal(isProcessAlive(child.pid), true);

			const recorded = await listRecordedProcesses(stateDir);
			assert.equal(recorded.length, 1);
			assert.equal(recorded[0]?.record.pid, child.pid);
			assert.equal(recorded[0]?.alive, true);

			const logContent = await waitForFileMatch(child.logFile, /ready/);
			assert.equal(logContent.trim(), "ready");

			await supervisor.stop("ticker");
			assert.equal(isProcessAlive(child.pid), false);
			assert.equal(supervisor.get("ticker"), undefined);
			assert.deepEqual(await listRecordedProcesses(stateDir), []);
		} finally {
			disposeSignals();
			await supervisor.stopAll();
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	});

	it("escalates to SIGKILL when a child ignores SIGTERM and stops all in reverse order", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tp-pm-kill-"));
		const supervisor = createProcessSupervisor({
			stateDir: path.join(tmpDir, "state"),
			logsDir: path.join(tmpDir, "logs"),
			graceMs: SHORT_GRACE_MS,
		});

		try {
			const exitOrder: string[] = [];
			const first = await supervisor.start({
				name: "first",
				command: process.execPath,
				args: [
					"-e",
					`process.on('SIGTERM', () => { console.log('caught-sigterm'); process.exit(0); }); console.log('ready'); ${KEEPALIVE_STATEMENT}`,
				],
			});
			void first.exitPromise.then(() => {
				exitOrder.push("first");
			});
			const stubborn = await supervisor.start({
				name: "stubborn",
				command: process.execPath,
				args: [
					"-e",
					`process.on('SIGTERM', () => { console.log('ignored-sigterm'); }); console.log('ready'); ${KEEPALIVE_STATEMENT}`,
				],
			});
			void stubborn.exitPromise.then(() => {
				exitOrder.push("stubborn");
			});

			await waitForFileMatch(first.logFile, /ready/);
			await waitForFileMatch(stubborn.logFile, /ready/);
			await supervisor.stopAll();

			assert.equal(isProcessAlive(first.pid), false);
			assert.equal(isProcessAlive(stubborn.pid), false);
			assert.deepEqual(exitOrder, ["stubborn", "first"]);
			assert.match(await fs.readFile(first.logFile, "utf8"), /caught-sigterm/);
			assert.match(
				await fs.readFile(stubborn.logFile, "utf8"),
				/ignored-sigterm/,
			);
		} finally {
			await supervisor.stopAll();
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	});

	it("rejects invalid names, missing binaries, duplicates, locked logs, and live stale records while allowing restarts beside dead stale records", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tp-pm-err-"));
		const stateDir = path.join(tmpDir, "state");
		const logsDir = path.join(tmpDir, "logs");
		const supervisor = createProcessSupervisor({
			stateDir,
			logsDir,
			graceMs: SHORT_GRACE_MS,
		});

		try {
			await assert.rejects(
				() =>
					supervisor.start({
						name: "../escape",
						command: process.execPath,
						args: [],
					}),
				/Invalid service name/i,
			);

			await assert.rejects(
				() =>
					supervisor.start({
						name: "missing-bin",
						command: "/nonexistent/truth-post-binary-does-not-exist",
						args: [],
					}),
				/ENOENT/,
			);

			const liveDummy = await supervisor.start({
				name: "live-helper",
				command: process.execPath,
				args: ["-e", KEEPALIVE_STATEMENT],
			});
			await writeJsonAtomic(
				processRecordPath(stateDir, "occupied", liveDummy.pid),
				{
					name: "occupied",
					pid: liveDummy.pid,
					command: process.execPath,
					args: [],
					logFile: path.join(logsDir, "occupied.log"),
					startedAt: new Date().toISOString(),
				},
			);

			await assert.rejects(
				() =>
					supervisor.start({
						name: "occupied",
						command: process.execPath,
						args: ["-e", "process.exit(0)"],
					}),
				/already recorded as running/i,
			);
			assert.equal(isProcessGroupAlive(liveDummy.pid), true);

			await writeJsonAtomic(
				processRecordPath(stateDir, "stale", DEAD_SENTINEL_PID),
				{
					name: "stale",
					pid: DEAD_SENTINEL_PID,
					command: process.execPath,
					args: [],
					logFile: path.join(logsDir, "stale.log"),
					startedAt: new Date().toISOString(),
				},
			);
			const recovered = await supervisor.start({
				name: "stale",
				command: process.execPath,
				args: ["-e", KEEPALIVE_STATEMENT],
			});
			assert.equal(isProcessAlive(recovered.pid), true);

			const records = await listRecordedProcesses(stateDir);
			const deadRecord = records.find(
				(item) => item.record.pid === DEAD_SENTINEL_PID,
			);
			assert.equal(deadRecord?.alive, false);

			await assert.rejects(
				() =>
					supervisor.start({
						name: "stale",
						command: process.execPath,
						args: ["-e", KEEPALIVE_STATEMENT],
					}),
				/already started/i,
			);

			if (process.getuid?.() !== ROOT_UID) {
				await fs.mkdir(logsDir, { recursive: true });
				await fs.chmod(logsDir, READ_ONLY_DIR_MODE);
				try {
					await assert.rejects(
						() =>
							supervisor.start({
								name: "locked",
								command: process.execPath,
								args: ["-e", "process.exit(0)"],
							}),
						/EACCES/,
					);
				} finally {
					await fs.chmod(logsDir, WRITABLE_DIR_MODE);
				}
			}
		} finally {
			await supervisor.stopAll();
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	});

	it("tears down child and surviving descendant on parent SIGTERM even when onSignal throws", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tp-pm-sig-"));
		const stateDir = path.join(tmpDir, "state");
		const logsDir = path.join(tmpDir, "logs");
		const pidFile = path.join(tmpDir, "pids.json");
		const gcLogFile = path.join(tmpDir, "gc.log");
		const runnerPath = path.join(tmpDir, "runner.mjs");
		const managerUrl = new URL("./process-manager.ts", import.meta.url).href;

		const grandchildScript = [
			`const fs = require("node:fs");`,
			`process.on("SIGTERM", () => { fs.appendFileSync(${JSON.stringify(gcLogFile)}, "gc-ignored-sigterm\\n"); });`,
			`fs.writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ childPid: Number(process.argv[1]), grandchildPid: process.pid }));`,
			KEEPALIVE_STATEMENT,
		].join(" ");

		const childScript = [
			`const { spawn } = require("node:child_process");`,
			`spawn(process.execPath, ["-e", ${JSON.stringify(grandchildScript)}, String(process.pid)], { stdio: "ignore" });`,
			KEEPALIVE_STATEMENT,
		].join(" ");

		await fs.writeFile(
			runnerPath,
			[
				`import { createProcessSupervisor } from ${JSON.stringify(managerUrl)};`,
				`const supervisor = createProcessSupervisor({ stateDir: ${JSON.stringify(stateDir)}, logsDir: ${JSON.stringify(logsDir)}, graceMs: ${SHORT_GRACE_MS} });`,
				`supervisor.installSignalHandlers(() => { throw new Error("callback boom"); });`,
				`await supervisor.start({ name: "parent-with-descendant", command: process.execPath, args: ["-e", ${JSON.stringify(childScript)}] });`,
				KEEPALIVE_STATEMENT,
			].join("\n"),
			"utf8",
		);

		const runner = spawn(process.execPath, [runnerPath], { stdio: "ignore" });
		let childPid: number | undefined;
		let grandchildPid: number | undefined;
		try {
			const pidsText = await waitForFileMatch(pidFile, /grandchildPid/);
			const parsed = JSON.parse(pidsText) as {
				childPid: number;
				grandchildPid: number;
			};
			childPid = parsed.childPid;
			grandchildPid = parsed.grandchildPid;
			assert.equal(isProcessAlive(childPid), true);
			assert.equal(isProcessAlive(grandchildPid), true);

			const exitCode = await new Promise<number | null>((resolve) => {
				runner.once("exit", (code) => resolve(code));
				runner.kill("SIGTERM");
			});

			assert.equal(exitCode, SIGTERM_EXIT_CODE);
			assert.equal(isProcessGroupAlive(childPid), false);
			assert.equal(isProcessAlive(grandchildPid), false);
			assert.match(await fs.readFile(gcLogFile, "utf8"), /gc-ignored-sigterm/);
		} finally {
			if (runner.pid !== undefined && isProcessAlive(runner.pid)) {
				runner.kill("SIGTERM");
				await Promise.race([
					new Promise<void>((resolve) => runner.once("exit", () => resolve())),
					new Promise<void>((resolve) =>
						setTimeout(resolve, RUNNER_SHUTDOWN_WAIT_MS),
					),
				]);
			}
			for (const entry of await listRecordedProcesses(stateDir)) {
				if (entry.alive) {
					try {
						process.kill(-entry.record.pid, "SIGKILL");
					} catch {
						void 0;
					}
				}
			}
			if (childPid !== undefined && isProcessGroupAlive(childPid)) {
				try {
					process.kill(-childPid, "SIGKILL");
				} catch {
					void 0;
				}
			}
			if (grandchildPid !== undefined && isProcessAlive(grandchildPid)) {
				try {
					process.kill(grandchildPid, "SIGKILL");
				} catch {
					void 0;
				}
			}
			if (runner.pid !== undefined && isProcessAlive(runner.pid)) {
				runner.kill("SIGKILL");
			}
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	});
});
