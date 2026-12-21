// Only the user schedule can dispatch. An interruption after committing a
// hash always leaves a review item, even if the payment never left the host.
use crate::{
    host,
    input::*,
    lnbits::extension::{host as wit, utils_lightning as lightning},
    Reply,
};
use serde_json::{json, Value};

pub fn payouts(_: &Value) -> Reply {
    let queue = host::page(
        "splits",
        json!({"filters":{"state":"reserved"},"sortBy":"created_at","limit":3}),
    )?;
    for split in &queue.rows {
        payout(split.clone())?;
    }
    Ok(json!({"processed":queue.rows.len()}))
}

pub fn recover_split(r: &Value) -> Reply {
    let mut split = host::get("splits", &required(&r["splitId"], "splitId", 128)?)?;
    if split["state"] != "review" || s(&split["hash"]).is_empty() {
        return Err("Select an uncertain payment with a recorded hash.".into());
    }
    // A refresh by hash loses direction. Match the exact outgoing record,
    // including the share-specific memo, rather than a possible incoming copy.
    let mut query = wit::ListPaymentsRequest {
        wallet_id: s(&split["wallet"]).into(),
        limit: Some(100),
        cursor: None,
        from: Some(i(&split["created_at"]) as u32),
        to: None,
        direction: Some("outgoing".into()),
        tag: Some("supportchat".into()),
        status: Some("success".into()),
    };
    for _ in 0..5 {
        let page = wit::list_payments(&query);
        if page.items.iter().any(|item| matches_payment(&split, item)) {
            split["state"] = "paid".into();
            host::set("splits", &split)?;
            return Ok(json!({"paid":true}));
        }
        query.cursor = page.next_cursor;
        if query.cursor.is_none() {
            break;
        }
    }
    Ok(json!({"paid":false}))
}

fn memo(split: &Value) -> String {
    format!("Support share {}", s(&split["id"]))
}

fn matches_payment(split: &Value, p: &wit::WalletPaymentSummary) -> bool {
    p.payment_hash == s(&split["hash"])
        && p.amount_msat == -i(&split["amount"]) * 1000
        && p.status == "success"
        && p.memo.as_deref() == Some(memo(split).as_str())
        && p.tag.as_deref() == Some("supportchat")
}

fn payout(mut split: Value) -> Result<(), String> {
    let sats = i(&split["amount"]) as u64;
    let wallet_id = s(&split["wallet"]).to_owned();
    // A stale queue page must never clear a prior dispatch hash or turn a
    // paid transfer back into a new quote. Claim before contacting the agent.
    let reserved = host::transaction(|tx| {
        if split["state"] != "reserved"
            || split["hash"] != ""
            || host::get_in("splits", s(&split["id"]), Some(tx.into()))? != split
        {
            return Ok(false);
        }
        split["state"] = "review".into();
        host::set_in("splits", &split, Some(tx.into()))?;
        Ok(true)
    })?;
    if !reserved {
        return Ok(());
    }
    let quote = wit::pay_lnurl(&wit::LnurlRequest {
        wallet_id: wallet_id.clone(),
        lnurl: s(&split["agent"]).into(),
        amount: sats as f64,
        currency: "sat".into(),
        comment: None,
        description: memo(&split),
        max_sat: Some(sats),
        extra: vec![],
        fetch_only: true,
    });
    let Some(bolt11) = quote.payment_request.filter(|_| quote.ok) else {
        return Ok(());
    };
    let invoice = lightning::Bolt11Request { bolt11 };
    if lightning::invoice_amount_msat(&invoice).amount_msat != Some(sats * 1000) {
        return Ok(());
    }
    let hash = lightning::invoice_payment_hash(&invoice).payment_hash;
    let claimed = host::transaction(|tx| {
        let token = || Some(tx.to_owned());
        if host::get_in("splits", s(&split["id"]), token())? != split
            || !host::get_in("dispatches", &hash, token())?.is_null()
        {
            return Ok(false);
        }
        split["hash"] = json!(hash);
        host::set_in(
            "dispatches",
            &json!({"id":hash,"split_id":split["id"]}),
            token(),
        )?;
        host::set_in("splits", &split, token())?;
        Ok(true)
    })?;
    if !claimed {
        return Ok(());
    }
    let result = wit::pay_invoice(&wit::PayInvoiceRequest {
        wallet_id,
        payment_request: invoice.bolt11,
        max_sat: Some(sats),
        description: memo(&split),
        extra: vec![("share".into(), s(&split["id"]).into())],
    });
    if result.ok
        && result.success
        && !result.pending
        && result.amount_msat == sats * 1000
        && result.payment_hash.as_deref() == Some(&hash)
        && result.status.as_deref() == Some("success")
    {
        split["state"] = "paid".into();
        host::set("splits", &split)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recovery_needs_exact_outgoing_payment() {
        let split = json!({"id":"b","hash":"expected","amount":7});
        let mut item = wit::WalletPaymentSummary {
            payment_hash: "expected".into(),
            amount_msat: -7000,
            fee_msat: 10,
            status: "success".into(),
            timestamp: 1,
            memo: Some(memo(&split)),
            tag: Some("supportchat".into()),
        };
        assert!(matches_payment(&split, &item));
        item.amount_msat = 7000;
        assert!(!matches_payment(&split, &item));
        item.amount_msat = -7000;
        item.memo = None;
        assert!(!matches_payment(&split, &item));
        item.memo = Some(memo(&split));
        item.payment_hash = "different".into();
        assert!(!matches_payment(&split, &item));
        item.payment_hash = "expected".into();
        item.status = "pending".into();
        assert!(!matches_payment(&split, &item));
    }
}
