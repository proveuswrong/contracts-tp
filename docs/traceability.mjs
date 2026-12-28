import { readFileSync, writeFileSync } from "node:fs";

const matrix = new URL("./traceability.csv", import.meta.url);
const guide = new URL("./traceability.md", import.meta.url);
const requiredFields = {
	planned: [],
	implemented: [],
	tested: ["test"],
	blocked: ["notes"],
	"not-applicable": ["notes"],
};
const statuses = Object.keys(requiredFields);
const classes = ["specified", "conflicting", "underspecified", "open"];

function fields(line) {
	const cells = [];
	const field = /(?:"((?:[^"]|"")*)"|([^",]*))(?:,|$)/y;
	for (;;) {
		const match = field.exec(line);
		if (!match) throw new Error(`Malformed row: ${line}`);
		const [raw, quoted, plain] = match;
		cells.push(plain ?? quoted.replaceAll('""', '"'));
		if (!raw.endsWith(",")) return cells;
	}
}

const [header, ...lines] = readFileSync(matrix, "utf8")
	.trimEnd()
	.split(/\r?\n/);
const columns = fields(header);
if (new Set(columns).size !== columns.length)
	throw new Error("Duplicate matrix header");
const ids = new Set();
const rows = lines.map((line) => {
	const values = fields(line);
	if (values.length !== columns.length) throw new Error(`Width: ${line}`);
	const row = Object.fromEntries(columns.map((name, i) => [name, values[i]]));
	if (
		!/^(?:BP|FP|USER)-\d{4}-[a-z]+$/.test(row.id) ||
		row.id.split("-")[0] !== row.source ||
		ids.has(row.id) ||
		!statuses.includes(row.status) ||
		!classes.includes(row.classification) ||
		!["MUST", "SHOULD", "MAY", "RULE"].includes(row.level) ||
		!row.requirement ||
		!row.section ||
		!row.module ||
		requiredFields[row.status].some((name) => !row[name])
	)
		throw new Error(`Invalid obligation: ${line}`);
	ids.add(row.id);
	return row;
});

function counts(label, subset) {
	const totals = classes.map(
		(name) => subset.filter((row) => row.classification === name).length,
	);
	return [label, ...totals, subset.length];
}

const headings = ["Status", ...classes, "Total"];
const totals = [
	...statuses.map((status) =>
		counts(
			status,
			rows.filter((row) => row.status === status),
		),
	),
	counts("Total", rows),
];
const table = [headings, headings.map(() => "---"), ...totals]
	.map((cells) => `| ${cells.join(" | ")} |`)
	.join("\n");
const markdown = readFileSync(guide, "utf8");
const coverage = /^(## Coverage\r?\n\r?\n)(?:\|[^\r\n]+\|(?:\r?\n|$))+/gm;
if (markdown.match(coverage)?.length !== 1 || !rows.length)
	throw new Error("Expected one coverage table and a nonempty matrix");
writeFileSync(guide, markdown.replace(coverage, `$1${table}\n`));
console.log(table);
