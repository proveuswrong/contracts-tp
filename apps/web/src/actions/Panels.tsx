import { PATTERN } from "../routes.ts";
import type { ActionExtension } from "../shell/index.ts";
import { WalletMenu } from "../wallet/Wallet.tsx";
import { ClaimActions } from "./Accuracy.tsx";
import { AuthorPage } from "./Author.tsx";
import { ChallengeActions } from "./Challenges.tsx";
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
	],
	panels: {
		"header.wallet": WalletMenu,
		"claim.actions": ClaimActions,
		"challenge.actions": ChallengeActions,
	},
};
