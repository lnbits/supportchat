# Support Chat 0.3.0 development prerelease

The Rust port of [LNbits Chat](https://github.com/lnbits/chat) adds paid messages with fiat or sat pricing, prepaid LNURL balances, tips, ticket-scoped agent access, reminders and agent revenue shares. Existing inboxes start free. Atomic reservations protect prepaid debits and payouts from duplicate processing.

Review new permissions for transactional storage, wallet listing, policy-bound invoices and status, payment history, background spending, currency conversion, user schedules and account notifications. Grant spending separately on the chosen wallet. Reconcile uncertain payouts in wallet history. Agent access codes expire after 24 hours. Notifications depend on configured providers.

Requires LNbits 1.8.0-rc1 with the APIs in [tested dev commit 1e19454393](https://github.com/lnbits/lnbits/commit/1e19454393f2f3b8479ec2decd1e1ff636c20ea8). Earlier builds with the same version may lack required APIs. Install the attached ZIP after verifying `SHA256SUMS`. Tests use an isolated FakeWallet environment.
