# Local stack

Part of the [architecture map](../../ARCHITECTURE.md).

`scripts/stack-config.ts` (exported as `@truth-post/stack/config`) is the single definition of
local loopback service ports, environment-overridable checkout paths (`TRUTH_POST_CONTRACTS_DIR`,
`TRUTH_POST_INDEXER_DIR`) with validated lookup (`requireCheckoutDirs`, rejecting blank or missing
explicit overrides and reporting all missing checkouts in one message naming the required variables)
and test-skip options (`checkoutTestOptions`, skipping checkout-dependent stack cases by name with
the variable(s) to set when default checkouts are absent while letting invalid explicit overrides
fail by name), the contracts-adjacent fixtures resolver (`resolveContractsFixtures`,
resolving `fixtures/pools`, `fixtures/policy-refs.json`, and `fixtures/news-profiles.json` beside
the resolved contracts checkout so the stack runs identically across split repositories), and the ignored runtime
directory's paths (including the explicit reset allowlist), and re-exports deterministic Anvil test
accounts derived in `scripts/synthetic-accounts.ts`. Only `scripts` and `e2e` import this module;
gateways and indexers receive endpoints via CLI flags, and `apps/web` reads the generated runtime
configuration file. `scripts/lib/` owns child-process supervision (in-memory ownership of detached process
groups with per-process records in a caller-supplied state directory; duplicate starts are rejected
within one supervisor instance, and live records from prior runs block startup without being
signalled; process groups are stopped with `SIGTERM`, escalating to `SIGKILL` if they outlive the
grace period, on `stop`, `stopAll`, unexpected child exit, and `SIGINT`/`SIGTERM`/`SIGHUP` or
synchronous `exit` (`SIGKILL`) once `installSignalHandlers` is registered), port readiness probes,
Anvil JSON-RPC time travel, atomic runtime-config generation validated through `@truth-post/sdk`'s
`parseDeploymentConfig`, pool policy-fixture hashing, and reusable service launchers
(`scripts/lib/services.ts`, exported as `@truth-post/stack/services`) for Anvil, Foundry contract
deployment (serialized across concurrent runs by an atomic PID-and-token lock file in the runtime
directory alongside the resolved contracts checkout so Foundry's broadcast recovery state never
collides), SDK ABI
generation, independent content gateways, independent indexers, Vite web app serving
`/runtime-config.json` (passing `--bypass-lock` alongside `--strictPort` so concurrent stacks
such as global Playwright setup and isolated spec stacks can serve distinct runtime configs against
the same web root), and allowlist-bounded runtime state resets. `scripts/lib/faults.ts` and `scripts/fault.ts` drive
gateway and indexer fault-injection switches through `@truth-post/content` and `@truth-post/sdk`'s
versioned `INDEXER_ROUTES` contract. `scripts/lib/stack-runner.ts`
(exported as `@truth-post/stack/runner`) and `scripts/dev.ts` orchestrate the stack in dependency
order (checkout directory validation naming `TRUTH_POST_CONTRACTS_DIR` / `TRUTH_POST_INDEXER_DIR`,
port preflight, chain, contract deployment, gateways, scenario seeding or policy fixture
publishing, indexers, runtime configuration, and interface), attempting teardown of all started
process groups on startup failure and surfacing any teardown error alongside the startup failure.
`fixtures/pools/` holds the synthetic pool policy documents (`truth-post-news`,
`civic-infrastructure`, `legacy-wire`); `scripts/lib/policy-fixtures.ts` derives each pool's
`pool-package.json` and `fixtures/policy-refs.json` (consumed by Foundry deployment) from those
documents via `@truth-post/content` so content identifiers and hashes stay single-sourced.
`scripts/seed` pins `fixtures/scenario` on both gateways and drives claims, rounds and appeals
via SDK transactions; only local Anvil time advances out of band. Contract views verify the
state-keyed manifest of pool, claim, challenge, round, level and contribution identifiers
before atomic publication and on repeat runs.

`e2e/protocol` runs a private chain, gateways and indexer without a browser. It compares
contract views, direct reads and indexed responses at the same block and checks feed order
against the direct cohort. Because both readers project rounds and appeals from the same
events with the same code, the suite also checks targets, jury sizes, funding terms and
contributions against contract storage. Publishing during a pause and requesting withdrawal while the
indexer is offline exercise lag reporting, replay after restart and subsequent live updates.

`e2e/playwright.config.ts`, `e2e/global-setup.ts`, and `e2e/fixtures.ts` provide the single-worker
Playwright browser harness. Global setup boots one seeded local stack on an offset port range
(`E2E_PORT_OFFSET`), writes its runtime endpoints, validated deployment config, and seed manifest
for worker fixtures, and tears down every supervised process group on exit. Shared fixtures expose
synthetic wallet connection, gateway and indexer fault injection with automatic reset on teardown,
chain time travel with indexer catch-up and snapshot/revert, and `startIsolatedStack` for specs
that need a fresh chain.
