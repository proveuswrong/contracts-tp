# Local stack

Part of the [architecture map](../../ARCHITECTURE.md).

`scripts/stack-config.ts` (exported as `@truth-post/stack/config`) is the single definition of
local loopback service ports and the ignored runtime directory's paths (including the explicit reset allowlist), and
re-exports deterministic Anvil test accounts derived in `scripts/synthetic-accounts.ts`. Only
`scripts` and `e2e` import this module; gateways and indexers receive endpoints via CLI flags, and
`apps/web` reads the generated runtime configuration file. `scripts/lib/` owns child-process supervision (in-memory ownership of detached process
groups with per-process records in a caller-supplied state directory; duplicate starts are rejected
within one supervisor instance, and live records from prior runs block startup without being
signalled; process groups are stopped with `SIGTERM`, escalating to `SIGKILL` if they outlive the
grace period, on `stop`, `stopAll`, unexpected child exit, and `SIGINT`/`SIGTERM`/`SIGHUP` or
synchronous `exit` (`SIGKILL`) once `installSignalHandlers` is registered), port readiness probes,
Anvil JSON-RPC time travel, atomic runtime-config generation validated through `@truth-post/sdk`'s
`parseDeploymentConfig`, pool policy-fixture hashing, and reusable service launchers
(`scripts/lib/services.ts`, exported as `@truth-post/stack/services`) for Anvil, Foundry contract
deployment, SDK ABI generation, independent content gateways, independent indexers, Vite web app
serving `/runtime-config.json`, and allowlist-bounded runtime state resets.
`fixtures/pools/` holds the synthetic pool policy documents (`truth-post-news`,
`civic-infrastructure`, `legacy-wire`); `scripts/lib/policy-fixtures.ts` derives each pool's
`pool-package.json` and `fixtures/policy-refs.json` (consumed by Foundry deployment) from those
documents via `@truth-post/content` so content identifiers and hashes stay single-sourced.
`scripts/seed` pins `fixtures/scenario` on both gateways and drives claims, rounds and appeals
via SDK transactions; only local Anvil time advances out of band. Contract views verify the
state-keyed manifest of pool, claim, challenge, round, level and contribution identifiers
before atomic publication and on repeat runs.

`e2e/protocol` runs a private chain and gateways without a browser. It checks the development
profile against the deployed pool and compares direct reads with registry views at the same
block, including the separate blocks of a publication and its withdrawal request.
