import {
	DEFAULT_NEWS_CLAIM_TEMPLATE,
	DEFAULT_NEWS_EVIDENCE_POLICY,
	DEFAULT_NEWS_RELEVANCE_POLICY,
} from "@truth-post/content";
import {
	createdPoolId,
	REFERENCE_NEWS_POOL_DEFAULTS as defaults,
	type Pool,
	prepareCreatePool,
	prepareDeprecatePool,
	prepareSetSuccessor,
	prepareTopUp,
	WAD,
} from "@truth-post/sdk";
import { isAddressEqual } from "viem";
import { PATTERN, poolPath } from "../routes.ts";
import { Link, type SlotProps, useRead, useShell } from "../shell/index.ts";
import {
	DefinitionList,
	EthAmount,
	Hash,
	Notice,
	Section,
} from "../ui/index.ts";
import { useWallet } from "../wallet/Wallet.tsx";
import { ether, integer } from "./amounts.ts";
import { Input, Text } from "./Fields.tsx";
import { hashBytes, positive, value } from "./input.ts";
import {
	challenge,
	keys,
	poolFields,
	relevance,
	reputation,
	stagePool,
	timing,
} from "./poolDraft.ts";
import { Action } from "./Transaction.tsx";

export const createPoolTitle = "Create a pool";
const successorField = "successor";
const budgetField = "amount";
const removeHint = 0n;
const policyDrafts = {
	[poolFields.claimTemplate]: {
		label: "Claim template",
		document: DEFAULT_NEWS_CLAIM_TEMPLATE,
	},
	[poolFields.evidencePolicy]: {
		label: "Evidence policy",
		document: DEFAULT_NEWS_EVIDENCE_POLICY,
	},
	[poolFields.relevancePolicy]: {
		label: "Relevance policy",
		document: DEFAULT_NEWS_RELEVANCE_POLICY,
	},
};
function group<K extends keyof Omit<typeof defaults, "illustrativeOnly">>(
	title: string,
	labels: Record<K, string>,
) {
	return {
		title,
		fields: keys(labels).map((key) => ({ key, label: labels[key] })),
	};
}
const groups = [
	group("Publication and disputes", { ...timing, ...challenge }),
	group("Juries and appeals", relevance),
	group("Author reputation", reputation),
];

export function CreatePoolPage() {
	const { config } = useShell();
	const newsPoolId = BigInt(config.newsPoolId);
	const seed = useRead((source) => source.getPool(newsPoolId), [newsPoolId]);
	if (seed.state === "loading")
		return <p role="status">Reading deployment settings…</p>;
	const dispute =
		seed.state === "ok" ? seed.data?.pool.challengeParams : undefined;
	return (
		<div className="stack">
			<h1>{createPoolTitle}</h1>
			<p>
				Anyone can create a pool. Its documents, rules and parameters cannot
				change after registration. You can mark it deprecated or suggest a
				successor later, but you cannot moderate claims.
			</p>
			<Action
				label="Create pool"
				primary
				build={async ({ deployment, data }) => {
					const staged = await stagePool(data);
					const { config: pool, warnings } = staged;
					return {
						call: prepareCreatePool({ deployment, config: pool }),
						documents: staged.documents,
						review: (
							<>
								<strong>
									{pool.name} · {pool.slug}
								</strong>
								<p>{pool.topicDescription}</p>
								<p>
									These rules are permanent. No funds are deposited now. A full
									ordinary round needs <EthAmount wei={staged.floor} /> in the
									budget.
								</p>
								{warnings.length > 0 && (
									<Notice tone="caution" title="On-chain rules take precedence">
										{warnings.map((f) => f.message).join(" · ")}
									</Notice>
								)}
								<p>
									Arbitrator <Hash full value={pool.challenge.arbitrator} />
								</p>
								{deployment.developmentAdapters.arbitrator &&
									isAddressEqual(
										pool.challenge.arbitrator,
										deployment.addresses.arbitrator,
									) && (
										<Notice tone="caution" title="Simulation">
											The deployed arbitrator is a mock, not decentralized
											adjudication.
										</Notice>
									)}
								<details>
									<summary>Immutable parameters</summary>
									<DefinitionList
										compact
										items={groups.flatMap(({ fields }) =>
											fields.map(({ key, label }) => ({
												term: label,
												detail: value(data, key),
											})),
										)}
									/>
								</details>
							</>
						),
						result: (receipt) => {
							const id = createdPoolId(deployment, receipt);
							return (
								<p>
									{pool.name} is registered.{" "}
									{id === undefined ? (
										<Link to={PATTERN.directory}>
											Find it in the pool directory
										</Link>
									) : (
										<Link to={poolPath(id)}>View pool #{String(id)}</Link>
									)}{" "}
									to seed the service budget with a separate transaction.
								</p>
							);
						},
					};
				}}
			>
				<Section title="Identity">
					<Input label="Pool name" name={poolFields.name} />
					<Input
						label="Pool slug"
						name={poolFields.slug}
						hint="Lowercase letters, digits and single hyphens, for example city-news."
					/>
					<Text label="Topic description" name={poolFields.topicDescription} />
				</Section>
				<Section title="Public rules">
					<p>
						Edit these structured documents before publishing. The template
						describes what a claim contains. The policies guide accuracy
						challenges and relevance assessments.
					</p>
					{keys(policyDrafts).map((key) => {
						const { label, document } = policyDrafts[key];
						return (
							<details key={key}>
								<summary>{label}</summary>
								<Text
									name={key}
									label={label}
									rows={14}
									hint="Edit as JSON. Keep schema and version fields."
									initial={JSON.stringify(document, null, 2)}
								/>
							</details>
						);
					})}
				</Section>
				<Section title="Economic parameters">
					<Notice tone="caution" title="Illustrative reference defaults">
						These are not validated values. Use whole numbers. One basis point
						is 0.01%. Scaled values use {WAD.toString()} units per one.
					</Notice>
					{groups.map(({ title, fields }) => (
						<details key={title}>
							<summary>{title}</summary>
							{fields.map(({ key, label }) => (
								<Input
									key={key}
									name={key}
									label={label}
									inputMode="numeric"
									defaultValue={String(defaults[key])}
								/>
							))}
						</details>
					))}
				</Section>
				<Section title="Dispute provider">
					{config.developmentAdapters.arbitrator && (
						<Notice tone="caution" title="Development simulation">
							The deployed mock arbitrator is not decentralized adjudication.
							Anyone can simulate rulings.
						</Notice>
					)}
					<Input
						label="Arbitrator address"
						name={poolFields.arbitrator}
						defaultValue={dispute?.arbitrator ?? config.addresses.arbitrator}
					/>
					<Input
						label="Provider identifier"
						name={poolFields.ddrProviderId}
						hint={`${hashBytes} bytes encoded as hexadecimal, starting with 0x.`}
						defaultValue={dispute?.ddrProviderId}
					/>
					<Input
						label="Arbitrator data"
						name={poolFields.arbitratorExtraData}
						defaultValue={dispute?.arbitratorExtraData ?? "0x"}
					/>
				</Section>
				<p>
					After registration, optionally seed the pool from its page. No rounds
					can start without a sufficient service budget.
				</p>
			</Action>
		</div>
	);
}

