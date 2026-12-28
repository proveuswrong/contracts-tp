import { execFileSync } from "node:child_process";
import { globSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { type Abi, keccak256 } from "viem";
import type { DeploymentAddressKey } from "../src/types.ts";
import { requireContracts } from "./contracts.ts";

const targets = {
	utilityToken: "TestUtilityToken",
	randomness: "IRandomnessSource",
	arbitrator: "MockArbitrator",
	poolRegistry: "IPoolRegistry",
	reputationLedger: "IReputationLedger",
	claimRegistry: "IClaimRegistry",
	challengeManager: "IChallengeManager",
	stakeLedger: "ICuratorStakeLedger",
	poolBudgetLedger: "IPoolBudgetLedger",
	ordinaryRoundScheduler: "IOrdinaryRoundScheduler",
	relevanceEngine: "IRelevanceEngine",
	appealChains: "IAppealChains",
} satisfies Record<DeploymentAddressKey, string>;
type Artifact = {
	abi: Abi;
	metadata: {
		sources: Record<string, { keccak256: string }>;
		settings: { compilationTarget: Record<string, string> };
	};
};
type Layout = { root: URL; src: string; out: string };
function binding({ root, src, out }: Layout, name: string) {
	const matches = globSync(`${out}/*.sol/${name}.json`, { cwd: root })
		.map(
			(path) =>
				JSON.parse(readFileSync(new URL(path, root), "utf8")) as Artifact,
		)
		.filter((artifact) =>
			Object.entries(artifact.metadata.settings.compilationTarget).some(
				([file, contract]) => file.startsWith(src) && contract === name,
			),
		);
	const [artifact, ...duplicates] = matches;
	if (!artifact?.abi.length || duplicates.length)
		throw new Error(
			`Expected one Foundry artifact for ${name}. Run forge build in contracts first.`,
		);
	return artifact;
}

function enumBindings(source: string) {
	const stripped = source.replace(
		/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,
		" ",
	);
	const lines: string[] = [];
	for (const match of stripped.matchAll(/\benum\s+(\w+)\s*\{([^}]*)\}/g)) {
		const [, type, body] = match;
		if (!type || !body) throw new Error("Invalid Solidity enumeration.");
		const key = type.charAt(0).toLowerCase() + type.slice(1);
		const names = body.split(",").map((item) => item.trim());
		if (names.some((name) => !/^\w+$/.test(name)))
			throw new Error(`Invalid enum member: ${type}`);
		lines.push(
			`export const ${key}Names = ${JSON.stringify(names)} as const;`,
			`export const ${key}Code = Object.fromEntries(${key}Names.map((name,code)=>[name,code])) as Readonly<Record<typeof ${key}Names[number],number>>;`,
		);
	}
	return lines;
}

export function generateAbiModule(root: URL) {
	const { src, out } = JSON.parse(
		execFileSync("forge", ["config", "--json"], {
			cwd: root,
			encoding: "utf8",
		}),
	) as Pick<Layout, "src" | "out">;
	const layout = { root, src: `${src}/`, out };
	const lines: string[] = [];
	const sources = new Map<string, string>();
	for (const [key, name] of Object.entries(targets)) {
		const { abi, metadata } = binding(layout, name);
		lines.push(`export const ${key}Abi = ${JSON.stringify(abi)} as const;`);
		for (const [file, meta] of Object.entries(metadata.sources)) {
			if (!file.startsWith(layout.src)) continue;
			const bytes = readFileSync(new URL(file, root));
			if (keccak256(bytes) !== meta.keccak256)
				throw new Error(
					`Stale artifact for ${name}: rebuild ${file} with forge build.`,
				);
			sources.set(file, bytes.toString("utf8"));
		}
	}
	lines.push(
		`export const contracts = {${Object.keys(targets)
			.map((key) => `${key}:${key}Abi`)
			.join(",")}} as const;`,
	);
	for (const file of [...sources.keys()].sort())
		lines.push(...enumBindings(sources.get(file) ?? ""));
	return `${lines.join("\n")}\n`;
}

export function buildAbiModule(root: URL) {
	execFileSync("forge", ["build", "--skip", "test", "--skip", "script"], {
		cwd: root,
		stdio: "inherit",
	});
	return generateAbiModule(root);
}

if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	const text = buildAbiModule(requireContracts());
	const output = new URL(import.meta.resolve("@truth-post/sdk/abis"));
	mkdirSync(new URL(".", output), { recursive: true });
	writeFileSync(output, text);
}
