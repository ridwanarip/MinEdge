# Kebijakan Keamanan — MinEdge (`MinEdge OS`)

Proyek **MinEdge** berkomitmen memenuhi prinsip *secure-by-design* sesuai **EU Cyber Resilience Act (Regulation (EU) 2024/2847)**, **ETSI EN 303 645**, dan **NISTIR 8425A**.

## Melaporkan Kerentanan (Coordinated Vulnerability Disclosure)

Jangan membuka *public issue* untuk kerentanan keamanan yang belum diperbaiki. Laporkan secara privat melalui fitur **GitHub Security Advisories** pada repositori proyek atau kontak keamanan resmi pengelola.

Sertakan informasi berikut:
- Komponen & versi yang terdampak (mis. kernel, `minedge-fwd`, skema YANG, `mkosi.conf`).
- Langkah reproduksi atau *Proof of Concept* minimal.
- Dampak yang diperkirakan (mis. *elevation of privilege*, *remote code execution*, *bypass firewall*).

## Target Waktu Respons (Selaras EU CRA Pasal 14)

- **Konfirmasi penerimaan:** ≤ 24 jam.
- **Penilaian awal & triase teknis:** ≤ 72 jam.
- **Mitigasi / perbaikan & *advisory*:** sesegera mungkin berdasarkan tingkat keparahan; dukungan keamanan target rilis produksi minimal **5 tahun**.

## Versi yang Didukung

| Versi / Cabang | Status Dukungan |
| :--- | :--- |
| `main` (Baseline Linux 7.3 LTS) | Aktif dipelihara |
