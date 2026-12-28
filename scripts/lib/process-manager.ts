import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { readJsonFileIfExists, writeJsonAtomic } from "./json-file.ts";

const DEFAULT_GRACE_MS = 5_000;
const PROCESS_EXIT_POLL_MS = 50;
const LIVENESS_PROBE_SIGNAL = 0;
const RECORD_FILE_SUFFIX = ".json";
const SAFE_SERVICE_NAME = /^[a-z0-9][a-z0-9_-]*$/;
const SIGNAL_EXIT_CODE = {
	SIGINT: 130,
	SIGTERM: 143,
	SIGHUP: 129,
} as const;

export type HandledSignal = keyof typeof SIGNAL_EXIT_CODE;

export interface ChildProcessSpec {
	readonly name: string;
	readonly command: string;
	readonly args: readonly string[];
	readonly cwd?: string;
	readonly env?: NodeJS.ProcessEnv;
}

export type ProcessRecord = NonNullable<ReturnType<typeof parseProcessRecord>>;

export interface RecordedProcessStatus {
	readonly record: ProcessRecord;
	readonly alive: boolean;
}

export interface ManagedChild extends ProcessRecord {
	readonly exitPromise: Promise<number | null>;
}

export interface ProcessSupervisorOptions {
	readonly stateDir: string;
	readonly logsDir: string;
	readonly graceMs?: number;
}

/**
 * Supervises detached child process groups owned by this process.
 * `start` rejects invalid/duplicate names, live recorded peers, or calls made
 * while `stopAll` is active. `installSignalHandlers` tears down all children on
 * SIGINT/SIGTERM/SIGHUP and exits the caller process with the signal exit code,
 * and sends SIGKILL to tracked groups on synchronous `exit`.
 */
export interface ProcessSupervisor {
	start(spec: ChildProcessSpec): Promise<ManagedChild>;
	stop(name: string): Promise<void>;
	stopAll(): Promise<void>;
	get(name: string): ManagedChild | undefined;
	installSignalHandlers(onSignal?: (signal: HandledSignal) => void): () => void;
}

interface LiveChild {
	readonly handle: ManagedChild;
	readonly recordPath: string;
	exited: boolean;
	groupStopped: boolean;
	recordWritten: boolean;
	terminating: Promise<void> | null;
}

function isValidPid(pid: number): boolean {
	return Number.isInteger(pid) && pid > 0;
}

function probeSignalTarget(target: number): boolean {
	try {
		process.kill(target, LIVENESS_PROBE_SIGNAL);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

export function isProcessAlive(pid: number): boolean {
	return isValidPid(pid) && probeSignalTarget(pid);
}

export function isProcessGroupAlive(pid: number): boolean {
	return isValidPid(pid) && probeSignalTarget(-pid);
}

export function processRecordPath(
	stateDir: string,
	name: string,
	pid: number,
): string {
	return path.join(stateDir, `${name}.${pid}${RECORD_FILE_SUFFIX}`);
}

function signalProcessGroup(pid: number, signal: NodeJS.Signals): void {
	if (!isValidPid(pid)) {
		return;
	}
	try {
		process.kill(-pid, signal);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code !== "ESRCH" && code !== "EPERM") {
			throw error;
		}
	}
}

async function waitForGroupExit(
	pid: number,
	timeoutMs: number,
): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (!isProcessGroupAlive(pid)) {
			return true;
		}
		await new Promise((resolve) => setTimeout(resolve, PROCESS_EXIT_POLL_MS));
	}
	return !isProcessGroupAlive(pid);
}

async function unlinkIfExists(filePath: string): Promise<void> {
	try {
		await fsp.unlink(filePath);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			throw error;
		}
	}
}

function parseProcessRecord(value: unknown) {
	if (typeof value !== "object" || value === null) {
		return null;
	}
	const record = value as Record<string, unknown>;
	if (
		typeof record.name !== "string" ||
		typeof record.pid !== "number" ||
		!isValidPid(record.pid) ||
		typeof record.command !== "string" ||
		!Array.isArray(record.args) ||
		!record.args.every((item) => typeof item === "string") ||
		typeof record.logFile !== "string" ||
		typeof record.startedAt !== "string"
	) {
		return null;
	}
	return {
		name: record.name,
		pid: record.pid,
		command: record.command,
		args: record.args as readonly string[],
		logFile: record.logFile,
		startedAt: record.startedAt,
	} as const;
}

