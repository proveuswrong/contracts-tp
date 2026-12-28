# Interface

Part of the [architecture map](../../ARCHITECTURE.md).

`apps/web` is a Vite single-page application. Its development and preview servers serve
`/runtime-config.json` from the file named by `TRUTH_POST_RUNTIME_CONFIG`, which the local stack
generates.
`apps/web/src/router` owns browser history: it matches the patterns in `apps/web/src/routes.ts`
and is the only code that touches `window.history`. `apps/web/src/shell/theme.ts` owns the
reader's light, dark or system theme choice: it alone reads and writes it in local storage and sets
the document root's theme.
`apps/web/src/shell/ShellContext.tsx` loads the deployment record once:
`useRead` goes through `readWithFailover` over the configured indexers and then, when the
deployment names an RPC endpoint, the chain itself; `useContent` goes through
the content client over the configured gateways, and each result names the source that answered.
`apps/web/src/App.tsx` composes them: no page renders until that record has loaded and validated;
otherwise the reader sees why and how the stack provides it. With no indexer
answering, a feed or pool health page says so instead of assembling a partial chain view. Documents are
fetched by the identifiers on the chain record; one that cannot be fetched and verified is
reported in place and never hides that record. The contracts only require a pool's policy
references to be non-empty, so the reader checks each against itself and against the fetched
document's version, and shows a contradicting document only as a contradiction, never as the
pool's policy. The system status and pool health pages
probe every configured indexer and gateway on its own, outside failover, so a reader can see
which one is not answering.

`apps/web/src/actions/index.ts` registers wallet and transaction providers, pool creation,
authoring and curation routes, and contextual pool, claim, challenge, round and appeal panels
via `ActionExtension`. A shared dialog shows signer, network, costs
and consequences before upload or signature and tracks receipts across navigation.
Reading pages and actions both build on `apps/web/src/ui`, the shared accessible primitives; its
`ToastProvider` owns the transient notifications and their expiry.
Article bodies fetched from gateways are untrusted: `apps/web/src/format/markdown.ts` parses a
small Markdown subset into a tree that React renders as elements, never as HTML, and keeps only
http, https and mailto links.

`packages/sdk/scripts/generate-abis.ts` checks source hashes against Foundry build metadata
before emitting application binary interfaces and enum ordinals in `@truth-post/sdk/abis`.
These and the hash schemas in `packages/sdk/src/write/hashSchema.generated.ts` are checked
in so the application builds without Solidity. The generators and drift test resolve the
contracts checkout from `TRUTH_POST_CONTRACTS_DIR` or the local default. A missing default
explicitly skips the comparison; a bad override or stale output fails the check.

The browser-safe `@truth-post/sdk` entry point exposes `packages/sdk/src/write` for live
contract quotes, typed call preparation and receipt decoding. Decoders accept events only from
the configured emitter: a mined transaction can still report a rejected payment. For direct
ledger collections the library matches ordered call arguments to receipt events, preserving
repeated entries and distinguishing silent skips from rejections and whole-call reversions.
The Curate page checks direct collection hashes without an indexer or wallet. It pairs each
historical result with the current balance and receiving address from the chain reader.
Anyone can retry an outstanding payment individually but cannot redirect it. A fee retry
collects the owner's current balance, which may include later earnings.
Mock arbitrator
calls and test-token minting require a development profile, the local chain identifier and
the corresponding adapter. Ordinary token approval does not require a faucet.

The ballot form verifies new and recovered openings against the network, engine and
curator locally. Commitment and leak hashes use the encoding generated from Solidity’s
`RelevanceHashes` library. The client
simulates the reviewed destination, value and data on the configured network before submission.

`apps/web/src/wallet` checks the signing account and network independently of reading. It uses
injected wallets or, only on a verified loopback development chain, the node's unlocked synthetic
accounts; no private keys enter the application.

Actions derive from page state and chain time. They check claim targets on chain and filing
quotes against client pricing; contracts decide at inclusion. Pool packages and claim documents
are staged locally, checked against reviewed bytes and pinned by at least one gateway per
document before signing. Before requesting a commitment signature, the browser stores the
encrypted opening in IndexedDB by deployment, round, signer and commitment. For sealed leak
registrations the same store saves and verifies the reporter’s random nonce before review,
keyed by deployment, round, accused curator and seal. Neither the store nor the nonce backup
includes the other curator’s opening; proof requires it again. The key lives beside the
ciphertext and is usable by same-origin code; recovery after storage loss needs a separate
[passphrase-protected backup](../decisions/actions.md).
