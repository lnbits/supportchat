use crate::lnbits::extension::host as wit;
use serde_json::{json, Value};

pub fn now() -> u64 {
    wit::now().timestamp
}

pub fn id(prefix: &str) -> String {
    wit::random_id(&wit::RandomIdRequest {
        prefix: prefix.into(),
    })
    .id
}

pub fn log(message: &str, level: &str) {
    wit::log(&wit::LogRequest {
        level: level.into(),
        message: message.into(),
    });
}

pub fn get(table: &str, id: &str) -> Result<Value, String> {
    get_in(table, id, None)
}
pub fn get_in(table: &str, id: &str, tx_id: Option<String>) -> Result<Value, String> {
    let r = wit::storage_get(&wit::StorageGetRequest {
        table: table.into(),
        tx_id,
        id: id.into(),
    });
    match r.data_json {
        None => Ok(Value::Null),
        Some(s) => serde_json::from_str(&s).map_err(|_| "Invalid stored row.".into()),
    }
}

pub fn set(table: &str, row: &Value) -> Result<(), String> {
    set_in(table, row, None)
}
pub fn set_in(table: &str, row: &Value, tx_id: Option<String>) -> Result<(), String> {
    let r = wit::storage_set(&wit::StorageSetRequest {
        table: table.into(),
        tx_id,
        data_json: row.to_string(),
    });
    if r.ok {
        Ok(())
    } else {
        Err("Could not save row.".into())
    }
}

pub fn delete(table: &str, id: &str) -> Result<(), String> {
    let r = wit::storage_delete(&wit::StorageDeleteRequest {
        tx_id: None,
        table: table.into(),
        id: id.into(),
    });
    if r.ok {
        Ok(())
    } else {
        Err("Could not delete row.".into())
    }
}

pub struct Page {
    pub rows: Vec<Value>,
    pub total: u64,
}

pub fn page(table: &str, options: Value) -> Result<Page, String> {
    let r = wit::storage_get_paginated(&wit::StoragePaginatedRequest {
        tx_id: None,
        table: table.into(),
        filters_json: options
            .get("filters")
            .map(Value::to_string)
            .unwrap_or_else(|| "{}".into()),
        search: options["search"].as_str().unwrap_or_default().into(),
        search_fields: options["searchFields"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(String::from)
            .collect(),
        sort_by: options["sortBy"].as_str().unwrap_or_default().into(),
        descending: options["descending"] == true,
        limit: options["limit"].as_u64().unwrap_or(25) as u32,
        offset: options["offset"].as_u64().unwrap_or(0) as u32,
    });
    Ok(Page {
        rows: serde_json::from_str(&r.rows_json).map_err(|_| "Invalid stored rows.")?,
        total: r.total,
    })
}

pub fn publish(channel: &str, data: Value) {
    wit::websocket_publish(&wit::WebsocketPublishRequest {
        item_id: channel.into(),
        data_json: data.to_string(),
    });
}

pub fn transaction<T>(op: impl FnOnce(&str) -> Result<T, String>) -> Result<T, String> {
    let tx = wit::storage_start_transaction();
    match op(&tx.tx_id) {
        Ok(value) if wit::storage_commit_transaction(&tx).ok => Ok(value),
        Ok(_) => Err("Storage commit failed.".into()),
        Err(error) => {
            wit::storage_rollback_transaction(&tx);
            Err(error)
        }
    }
}

pub fn wallets() -> Vec<Value> {
    wit::list_user_wallets(&wit::WalletsRequest { wallet_type: None })
        .wallets
        .into_iter()
        .filter(|w| w.receiving_ready && matches!(w.wallet_type.as_str(), "lightning"))
        .map(|w| json!({"value":w.id,"label":w.name}))
        .collect()
}

pub fn invoice(
    source: &str,
    amount: u64,
    metadata: Option<&str>,
    memo: &str,
) -> Result<(String, String, u64), String> {
    let inv = wit::create_invoice_public(&wit::InvoicePublicRequest {
        source_id: source.into(),
        amount: amount as f64,
        currency: "sat".into(),
        memo: memo.into(),
        extra: vec![],
        description_hash: None,
        unhashed_description: metadata.map(|s| s.bytes().map(|b| format!("{b:02x}")).collect()),
    });
    let request = lightning::Bolt11Request {
        bolt11: inv.payment_request,
    };
    if lightning::invoice_payment_hash(&request).payment_hash != inv.payment_hash {
        return Err("Invoice hash mismatch.".into());
    }
    let msat = lightning::invoice_amount_msat(&request)
        .amount_msat
        .filter(|n| *n > 0 && *n <= i64::MAX as u64)
        .ok_or("Missing invoice amount.")?;
    if Some(msat) != amount.checked_mul(1000) {
        return Err("Invoice amount mismatch.".into());
    }
    Ok((inv.payment_hash, request.bolt11, msat))
}

pub fn status(hash: &str, source: &str) -> wit::InvoiceStatusResponse {
    wit::invoice_status(&wit::InvoiceStatusRequest {
        payment_hash: hash.into(),
        source_id: source.into(),
    })
}

pub fn ensure_job(handler: &str, cron: &str) -> Result<(), String> {
    use crate::lnbits::extension::scheduler as jobs;
    let list = jobs::list_schedules(&jobs::ListRequest {
        scope: "user".into(),
        limit: 100,
        offset: 0,
    });
    let jobs: Vec<Value> =
        serde_json::from_str(&list.schedules_json).map_err(|_| "Invalid schedule list.")?;
    if let Some(job) = jobs.iter().find(|j| j["handler"] == handler) {
        if job["enabled"] != true {
            return Err("Enable the paused chat schedule first.".into());
        }
        return Ok(());
    }
    jobs::set_schedule(&jobs::Settings {
        id: None,
        handler: handler.into(),
        cron_expression: cron.into(),
        timezone: "UTC".into(),
        payload_json: "{}".into(),
        enabled: true,
        scope: "user".into(),
    });
    Ok(())
}

use crate::lnbits::extension::utils_lightning as lightning;
