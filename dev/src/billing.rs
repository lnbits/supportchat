use crate::lnbits::extension::utils_currencies as currencies;
// Visitor capabilities are unguessable conversation IDs. A wallet sees only a
// separate funding ID. Never expose a thread URL, message or email on LNURL.
use crate::{api::publish, host, input::*, lnbits::extension::host as wit, views as v, Reply};
use serde_json::{json, Value};

const MAX_SAT: i64 = 1_000_000;
const META: &str = r#"[["text/plain","Support chat credit"]]"#;
pub fn wallets(_: &Value) -> Reply {
    Ok(json!({"wallets":host::wallets(),"currencies":currencies::list_currencies().currencies}))
}
pub fn private_inbox(row: &Value) -> Value {
    let mut result = v::inbox(row);
    merge(
        &mut result,
        json!({"wallet":row["wallet"],"agent":row["agent"],"split":row["split"],"reminder":row["reminder"]}),
    );
    result
}
pub fn address(a: &Value) -> Result<String, String> {
    let addr = a.as_str().ok_or("Invalid agent address.")?.trim();
    if addr.is_empty() {
        return Ok(String::new());
    }
    let (name, domain) = addr
        .split_once('@')
        .ok_or("Enter an agent Lightning address.")?;
    if name.is_empty()
        || addr.len() > 180
        || !domain.contains('.')
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        || !domain
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b".-".contains(&c))
    {
        return Err("Invalid agent Lightning address.".into());
    }
    Ok(addr.to_string())
}
fn valid_origin(origin: &str) -> bool {
    origin
        .strip_prefix("https://")
        .or_else(|| {
            origin
                .strip_prefix("http://")
                .filter(|h| h.starts_with("localhost:") || h.starts_with("127.0.0.1:"))
        })
        .is_some_and(|h| {
            !h.is_empty()
                && h.len() < 250
                && h.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b".:-".contains(&c))
        })
}
pub fn configure(row: &mut Value, r: &Value) -> Result<(), String> {
    let wallet = s(&row["wallet"]).to_owned();
    let currency = string_or(r.get("currency").unwrap_or(&row["currency"]), "sat");
    if currency != "sat"
        && !currencies::list_currencies()
            .currencies
            .iter()
            .any(|c| c == currency)
    {
        return Err("Choose a supported currency.".into());
    }
    row["currency"] = json!(currency);
    for k in [
        "wallet", "rate", "topup", "tips", "agent", "split", "origin", "reminder",
    ] {
        if let Some(val) = r.get(k) {
            row[k] = val.clone();
        }
    }
    for (key, limit) in [("rate", 500_000), ("split", 100)] {
        let amount = if row[key].is_null() {
            0
        } else {
            row[key]
                .as_i64()
                .ok_or("Price and percentage must be whole numbers.")?
        };
        if !(0..=limit).contains(&amount) {
            return Err("Invalid price or percentage.".into());
        }
        row[key] = json!(amount);
    }
    for k in ["wallet", "agent", "origin", "reminder"] {
        row[k] = json!(s(&row[k]));
    }
    for k in ["topup", "tips"] {
        row[k] = json!(row[k] == true);
    }
    // A prior invoice or prepaid credit remains bound to its original wallet.
    if !wallet.is_empty()
        && wallet != s(&row["wallet"])
        && host::page(
            "conversations",
            json!({"filters":{"inbox_id":row["id"]},"limit":1}),
        )?
        .total
            > 0
    {
        return Err("Use a new inbox to change the receiving wallet after chat starts.".into());
    }
    row["agent"] = address(&row["agent"])?.into();
    if row["topup"] == true && (i(&row["rate"]) == 0 || !valid_origin(s(&row["origin"]))) {
        return Err("Balance funding requires paid chat and an HTTPS origin.".into());
    }
    if (i(&row["rate"]) > 0 || row["tips"] == true)
        && !host::wallets().iter().any(|w| w["value"] == row["wallet"])
    {
        return Err("Choose an owned Lightning wallet.".into());
    }
    if i(&row["split"]) > 0 && i(&row["rate"]) > 0 {
        host::ensure_job("payouts", "* * * * *")?;
    }
    match s(&row["reminder"]) {
        "" => (),
        "email" | "telegram" | "nostr" => host::ensure_job("remind", "*/5 * * * *")?,
        _ => return Err("Unsupported reminder channel.".into()),
    }
    Ok(())
}
pub fn message_price(body: &str, inbox: &Value) -> Result<i64, String> {
    let rate = i(&inbox["rate"]);
    let currency = string_or(&inbox["currency"], "sat");
    if rate == 0 || currency == "sat" {
        return price(body, rate);
    }
    let conversion = currencies::rate(&currencies::CurrencyRequest {
        currency: currency.into(),
    });
    fiat(body.chars().count(), rate, conversion.rate)
}

