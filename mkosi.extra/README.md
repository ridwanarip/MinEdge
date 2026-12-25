# MinEdge OS — `mkosi.extra/` RootFS Overlay

Direktori ini berisi file *overlay* khusus *image* root **MinEdge OS** yang dipetakan ke dalam `mkosi` (`ExtraTrees=mkosi.extra`):

| File di `mkosi.extra/` | Tujuan di RootFS | Fungsi |
| :--- | :--- | :--- |
| `etc/systemd/system.conf.d/10-minedge-watchdog.conf` | `/etc/systemd/system.conf.d/` | *Hardware watchdog* (`RuntimeWatchdogSec=30s`). |
| `etc/systemd/journald.conf.d/10-minedge.conf` | `/etc/systemd/journald.conf.d/` | Log persisten terbatas pada partisi `LOG_CRASH`. |
| `etc/systemd/system/minedge-orchestrator.service` | `/etc/systemd/system/` | Unit *daemon* orkestrator transaksi `sysrepo` terisolasi. |
| `etc/ssh/sshd_config.d/10-minedge-hardening.conf` | `/etc/ssh/sshd_config.d/` | SSH *key-only*, tanpa *password auth*, batas sesi (ETSI EN 303 645 / NISTIR 8425A). |
| `etc/apparmor.d/usr.libexec.minedge.adapters` | `/etc/apparmor.d/` | Profil AppArmor *least-privilege* untuk *adapter* & orkestrator (Linux 7.3 *compressed policy*). |
| `usr/lib/systemd/system-preset/10-minedge.preset` | `/usr/lib/systemd/system-preset/` | Preset deklaratif pengaktifan layanan inti MinEdge. |

## Sumber Tunggal (Anti-Drift)

File yang sudah memiliki sumber tunggal di repositori (`configs/`, `systemd/`, `scripts/`, `yang/`, `adapters/`, `orchestrator/`) **tidak diduplikasi** di git. Gunakan `scripts/sync-mkosi-extra.sh` saat *build* `mkosi` untuk menggabungkan `mkosi.extra/` dan artefak tersebut ke `build/mkosi.extra/`:

```bash
bash scripts/sync-mkosi-extra.sh --dest build/mkosi.extra
mkosi --config=configs/mkosi.conf --extra-tree=build/mkosi.extra build
```
