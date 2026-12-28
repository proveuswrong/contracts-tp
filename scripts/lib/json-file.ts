import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";

export const JSON_INDENT = 2;

export async function writeJsonAtomic(
	filePath: string,
	value: unknown,
): Promise<void> {
	const serialized = JSON.stringify(value, null, JSON_INDENT);
	if (serialized === undefined) {
		throw new Error(`Cannot serialize non-JSON value for ${filePath}`);
	}
	await fsp.mkdir(path.dirname(filePath), { recursive: true });
	const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
	try {
		await fsp.writeFile(tempPath, `${serialized}\n`, "utf8");
		await fsp.rename(tempPath, filePath);
	} catch (error) {
		await fsp.rm(tempPath, { force: true }).catch(() => undefined);
		throw error;
	}
}

export async function readJsonFileIfExists<T>(
	filePath: string,
): Promise<T | null> {
	try {
		const raw = await fsp.readFile(filePath, "utf8");
		return JSON.parse(raw) as T;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return null;
		}
		throw error;
	}
}