fn fiat(chars: usize, rate: i64, sats: f64) -> Result<i64, String> {
    let amount = ((chars as i64 * rate) as f64 * sats / 1000.).ceil();
    if !sats.is_finite() || sats <= 0. || !(1.0..=MAX_SAT as f64).contains(&amount) {
        return Err("Price unavailable or above the payment limit.".into());
    }
    Ok(amount as i64)
}

fn price(body: &str, rate: i64) -> Result<i64, String> {
    let amount = (body.chars().count() as i64 * rate + 999) / 1000;
    if rate < 0 || amount > MAX_SAT {
        return Err("Message exceeds the payment limit.".into());
    }
    Ok(amount)
}
fn charge_row(
    inbox: &Value,
    c: &Value,
    kind: &str,
    amount: i64,
    body: &str,
    sender: &str,
) -> Reply {
    if inbox["is_active"] != true || c["status"] == "resolved" {
        return Err("Chat closed.".into());
    }
    if !(0..=MAX_SAT).contains(&amount) {
        return Err("Invalid sat amount.".into());
    }
    let agent = string_or(&c["assigned_agent"], s(&inbox["agent"]));
    let share = if kind == "message" && !agent.is_empty() {
        amount * i(&inbox["split"]) / 100
    } else {
        0
    };
    Ok(
        json!({"id":host::id("bill"),"wallet":inbox["wallet"],"conversation_id":c["id"],"kind":kind,"amount":amount,"body":body,"sender":sender,"hash":"","invoice":"","state":"new","agent":agent,"share":share,"created_at":host::now()}),
    )
}
fn issue(mut bill: Value, meta: Option<&str>) -> Reply {
    let id = s(&bill["id"]).to_owned();
    let recent = host::page(
        "charges",
        json!({"filters":{"conversation_id":bill["conversation_id"]},"sortBy":"created_at","descending":true,"limit":12}),
    )?;
    if recent.rows.len() >= 12 && i(&recent.rows[11]["created_at"]) + 60 > host::now() as i64 {
        return Err("Wait a minute before requesting another invoice.".into());
    }
    host::set("charges", &bill)?;
    let (hash, pr, _) = host::invoice(&id, i(&bill["amount"]) as u64, meta, "Support chat")?;
    merge(
        &mut bill,
        json!({"hash":hash,"invoice":pr,"state":"pending"}),
    );
    host::set("charges", &bill)?;
    Ok(json!({"id":id,"invoice":pr,"amount":bill["amount"],"kind":bill["kind"]}))
}
fn row(table: &str, id: &str) -> Reply {
    let x = host::get(table, id)?;
    if x.is_null() {
        Err("Record not found.".into())
    } else {
        Ok(x)
    }
}
fn thread(id: &str) -> Result<(Value, Value), String> {
    let c = row("conversations", id)?;
    let inbox = row("inboxes", s(&c["inbox_id"]))?;
    Ok((inbox, c))
}
pub fn charge(r: &Value) -> Reply {
    let (inbox, c) = thread(s(&r["conversationId"]))?;
    let amount = r["amount"]
        .as_i64()
        .filter(|x| (1..=MAX_SAT).contains(x))
        .ok_or("Invalid amount.")?;
    let kind = match s(&r["kind"]) {
        "tip" if inbox["tips"] == true => "tip",
        "credit" if inbox["topup"] == true => "credit",
        _ => return Err("This payment option is disabled.".into()),
    };
    if kind == "credit" {
        balance(s(&c["id"]))?;
    }
    let bill = charge_row(&inbox, &c, kind, amount, "", s(&c["visitor_name"]))?;
    Ok(json!({"payment":issue(bill,None)?}))
}
fn msat_amount(v: &Value) -> Result<i64, String> {
    let n = if let Some(n) = v.as_i64() {
        n
    } else {
        s(v).parse::<i64>().map_err(|_| "Invalid amount.")?
    };
    if n % 1000 != 0 || !(1_000..=MAX_SAT * 1000).contains(&n) {
        return Err("Use whole satoshis within the advertised range.".into());
    }
    Ok(n / 1000)
}
fn lnurl_inner(r: &Value, callback: bool) -> Reply {
    let id = s(&r["fundId"]);
    let link = row("funding", id)?;
    let (inbox, c) = thread(s(&link["conversation_id"]))?;
    if inbox["topup"] != true || inbox["is_active"] != true || c["status"] == "resolved" {
        return Err("Funding unavailable.".into());
    }
    if !callback {
        return Ok(
            json!({"tag":"payRequest","minSendable":1000,"maxSendable":MAX_SAT*1000,"metadata":META,"callback":format!("{}/api/v1/ext/supportchat/lnurl/cb/{id}",s(&inbox["origin"]))}),
        );
    }
    let bill = charge_row(&inbox, &c, "credit", msat_amount(&r["amount"])?, "", "")?;
    Ok(json!({"pr":issue(bill,Some(META))?["invoice"],"routes":[]}))
}
pub fn lnurl(input: &str, callback: bool) -> String {
    let r = serde_json::from_str(input).unwrap_or(Value::Null);
    let b = lnurl_inner(&r, callback)
        .unwrap_or_else(|reason| json!({"status":"ERROR","reason":reason}));
    json!({"status":200,"body":b,"headers":{"Cache-Control":"no-store"}}).to_string()
}

