# MinEdge — Spesifikasi `mkosi`, UKI & Skema Partisi A/B

**Proyek:** MinEdge (`MinEdge OS`)  
**Versi:** 1.0  
**Target Kernel:** Linux 7.3 LTS (x86_64, UEFI)  
**Dokumen Induk:** `docs/arsitektur-all-in-one-router-linux-lts.md`

---

## 1. Tujuan & Prinsip Desain

Dokumen ini mendefinisikan spesifikasi teknis *image build*, *installer*, pembaruan atomik **A/B**, dan pemulihan kegagalan (*recovery*) untuk **MinEdge**:
- **Immutable RootFS:** sistem operasi *read-only* (**SquashFS / EROFS**) dilindungi **`dm-verity`** (*cryptographic block verification*).
- **Unified Kernel Image (UKI):** kernel Linux 7.3 LTS, `initramfs`, `cmdline`, dan *hash* verity dikemas menjadi satu biner `.efi` bertanda tangan **UEFI Secure Boot**.
- **Pembaruan Atomik + *Auto-Rollback*:** dua slot OS (`A` dan `B`) dikelola oleh **`systemd-sysupdate` / `RAUC`** dan diverifikasi oleh **`systemd-bless-boot`**.
- **Konfigurasi Terpisah & Terenkripsi:** partisi persisten (`/var`, `/etc/minedge`, `sysrepo`, log, `kdump`) terpisah dari slot OS sehingga *upgrade* atau *rollback* tidak pernah merusak data konfigurasi.

---

## 2. Tata Letak Partisi GPT (Dual-Slot A/B)

| # | Label GPT | Tipe Partisi (Discoverable Partitions Spec) | Ukuran Ref. (SMB 64 GB) | Ukuran Ref. (Edge 256 GB+) | Format & Proteksi |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `ESP` | EFI System Partition (`C12A7328-...`) | 1 GB | 2 GB | FAT32 — menyimpan `systemd-boot` & UKI Slot A/B bertanda tangan. |
| 2 | `ROOT_A` | `root-x86-64` | 4 GB | 8 GB | EROFS / SquashFS (*read-only*, **OS Slot A**). |
| 3 | `VERITY_A` | `root-x86-64-verity` | 256 MB | 512 MB | Pohon *hash* `dm-verity` untuk Slot A. |
| 4 | `VERITY_SIG_A` | `root-x86-64-verity-sig` | 16 MB | 16 MB | Tanda tangan kriptografi *root hash* Slot A. |
| 5 | `ROOT_B` | `root-x86-64` | 4 GB | 8 GB | EROFS / SquashFS (*read-only*, **OS Slot B**). |
| 6 | `VERITY_B` | `root-x86-64-verity` | 256 MB | 512 MB | Pohon *hash* `dm-verity` untuk Slot B. |
| 7 | `VERITY_SIG_B` | `root-x86-64-verity-sig` | 16 MB | 16 MB | Tanda tangan kriptografi *root hash* Slot B. |
| 8 | `STATE` | `linux-generic` (LUKS2 + TPM 2.0) | 16 GB | 64 GB | XFS (*self-healing* 7.0) — `/etc/minedge`, `sysrepo`, *certs*, config backup. |
| 9 | `LOG_CRASH` | `linux-generic` | Sisa disk | Sisa disk | XFS — log terpusat, metrik lokal, & **`kdump` (`vmcore`)**. |

> *Catatan:* Pada **Enterprise / Edge**, `STATE` dan `LOG_CRASH` direkomendasikan berjalan di atas **Dual NVMe RAID-1** dengan *power-loss protection* (PLP). Enkripsi LUKS2 + TPM 2.0 pada `STATE` tidak dilakukan saat *image build* (`mkosi.repart/70-state.conf`) agar tidak terikat ke TPM builder; *enrollment* dijalankan secara *opt-in* saat *first boot* melalui `scripts/minedge-tpm2-enroll.sh`.

