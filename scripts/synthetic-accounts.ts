import { mnemonicToAccount } from "viem/accounts";

export const ANVIL_DEFAULT_MNEMONIC =
	"test test test test test test test test test test test junk" as const;

export type SyntheticAccountRole =
	| "deployer"
	| "author"
	| "challenger"
	| "curator"
	| "backer"
	| "reporter"
	| "participant";

const ROLE_LABELS: Readonly<Record<SyntheticAccountRole, string>> = {
	deployer: "Pool Creator",
	author: "Author",
	challenger: "Challenger",
	curator: "Curator",
	backer: "Backer",
	reporter: "Reporter / Sponsor",
	participant: "Fresh Participant",
};

interface SyntheticAccountSpec {
	readonly id: string;
	readonly role: SyntheticAccountRole;
	readonly name: string;
	readonly outlet?: string;
}

const SYNTHETIC_ACCOUNT_SPECS = [
	{ id: "deployer", role: "deployer", name: "Deployer" },
	{
		id: "authorAlice",
		role: "author",
		name: "Alice",
		outlet: "Meridian Dispatch",
	},
	{
		id: "authorBob",
		role: "author",
		name: "Bob",
		outlet: "Harborline Chronicle",
	},
	{ id: "challengerClara", role: "challenger", name: "Clara" },
	{ id: "challengerDevon", role: "challenger", name: "Devon" },
	{ id: "curatorElena", role: "curator", name: "Elena" },
	{ id: "curatorFarid", role: "curator", name: "Farid" },
	{ id: "curatorGreta", role: "curator", name: "Greta" },
	{ id: "curatorHiro", role: "curator", name: "Hiro" },
	{ id: "curatorInes", role: "curator", name: "Ines" },
	{ id: "curatorJonas", role: "curator", name: "Jonas" },
	{ id: "backerKofi", role: "backer", name: "Kofi" },
	{ id: "backerLina", role: "backer", name: "Lina" },
	{ id: "reporterMarco", role: "reporter", name: "Marco" },
	{ id: "participantNora", role: "participant", name: "Nora" },
] as const satisfies readonly SyntheticAccountSpec[];

export type SyntheticAccountId = (typeof SYNTHETIC_ACCOUNT_SPECS)[number]["id"];

export interface SyntheticAccount {
	readonly index: number;
	readonly id: SyntheticAccountId;
	readonly role: SyntheticAccountRole;
	readonly name: string;
	readonly label: string;
	readonly outlet?: string;
	readonly address: `0x${string}`;
}

export const SYNTHETIC_ACCOUNTS: readonly SyntheticAccount[] =
	SYNTHETIC_ACCOUNT_SPECS.map((spec, index) => {
		const { address } = mnemonicToAccount(ANVIL_DEFAULT_MNEMONIC, {
			addressIndex: index,
		});
		const outlet = "outlet" in spec ? spec.outlet : undefined;
		const descriptor = outlet ?? ROLE_LABELS[spec.role];
		const base: SyntheticAccount = {
			index,
			id: spec.id,
			role: spec.role,
			name: spec.name,
			label: `${spec.name} (${descriptor})`,
			address,
		};
		return outlet !== undefined ? { ...base, outlet } : base;
	});

const SYNTHETIC_ACCOUNTS_BY_ID: ReadonlyMap<
	SyntheticAccountId,
	SyntheticAccount
> = new Map(SYNTHETIC_ACCOUNTS.map((account) => [account.id, account]));

export function getSyntheticAccount(id: SyntheticAccountId): SyntheticAccount {
	const account = SYNTHETIC_ACCOUNTS_BY_ID.get(id);
	if (account === undefined) {
		throw new Error(`Unknown synthetic account: ${id}`);
	}
	return account;
}
