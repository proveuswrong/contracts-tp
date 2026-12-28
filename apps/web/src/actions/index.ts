import type { ActionExtension } from "../shell/extension.ts";
import { WalletMenu } from "../wallet/Wallet.tsx";
import { ActionsProvider } from "./Transaction.tsx";

export const actionExtension: ActionExtension = {
	Provider: ActionsProvider,
	panels: { "header.wallet": WalletMenu },
};
