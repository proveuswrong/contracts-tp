import { existsSync } from "node:fs";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

export const contractsVariable = "TRUTH_POST_CONTRACTS_DIR";
export function contractsDirectory() {
	const override = process.env[contractsVariable];
	if (override !== undefined) {
		const path = resolve(override);
		if (!override.trim() || !existsSync(path))
			throw new Error(`Invalid ${contractsVariable}: ${override}`);
		return pathToFileURL(path + sep);
	}
	const local = new URL("../../../contracts/", import.meta.url);
	return existsSync(local) ? local : undefined;
}

export function requireContracts() {
	const root = contractsDirectory();
	if (!root)
		throw new Error(`Set ${contractsVariable} to a contracts checkout.`);
	return root;
}
