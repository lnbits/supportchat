// The ticket owner grants a separate, revocable capability for exactly one
// conversation. Never return the visitor's bearer ID to a delegated agent.
use crate::{api, host, input::*, lnbits::extension::utils_lightning as lightning, Reply};
use serde_json::{json, Value};

pub fn agent_grant(r: &Value) -> Reply {
    let id = required(&r["conversationId"], "conversationId", 128)?;
    let mut c = host::get("conversations", &id)?;
    if c["visible"] != true {
        return Err("Conversation unavailable.".into());
    }
    let permission = s(&r["permission"]);
    if permission == "revoke" {
        c["access_id"] = "".into();
        host::set("conversations", &c)?;
        return Ok(json!({"revoked":true}));
    }
    if c["status"] == "resolved" || !matches!(permission, "read" | "reply") {
        return Err("Select read or reply access on an open ticket.".into());
    }
    let key =
        lightning::random_secret_and_hash(lightning::RandomSecretAndHashRequest { length: 32 });
    let access_id = host::id("access");
    let expires = host::now() + 86400;
    let grant = json!({"id":access_id,"conversation_id":id,"digest":key.hash,"permission":permission,"expires":expires});
    c["access_id"] = json!(access_id);
    host::transaction(|tx| {
        host::set_in("agent_grants", &grant, Some(tx.into()))?;
        host::set_in("conversations", &c, Some(tx.into()))
    })?;
    Ok(json!({"code":format!("{access_id}.{}",key.secret),"expires":expires}))
}

pub fn agent_chat(r: &Value) -> Reply {
    let denied = "Invalid or expired agent access.";
    let id = required(&r["accessId"], "accessId", 128)?;
    let key = s(&r["secret"]);
    let grant = host::get("agent_grants", &id)?;
    if grant.is_null()
        || i(&grant["expires"]) <= host::now() as i64
        || key.len() != 64
        || !key.bytes().all(|b| b.is_ascii_hexdigit())
        || !lightning::verify_preimage(&lightning::PreimageRequest {
            preimage: key.into(),
            payment_hash: s(&grant["digest"]).into(),
        })
        .valid
    {
        return Err(denied.into());
    }
    let ticket = s(&grant["conversation_id"]);
    let c = host::get("conversations", ticket)?;
    let inbox = host::get("inboxes", s(&c["inbox_id"]))?;
    if c["access_id"] != id || c["status"] == "resolved" || inbox["is_active"] != true {
        return Err(denied.into());
    }
    let reply = grant["permission"] == "reply";
    if let Some(body) = r.get("body") {
        if !reply {
            return Err("Read-only agent access.".into());
        }
        api::reply_conversation(&json!({"conversationId":ticket,"body":body,"name":"Support"}))?;
    }
    let page = host::page(
        "messages",
        json!({"filters":{"conversation_id":ticket},"sortBy":"created_at","descending":true,"limit":100}),
    )?;
    let messages: Vec<_> = page
        .rows
        .iter()
        .rev()
        .map(
            |m| json!({"body":m["body"],"senderType":m["sender_type"],"createdAt":m["created_at"]}),
        )
        .collect();
    Ok(json!({"canReply":reply,"messages":messages}))
}
