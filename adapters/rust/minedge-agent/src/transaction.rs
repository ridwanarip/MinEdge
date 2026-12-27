use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::contract::{validate_contract, MinedgeConfig};
use crate::frr::audit_frr_config;

static TX_COUNTER: AtomicU64 = AtomicU64::new(1);

pub type ApplyHook = Box<dyn Fn(&MinedgeConfig) -> Result<(), String>>;
pub type ClockFn = Box<dyn Fn() -> f64>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommitStatus {
    Committed,
    AwaitingConfirm,
    Rejected,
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

#[derive(Debug, Clone)]
pub struct AuditEntry {
    pub tx_id: String,
    pub operator: String,
    pub action: String,
    pub detail: String,
    pub ts: f64,
}

#[derive(Debug, Clone)]
struct PendingTx {
    tx_id: String,
    previous: MinedgeConfig,
    deadline: f64,
}

/// Menulis file atomik (temp + chmod 0600 + sync_all + rename) agar state tidak corrupt/world-readable.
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

/// Engine transaksi dua-fase commit & auto-rollback `commit-confirm` (Langkah 8.2–8.3).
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
    ) -> Self {
        Self {
            running: initial_config,
            hooks,
            clock: clock.unwrap_or_else(|| Box::new(utc_epoch_now)),
            pending_tx: None,
            state_path,
            audit_log: Vec::new(),
        }
    }

    pub fn running(&self) -> &MinedgeConfig {
        &self.running
    }

    pub fn has_pending_confirm(&self) -> bool {
        self.pending_tx.is_some()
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

    fn persist_marker(&self, status: &str, tx_id: &str, deadline: Option<f64>) -> Result<(), String> {
        let Some(ref path) = self.state_path else {
            return Ok(());
        };
        let deadline_str = deadline.map(|d| format!("{d:.3}")).unwrap_or_default();
        let payload = format!(
            "status={status}\ntx_id={tx_id}\ndeadline_utc_epoch={deadline_str}\naudit_entries={}\n",
            self.audit_log.len()
        );
        write_atomic_secure(path, payload.as_bytes())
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
        let seq = TX_COUNTER.fetch_add(1, Ordering::Relaxed);
        let tx_id = format!("tx-{seq:06}");

        if self.pending_tx.is_some() {
            self.record(&tx_id, operator, "rejected", "Masih ada commit-confirm aktif.");
            let _ = self.persist_marker("rejected", &tx_id, None);
            return CommitResult {
                ok: false,
                tx_id,
                status: CommitStatus::Rejected,
                errors: vec!["Masih ada transaksi commit-confirm yang belum dikonfirmasi.".to_string()],
                deadline_ts: None,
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
            let _ = self.persist_marker("rejected", &tx_id, None);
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
            let _ = self.persist_marker("rolled_back", &tx_id, None);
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
            self.pending_tx = Some(PendingTx {
                tx_id: tx_id.clone(),
                previous,
                deadline,
            });
            let detail = format!("timeout={timeout}s");
            self.record(&tx_id, operator, "awaiting_confirm", &detail);
            let _ = self.persist_marker("awaiting_confirm", &tx_id, Some(deadline));
            return CommitResult {
                ok: true,
                tx_id,
                status: CommitStatus::AwaitingConfirm,
                errors: Vec::new(),
                deadline_ts: Some(deadline),
            };
        }

        self.record(&tx_id, operator, "committed", "");
        let _ = self.persist_marker("committed", &tx_id, None);
        CommitResult {
            ok: true,
            tx_id,
            status: CommitStatus::Committed,
            errors: Vec::new(),
            deadline_ts: None,
        }
    }

    pub fn confirm(&mut self, operator: &str) -> CommitResult {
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
        let _ = self.persist_marker("confirmed", &pending.tx_id, None);
        CommitResult {
            ok: true,
            tx_id: pending.tx_id,
            status: CommitStatus::Confirmed,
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
        let _ = self.persist_marker("rolled_back", &pending.tx_id, None);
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
        );
        let mut bad = MinedgeConfig::baseline_profil_1();
        bad.cgnat_ipv4_prefix = Some("192.168.10.0/24".to_string());
        let res = txm.commit(bad, "admin", None, None, false);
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
        );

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
    fn commit_confirm_auto_rollback_and_secure_state_file() {
        let now = Rc::new(RefCell::new(1_760_000_000.0));
        let clock_ref = Rc::clone(&now);
        let seen = Rc::new(RefCell::new(Vec::new()));
        let seen_ref = Rc::clone(&seen);

        let state_dir = std::env::temp_dir().join(format!(
            "minedge-rust-test-{}",
            TX_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let state_file = state_dir.join("tx_state.meta");

        let mut txm = TransactionManager::new(
            MinedgeConfig::baseline_profil_1(),
            vec![(
                "accel".to_string(),
                Box::new(move |cfg| {
                    seen_ref.borrow_mut().push(cfg.acct_interim_interval_sec);
                    Ok(())
                }),
            )],
            Some(Box::new(move || *clock_ref.borrow())),
            Some(state_file.clone()),
        );

        let mut cand = MinedgeConfig::baseline_profil_1();
        cand.acct_interim_interval_sec = 600;
        let res = txm.commit(cand, "admin", None, Some(300), false);
        assert_eq!(res.status, CommitStatus::AwaitingConfirm);
        assert!(txm.has_pending_confirm());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&state_file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        *now.borrow_mut() = 1_760_000_100.0;
        assert!(txm.rollback_if_expired().is_none());

        *now.borrow_mut() = 1_760_000_301.0;
        let rb = txm.rollback_if_expired().unwrap();
        assert_eq!(rb.status, CommitStatus::RolledBack);
        assert_eq!(txm.running().acct_interim_interval_sec, 300);
        assert_eq!(*seen.borrow(), vec![600, 300]);

        let _ = fs::remove_dir_all(&state_dir);
    }
}
