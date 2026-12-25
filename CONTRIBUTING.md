# Panduan Kontribusi — MinEdge (`MinEdge OS`)

Terima kasih telah berkontribusi pada **MinEdge**.

## Prinsip Utama
1. **Target Tunggal Linux 7.3 LTS:** seluruh spesifikasi kernel, konfigurasi, dan dokumentasi menargetkan **Linux 7.3 LTS**.
2. **Validasi Ketat & Tanpa Rahasia:** jangan pernah menyimpan *private key*, token PAT, atau kredensial di repositori.
3. **Single Source of Truth:** setiap perubahan konfigurasi layanan router harus didefinisikan di modul YANG (`yang/`) dan diterjemahkan oleh *adapter* (`adapters/`).

## Pemeriksaan Wajib Sebelum Membuka Pull Request

```bash
# 1. Jalankan seluruh unit test adapter
npm test

# 2. Pastikan sintaks server pratinjau & skrip valid
node --check preview.mjs
bash -n scripts/*.sh tests/lab/*.sh

# 3. Pastikan dry-run installer & lab harness berjalan bersih
bash scripts/minedge-install.sh --disk /dev/nvme0n1 --profile smb --dry-run
```

Di GitHub Actions (`.github/workflows/ci.yml`), seluruh perubahan juga akan diperiksa oleh `shellcheck`, `yanglint`, `nft -c -f`, SBOM SPDX (`Syft`), dan pemindaian CVE (`Trivy`).
