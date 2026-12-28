# Accuracy decisions

BP denotes the news blueprint, FP the foundational paper. These choices are local implementation
details, not empirical calibration of the mechanism.

| Id | Decision | Serves | Reason |
|---|---|---|---|
| AC-1 | Pool IDs start at one. A zero successor clears the discovery hint; deprecation is one-way and never changes contract eligibility. | BP Pool, Flow A | Interfaces decide which pools to surface. A hint neither migrates a claim nor governs another pool. |
| AC-2 | The development-only mock arbitrator has no jury. Anyone can simulate a phase, a payment-obligation flag, a binary ruling or refusal, or a cost-free appeal from its start until strictly before its deadline. Its fixed arbitration fee stays in the mock forever. | BP dispute resolution integration; FP Accuracy layer | Simulate the external boundary with disposable local funds. Neither the meaning of an author payment nor side crowdfunding economics are specified. No funds go to a privileged operator and Truth Post never prices an accuracy appeal. |
| AC-3 | One reputation unit is 10^18 subunits. Apply calendar epochs from Unix time zero by repeated squaring, flooring the retention factor after each square and the balance after each selected factor, in ascending bit order. Floor the retained balance after a slash. | FP Reputation; BP Author Reputation Model | Bound work after long inactivity and retain fractional history. Rounding is a representation choice, not a specified incentive. |
| AC-4 | Each failed court challenge earns the configured reward, including one followed by a queued challenge. Timeout failure earns nothing. Either kind of debunking slashes. | BP Flow D step 10, Author Reputation Model and Timeout And Fallback | A timeout has no favorable court ruling, while forfeiture explicitly has the same economic impact as debunking on the merits. |
