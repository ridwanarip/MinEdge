use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::config_io::{config_from_json_value, config_to_json};
use crate::contract::{validate_contract, MinedgeConfig};
use crate::frr::audit_frr_config;
use crate::json::{parse_json, to_json_string, JsonValue};

static TX_COUNTER: AtomicU64 = AtomicU64::new(1);

pub type ApplyHook = Box<dyn Fn(&MinedgeConfig) -> Result<(), String>>;
pub type ClockFn = Box<dyn Fn() -> f64>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommitStatus {
    Committed,
    AwaitingConfirm,
    Rejected,
    Conflict,
    RolledBack,
    Confirmed,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CommitResult {
    pub ok: bool,
    pub tx_id: String,
    pub status: CommitStatus,
    pub errors: Vec<String>,
    pub deadline_ts: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AuditEntry {
    pub tx_id: String,
    pub operator: String,
    pub action: String,
    pub detail: String,
    pub ts: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PendingInfo {
    pub tx_id: String,
    pub operator: String,
    pub deadline_ts: f64,
    pub remaining_sec: f64,
    pub persist_id: Option<String>,
}

#[derive(Debug, Clone)]
struct PendingTx {
    tx_id: String,
    operator: String,
    previous: MinedgeConfig,
    deadline: f64,
    persist_id: Option<String>,
}

/// Menulis file atomik (temp mode 0600 + fchmod 0600 + sync_all + rename).
pub fn write_atomic_secure(path: &Path, content: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|e| format!("gagal membuat direktori state: {e}"))?;

    let tmp_name = format!(
        ".minedge-tx-{}-{}.tmp",
        std::process::id(),
        TX_COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    let tmp_path = parent.join(tmp_name);

    let result = (|| -> Result<(), String> {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts
            .open(&tmp_path)
            .map_err(|e| format!("gagal membuat temp state: {e}"))?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let perms = fs::Permissions::from_mode(0o600);
            file.set_permissions(perms)
                .map_err(|e| format!("gagal menyetel permission 0600: {e}"))?;
        }

        file.write_all(content)
            .map_err(|e| format!("gagal menulis state: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("gagal fsync state: {e}"))?;
        drop(file);

        fs::rename(&tmp_path, path).map_err(|e| format!("gagal rename atomik state: {e}"))?;
        Ok(())
    })();

    if result.is_err() && tmp_path.exists() {
        let _ = fs::remove_file(&tmp_path);
    }
    result
}

fn utc_epoch_now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

fn audit_to_json(entry: &AuditEntry) -> JsonValue {
    let mut m = BTreeMap::new();
    m.insert("tx_id".to_string(), JsonValue::Str(entry.tx_id.clone()));
    m.insert(
        "operator".to_string(),
        JsonValue::Str(entry.operator.clone()),
    );
    m.insert("action".to_string(), JsonValue::Str(entry.action.clone()));
    m.insert("detail".to_string(), JsonValue::Str(entry.detail.clone()));
    m.insert("ts".to_string(), JsonValue::Number(entry.ts));
    JsonValue::Object(m)
}

fn audit_from_json(val: &JsonValue) -> Result<AuditEntry, String> {
    let obj = val
        .as_object()
        .ok_or_else(|| "Entri audit_log harus berupa objek JSON.".to_string())?;
    Ok(AuditEntry {
        tx_id: obj
            .get("tx_id")
            .and_then(JsonValue::as_str)
            .unwrap_or_default()
            .to_string(),
        operator: obj
            .get("operator")
            .and_then(JsonValue::as_str)
            .unwrap_or_default()
            .to_string(),
        action: obj
            .get("action")
            .and_then(JsonValue::as_str)
            .unwrap_or_default()
            .to_string(),
        detail: obj
            .get("detail")
            .and_then(JsonValue::as_str)
            .unwrap_or_default()
            .to_string(),
        ts: obj.get("ts").and_then(JsonValue::as_f64).unwrap_or(0.0),
    })
}

/// Engine transaksi dua-fase commit & auto-rollback `commit-confirm` dengan persistensi atomik JSON penuh.
pub struct TransactionManager {
    running: MinedgeConfig,
    hooks: Vec<(String, ApplyHook)>,
    clock: ClockFn,
    pending_tx: Option<PendingTx>,
    state_path: Option<PathBuf>,
    pub audit_log: Vec<AuditEntry>,
}

impl TransactionManager {
    pub fn new(
        initial_config: MinedgeConfig,
        hooks: Vec<(String, ApplyHook)>,
        clock: Option<ClockFn>,
        state_path: Option<PathBuf>,
    ) -> Result<Self, String> {
        let mut mgr = Self {
            running: initial_config,
            hooks,
            clock: clock.unwrap_or_else(|| Box::new(utc_epoch_now)),
            pending_tx: None,
            state_path,
            audit_log: Vec::new(),
        };
        if let Some(path) = mgr.state_path.clone() {
            if path.exists() {
                mgr.load_state(&path)?;
            }
        }
        Ok(mgr)
    }

    fn load_state(&mut self, path: &Path) -> Result<(), String> {
        let raw = fs::read_to_string(path)
            .map_err(|e| format!("gagal membaca state transaksi '{}': {e}", path.display()))?;
        let parsed = parse_json(&raw)?;
        let root = parsed
            .as_object()
            .ok_or_else(|| "Format file state transaksi tidak valid.".to_string())?;

        let running_val = root
            .get("running")
            .ok_or_else(|| "File state transaksi tidak memiliki field 'running'.".to_string())?;
        self.running = config_from_json_value(running_val)?;

        self.pending_tx = match root.get("pending_tx") {
            Some(JsonValue::Object(p)) => {
                let prev_val = p.get("previous").ok_or_else(|| {
                    "pending_tx tidak memiliki snapshot 'previous'.".to_string()
                })?;
                Some(PendingTx {
                    tx_id: p
                        .get("tx_id")
                        .and_then(JsonValue::as_str)
                        .ok_or_else(|| "pending_tx.tx_id tidak valid.".to_string())?
                        .to_string(),
                    operator: p
                        .get("operator")
                        .and_then(JsonValue::as_str)
                        .unwrap_or_default()
                        .to_string(),
                    previous: config_from_json_value(prev_val)?,
                    deadline: p
                        .get("deadline")
                        .and_then(JsonValue::as_f64)
                        .ok_or_else(|| "pending_tx.deadline tidak valid.".to_string())?,
                    persist_id: p
                        .get("persist_id")
                        .and_then(JsonValue::as_str)
                        .map(ToString::to_string),
                })
            }
            Some(JsonValue::Null) | None => None,
            _ => return Err("Format pending_tx tidak valid.".to_string()),
        };

        let mut logs = Vec::new();
        if let Some(arr) = root.get("audit_log").and_then(JsonValue::as_array) {
            for item in arr {
                logs.push(audit_from_json(item)?);
            }
        }
        self.audit_log = logs;
        Ok(())
    }

    fn save_state(&self) -> Result<(), String> {
        let Some(path) = &self.state_path else {
            return Ok(());
        };
        let mut root = BTreeMap::new();
        root.insert("running".to_string(), config_to_json(&self.running));
        let pending_json = match &self.pending_tx {
            Some(p) => {
                let mut m = BTreeMap::new();
                m.insert("tx_id".to_string(), JsonValue::Str(p.tx_id.clone()));
                m.insert("operator".to_string(), JsonValue::Str(p.operator.clone()));
                m.insert("previous".to_string(), config_to_json(&p.previous));
                m.insert("deadline".to_string(), JsonValue::Number(p.deadline));
                m.insert(
                    "persist_id".to_string(),
                    match &p.persist_id {
                        Some(id) => JsonValue::Str(id.clone()),
                        None => JsonValue::Null,
                    },
                );
                JsonValue::Object(m)
            }
            None => JsonValue::Null,
        };
        root.insert("pending_tx".to_string(), pending_json);
        root.insert(
            "audit_log".to_string(),
            JsonValue::Array(self.audit_log.iter().map(audit_to_json).collect()),
        );
        let payload = to_json_string(&JsonValue::Object(root));
        write_atomic_secure(path, payload.as_bytes())
    }

    pub fn running(&self) -> &MinedgeConfig {
        &self.running
    }

    pub fn has_pending_confirm(&self) -> bool {
        self.pending_tx.is_some()
    }

    pub fn pending_info(&self) -> Option<PendingInfo> {
        let now = (self.clock)();
        self.pending_tx.as_ref().map(|p| PendingInfo {
            tx_id: p.tx_id.clone(),
            operator: p.operator.clone(),
            deadline_ts: p.deadline,
            remaining_sec: (p.deadline - now).max(0.0),
            persist_id: p.persist_id.clone(),
        })
    }

    fn record(&mut self, tx_id: &str, operator: &str, action: &str, detail: &str) {
        self.audit_log.push(AuditEntry {
            tx_id: tx_id.to_string(),
            operator: operator.to_string(),
            action: action.to_string(),
            detail: detail.to_string(),
            ts: (self.clock)(),
        });
    }

    fn apply_all(
        &self,
        cfg: &MinedgeConfig,
        rollback_cfg: Option<&MinedgeConfig>,
    ) -> Result<(), String> {
        let mut applied_indices: Vec<usize> = Vec::new();
        for (idx, (name, hook)) in self.hooks.iter().enumerate() {
            if let Err(err) = hook(cfg) {
                if let Some(prev) = rollback_cfg {
                    for prev_idx in applied_indices.into_iter().rev() {
                        let _ = (self.hooks[prev_idx].1)(prev);
                    }
                }
                return Err(format!("Adapter '{name}' gagal diterapkan: {err}"));
            }
            applied_indices.push(idx);
        }
        Ok(())
    }

    pub fn commit(
        &mut self,
        candidate: MinedgeConfig,
        operator: &str,
        frr_config_text: Option<&str>,
        confirm_timeout_sec: Option<u64>,
        allow_profil_2: bool,
    ) -> CommitResult {
        self.commit_with_persist(
            candidate,
            operator,
            frr_config_text,
            confirm_timeout_sec,
            None,
            allow_profil_2,
        )
    }

    pub fn commit_with_persist(
        &mut self,
        candidate: MinedgeConfig,
        operator: &str,
        frr_config_text: Option<&str>,
        confirm_timeout_sec: Option<u64>,
        persist_id: Option<&str>,
        allow_profil_2: bool,
    ) -> CommitResult {
        let seq = TX_COUNTER.fetch_add(1, Ordering::Relaxed);
        let tx_id = format!("tx-{seq:06}");

        if self.pending_tx.is_some() {
            self.record(&tx_id, operator, "rejected", "Masih ada commit-confirm aktif.");
            let _ = self.save_state();
            return CommitResult {
                ok: false,
                tx_id,
                status: CommitStatus::Conflict,
                errors: vec![
                    "Masih ada transaksi commit-confirm yang belum dikonfirmasi (RFC 8040 409 Conflict)."
                        .to_string(),
                ],
                deadline_ts: self.pending_tx.as_ref().map(|p| p.deadline),
            };
        }

        // Fase 1: validasi kontrak & kebijakan FRR sebelum menyentuh daemon apa pun.
        let mut errors = validate_contract(&candidate, allow_profil_2);
        if let Some(frr_text) = frr_config_text {
            errors.extend(audit_frr_config(frr_text));
        }
        if !errors.is_empty() {
            let detail = format!("{} error validasi", errors.len());
            self.record(&tx_id, operator, "rejected", &detail);
            let _ = self.save_state();
            return CommitResult {
                ok: false,
                tx_id,
                status: CommitStatus::Rejected,
                errors,
                deadline_ts: None,
            };
        }

        let previous = self.running.clone();

        // Fase 2: apply ke seluruh adapter; rollback terbalik hanya pada adapter yang sempat sukses.
        if let Err(err) = self.apply_all(&candidate, Some(&previous)) {
            self.record(&tx_id, operator, "rolled_back", &err);
            let _ = self.save_state();
            return CommitResult {
                ok: false,
                tx_id,
                status: CommitStatus::RolledBack,
                errors: vec![err],
                deadline_ts: None,
            };
        }

        self.running = candidate;

        if let Some(timeout) = confirm_timeout_sec.filter(|&t| t > 0) {
            let deadline = (self.clock)() + timeout as f64;
            let normalized_persist = persist_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
            self.pending_tx = Some(PendingTx {
                tx_id: tx_id.clone(),
                operator: operator.to_string(),
                previous,
                deadline,
                persist_id: normalized_persist.clone(),
            });
            let detail = match normalized_persist {
                Some(pid) => format!("timeout={timeout}s persist-id={pid}"),
                None => format!("timeout={timeout}s"),
            };
            self.record(&tx_id, operator, "awaiting_confirm", &detail);
            let _ = self.save_state();
            return CommitResult {
                ok: true,
                tx_id,
                status: CommitStatus::AwaitingConfirm,
                errors: Vec::new(),
                deadline_ts: Some(deadline),
            };
        }

        self.record(&tx_id, operator, "committed", "");
        let _ = self.save_state();
        CommitResult {
            ok: true,
            tx_id,
            status: CommitStatus::Committed,
            errors: Vec::new(),
            deadline_ts: None,
        }
    }

    pub fn confirm(&mut self, operator: &str) -> CommitResult {
        self.confirm_with_persist(operator, None)
    }

    pub fn confirm_with_persist(&mut self, operator: &str, persist_id: Option<&str>) -> CommitResult {
        let Some(ref active) = self.pending_tx else {
            return CommitResult {
                ok: false,
                tx_id: "none".to_string(),
                status: CommitStatus::Rejected,
                errors: vec!["Tidak ada transaksi commit-confirm yang menunggu konfirmasi.".to_string()],
                deadline_ts: None,
            };
        };

        if let Some(required) = active.persist_id.as_deref() {
            let provided = persist_id.map(str::trim).unwrap_or("");
            if provided != required {
                let tx_id = active.tx_id.clone();
                let deadline = active.deadline;
                self.record(&tx_id, operator, "rejected", "persist-id konfirmasi tidak cocok");
                let _ = self.save_state();
                return CommitResult {
                    ok: false,
                    tx_id,
                    status: CommitStatus::Conflict,
                    errors: vec!["persist-id tidak cocok dengan transaksi commit-confirm aktif.".to_string()],
                    deadline_ts: Some(deadline),
                };
            }
        }

        let Some(pending) = self.pending_tx.take() else {
            return CommitResult {
                ok: false,
                tx_id: "none".to_string(),
                status: CommitStatus::Rejected,
                errors: vec!["Tidak ada transaksi commit-confirm yang menunggu konfirmasi.".to_string()],
                deadline_ts: None,
            };
        };
        self.record(&pending.tx_id, operator, "confirmed", "");
        let _ = self.save_state();
        CommitResult {
            ok: true,
            tx_id: pending.tx_id,
            status: CommitStatus::Confirmed,
            errors: Vec::new(),
            deadline_ts: None,
        }
    }

    pub fn cancel_commit(&mut self, operator: &str, persist_id: Option<&str>) -> CommitResult {
        let Some(ref active) = self.pending_tx else {
            return CommitResult {
                ok: false,
                tx_id: "none".to_string(),
                status: CommitStatus::Rejected,
                errors: vec!["Tidak ada transaksi commit-confirm yang dapat dibatalkan.".to_string()],
                deadline_ts: None,
            };
        };

        if let Some(required) = active.persist_id.as_deref() {
            let provided = persist_id.map(str::trim).unwrap_or("");
            if provided != required {
                let tx_id = active.tx_id.clone();
                let deadline = active.deadline;
                self.record(&tx_id, operator, "rejected", "persist-id cancel-commit tidak cocok");
                let _ = self.save_state();
                return CommitResult {
                    ok: false,
                    tx_id,
                    status: CommitStatus::Conflict,
                    errors: vec!["persist-id tidak cocok untuk cancel-commit.".to_string()],
                    deadline_ts: Some(deadline),
                };
            }
        }

        let Some(pending) = self.pending_tx.take() else {
            return CommitResult {
                ok: false,
                tx_id: "none".to_string(),
                status: CommitStatus::Rejected,
                errors: vec!["Tidak ada transaksi commit-confirm yang dapat dibatalkan.".to_string()],
                deadline_ts: None,
            };
        };
        let _ = self.apply_all(&pending.previous, None);
        self.running = pending.previous;
        self.record(&pending.tx_id, operator, "rolled_back", "dibatalkan via cancel-commit");
        let _ = self.save_state();
        CommitResult {
            ok: true,
            tx_id: pending.tx_id,
            status: CommitStatus::RolledBack,
            errors: Vec::new(),
            deadline_ts: None,
        }
    }

    pub fn rollback_if_expired(&mut self) -> Option<CommitResult> {
        let now = (self.clock)();
        let is_expired = self
            .pending_tx
            .as_ref()
            .is_some_and(|pending| now >= pending.deadline);
        if !is_expired {
            return None;
        }
        let pending = self.pending_tx.take()?;
        let _ = self.apply_all(&pending.previous, None);
        self.running = pending.previous;
        self.record(
            &pending.tx_id,
            "system-timer",
            "rolled_back",
            "commit-confirm kedaluwarsa",
        );
        let _ = self.save_state();
        Some(CommitResult {
            ok: true,
            tx_id: pending.tx_id,
            status: CommitStatus::RolledBack,
            errors: Vec::new(),
            deadline_ts: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::rc::Rc;

    const MINEDGE_FRR: &str = include_str!("../../../../configs/frr/minedge-01.conf");

    #[test]
    fn rejects_invalid_candidate_before_calling_hooks() {
        let called = Rc::new(RefCell::new(false));
        let called_clone = Rc::clone(&called);
        let mut txm = TransactionManager::new(
            MinedgeConfig::baseline_profil_1(),
            vec![(
                "nft".to_string(),
                Box::new(move |_| {
                    *called_clone.borrow_mut() = true;
                    Ok(())
                }),
            )],
            None,
            None,
        )
        .unwrap();
        let mut bad = MinedgeConfig::baseline_profil_1();
        bad.cgnat_ipv4_prefix = Some("192.168.10.0/24".to_string());
        let res = txm.commit(bad, "admin", None, None, false);
        assert!(!res.ok);
        assert_eq!(res.status, CommitStatus::Rejected);
        assert!(!*called.borrow());
    }

    #[test]
    fn rejects_invalid_frr_before_applying() {
        let called = Rc::new(RefCell::new(false));
        let called_clone = Rc::clone(&called);
        let mut txm = TransactionManager::new(
            MinedgeConfig::baseline_profil_1(),
            vec![(
                "frr".to_string(),
                Box::new(move |_| {
                    *called_clone.borrow_mut() = true;
                    Ok(())
                }),
            )],
            None,
            None,
        )
        .unwrap();
        let bad_frr = format!("{MINEDGE_FRR}\nno bgp ebgp-requires-policy\n");
        let res = txm.commit(
            MinedgeConfig::baseline_profil_1(),
            "admin",
            Some(&bad_frr),
            None,
            false,
        );
        assert!(!res.ok);
        assert_eq!(res.status, CommitStatus::Rejected);
        assert!(!*called.borrow());
    }

    #[test]
    fn rolls_back_previous_hooks_on_adapter_failure() {
        let events: Rc<RefCell<Vec<(String, u32)>>> = Rc::new(RefCell::new(Vec::new()));
        let ev1 = Rc::clone(&events);
        let ev2 = Rc::clone(&events);
        let ev3 = Rc::clone(&events);

        let mut txm = TransactionManager::new(
            MinedgeConfig::baseline_profil_1(),
            vec![
                (
                    "nft".to_string(),
                    Box::new(move |cfg| {
                        ev1.borrow_mut()
                            .push(("nft".to_string(), cfg.acct_interim_interval_sec));
                        Ok(())
                    }),
                ),
                (
                    "kea".to_string(),
                    Box::new(move |_| {
                        ev2.borrow_mut().push(("kea".to_string(), 0));
                        Err("kea syntax error".to_string())
                    }),
                ),
                (
                    "accel".to_string(),
                    Box::new(move |_| {
                        ev3.borrow_mut().push(("accel".to_string(), 0));
                        Ok(())
                    }),
                ),
            ],
            None,
            None,
        )
        .unwrap();

        let mut cand = MinedgeConfig::baseline_profil_1();
        cand.acct_interim_interval_sec = 600;
        let res = txm.commit(cand, "admin", None, None, false);
        assert!(!res.ok);
        assert_eq!(res.status, CommitStatus::RolledBack);
        assert_eq!(txm.running().acct_interim_interval_sec, 300);
        assert_eq!(
            *events.borrow(),
            vec![
                ("nft".to_string(), 600),
                ("kea".to_string(), 0),
                ("nft".to_string(), 300),
            ]
        );
    }

    #[test]
    fn commit_confirm_persists_when_confirmed_in_time() {
        let now = Rc::new(RefCell::new(0.0));
        let clock_ref = Rc::clone(&now);
        let mut txm = TransactionManager::new(
            MinedgeConfig::baseline_profil_1(),
            Vec::new(),
            Some(Box::new(move || *clock_ref.borrow())),
            None,
        )
        .unwrap();
        let mut cand = MinedgeConfig::baseline_profil_1();
        cand.acct_interim_interval_sec = 600;
        txm.commit(cand, "admin", None, Some(300), false);

        *now.borrow_mut() = 60.0;
        let conf = txm.confirm("admin");
        assert!(conf.ok);
        assert_eq!(conf.status, CommitStatus::Confirmed);
        assert!(!txm.has_pending_confirm());
        assert_eq!(txm.running().acct_interim_interval_sec, 600);
    }

    #[test]
    fn rejects_second_commit_while_confirm_pending() {
        let mut txm =
            TransactionManager::new(MinedgeConfig::baseline_profil_1(), Vec::new(), None, None)
                .unwrap();
        let mut cand = MinedgeConfig::baseline_profil_1();
        cand.acct_interim_interval_sec = 600;
        assert_eq!(
            txm.commit(cand.clone(), "admin", None, Some(300), false)
                .status,
            CommitStatus::AwaitingConfirm
        );
        let second = txm.commit(cand, "admin", None, None, false);
        assert!(!second.ok);
        assert_eq!(second.status, CommitStatus::Conflict);
    }

    #[test]
    fn persist_id_guards_confirm_and_cancel_commit() {
        let applied = Rc::new(RefCell::new(Vec::new()));
        let applied_ref = Rc::clone(&applied);
        let mut txm = TransactionManager::new(
            MinedgeConfig::baseline_profil_1(),
            vec![(
                "accel".to_string(),
                Box::new(move |cfg| {
                    applied_ref.borrow_mut().push(cfg.acct_interim_interval_sec);
                    Ok(())
                }),
            )],
            None,
            None,
        )
        .unwrap();

        let mut cand = MinedgeConfig::baseline_profil_1();
        cand.acct_interim_interval_sec = 600;
        let res = txm.commit_with_persist(cand, "netops", None, Some(120), Some("chg-42"), false);
        assert_eq!(res.status, CommitStatus::AwaitingConfirm);

        let bad_confirm = txm.confirm_with_persist("netops", Some("wrong"));
        assert!(!bad_confirm.ok);
        assert_eq!(bad_confirm.status, CommitStatus::Conflict);
        assert!(txm.has_pending_confirm());

        let bad_cancel = txm.cancel_commit("netops", None);
        assert!(!bad_cancel.ok);
        assert_eq!(bad_cancel.status, CommitStatus::Conflict);
        assert!(txm.has_pending_confirm());

        let cancelled = txm.cancel_commit("netops", Some("chg-42"));
        assert!(cancelled.ok);
        assert_eq!(cancelled.status, CommitStatus::RolledBack);
        assert!(!txm.has_pending_confirm());
        assert_eq!(txm.running().acct_interim_interval_sec, 300);
        assert_eq!(*applied.borrow(), vec![600, 300]);
    }

    #[test]
    fn persist_and_recover_commit_confirm_across_restart() {
        let now = Rc::new(RefCell::new(1_760_000_000.0));
        let clock1 = Rc::clone(&now);
        let clock2 = Rc::clone(&now);
        let rolled_to = Rc::new(RefCell::new(Vec::new()));
        let rolled_ref = Rc::clone(&rolled_to);

        let state_dir = std::env::temp_dir().join(format!(
            "minedge-rust-test-{}",
            TX_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let state_file = state_dir.join("tx_state.json");

        let mut txm1 = TransactionManager::new(
            MinedgeConfig::baseline_profil_1(),
            Vec::new(),
            Some(Box::new(move || *clock1.borrow())),
            Some(state_file.clone()),
        )
        .unwrap();

        let mut cand = MinedgeConfig::baseline_profil_1();
        cand.acct_interim_interval_sec = 600;
        let res = txm1.commit(cand, "admin", None, Some(300), false);
        assert_eq!(res.status, CommitStatus::AwaitingConfirm);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&state_file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        // Simulasi restart proses setelah 301 detik (instance baru membaca state_file penuh)
        *now.borrow_mut() = 1_760_000_301.0;
        let mut txm2 = TransactionManager::new(
            MinedgeConfig::baseline_profil_1(),
            vec![(
                "accel".to_string(),
                Box::new(move |cfg| {
                    rolled_ref.borrow_mut().push(cfg.acct_interim_interval_sec);
                    Ok(())
                }),
            )],
            Some(Box::new(move || *clock2.borrow())),
            Some(state_file),
        )
        .unwrap();

        assert!(txm2.has_pending_confirm());
        assert_eq!(txm2.running().acct_interim_interval_sec, 600);

        let rb = txm2.rollback_if_expired().unwrap();
        assert_eq!(rb.status, CommitStatus::RolledBack);
        assert_eq!(txm2.running().acct_interim_interval_sec, 300);
        assert_eq!(*rolled_to.borrow(), vec![300]);
        assert!(!txm2.has_pending_confirm());

        let _ = fs::remove_dir_all(&state_dir);
    }
}
