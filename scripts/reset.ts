import path from "node:path";
import { listRecordedProcesses } from "./lib/process-manager.ts";
import { resetDevState, resolveRepoRoot, runCliMain } from "./lib/services.ts";
import { DEV_PATHS } from "./stack-config.ts";

export async function runReset(
	repoRoot: string = resolveRepoRoot(),
): Promise<readonly string[]> {
	const stateDir = path.join(repoRoot, DEV_PATHS.stateDir);
	const live = (await listRecordedProcesses(stateDir)).filter(
		(entry) => entry.alive,
	);
	if (live.length > 0) {
		const summary = live
			.map((entry) => `${entry.record.name} (pid ${entry.record.pid})`)
			.join(", ");
		throw new Error(
			`Refusing to reset ${DEV_PATHS.root} while stack processes are still running: ${summary}`,
		);
	}
	return resetDevState(repoRoot);
}

async function main(): Promise<void> {
	const removed = await runReset();
	process.stdout.write(`${JSON.stringify({ removed }, null, 2)}\n`);
}

runCliMain(import.meta.url, main);