export async function listRecordedProcesses(
	stateDir: string,
): Promise<readonly RecordedProcessStatus[]> {
	let entries: string[];
	try {
		entries = await fsp.readdir(stateDir);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return [];
		}
		throw error;
	}

	const statuses: RecordedProcessStatus[] = [];
	for (const entry of entries.sort()) {
		if (!entry.endsWith(RECORD_FILE_SUFFIX)) {
			continue;
		}
		const raw = await readJsonFileIfExists<unknown>(path.join(stateDir, entry));
		const record = parseProcessRecord(raw);
		if (record !== null) {
			statuses.push({
				record,
				alive: isProcessGroupAlive(record.pid),
			});
		}
	}
	return statuses;
}

export function createProcessSupervisor(
	options: ProcessSupervisorOptions,
): ProcessSupervisor {
	const graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
	const live = new Map<string, LiveChild>();
	const pendingStarts = new Map<string, Promise<unknown>>();
	let activeStopAll: Promise<void> | null = null;

	async function releaseEntry(entry: LiveChild): Promise<void> {
		if (entry.recordWritten) {
			await unlinkIfExists(entry.recordPath);
			entry.recordWritten = false;
		}
		if (live.get(entry.handle.name) === entry) {
			live.delete(entry.handle.name);
		}
	}

	function terminateEntry(entry: LiveChild): Promise<void> {
		if (entry.terminating !== null) {
			return entry.terminating;
		}
		const { name, pid } = entry.handle;
		const run = (async () => {
			if (!entry.groupStopped && (!entry.exited || isProcessGroupAlive(pid))) {
				signalProcessGroup(pid, "SIGTERM");
				const gracefulExit = await waitForGroupExit(pid, graceMs);
				if (!gracefulExit) {
					signalProcessGroup(pid, "SIGKILL");
					const forcedExit = await waitForGroupExit(pid, graceMs);
					if (!forcedExit) {
						throw new Error(
							`Process group for "${name}" (pid ${pid}) remained alive after SIGKILL`,
						);
					}
				}
			}
			await entry.handle.exitPromise;
			entry.groupStopped = true;
			await releaseEntry(entry);
		})().finally(() => {
			entry.terminating = null;
		});
		entry.terminating = run;
		return run;
	}

	async function startInner(spec: ChildProcessSpec): Promise<ManagedChild> {
		const recorded = await listRecordedProcesses(options.stateDir);
		for (const item of recorded) {
			if (item.record.name === spec.name && item.alive) {
				throw new Error(
					`Service "${spec.name}" is already recorded as running (pid ${item.record.pid}, log ${item.record.logFile}); stop it before restarting`,
				);
			}
		}

		await fsp.mkdir(options.logsDir, { recursive: true });
		await fsp.mkdir(options.stateDir, { recursive: true });

		const logFile = path.join(options.logsDir, `${spec.name}.log`);
		const logFd = fs.openSync(logFile, "a");

		let child: ChildProcess;
		try {
			child = spawn(spec.command, [...spec.args], {
				cwd: spec.cwd,
				env: spec.env ?? process.env,
				detached: true,
				stdio: ["ignore", logFd, logFd],
			});
		} finally {
			fs.closeSync(logFd);
		}

		await new Promise<void>((resolve, reject) => {
			const onSpawn = () => {
				child.off("error", onError);
				resolve();
			};
			const onError = (error: Error) => {
				child.off("spawn", onSpawn);
				reject(error);
			};
			child.once("spawn", onSpawn);
			child.once("error", onError);
		});

		const pid = child.pid;
		if (pid === undefined) {
			throw new Error(`Spawned "${spec.name}" without a process identifier`);
		}

		const recPath = processRecordPath(options.stateDir, spec.name, pid);
		const record: ProcessRecord = {
			name: spec.name,
			pid,
			command: spec.command,
			args: [...spec.args],
			logFile,
			startedAt: new Date().toISOString(),
		};

		let resolveExit: (code: number | null) => void = () => {};
		const exitPromise = new Promise<number | null>((resolve) => {
			resolveExit = resolve;
		});

		const entry: LiveChild = {
			handle: { ...record, exitPromise },
			recordPath: recPath,
			exited: false,
			groupStopped: false,
			recordWritten: false,
			terminating: null,
		};

		child.once("exit", (code) => {
			entry.exited = true;
			resolveExit(code);
			if (live.get(spec.name) === entry) {
				if (isProcessGroupAlive(pid)) {
					void terminateEntry(entry).catch(() => undefined);
				} else {
					entry.groupStopped = true;
					void releaseEntry(entry).catch(() => undefined);
				}
			}
		});

		live.set(spec.name, entry);

		try {
			if (activeStopAll !== null) {
				throw new Error(
					`Supervisor is shutting down; aborted start of "${spec.name}"`,
				);
			}
			if (!entry.exited) {
				await writeJsonAtomic(recPath, record);
				entry.recordWritten = true;
			}
			if (entry.exited) {
				await terminateEntry(entry);
			}
		} catch (error) {
			await terminateEntry(entry).catch(() => undefined);
			throw error;
		}
		return entry.handle;
	}

	function start(spec: ChildProcessSpec): Promise<ManagedChild> {
		if (!SAFE_SERVICE_NAME.test(spec.name)) {
			return Promise.reject(new Error(`Invalid service name "${spec.name}"`));
		}
		if (activeStopAll !== null) {
			return Promise.reject(
				new Error(`Supervisor is shutting down; cannot start "${spec.name}"`),
			);
		}
		if (live.has(spec.name) || pendingStarts.has(spec.name)) {
			return Promise.reject(
				new Error(`Service "${spec.name}" is already started`),
			);
		}
		const promise = startInner(spec).finally(() => {
			pendingStarts.delete(spec.name);
		});
		pendingStarts.set(spec.name, promise);
		return promise;
	}

	async function stop(name: string): Promise<void> {
		const pending = pendingStarts.get(name);
		if (pending !== undefined) {
			await pending.catch(() => undefined);
		}
		const entry = live.get(name);
		if (entry === undefined) {
			return;
		}
		await terminateEntry(entry);
	}

	function stopAll(): Promise<void> {
		if (activeStopAll !== null) {
			return activeStopAll;
		}
		activeStopAll = (async () => {
			await Promise.allSettled([...pendingStarts.values()]);
			const names = [...live.keys()].reverse();
			let firstError: unknown;
			for (const name of names) {
				try {
					await stop(name);
				} catch (error) {
					if (firstError === undefined) {
						firstError = error;
					}
				}
			}
			if (firstError !== undefined) {
				throw firstError;
			}
		})().finally(() => {
			activeStopAll = null;
		});
		return activeStopAll;
	}

	function installSignalHandlers(
		onSignal?: (signal: HandledSignal) => void,
	): () => void {
		let handlingSignal = false;
		const signalHandlers = new Map<HandledSignal, () => void>();

		for (const signal of Object.keys(SIGNAL_EXIT_CODE) as HandledSignal[]) {
			const handler = () => {
				if (handlingSignal) {
					return;
				}
				handlingSignal = true;
				try {
					onSignal?.(signal);
				} catch {
					void 0;
				}
				void stopAll().finally(() => {
					process.exit(SIGNAL_EXIT_CODE[signal]);
				});
			};
			signalHandlers.set(signal, handler);
			process.on(signal, handler);
		}

		const onExit = () => {
			for (const entry of live.values()) {
				if (!entry.groupStopped) {
					signalProcessGroup(entry.handle.pid, "SIGKILL");
				}
			}
		};
		process.on("exit", onExit);

		return () => {
			for (const [signal, handler] of signalHandlers) {
				process.off(signal, handler);
			}
			process.off("exit", onExit);
		};
	}

	return {
		start,
		stop,
		stopAll,
		get(name: string) {
			return live.get(name)?.handle;
		},
		installSignalHandlers,
	};
}
