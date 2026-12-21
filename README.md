# Support Chat

## Build the Rust component

```sh
rustup target add wasm32-wasip2
npm --prefix dev run check
npm --prefix dev run build:wasm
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
Prices use sats only. The receiving wallet is locked once the inbox has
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
  This assigns the payment destination and does not create an agent login.
  The percentage of each message fee is rounded down to whole sats.
  Prepaid funds are split only as messages consume them. Outstanding message
  invoices retain their original agent and share. Set an appropriate wallet
  background grant and spending limit. External payments require external
  destinations to be allowed. The owner pays routing fees.
- Open **Recent agent payments** on a ticket to review the last 20 transfers.
  A reserved or uncertain payout is never retried automatically. Check wallet
  history before paying manually, including after a timeout.
- The reminder schedule runs every five minutes and uses the inbox owner's
  LNbits email, Telegram or Nostr preferences. Configure that channel in LNbits.
  It reminds the owner about unread messages after 15 minutes, then hourly
  until read or resolved. Snoozed conversations wait until the snooze ends.
  Core does not allow scheduled messages to arbitrary guest recipients.
  Guest reminders are not implemented.

The LNURL encoder and portions of the WIT and Rust host helpers are adapted
from [Trackshop](https://github.com/lnbits/trackshop) and
[AutoForward](https://github.com/lnbits/autoforward).
See [THIRD_PARTY_LICENSE](THIRD_PARTY_LICENSE).
