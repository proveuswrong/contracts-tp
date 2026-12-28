import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { keccak256, stringToHex } from "viem";
import { requireContracts } from "../../scripts/contracts.ts";

function encodedFields(source: string, method: string) {
	const body = source.split(`function ${method}(`)[1]?.split("}")[0];
	const parameters = body?.split(")")[0];
	const encoded = body?.match(/abi\.encode\(([^)]*)\)/)?.[1];
	if (!parameters || !encoded)
		throw new Error(`Missing Solidity hash definition: ${method}`);
	const types = new Map(
		parameters.split(",").map((pair) => {
			const [type, name] = pair.trim().split(/\s+/);
			return [name, type] as const;
		}),
	);
	const names = encoded.split(",").map((name) => name.trim());
	const domains = new Map(
		Array.from(
			source.matchAll(
				/(\w+) internal constant (\w+) = keccak256\("([^"]+)"\);/g,
			),
			(match) => [match[2], { type: match[1], text: match[3] }] as const,
		),
	);
	const domainName = names.find((name) => domains.has(name));
	const domain = domains.get(domainName);
	if (!domain?.text || !domain.type || !names.includes("block.chainid"))
		throw new Error("Unknown hash domain or chain binding.");
	const domainValue = keccak256(stringToHex(domain.text));
	return {
		fields: names.map((name) => {
			if (name === domainName)
				return {
					value: domainValue,
					type: domain.type,
				};
			if (name === "block.chainid") return { value: null, type: "uint256" };
			const type = types.get(name);
			if (!type) throw new Error(`Unknown field in Solidity hash: ${name}`);
			return { name, type };
		}),
	};
}

export function hashSchemas(root = requireContracts()) {
	const source = readFileSync(
		new URL("src/core/relevance/RelevanceHashes.sol", root),
		"utf8",
	);
	return {
		commitment: encodedFields(source, "commitment"),
		leakSeal: encodedFields(source, "leakSeal"),
	};
}

if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	writeFileSync(
		new URL("./hashSchema.generated.ts", import.meta.url),
		`export const hashSchema = ${JSON.stringify(hashSchemas())} as const;\n`,
	);
}
