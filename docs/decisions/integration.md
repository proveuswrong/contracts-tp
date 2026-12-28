# Integration decisions

| Id | Decision | Serves | Reason |
|---|---|---|---|
| INT-02 | The reference news profile in `contracts/script/NewsPool.sol` sets domain, cooldown, bond grace period, challenge terms, reputation, drafting, cadence, coherence and leak multiplier from the blueprint. The foundational paper supplies the fee per seat, proof window, admission and funding windows and contribution multiplier. | Blueprint lines 83–108 and 1346; foundational paper lines 289, 335, 370 and 385 respectively | These are illustrative defaults, not validated economics. The development profile accelerates clocks without changing stake, reward, fee or penalty terms. |
| INT-03 | Both profiles use a local test-token seat size and randomness deadline. Commit and reveal durations come from the pinned relevance policy. | Blueprint lines 92, 317–345 and 988–1000 | None of these values has a normative default. A pool's policy and on-chain report windows must agree. |
