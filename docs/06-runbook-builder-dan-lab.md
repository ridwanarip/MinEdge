# MinEdge OS — Runbook Builder Linux 7.3 LTS & Uji Lab

**Versi:** 1.0  
**Diperbarui:** 26 Desember 2026  
**Target Kernel:** Linux 7.3 LTS (x86_64, UEFI Secure Boot, `dm-verity`)  
**Terkait:** `docs/02-spesifikasi-mkosi-partisi-ab.md`, `docs/04-rencana-uji-dan-kepatuhan.md`, `.github/workflows/ci-mkosi-dev.yml`, `.github/workflows/release-mkosi.yml`

> **Uji awal tanpa *self-hosted runner*:** Untuk validasi partisi GPT loop-device, build *image* `mkosi` *unsigned* (kernel distro Debian trixie), dan uji boot serial QEMU/OVMF di `ubuntu-latest`, jalankan workflow manual **`.github/workflows/ci-mkosi-dev.yml`** (`workflow_dispatch`, mode `repart-check`, `build-only`, atau `build-and-smoke`). Build produksi Linux 7.3 LTS + *signing* offline tetap memakai `release-mkosi.yml`.

---

## 1. Prasyarat *Self-Hosted Runner* (`minedge-builder`)

Workflow `.github/workflows/release-mkosi.yml` membutuhkan *runner* dengan label:

```text
[self-hosted, linux, x64, minedge-builder]
```

Spesifikasi minimum & paket wajib pada *runner*:
- CPU x86_64 dengan KVM aktif (`/dev/kvm`), RAM ≥ 16 GB, disk NVMe ≥ 80 GB.
- Kernel **Linux 7.3 LTS** beserta header (`linux-headers-7.3`) untuk kompilasi dan uji *verifier* eBPF.
- Paket build: `mkosi`, `systemd-repart`, `systemd-ukify`, `erofs-utils`, `cryptsetup`, `gdisk`, `clang`, `llvm`, `libbpf-dev`, `bpftool`, `qemu-system-x86`, `ovmf`, `swtpm`.
- Akses HSM/KMS *offline* atau PKCS#11 token untuk:
  - **UEFI Secure Boot & UKI signing** (`SecureBootKey=` / `SecureBootCertificate=`)
  - **`dm-verity` root hash signing** (`VerityKey=` / `VerityCertificate=`)
  - **Penandatanganan BPF object** (`ebpf/xdp_minedge_drop.bpf.o`) sebelum dipasang pada `wan0`.
- Gunakan skrip preflight `bash scripts/setup-minedge-runner.sh --check` (atau `--install-runner` / `--dry-run`) untuk memverifikasi kesiapan host builder.

> Jangan pernah menyimpan *private key* atau PAT di dalam repositori git atau *environment* workflow publik.

---

## 2. Alur Build *Image* Rilis & *Signing*

1. **Staging & validasi overlay:**
   ```bash
   bash scripts/sync-mkosi-extra.sh --dest build/mkosi.extra --verify
   ```
2. **Kompilasi XDP/eBPF & *strip* debug info:**
   ```bash
   make -C ebpf clean all
   ```
   Tanda tangani `ebpf/xdp_minedge_drop.bpf.o` menggunakan kunci *offline* sebelum disalin ke *image* produksi (wajib saat `minedge-xdp:xdp.require-signed-bpf = true`).
3. **Jalankan `release-mkosi.yml`:**
   - Otomatis saat push tag semver `v*.*.*`, atau manual lewat `workflow_dispatch` (pilih profil `baseline` atau `edge`).
   - Menghasilkan `build/out/minedge-os.raw` (9 partisi GPT sesuai `mkosi.repart/`, Slot A berlabel `minedge-os_<ver>`, Slot B berlabel `_empty`) dan `build/out/minedge-os.spdx.json`.
4. **Verifikasi label partisi hasil build / instalasi manual:**
   ```bash
   bash scripts/minedge-install.sh --disk /dev/nvme0n1 --profile smb --version 0.1.0 --dry-run
   ```
   Pastikan Slot A memakai label `minedge-os_0.1.0` dan Slot B memakai `_empty` agar cocok dengan `MatchPattern=minedge-os_@v` pada `systemd/sysupdate.d/*.transfer`.

---

## 3. Uji Asap Boot & *Rollback* A/B (QEMU/OVMF)

1. Jalankan *dry-run* terlebih dahulu untuk memastikan argumen QEMU benar:
   ```bash
   bash tests/lab/qemu-ab-smoke.sh --image build/out/minedge-os.raw --dry-run
   ```
2. Jalankan uji penuh di host KVM (tanpa `--dry-run`):
   - Pastikan UKI Slot A boot dengan UEFI Secure Boot aktif dan `systemd-bless-boot good` berjalan tanpa error (didukung `ReadWritePaths=-/boot -/efi` di `minedge-healthcheck.service`).
   - Simulasikan kegagalan *healthcheck* pada Slot B dan verifikasi *automatic rollback* kembali ke Slot A.
   - Uji `scripts/minedge-factory-reset.sh --confirm-destroy-data` pada VM *scratch* dan pastikan partisi `STATE` & `LOG_CRASH` terhapus bersih tanpa menyentuh Slot A/B.

---

## 4. Uji Performa & Ketahanan (*Benchmarking Lab*)

1. **TRex RFC 2544 / RFC 9004 (dengan PTP hardware timestamping):**
   - Gunakan profil `tests/lab/trex-rfc2544-profile.json`.
   - Catat *throughput*, *packet loss*, serta latensi p50/p99/p99.9 untuk ukuran frame 64B–1518B (baseline *stateful firewall* vs XDP *fast-path* aktif).
2. **Flent RRUL (*bufferbloat* & L4S AccECN):**
   ```bash
   bash tests/lab/flent-rrul-runner.sh --host <target-ip> --profile 1gbps --dry-run
   ```
   Jalankan tanpa `--dry-run` terhadap perangkat lab dan pastikan mark SQM `0x100` mengecualikan trafik QoS dari `flow add @ft` `nftables`.

---

## 5. Checklist Rilis Produksi (EU CRA / NISTIR 8425A)

- [ ] CI `MinEdge CI & Compliance Gates` hijau tanpa *warning* pada commit tag rilis.
- [ ] SBOM SPDX (`minedge-os.spdx.json`) tersimpan dan pemindaian Trivy `CRITICAL,HIGH` bersih.
- [ ] UKI, `dm-verity`, dan `xdp_minedge_drop.bpf.o` telah ditandatangani kunci produksi offline.
- [ ] Uji boot/rollback A/B QEMU/OVMF lulus 100%.
- [ ] Laporan TRex RFC 2544/9004 & Flent RRUL dilampirkan pada catatan rilis.
