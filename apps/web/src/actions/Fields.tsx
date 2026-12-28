import type { Pool } from "@truth-post/sdk";
import { type InputHTMLAttributes, type ReactNode, useState } from "react";
import { PARAM } from "../routes.ts";
import { useRead, useShell } from "../shell/index.ts";
import { Button, Field, Notice, Section } from "../ui/index.ts";
import { stageEvidence } from "./documents.ts";
import { problem } from "./input.ts";

export function Input({
	label,
	hint,
	required = true,
	...input
}: InputHTMLAttributes<HTMLInputElement> & {
	label: string;
	hint?: ReactNode;
}) {
	return (
		<Field label={label} hint={hint}>
			{(control) => <input {...control} required={required} {...input} />}
		</Field>
	);
}
export function Text({
	label,
	hint,
	name,
	rows = 3,
	initial,
	required = true,
}: {
	label: string;
	hint?: ReactNode;
	name: string;
	rows?: number;
	initial?: string;
	required?: boolean;
}) {
	return (
		<Field label={label} hint={hint}>
			{(control) => (
				<textarea
					{...control}
					rows={rows}
					name={name}
					required={required}
					defaultValue={initial}
				/>
			)}
		</Field>
	);
}

export function PoolPicker({
	query,
	children,
}: {
	query: URLSearchParams;
	children: (pool: Pool) => ReactNode;
}) {
	const { config } = useShell();
	const pools = useRead(
		(source) => source.getPools(config.deploymentId),
		[config.deploymentId],
	);
	const [id, setId] = useState(query.get(PARAM.pool));
	if (pools.state === "loading") return <p role="status">Loading pools…</p>;
	if (pools.state === "error")
		return <p role="alert">{problem(pools.error)}</p>;
	const selected =
		id === null
			? pools.data[0]
			: pools.data.find((p) => String(p.poolId) === id);
	if (!pools.data.length)
		return (
			<Notice tone="info" title="No pools yet">
				Create a pool before continuing.
			</Notice>
		);
	return (
		<>
			<Field
				label="Pool"
				hint="Changing pools starts a new form under different rules."
			>
				{(control) => (
					<select
						{...control}
						value={selected?.poolId.toString() ?? ""}
						onChange={(e) => setId(e.currentTarget.value)}
					>
						{!selected && (
							<option value="" disabled>
								Choose an existing pool
							</option>
						)}
						{pools.data.map((pool) => (
							<option value={String(pool.poolId)} key={String(pool.poolId)}>
								{pool.name} · #{String(pool.poolId)}
								{pool.status === "Deprecated" ? " · Deprecated" : ""}
							</option>
						))}
					</select>
				)}
			</Field>
			{selected ? (
				<div key={String(selected.poolId)}>{children(selected)}</div>
			) : (
				<p role="alert">This pool was not found.</p>
			)}
		</>
	);
}

export function Repeater({
	title,
	add,
	children,
}: {
	title: string;
	add: string;
	children: (index: number) => ReactNode;
}) {
	const minimumRows = 1;
	const [count, setCount] = useState(minimumRows);
	return (
		<Section title={title} level={3}>
			{Array.from({ length: count }, (_, i) => children(i))}
			<div className="cluster">
				<Button onClick={() => setCount(count + 1)}>{add}</Button>
				{count > minimumRows && (
					<Button variant="quiet" onClick={() => setCount(count - 1)}>
						Remove last
					</Button>
				)}
			</div>
		</Section>
	);
}

const evidenceFields = {
	title: "evidenceTitle",
	source: "sourceClass",
	text: "evidenceText",
	file: "evidenceFile",
	published: "sourcePublished",
};

const firstEvidenceRow = 0;

export function EvidenceFields({
	sourceClass,
	index = firstEvidenceRow,
}: {
	sourceClass?: string | undefined;
	index?: number;
}) {
	const suffix = index === firstEvidenceRow ? "" : ` ${index + 1}`;
	return (
		<div>
			<Input label={`Evidence title${suffix}`} name={evidenceFields.title} />
			<Input
				label={`Source class${suffix}`}
				name={evidenceFields.source}
				defaultValue={sourceClass}
			/>
			<Text
				label={`Evidence text${suffix}`}
				name={evidenceFields.text}
				required={false}
				hint="Enter the original evidence or attach one file. Anyone with its identifier can read it."
			/>
			<Input
				label={`Evidence file${suffix}`}
				name={evidenceFields.file}
				type="file"
				required={false}
			/>
			<Input
				label={`Source publication time${suffix}`}
				name={evidenceFields.published}
				type="datetime-local"
				required={false}
				hint="Local time. Leave blank only for material you are publishing now."
			/>
		</div>
	);
}

export async function attachments(
	data: FormData,
	claimId?: bigint,
	challengeId?: bigint,
) {
	const now = new Date().toISOString();
	const field = (name: string, index: number) =>
		String(data.getAll(name)[index] ?? "").trim();
	return Promise.all(
		data.getAll(evidenceFields.title).map(async (title, i) => {
			const file = data.getAll(evidenceFields.file)[i];
			const upload = file instanceof File && file.name ? file : undefined;
			const text = field(evidenceFields.text, i);
			if (Boolean(upload) === Boolean(text))
				throw new Error(
					`Evidence ${i + 1}: provide either text or a file, not both.`,
				);
			const published = field(evidenceFields.published, i);
			return stageEvidence({
				label: String(title).trim(),
				sourceClass: field(evidenceFields.source, i),
				bytes: upload
					? new Uint8Array(await upload.arrayBuffer())
					: new TextEncoder().encode(text),
				mimeType: upload
					? upload.type || "application/octet-stream"
					: "text/plain",
				publishedAt: published ? new Date(published).toISOString() : now,
				retrievedAt: now,
				...(claimId === undefined ? {} : { claimId: String(claimId) }),
				challengeId: challengeId?.toString() ?? null,
				authorStatement: null,
			});
		}),
	);
}

export async function singleEvidence(
	data: FormData,
	claimId: bigint,
	challengeId?: bigint,
) {
	const [item, extra] = await attachments(data, claimId, challengeId);
	if (!item || extra) throw new Error("Attach exactly one evidence item.");
	return item;
}
