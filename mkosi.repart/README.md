# MinEdge OS — `systemd-repart` Definitions (`mkosi.repart/`)

Definisi partisi deklaratif untuk `mkosi` (`Format=disk`) yang menghasilkan **9 partisi GPT dual-slot A/B** sesuai `docs/02-spesifikasi-mkosi-partisi-ab.md`:

| File | Label GPT | Tipe DPS | Ukuran Min. | Proteksi / Format |
| :--- | :--- | :--- | :--- | :--- |
| `00-esp.conf` | `ESP` | `esp` | 1 GB | FAT32 (`systemd-boot` & UKI Slot A/B) |
| `10-root-a.conf` | `minedge-os_%v` | `root` | 4 GB | EROFS (`Verity=data`, `VerityMatchKey=rootA`) |
| `20-verity-a.conf` | `minedge-os_%v` | `root-verity` | 256 MB | Merkle hash (`Verity=hash`, `VerityMatchKey=rootA`) |
| `30-verity-sig-a.conf` | `minedge-os_%v` | `root-verity-sig` | 16 MB | Tanda tangan PKCS#7 (`Verity=signature`) |
| `40-root-b.conf` | `_empty` | `root` | 4 GB | Slot B kosong (diisi `systemd-sysupdate`) |
| `50-verity-b.conf` | `_empty` | `root-verity` | 256 MB | Hash tree Slot B kosong (diisi `systemd-sysupdate`) |
| `60-verity-sig-b.conf` | `_empty` | `root-verity-sig` | 16 MB | Signature Slot B kosong (diisi `systemd-sysupdate`) |
| `70-state.conf` | `STATE` | `linux-generic` | 16 GB | XFS + LUKS2 (`Encrypt=tpm2`) |
| `80-log-crash.conf` | `LOG_CRASH` | `linux-generic` | Sisa disk | XFS (`journald` & `kdump vmcore`) |

> Catatan: pada `mkosi` produksi, arahkan `VerityKey=`/`VerityCertificate=` dan `SecureBootKey=`/`SecureBootCertificate=` di `[Validation]` ke kunci HSM/KMS offline.