fn balance(id: &str) -> Reply {
    let mut bal = host::get("balances", id)?;
    if bal.is_null() {
        let fid = host::id("fund");
        bal = json!({"id":id,"credit":0,"fund_id":fid});
        host::transaction(|tx| {
            let existing = host::get_in("balances", id, Some(tx.into()))?;
            if !existing.is_null() {
                bal = existing;
                return Ok(());
            }
            host::set_in(
                "funding",
                &json!({"id":fid,"conversation_id":id}),
                Some(tx.into()),
            )?;
            host::set_in("balances", &bal, Some(tx.into()))
        })?;
    }
    Ok(bal)
}
pub fn snapshot(inbox: &Value, c: &Value) -> Reply {
    let id = s(&c["id"]);
    let bal = if inbox["topup"] == true {
        balance(id)?
    } else {
        host::get("balances", id)?
    };
    let fund = if inbox["topup"] == true && c["status"] != "resolved" {
        format!(
            "{}/api/v1/ext/supportchat/lnurl/{}",
            s(&inbox["origin"]),
            s(&bal["fund_id"])
        )
    } else {
        String::new()
    };
    let pending=host::page("charges",json!({"filters":{"conversation_id":id,"state":"pending"},"sortBy":"created_at","descending":true,"limit":10}))?.rows;
    let payments:Vec<_>=pending.iter().filter(|p|p["kind"]!="credit"||p["sender"]!="").map(|p|json!({"id":p["id"],"amount":p["amount"],"invoice":p["invoice"],"kind":p["kind"],"createdAt":p["created_at"]})).collect();
    Ok(json!({"credit":i(&bal["credit"]),"fundUrl":fund,"pending":payments}))
}
pub fn replay(c: &Value, body: &str, name: &str, r: &Value) -> Result<Option<Value>, String> {
    let Some(key) = r.get("requestId") else {
        return Ok(None);
    };
    let id = s(key);
    if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Use a unique 32-digit hex request ID.".into());
    }
    let prior = host::get("debits", id)?;
    if prior.is_null() {
        return Ok(None);
    }
    if prior["conversation_id"] != c["id"] {
        return Err("Request ID already used.".into());
    }
    let message = row("messages", s(&prior["message_id"]))?;
    if message["body"] != body || message["sender_name"] != name {
        return Err("Request ID already used.".into());
    }
    Ok(Some(
        json!({"conversation":v::conversation(c),"message":v::message(&message,false)}),
    ))
}