---

## 3. Alur *Boot* Terverifikasi & *Boot-Counting*

```text
[ UEFI Firmware (Secure Boot ON) ]
            │  (verifikasi tanda tangan DB/KEK/PK)
            ▼
[ systemd-boot ] ──► pilih UKI slot aktif (tries left > 0)
            │
            ▼
[ UKI Slot A/B (Linux 7.3 LTS + initramfs + cmdline) ]
            │  (verifikasi dm-verity ROOT_X terhadap VERITY_X + SIG_X)
            ▼
[ Mount / (RO) + OverlayFS id-mapped (7.3) + Unlock STATE via TPM 2.0 ]
            │
            ▼
[ minedge-healthcheck.service ]
    ├── Cek link fisik & systemd-networkd
    ├── Cek daemon FRR, nftables, Unbound, sysrepo, agen gNMI
    ├── LULUS  ──► systemd-bless-boot mark "good" (commit slot)
    └── GAGAL  ──► hardware watchdog / reboot → decrement tries → rollback slot lama
```

---

## 4. Parameter Kernel & *Watchdog* Standar

Parameter `cmdline` utama yang dikunci di dalam UKI (`configs/mkosi.conf`):
- `ro quiet console=tty0 console=ttyS0,115200n8` — dukungan konsol lokal & *serial OOB*.
- `lsm=landlock,lockdown,yama,apparmor,bpf` — aktifkan seluruh LSM *hardening* (termasuk Landlock UDP & AppArmor *compressed policy* Linux 7.3).
- `lockdown=integrity` — mencegah modifikasi kernel saat *runtime*.
- `module.sig_enforce=1` — hanya modul kernel bertanda tangan yang boleh dimuat.
- `crashkernel=256M-2G:128M,2G-:256M` — reservasi memori untuk **`kdump`**.
- `systemd.watchdog-device=/dev/watchdog` — terhubung ke `RuntimeWatchdogSec=30s` di `systemd`.

---

## 5. Siklus Pembaruan Atomik A/B

1. **Build di CI/CD:** `mkosi` menghasilkan artefak `minedge-<versi>.efi`, `root.erofs`, `root.verity`, `root.verity.sig`, serta **SBOM (`Syft` SPDX/CycloneDX)** dan laporan **CVE (`Trivy`)**.
2. **Distribusi:** artefak ditandatangani *offline signing key* (HSM/KMS) lalu dipublikasikan ke *update server* TLS 1.3 (atau diunggah lokal via Web UI/CLI).
3. **Pemasangan:** `systemd-sysupdate` / `RAUC` menulis hanya ke **slot tidak aktif** (mis. saat berjalan di `A`, tulis ke `B`).
4. **Reboot & Verifikasi:** `systemd-boot` menetapkan `tries=3` pada Slot `B`. Jika `minedge-healthcheck.service` lulus dalam batas waktu (default 180 detik), Slot `B` ditandai *good*; jika gagal 3× berturut-turut, perangkat otomatis kembali ke Slot `A`.
5. **Factory Reset Aman (NISTIR 8425A):** menghapus kunci TPM/LUKS dan memformat ulang `STATE` serta `LOG_CRASH` sehingga seluruh token, sertifikat, dan log lokal musnah total.

---

## 6. Strategi *Installer* (ISO / USB / PXE)

- **USB / ISO Interaktif:** *Live UKI* hasil `mkosi` menampilkan *wizard* teks minimal (`tty0` / `ttyS0`) untuk memilih disk target, *password* admin awal unik (tanpa *default password*), dan menulis tabel partisi GPT A/B di atas.
- **Zero-Touch / Massal (ISP & Data Center):** *boot* via **iPXE** menggunakan parameter `minedge.disk=/dev/nvme0n1 minedge.autoinstall=<url>` di atas HTTPS + mTLS.
