"""Engine transaksi dua-fase commit & auto-rollback `commit-confirm` minedge (Langkah 8.2–8.3).

Seluruh perubahan dari Sysrepo/NETCONF/RESTCONF/Web UI wajib melewati gerbang validasi
kontrak IPAM/CGNAT/CoA/Fast-Path + auditor FRR sebelum diterapkan ke adapter daemon.
Jika salah satu adapter gagal atau operator tidak mengonfirmasi sebelum deadline timer,
konfigurasi running otomatis kembali ke snapshot sebelumnya.
"""

from __future__ import annotations

import copy
import os
import sys
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable

_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if os.path.join(_ROOT, "adapters", "validator") not in sys.path:
    sys.path.insert(0, os.path.join(_ROOT, "adapters", "validator"))

from check_frr_policy import audit_frr_config  # noqa: E402
from validate_contract import validate_contract  # noqa: E402


@dataclass
class CommitResult:
    ok: bool
    tx_id: str
    status: str  # "committed" | "awaiting_confirm" | "rejected" | "rolled_back" | "confirmed"
    errors: list[str] = field(default_factory=list)
    deadline_ts: float | None = None


class TransactionManager:
    """Mengelola state `running`, transaksi dua-fase, `commit-confirm`, dan audit log."""

    def __init__(
        self,
        initial_config: dict[str, Any],
        apply_hooks: dict[str, Callable[[dict[str, Any]], None]] | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._running: dict[str, Any] = copy.deepcopy(initial_config)
        self._apply_hooks: dict[str, Callable[[dict[str, Any]], None]] = apply_hooks or {}
        self._clock = clock
        self._pending_tx: dict[str, Any] | None = None
        self.audit_log: list[dict[str, Any]] = []

    @property
    def running(self) -> dict[str, Any]:
        return copy.deepcopy(self._running)

    @property
    def has_pending_confirm(self) -> bool:
        return self._pending_tx is not None

    def _record(self, tx_id: str, operator: str, action: str, detail: str = "") -> None:
        self.audit_log.append(
            {
                "tx_id": tx_id,
                "operator": operator,
                "action": action,
                "detail": detail,
                "ts": self._clock(),
            }
        )

    def _apply_all(self, cfg: dict[str, Any], rollback_cfg: dict[str, Any] | None = None) -> None:
        applied_hooks: list[Callable[[dict[str, Any]], None]] = []
        for name, hook in self._apply_hooks.items():
            try:
                hook(copy.deepcopy(cfg))
                applied_hooks.append(hook)
            except Exception as exc:  # noqa: BLE001
                if rollback_cfg is not None:
                    for prev_hook in reversed(applied_hooks):
                        try:
                            prev_hook(copy.deepcopy(rollback_cfg))
                        except Exception:  # noqa: BLE001
                            pass
                raise RuntimeError(f"Adapter '{name}' gagal diterapkan: {exc}") from exc

    def commit(
        self,
        candidate: dict[str, Any],
        operator: str,
        frr_config_text: str | None = None,
        confirm_timeout_sec: int | None = None,
        allow_profil_2: bool = False,
    ) -> CommitResult:
        tx_id = str(uuid.uuid4())[:8]

        if self._pending_tx is not None:
            self._record(tx_id, operator, "rejected", "Masih ada commit-confirm aktif.")
            return CommitResult(
                ok=False,
                tx_id=tx_id,
                status="rejected",
                errors=["Masih ada transaksi commit-confirm yang belum dikonfirmasi."],
            )

        # Fase 1: validasi kontrak & kebijakan FRR sebelum menyentuh daemon apa pun
        errors = validate_contract(candidate, allow_profil_2=allow_profil_2)
        if frr_config_text is not None:
            errors.extend(audit_frr_config(frr_config_text))
        if errors:
            self._record(tx_id, operator, "rejected", f"{len(errors)} error validasi")
            return CommitResult(ok=False, tx_id=tx_id, status="rejected", errors=errors)

        previous = copy.deepcopy(self._running)

        # Fase 2: terapkan ke seluruh adapter; rollback terbalik hanya pada adapter yang sempat sukses
        try:
            self._apply_all(candidate, rollback_cfg=previous)
        except RuntimeError as exc:
            self._record(tx_id, operator, "rolled_back", str(exc))
            return CommitResult(ok=False, tx_id=tx_id, status="rolled_back", errors=[str(exc)])

        self._running = copy.deepcopy(candidate)

        if confirm_timeout_sec is not None and confirm_timeout_sec > 0:
            deadline = self._clock() + confirm_timeout_sec
            self._pending_tx = {
                "tx_id": tx_id,
                "operator": operator,
                "previous": previous,
                "deadline": deadline,
            }
            self._record(tx_id, operator, "awaiting_confirm", f"timeout={confirm_timeout_sec}s")
            return CommitResult(
                ok=True,
                tx_id=tx_id,
                status="awaiting_confirm",
                deadline_ts=deadline,
            )

        self._record(tx_id, operator, "committed")
        return CommitResult(ok=True, tx_id=tx_id, status="committed")

    def confirm(self, operator: str) -> CommitResult:
        if self._pending_tx is None:
            return CommitResult(
                ok=False,
                tx_id="none",
                status="rejected",
                errors=["Tidak ada transaksi commit-confirm yang menunggu konfirmasi."],
            )
        tx_id = self._pending_tx["tx_id"]
        self._pending_tx = None
        self._record(tx_id, operator, "confirmed")
        return CommitResult(ok=True, tx_id=tx_id, status="confirmed")

    def rollback_if_expired(self) -> CommitResult | None:
        if self._pending_tx is None:
            return None
        if self._clock() < self._pending_tx["deadline"]:
            return None
        tx = self._pending_tx
        previous = tx["previous"]
        self._apply_all(previous)
        self._pending_tx = None
        self._running = copy.deepcopy(previous)
        self._record(tx["tx_id"], "system-timer", "rolled_back", "commit-confirm kedaluwarsa")
        return CommitResult(ok=True, tx_id=tx["tx_id"], status="rolled_back")