pub fn visitor(inbox: &Value, c: &Value, body: &str, name: &str, amount: i64, r: &Value) -> Reply {
    let bill = charge_row(inbox, c, "message", amount, body, name)?;
    let mut data = json!({"conversation":v::conversation(c),"inbox":v::inbox(inbox)});
    if amount > 0 && i(&host::get("balances", s(&c["id"]))?["credit"]) < amount {
        if r.get("requestId").is_some() {
            return Err("Credit changed. Check the balance before sending.".into());
        }
        data["payment"] = issue(bill, None)?;
    } else {
        if amount > 0
            && (r["maxDebit"].as_i64().unwrap_or(0) < amount || r.get("requestId").is_none())
        {
            return Err("Confirm the current credit cost before sending.".into());
        }
        data["message"] = deliver(&bill, false, r["requestId"].as_str())?;
    }
    Ok(data)
}
fn paid(b: &Value, status: &wit::InvoiceStatusResponse) -> bool {
    b["state"] == "pending"
        && !s(&b["hash"]).is_empty()
        && (1..=MAX_SAT).contains(&i(&b["amount"]))
        && status.paid
        && !status.pending
        && !status.failed
        && status.amount_msat == i(&b["amount"]) * 1000
}
fn settle(b: &Value) -> Result<bool, String> {
    if b["state"] != "pending" {
        return Ok(false);
    }
    let status = host::status(s(&b["hash"]), s(&b["id"]));
    if paid(b, &status) {
        deliver(b, true, None)?;
        return Ok(true);
    }
    if status.failed && !status.paid && !status.pending {
        let mut failed = b.clone();
        failed["state"] = "failed".into();
        host::set("charges", &failed)?;
    }
    Ok(false)
}
pub fn record_payment(evt: &Value) -> Reply {
    let b = row("charges", s(&evt["extra"]["source_id"]))?;
    if evt["extension"] != "supportchat"
        || evt["status"] != "success"
        || evt["pending"] != false
        || evt["walletId"] != b["wallet"]
        || evt["paymentHash"] != b["hash"]
        || evt["amount"] != i(&b["amount"]) * 1000
    {
        return Err("Invoice binding mismatch.".into());
    }
    Ok(json!({"credited":settle(&b)?}))
}
pub fn reconcile(r: &Value) -> Reply {
    let id = s(&r["conversationId"]);
    let (inbox, c) = thread(id)?;
    // An older invoice can always be reconciled directly by its payment hash.
    // Bind the lookup to the current bearer thread before calling invoice-status.
    let mut filters = json!({"conversation_id":id,"state":"pending"});
    if let Some(h) = r.get("paymentHash") {
        let hash = s(h).trim();
        if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Expected a 64-digit payment hash.".into());
        }
        filters["hash"] = hash.to_ascii_lowercase().into();
    }
    let pending = host::page(
        "charges",
        json!({"filters":filters,"sortBy":"created_at","descending":true,"limit":10}),
    )?
    .rows;
    let mut count = 0;
    for b in pending {
        if settle(&b)? {
            count += 1
        }
    }
    Ok(json!({"credited":count,"billing":snapshot(&inbox,&c)?}))
}
fn delta(credit: i64, b: &Value, invoice: bool) -> Result<i64, String> {
    let change = match (s(&b["kind"]), invoice) {
        ("credit", true) => i(&b["amount"]),
        ("message", false) => -i(&b["amount"]),
        ("message" | "tip", true) => 0,
        _ => return Err("Invalid billing operation.".into()),
    };
    credit
        .checked_add(change)
        .filter(|n| *n >= 0)
        .ok_or("Insufficient or invalid credit.".into())
}
// Claim the receipt, change balance, append the paid message and reserve the
// agent share together. No network calls are made while the transaction is open.
fn deliver(b: &Value, invoice: bool, request_id: Option<&str>) -> Reply {
    let id = s(&b["conversation_id"]);
    let (inbox, mut c) = thread(id)?;
    let now = host::now();
    let msg = json!({"id":b["id"],"conversation_id":id,"inbox_id":c["inbox_id"],"sender_type":"visitor","sender_name":b["sender"],"body":if b["kind"]=="tip"{format!("Tip · {} sats",b["amount"])}else{s(&b["body"]).to_string()},"created_at":now});
    let share = json!({"id":b["id"],"conversation_id":id,"agent":b["agent"],"wallet":b["wallet"],"amount":b["share"],"state":"reserved","hash":"","created_at":now});
    host::transaction(|tx| {
        let token = || Some(tx.to_owned());
        if let Some(key) = request_id {
            if !host::get_in("debits", key, token())?.is_null() {
                return Err("Request ID already used.".into());
            }
            host::set_in(
                "debits",
                &json!({"id":key,"conversation_id":id,"message_id":b["id"]}),
                token(),
            )?;
        }
        if invoice {
            if host::get_in("charges", s(&b["id"]), token())? != *b {
                return Err("Receipt changed.".into());
            }
            let mut closed = b.clone();
            merge(&mut closed, json!({"state":"paid","invoice":"","body":""}));
            host::set_in("charges", &closed, token())?;
        }
        if b["kind"] == "credit" || (!invoice && i(&b["amount"]) > 0) {
            let mut balance = host::get_in("balances", id, token())?;
            if balance.is_null() {
                return Err("Missing credit balance.".into());
            }
            balance["credit"] = delta(i(&balance["credit"]), b, invoice)?.into();
            host::set_in("balances", &balance, token())?;
        }
        if b["kind"] != "credit" {
            merge(
                &mut c,
                json!({"visible":true,"last_message_at":now,"updated_at":now}),
            );
            host::set_in("conversations", &c, token())?;
            host::set_in("messages", &msg, token())?;
            if !s(&inbox["reminder"]).is_empty() {
                host::set_in(
                    "reminders",
                    &json!({"id":id,"inbox_id":c["inbox_id"],"created_at":now,"sent_at":0,"due":now+900}),
                    token(),
                )?;
            }
        }
        if i(&b["share"]) > 0 {
            host::set_in("splits", &share, token())?;
        }
        Ok(())
    })?;
    if b["kind"] == "credit" {
        publish(&c, "credit.changed");
        Ok(Value::Null)
    } else {
        publish(&c, "message.created");
        Ok(v::message(&msg, false))
    }
}
pub fn remind(_: &Value) -> Reply {
    let now = host::now() as i64;
    let rows = host::page("reminders", json!({"sortBy":"due","limit":10}))?.rows;
    let mut sent = 0;
    for mut job in rows {
        if i(&job["due"]) > now {
            break;
        }
        let id = s(&job["id"]).to_owned();
        let (inbox, c) = thread(&id)?;
        let channel = s(&inbox["reminder"]);
        if channel.is_empty()
            || c["status"] == "resolved"
            || i(&c["agent_last_read_at"]) >= i(&job["created_at"])
        {
            host::delete("reminders", &id)?;
        } else if i(&c["snoozed_until"]) > now {
            job["due"] = c["snoozed_until"].clone();
            host::set("reminders", &job)?;
        } else {
            // Reserve the next interval before dispatch, including on traps.
            job["sent_at"] = now.into();
            job["due"] = (now + 3600).into();
            host::set("reminders", &job)?;
            wit::notifications_send_user_notification(&wit::NotificationRequest {
                type_: channel.into(),
                message: format!(
                    "Unread conversation in {}. Open Support Chat to respond.",
                    s(&inbox["name"])
                ),
            });
            sent += 1;
        }
    }
    Ok(json!({"queued":sent}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unicode_and_partial_satoshis() {
        assert_eq!(price("🙂А", 500), Ok(1));
        assert_eq!(price("abc", 500), Ok(2));
        assert_eq!(price("hello", 0), Ok(0));
        assert!(price("x", -1).is_err());
    }
    #[test]
    fn fiat_prices_require_a_positive_bounded_quote() {
        assert_eq!(fiat(3, 5, 1110.), Ok(17));
        for n in [0., -1., f64::NAN, f64::INFINITY, 1e15] {
            assert!(fiat(3, 5, n).is_err());
        }
    }
    #[test]
    fn amount_is_whole_sats_and_bounded() {
        for value in [
            json!("-1000"),
            json!("1100"),
            json!(0),
            json!(1_000_001_000),
            json!(1000.5),
        ] {
            assert!(msat_amount(&value).is_err());
        }
        assert_eq!(msat_amount(&json!("1000")), Ok(1));
        assert_eq!(msat_amount(&json!(1000000000)), Ok(MAX_SAT));
    }
    #[test]
    fn no_replay_or_unconfirmed_invoice() {
        let mut b = json!({"amount":10,"state":"pending","hash":"h"});
        let mut status = wit::InvoiceStatusResponse {
            paid: true,
            failed: false,
            pending: false,
            amount_msat: 10_000,
        };
        assert!(paid(&b, &status));
        status.pending = true;
        assert!(!paid(&b, &status));
        status.pending = false;
        status.failed = true;
        assert!(!paid(&b, &status));
        status.failed = false;
        status.amount_msat = 9999;
        assert!(!paid(&b, &status));
        status.amount_msat = 10_000;
        b["state"] = "paid".into();
        assert!(!paid(&b, &status));
    }
    #[test]
    fn credit_only_from_receipt() {
        let credit = json!({"kind":"credit","amount":7});
        let msg = json!({"kind":"message","amount":5});
        let tip = json!({"kind":"tip","amount":4});
        assert_eq!(delta(0, &credit, true), Ok(7));
        assert!(delta(0, &credit, false).is_err());
        assert_eq!(delta(7, &msg, false), Ok(2));
        assert!(delta(2, &msg, false).is_err());
        assert!(delta(i64::MAX, &credit, true).is_err());
        assert_eq!(delta(7, &msg, true), Ok(7));
        assert_eq!(delta(7, &tip, true), Ok(7));
    }
    #[test]
    fn reject_untrusted_addresses() {
        for input in [
            "https://bad.example",
            "a@b@c.xyz",
            "a@example.com:8080",
            "a@localhost",
            "a@b.com/path",
        ] {
            assert!(address(&json!(input)).is_err())
        }
        assert!(address(&json!("agent@example.com")).is_ok());
        assert!(!valid_origin("https://example.com@attacker.com"));
        assert!(!valid_origin("https://example.com?q=evil"));
        assert!(valid_origin("https://example.com:8443"));
    }
}
