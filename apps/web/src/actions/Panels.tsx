import { PARAM, PATTERN } from "../routes.ts";
import { type ActionExtension, Link } from "../shell/index.ts";
import { WalletMenu } from "../wallet/Wallet.tsx";
import { ClaimActions } from "./Accuracy.tsx";
import { AppealActions, PositionActions } from "./Appeals.tsx";
import { AuthorPage } from "./Author.tsx";
import { ChallengeActions } from "./Challenges.tsx";
import { CuratePage, curatePath } from "./Curator.tsx";
import { CreatePoolPage, createPoolTitle, PoolActions } from "./Pools.tsx";
import { RoundActions, Schedule } from "./Rounds.tsx";
import { ActionsProvider } from "./Transaction.tsx";

export const actionExtension: ActionExtension = {
	Provider: ActionsProvider,
	routes: [
		{
			id: "author",
			pattern: PATTERN.author,
			title: "Post a claim",
			nav: { label: "Post a claim" },
			Component: AuthorPage,
		},
		{
			id: "curate",
			pattern: curatePath,
			title: "Curate",
			nav: { label: "Curate" },
			Component: CuratePage,
		},
		{
			id: "create-pool",
			pattern: PATTERN.createPool,
			title: createPoolTitle,
			nav: { label: createPoolTitle },
			Component: CreatePoolPage,
		},
	],
	panels: {
		"header.wallet": WalletMenu,
		"pool.curator": ({ pool }) => (
			<Link to={`${curatePath}?${PARAM.pool}=${pool.poolId}`}>
				Manage stake and assignments in {pool.name}
			</Link>
		),
		"pool.actions": ({ pool }) => (
			<details>
				<summary>Pool actions</summary>
				<PoolActions pool={pool} />
				<Schedule pool={pool} />
			</details>
		),
		"claim.actions": ({ detail }) => (
			<>
				<ClaimActions detail={detail} />
				<Schedule pool={detail.pool} claimId={detail.claim.claimId} />
			</>
		),
		"challenge.actions": ChallengeActions,
		"round.actions": RoundActions,
		"appeal.actions": AppealActions,
		"appeal.position": PositionActions,
	},
};
