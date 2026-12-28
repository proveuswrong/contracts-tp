# Web actions

| Id | Decision | Serves | Reason |
|---|---|---|---|
| WEB-A1 | The local node supplies unlocked synthetic accounts; injected wallets stay separate. Both connections check the configured network. | Blueprint: Separation of Roles | Switching roles needs no key distribution. Local accounts require a loopback endpoint and the development chain. |
| WEB-A2 | Use exact integer quantities for collateral changes and accepted capital. Reject off-grid decimal inputs before conversion. | Blueprint: Bond Adjustment; foundational paper: Public appeal funding | A preview must not round a proposal onto a different position or count returned excess as locked capital. |
| WEB-A3 | Encrypt each report and random salt with a nonextractable browser key. Bind records and passphrase-encrypted exports to one deployment, round, signer and commitment. | Foundational paper: Relevance layer, steps 5 to 7 | Retries cannot overwrite an earlier commitment. Local storage protects against accidental plaintext disclosure, not malicious code on the same origin or a compromised device. Clearing browser data loses the key; recovery requires a separate backup and its passphrase. |
| WEB-A4 | Use the client library's grids and pricing for previews. Refuse a filing quote if the counter-stake or tax differs from the displayed policy. | Blueprint: Challenge Submission | Indexing may lag a changed bond. A fresh quote must agree with the pinned pool rules; it cannot reserve a revision or queue position. |
