# Support Chat

## Build the Rust component

```sh
rustup target add wasm32-wasip2
npm --prefix dev run check
npm --prefix dev run build:wasm
python3 dev/scripts/package
(cd dist && shasum -a 256 -c SHA256SUMS)
# Set LNBITS_CORE_PATH to an LNbits dev checkout with uv sync --frozen.
"$LNBITS_CORE_PATH/.venv/bin/python" dev/test/host
```

LNbits loads the resulting `wasm/module.wasm`.

## Paid messages, tips and reminders

This port of [LNbits Chat](https://github.com/lnbits/chat) requires LNbits
1.8.0-rc1 or later with owner-scoped invoices, atomic extension storage and
user schedules. Approve the new permissions when upgrading. Existing inboxes
start with free messages and no reminders.

In **Billing and reminders**, select a Lightning wallet and set the price
in millisats per Unicode character. For example, 500 charges one sat per
two characters, rounding the message total up. Zero enables free chat.
For fiat pricing choose the currency and enter thousandths of that unit
per character. For example, 10 means USD 0.01 per character when USD is selected.
LNbits supplies the current exchange rate. The invoice fixes the sat total.
A missing or invalid rate stops the request. Visitors confirm the maximum
sat debit before spending credit. API callers must send that `maxDebit` and
reuse a unique 32-digit hex `requestId` when repeating the same prepaid request.
The receiving wallet is locked once the inbox has
conversations. To change it, create a separate inbox.

- Visitors pay by BOLT11 or prepay with the optional reusable LNURL-pay QR.
  Prepaid credit belongs to the individual conversation. If credit is
  insufficient, the invoice covers the entire message and leaves the existing
  balance untouched. Protect the private conversation link like a password.
  The LNURL uses a separate funding code and cannot read the conversation.
- Tips are separate invoices and stay with the inbox owner. The amount
  limit is 1,000,000 sats per invoice, subject to lower server limits.
- A paid first message appears in the inbox only after settlement. Use
  **Check payments** to reconcile the 10 most recent pending invoices.
  For older invoices, enter the payment hash from the visitor's wallet.
  The host independently verifies the invoice binding and exact amount.
- The owner assigns a Lightning address per ticket or sets an inbox default.
  The address controls payment only. Ticket access is granted separately.
  The percentage of each message fee is rounded down to whole sats.
  Prepaid funds are split only as messages consume them. Outstanding message
  invoices retain their original agent and share. Set an appropriate wallet
  background grant and spending limit. External payments require external
  destinations to be allowed. The owner pays routing fees.
- Open **Recent agent payments** on a ticket to review the last 20 transfers.
  **Review wallet grant** asks LNbits to approve a maximum per transfer
  and a destination policy. Use LNbits permissions to edit or revoke the grant.
  A user schedule processes up to three reserved payouts per minute. Never
  pay a reserved entry manually. The job fetches the invoice, checks its
  amount and records its hash before spending. A failed lookup or uncertain
  response leaves the entry in review. Nothing in review is resent.
  **Verify transfer** checks up to 500 successful outgoing Support Chat payments
  since the reservation using `wallet.payments.read`. The amount, hash and
  share-specific memo must match. This permission allows reading wallet
  history, but the extension only requests those filtered records. If no match
  is found or there is no recorded hash, check the wallet history manually.
  Paused jobs must be resumed in LNbits before queued payouts can proceed.
- The reminder schedule runs every five minutes and uses the inbox owner's
  LNbits email, Telegram or Nostr preferences. Configure that channel in LNbits.
  It reminds the owner about unread messages after 15 minutes, then hourly
  until read or resolved. Snoozed conversations wait until the snooze ends.
  Visitors can opt into a local unread-reply reminder while the chat page
  stays open. It uses the parent notification bridge after 15 minutes or on
  returning to the tab. No guest contact details are sent to a provider.

## Delegating tickets

On a ticket select **Delegate this ticket**, then choose read-only or
read-and-reply access. Share the generated code privately and direct the agent
to `/ext/supportchat/agent`. Only the code digest is stored. The code grants
access to the last 100 messages on this ticket, without access to internal notes,
visitor contact fields, the visitor link, balances, wallet settings or payouts.
Agents can refresh the page contents using **Open or refresh**. Issuing another
code replaces the previous one. Revoke it explicitly when finished. Resolving
the ticket, changing its assigned address or reaching 24 hours ends access.

## Host requirements and limits

Verified against LNbits dev `65ac92cb83845e841560c122f2f4f53720c8f9ae`.
Use a build containing these WASM APIs. The minimum version alone may not
guarantee them. See the [host execution contexts](https://github.com/lnbits/lnbits/blob/65ac92cb83845e841560c122f2f4f53720c8f9ae/docs/wasm-extensions.md#host-methods-by-execution-context).
The [messaging API](https://github.com/lnbits/lnbits/blob/65ac92cb83845e841560c122f2f4f53720c8f9ae/lnbits/core/wasm_ext/api/messaging.py#L151-L169)
accepts interactive user requests and verified invoice events. Schedules,
public owner-context routes and sockets cannot send arbitrary-recipient
messages. The scheduled notification API addresses the LNbits account owner.
Guests closing the tab receive no notification. The agent code is a temporary
bearer credential for a single ticket, independent of the payment address.
It provides no general cross-account inbox access.

The LNURL encoder and portions of the WIT and Rust host helpers are adapted
from [Trackshop](https://github.com/lnbits/trackshop) and
[AutoForward](https://github.com/lnbits/autoforward).
See [THIRD_PARTY_LICENSE](THIRD_PARTY_LICENSE).