function CreatorActions({ pool }: { pool: Pool }) {
	const { poolId } = pool;
	return (
		<Section title="Discovery settings" level={3}>
			<div className="stack">
				{pool.status === "Active" && (
					<Action
						label="Mark pool deprecated"
						build={({ deployment }) => ({
							call: prepareDeprecatePool({ deployment, poolId }),
							review: (
								<p>
									Mark {pool.name} as deprecated permanently. Its activity,
									rules and funds remain untouched.
								</p>
							),
							result: "The pool is marked deprecated.",
						})}
					/>
				)}
				<Action
					label="Set successor"
					build={({ deployment, data }) => {
						const successorPoolId = integer(value(data, successorField));
						return {
							call: prepareSetSuccessor({
								deployment,
								poolId,
								successorPoolId,
							}),
							review: (
								<p>
									{successorPoolId === removeHint
										? "Remove the discovery hint."
										: `Suggest pool #${successorPoolId} to readers of ${pool.name}.`}{" "}
									No claims, stakes or funds move.
								</p>
							),
							result: "The successor hint was updated.",
						};
					}}
				>
					<Input
						label="Successor pool ID"
						name={successorField}
						hint={`Enter ${removeHint} to remove the hint.`}
						inputMode="numeric"
						defaultValue={pool.successorPoolId?.toString()}
					/>
				</Action>
			</div>
		</Section>
	);
}
export function PoolActions({ pool }: SlotProps["pool.actions"]) {
	const { account } = useWallet();
	return (
		<div className="stack">
			<Action
				label="Top up budget"
				build={({ deployment, data }) => {
					const amount = positive(ether(value(data, budgetField)));
					return {
						call: prepareTopUp({
							deployment,
							poolId: pool.poolId,
							value: amount,
						}),
						review: (
							<p>
								Give <EthAmount wei={amount} /> to {pool.name} for curator
								service fees. There is no refund, yield or ownership right.
							</p>
						),
						result:
							"The service budget is credited. Scheduling still requires a due claim and sufficient funds.",
					};
				}}
			>
				<Input
					label="Budget top-up (ETH)"
					name={budgetField}
					inputMode="decimal"
					hint={
						<>
							Anyone can fund the pool. A full ordinary round needs{" "}
							<EthAmount wei={pool.roundRewardFloorWei} />.
						</>
					}
				/>
			</Action>
			{account && isAddressEqual(account, pool.createdBy) ? (
				<CreatorActions pool={pool} />
			) : (
				<p>
					Only the pool creator can mark it deprecated or suggest a successor.
				</p>
			)}
		</div>
	);
}
