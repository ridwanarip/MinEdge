use std::collections::BTreeMap;
use std::io::{ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::thread;
use std::time::Duration;

use crate::config_io::{config_from_json_value, config_to_json};
use crate::contract::validate_contract;
use crate::frr::audit_frr_config;
use crate::json::{parse_json, to_json_string, JsonValue};
use crate::transaction::{CommitResult, CommitStatus, TransactionManager};

const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_BODY_BYTES: usize = 1024 * 1024;
const YANG_JSON_CT: &str = "application/yang-data+json; charset=utf-8";

#[derive(Debug, Clone)]
pub struct HttpRequest {
    pub method: String,
    pub path: String,
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct HttpResponse {
    pub status: u16,
    pub reason: &'static str,
    pub content_type: &'static str,
    pub body: String,
}

impl HttpResponse {
    fn json(status: u16, reason: &'static str, value: &JsonValue) -> Self {
        Self {
            status,
            reason,
            content_type: YANG_JSON_CT,
            body: to_json_string(value),
        }
    }

    fn restconf_error(
        status: u16,
        reason: &'static str,
        error_type: &str,
        error_tag: &str,
        message: &str,
    ) -> Self {
        let mut err = BTreeMap::new();
        err.insert("error-type".to_string(), JsonValue::Str(error_type.to_string()));
        err.insert("error-tag".to_string(), JsonValue::Str(error_tag.to_string()));
        err.insert("error-message".to_string(), JsonValue::Str(message.to_string()));

        let mut wrap = BTreeMap::new();
        wrap.insert("error".to_string(), JsonValue::Array(vec![JsonValue::Object(err)]));

        let mut root = BTreeMap::new();
        root.insert("ietf-restconf:errors".to_string(), JsonValue::Object(wrap));

        Self::json(status, reason, &JsonValue::Object(root))
    }

    pub fn to_http_bytes(&self) -> Vec<u8> {
        let head = format!(
            "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
            self.status,
            self.reason,
            self.content_type,
            self.body.len()
        );
        let mut out = Vec::with_capacity(head.len() + self.body.len());
        out.extend_from_slice(head.as_bytes());
        out.extend_from_slice(self.body.as_bytes());
        out
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn check_auth(req: &HttpRequest, required_token: Option<&str>) -> bool {
    let Some(expected) = required_token else {
        return true;
    };
    let Some(header) = req.headers.get("authorization") else {
        return false;
    };
    let Some(provided) = header.strip_prefix("Bearer ") else {
        return false;
    };
    constant_time_eq(provided.trim().as_bytes(), expected.as_bytes())
}

fn commit_status_str(status: CommitStatus) -> &'static str {
    match status {
        CommitStatus::Committed => "committed",
        CommitStatus::AwaitingConfirm => "awaiting-confirm",
        CommitStatus::Rejected => "rejected",
        CommitStatus::Conflict => "conflict",
        CommitStatus::RolledBack => "rolled-back",
        CommitStatus::Confirmed => "confirmed",
    }
}

fn commit_result_response(res: CommitResult) -> HttpResponse {
    let (status, reason) = match res.status {
        CommitStatus::Committed | CommitStatus::Confirmed | CommitStatus::AwaitingConfirm => {
            (200, "OK")
        }
        CommitStatus::RolledBack if res.ok => (200, "OK"),
        CommitStatus::Conflict => (409, "Conflict"),
        CommitStatus::Rejected | CommitStatus::RolledBack => (400, "Bad Request"),
    };

    let mut inner = BTreeMap::new();
    inner.insert("ok".to_string(), JsonValue::Bool(res.ok));
    inner.insert("tx-id".to_string(), JsonValue::Str(res.tx_id));
    inner.insert(
        "status".to_string(),
        JsonValue::Str(commit_status_str(res.status).to_string()),
    );
    inner.insert(
        "errors".to_string(),
        JsonValue::Array(res.errors.into_iter().map(JsonValue::Str).collect()),
    );
    inner.insert(
        "deadline-ts".to_string(),
        match res.deadline_ts {
            Some(ts) => JsonValue::Number(ts),
            None => JsonValue::Null,
        },
    );

    let mut root = BTreeMap::new();
    root.insert("ietf-netconf:output".to_string(), JsonValue::Object(inner));
    HttpResponse::json(status, reason, &JsonValue::Object(root))
}

fn parse_rpc_input(body: &[u8]) -> Result<BTreeMap<String, JsonValue>, String> {
    if body.iter().all(|b| b.is_ascii_whitespace()) {
        return Ok(BTreeMap::new());
    }
    let text = std::str::from_utf8(body).map_err(|e| format!("Body bukan UTF-8 valid: {e}"))?;
    let parsed = parse_json(text)?;
    let root = parsed
        .as_object()
        .ok_or_else(|| "Body RPC harus berupa objek JSON.".to_string())?;
    if let Some(input) = root.get("input").or_else(|| root.get("ietf-netconf:input")) {
        return input
            .as_object()
            .cloned()
            .ok_or_else(|| "Field 'input' harus berupa objek JSON.".to_string());
    }
    Ok(root.clone())
}

fn extract_operator(req: &HttpRequest, input: &BTreeMap<String, JsonValue>) -> String {
    if let Some(op) = input.get("operator").and_then(JsonValue::as_str) {
        let trimmed = op.trim();
        if !trimmed.is_empty() {
            return trimmed.chars().take(64).collect();
        }
    }
    if let Some(op) = req.headers.get("x-minedge-operator") {
        let trimmed = op.trim();
        if !trimmed.is_empty() {
            return trimmed.chars().take(64).collect();
        }
    }
    "restconf".to_string()
}

fn tx_status_json(txm: &TransactionManager) -> JsonValue {
    let mut root = BTreeMap::new();
    let pending_json = match txm.pending_info() {
        Some(p) => {
            let mut m = BTreeMap::new();
            m.insert("tx-id".to_string(), JsonValue::Str(p.tx_id));
            m.insert("operator".to_string(), JsonValue::Str(p.operator));
            m.insert("deadline-ts".to_string(), JsonValue::Number(p.deadline_ts));
            m.insert("remaining-sec".to_string(), JsonValue::Number(p.remaining_sec));
            m.insert(
                "persist-id-required".to_string(),
                JsonValue::Bool(p.persist_id.is_some()),
            );
            JsonValue::Object(m)
        }
        None => JsonValue::Null,
    };
    root.insert("pending-confirm".to_string(), pending_json);
    root.insert(
        "audit-entries".to_string(),
        JsonValue::Number(txm.audit_log.len() as f64),
    );
    let mut wrap = BTreeMap::new();
    wrap.insert("minedge-services:tx-status".to_string(), JsonValue::Object(root));
    JsonValue::Object(wrap)
}

fn audit_log_json(txm: &TransactionManager) -> JsonValue {
    let items: Vec<JsonValue> = txm
        .audit_log
        .iter()
        .map(|entry| {
            let mut m = BTreeMap::new();
            m.insert("tx-id".to_string(), JsonValue::Str(entry.tx_id.clone()));
            m.insert("operator".to_string(), JsonValue::Str(entry.operator.clone()));
            m.insert("action".to_string(), JsonValue::Str(entry.action.clone()));
            m.insert("detail".to_string(), JsonValue::Str(entry.detail.clone()));
            m.insert("ts".to_string(), JsonValue::Number(entry.ts));
            JsonValue::Object(m)
        })
        .collect();
    let mut wrap = BTreeMap::new();
    wrap.insert("minedge-services:audit-log".to_string(), JsonValue::Array(items));
    JsonValue::Object(wrap)
}

pub fn handle_request(
    req: &HttpRequest,
    txm: &mut TransactionManager,
    required_token: Option<&str>,
    allow_profil_2: bool,
) -> HttpResponse {
    // Selalu evaluasi timer auto-rollback sebelum memproses request apa pun.
    let _ = txm.rollback_if_expired();

    let clean_path = req.path.split('?').next().unwrap_or("/");

    if clean_path == "/health" {
        if req.method != "GET" {
            return HttpResponse::restconf_error(
                405,
                "Method Not Allowed",
                "protocol",
                "operation-not-supported",
                "Hanya GET yang didukung pada /health.",
            );
        }
        let mut root = BTreeMap::new();
        root.insert("status".to_string(), JsonValue::Str("ok".to_string()));
        root.insert(
            "pending-confirm".to_string(),
            JsonValue::Bool(txm.has_pending_confirm()),
        );
        return HttpResponse::json(200, "OK", &JsonValue::Object(root));
    }

    if !check_auth(req, required_token) {
        return HttpResponse::restconf_error(
            401,
            "Unauthorized",
            "protocol",
            "access-denied",
            "Bearer token tidak valid atau tidak disertakan.",
        );
    }

    match (req.method.as_str(), clean_path) {
        ("GET", "/restconf/data/minedge-services:minedge") => {
            let mut wrap = BTreeMap::new();
            wrap.insert(
                "minedge-services:minedge".to_string(),
                config_to_json(txm.running()),
            );
            HttpResponse::json(200, "OK", &JsonValue::Object(wrap))
        }
        ("GET", "/restconf/data/minedge-services:tx-status") => {
            HttpResponse::json(200, "OK", &tx_status_json(txm))
        }
        ("GET", "/restconf/data/minedge-services:audit-log") => {
            HttpResponse::json(200, "OK", &audit_log_json(txm))
        }
        ("POST", "/restconf/operations/ietf-netconf:validate") => {
            let input = match parse_rpc_input(&req.body) {
                Ok(v) => v,
                Err(err) => {
                    return HttpResponse::restconf_error(
                        400,
                        "Bad Request",
                        "protocol",
                        "malformed-message",
                        &err,
                    );
                }
            };
            let cfg_val = input
                .get("config")
                .or_else(|| input.get("source"))
                .cloned()
                .unwrap_or(JsonValue::Object(input.clone()));
            let cfg = match config_from_json_value(&cfg_val) {
                Ok(c) => c,
                Err(err) => {
                    return HttpResponse::restconf_error(
                        400,
                        "Bad Request",
                        "application",
                        "invalid-value",
                        &err,
                    );
                }
            };
            let mut errors = validate_contract(&cfg, allow_profil_2);
            if let Some(frr_text) = input.get("frr").and_then(JsonValue::as_str) {
                errors.extend(audit_frr_config(frr_text));
            }
            let mut out = BTreeMap::new();
            out.insert("valid".to_string(), JsonValue::Bool(errors.is_empty()));
            out.insert(
                "errors".to_string(),
                JsonValue::Array(errors.iter().cloned().map(JsonValue::Str).collect()),
            );
            let mut wrap = BTreeMap::new();
            wrap.insert("ietf-netconf:output".to_string(), JsonValue::Object(out));
            let (status, reason) = if errors.is_empty() {
                (200, "OK")
            } else {
                (400, "Bad Request")
            };
            HttpResponse::json(status, reason, &JsonValue::Object(wrap))
        }
        ("POST", "/restconf/operations/ietf-netconf:commit") => {
            let input = match parse_rpc_input(&req.body) {
                Ok(v) => v,
                Err(err) => {
                    return HttpResponse::restconf_error(
                        400,
                        "Bad Request",
                        "protocol",
                        "malformed-message",
                        &err,
                    );
                }
            };
            let operator = extract_operator(req, &input);
            let persist_id = input
                .get("persist-id")
                .or_else(|| input.get("persist"))
                .and_then(JsonValue::as_str);

            // Jika tidak ada payload `config`, perlakukan sebagai RPC konfirmasi atas pending commit-confirm.
            let Some(cfg_val) = input.get("config") else {
                if input.contains_key("persist-id") || txm.has_pending_confirm() {
                    let res = txm.confirm_with_persist(&operator, persist_id);
                    return commit_result_response(res);
                }
                return HttpResponse::restconf_error(
                    400,
                    "Bad Request",
                    "application",
                    "missing-element",
                    "Field 'config' wajib untuk commit baru atau 'persist-id' untuk konfirmasi.",
                );
            };

            let cfg = match config_from_json_value(cfg_val) {
                Ok(c) => c,
                Err(err) => {
                    return HttpResponse::restconf_error(
                        400,
                        "Bad Request",
                        "application",
                        "invalid-value",
                        &err,
                    );
                }
            };
            let frr_text = input.get("frr").and_then(JsonValue::as_str);
            let confirmed = input
                .get("confirmed")
                .and_then(JsonValue::as_bool)
                .unwrap_or(false);
            let confirm_timeout = if confirmed {
                let raw = input
                    .get("confirm-timeout")
                    .and_then(JsonValue::as_f64)
                    .unwrap_or(300.0);
                if !(1.0..=86_400.0).contains(&raw) {
                    return HttpResponse::restconf_error(
                        400,
                        "Bad Request",
                        "application",
                        "invalid-value",
                        "confirm-timeout harus berada di rentang 1..=86400 detik.",
                    );
                }
                Some(raw as u64)
            } else {
                None
            };
            let res = txm.commit_with_persist(
                cfg,
                &operator,
                frr_text,
                confirm_timeout,
                if confirmed { persist_id } else { None },
                allow_profil_2,
            );
            commit_result_response(res)
        }
        ("POST", "/restconf/operations/ietf-netconf:cancel-commit") => {
            let input = match parse_rpc_input(&req.body) {
                Ok(v) => v,
                Err(err) => {
                    return HttpResponse::restconf_error(
                        400,
                        "Bad Request",
                        "protocol",
                        "malformed-message",
                        &err,
                    );
                }
            };
            let operator = extract_operator(req, &input);
            let persist_id = input.get("persist-id").and_then(JsonValue::as_str);
            commit_result_response(txm.cancel_commit(&operator, persist_id))
        }
        ("POST", "/restconf/operations/minedge-services:check-rollback") => {
            let rolled = txm.rollback_if_expired();
            let mut root = BTreeMap::new();
            root.insert("rolled-back".to_string(), JsonValue::Bool(rolled.is_some()));
            if let Some(res) = rolled {
                root.insert("tx-id".to_string(), JsonValue::Str(res.tx_id));
            }
            HttpResponse::json(200, "OK", &JsonValue::Object(root))
        }
        _ => HttpResponse::restconf_error(
            404,
            "Not Found",
            "protocol",
            "invalid-value",
            "Resource RESTCONF tidak ditemukan.",
        ),
    }
}

fn read_http_request(stream: &mut TcpStream) -> Result<HttpRequest, HttpResponse> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        match stream.read(&mut chunk) {
            Ok(0) => {
                return Err(HttpResponse::restconf_error(
                    400,
                    "Bad Request",
                    "protocol",
                    "malformed-message",
                    "Koneksi ditutup sebelum header HTTP selesai.",
                ));
            }
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    break pos;
                }
                if buf.len() > MAX_HEADER_BYTES {
                    return Err(HttpResponse::restconf_error(
                        413,
                        "Payload Too Large",
                        "protocol",
                        "resource-denied",
                        "Header HTTP melebihi batas 16 KiB.",
                    ));
                }
            }
            Err(e) => {
                return Err(HttpResponse::restconf_error(
                    400,
                    "Bad Request",
                    "protocol",
                    "malformed-message",
                    &format!("Gagal membaca request HTTP: {e}"),
                ));
            }
        }
    };

    let head_str = std::str::from_utf8(&buf[..header_end]).map_err(|_| {
        HttpResponse::restconf_error(
            400,
            "Bad Request",
            "protocol",
            "malformed-message",
            "Header HTTP bukan UTF-8 valid.",
        )
    })?;
    let mut lines = head_str.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_uppercase();
    let path = parts.next().unwrap_or("").to_string();
    if method.is_empty() || path.is_empty() {
        return Err(HttpResponse::restconf_error(
            400,
            "Bad Request",
            "protocol",
            "malformed-message",
            "Request line HTTP tidak valid.",
        ));
    }

    let mut headers = BTreeMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let content_length = headers
        .get("content-length")
        .map(|s| {
            s.parse::<usize>().map_err(|_| {
                HttpResponse::restconf_error(
                    400,
                    "Bad Request",
                    "protocol",
                    "malformed-message",
                    "Header Content-Length tidak valid.",
                )
            })
        })
        .transpose()?
        .unwrap_or(0);
    if content_length > MAX_BODY_BYTES {
        return Err(HttpResponse::restconf_error(
            413,
            "Payload Too Large",
            "protocol",
            "resource-denied",
            "Body HTTP melebihi batas 1 MiB.",
        ));
    }

    let mut body = buf[header_end + 4..].to_vec();
    while body.len() < content_length {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => body.extend_from_slice(&chunk[..n]),
            Err(e) => {
                return Err(HttpResponse::restconf_error(
                    400,
                    "Bad Request",
                    "protocol",
                    "malformed-message",
                    &format!("Gagal membaca body HTTP: {e}"),
                ));
            }
        }
    }
    body.truncate(content_length);

    Ok(HttpRequest {
        method,
        path,
        headers,
        body,
    })
}

pub fn serve(
    bind: &str,
    txm: &mut TransactionManager,
    required_token: Option<&str>,
    allow_profil_2: bool,
) -> Result<(), String> {
    let addr: SocketAddr = bind
        .parse()
        .map_err(|e| format!("Alamat bind RESTCONF tidak valid '{bind}': {e}"))?;
    if !addr.ip().is_loopback() && required_token.is_none() {
        return Err(
            "Menolak bind non-loopback tanpa bearer token (--token-env wajib diisi demi keamanan)."
                .to_string(),
        );
    }

    let listener =
        TcpListener::bind(addr).map_err(|e| format!("Gagal bind ke {addr}: {e}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Gagal mengaktifkan mode non-blocking: {e}"))?;

    eprintln!("[minedge-agent] RESTCONF (RFC 8040) listening on http://{addr}");
    loop {
        // Evaluasi timer auto-rollback commit-confirm secara berkala walaupun tidak ada request masuk.
        let _ = txm.rollback_if_expired();

        match listener.accept() {
            Ok((mut stream, _peer)) => {
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
                let resp = match read_http_request(&mut stream) {
                    Ok(req) => handle_request(&req, txm, required_token, allow_profil_2),
                    Err(err_resp) => err_resp,
                };
                let _ = stream.write_all(&resp.to_http_bytes());
                let _ = stream.flush();
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(50));
            }
            Err(e) => {
                eprintln!("[minedge-agent] error accept koneksi: {e}");
                thread::sleep(Duration::from_millis(100));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::MinedgeConfig;
    use std::cell::RefCell;
    use std::rc::Rc;

    fn req(method: &str, path: &str, body: &str, token: Option<&str>) -> HttpRequest {
        let mut headers = BTreeMap::new();
        if let Some(t) = token {
            headers.insert("authorization".to_string(), format!("Bearer {t}"));
        }
        HttpRequest {
            method: method.to_string(),
            path: path.to_string(),
            headers,
            body: body.as_bytes().to_vec(),
        }
    }

    #[test]
    fn enforces_bearer_token_when_configured() {
        let mut txm =
            TransactionManager::new(MinedgeConfig::baseline_profil_1(), Vec::new(), None, None)
                .unwrap();

        let health = handle_request(&req("GET", "/health", "", None), &mut txm, Some("s3cr3t"), false);
        assert_eq!(health.status, 200);

        let unauth = handle_request(
            &req("GET", "/restconf/data/minedge-services:minedge", "", None),
            &mut txm,
            Some("s3cr3t"),
            false,
        );
        assert_eq!(unauth.status, 401);

        let ok = handle_request(
            &req(
                "GET",
                "/restconf/data/minedge-services:minedge",
                "",
                Some("s3cr3t"),
            ),
            &mut txm,
            Some("s3cr3t"),
            false,
        );
        assert_eq!(ok.status, 200);
        assert!(ok.body.contains("minedge-services:minedge"));
    }

    #[test]
    fn rfc8040_confirmed_commit_conflict_and_auto_rollback() {
        let now = Rc::new(RefCell::new(100.0));
        let clk = Rc::clone(&now);
        let mut txm = TransactionManager::new(
            MinedgeConfig::baseline_profil_1(),
            Vec::new(),
            Some(Box::new(move || *clk.borrow())),
            None,
        )
        .unwrap();

        let mut cand = MinedgeConfig::baseline_profil_1();
        cand.acct_interim_interval_sec = 600;
        let cfg_str = to_json_string(&config_to_json(&cand));

        let commit_body = format!(
            r#"{{"ietf-netconf:input":{{"confirmed":true,"confirm-timeout":10,"persist":"tok-1","config":{cfg_str}}}}}"#
        );
        let r1 = handle_request(
            &req("POST", "/restconf/operations/ietf-netconf:commit", &commit_body, None),
            &mut txm,
            None,
            false,
        );
        assert_eq!(r1.status, 200);
        assert!(r1.body.contains("awaiting-confirm"));

        // RFC 8040 §1.4: edit/commit baru saat confirmed-commit aktif wajib 409 Conflict
        let r_conflict = handle_request(
            &req("POST", "/restconf/operations/ietf-netconf:commit", &commit_body, None),
            &mut txm,
            None,
            false,
        );
        assert_eq!(r_conflict.status, 409);

        // persist-id salah saat cancel-commit wajib 409 Conflict
        let r_bad_cancel = handle_request(
            &req(
                "POST",
                "/restconf/operations/ietf-netconf:cancel-commit",
                r#"{"input":{"persist-id":"wrong"}}"#,
                None,
            ),
            &mut txm,
            None,
            false,
        );
        assert_eq!(r_bad_cancel.status, 409);

        // Lewati batas waktu 10 detik -> rollback otomatis terjadi
        *now.borrow_mut() = 111.0;
        let r_check = handle_request(
            &req("POST", "/restconf/operations/minedge-services:check-rollback", "", None),
            &mut txm,
            None,
            false,
        );
        assert_eq!(r_check.status, 200);
        assert_eq!(txm.running().acct_interim_interval_sec, 300);
    }

    #[test]
    fn rejects_invalid_config_on_validate_endpoint() {
        let mut txm =
            TransactionManager::new(MinedgeConfig::baseline_profil_1(), Vec::new(), None, None)
                .unwrap();
        let mut bad = MinedgeConfig::baseline_profil_1();
        bad.cgnat_ipv4_prefix = Some("192.168.0.0/16".to_string());
        let body = format!(r#"{{"input":{{"config":{}}}}}"#, to_json_string(&config_to_json(&bad)));
        let resp = handle_request(
            &req("POST", "/restconf/operations/ietf-netconf:validate", &body, None),
            &mut txm,
            None,
            false,
        );
        assert_eq!(resp.status, 400);
        assert!(resp.body.contains("\"valid\":false"));
    }

    #[test]
    fn rejects_non_loopback_bind_without_token() {
        let mut txm =
            TransactionManager::new(MinedgeConfig::baseline_profil_1(), Vec::new(), None, None)
                .unwrap();
        let err = serve("0.0.0.0:18080", &mut txm, None, false).unwrap_err();
        assert!(err.contains("non-loopback"));
    }
}
