#ifndef MINEDGE_XDP_COMMON_H
#define MINEDGE_XDP_COMMON_H

/* MinEdge OS — Shared ABI between XDP/eBPF program and userspace loader
 * Sesuai skema: yang/minedge-xdp.yang
 */

#ifdef __BPF__
#include <linux/types.h>
#else
#include <stdint.h>
typedef uint8_t  __u8;
typedef uint16_t __u16;
typedef uint32_t __u32;
typedef uint64_t __u64;
#endif

#define MINEDGE_XDP_MAX_VLAN_DEPTH 2
#define MINEDGE_XDP_MAX_BLOCKLIST  65536
#define MINEDGE_XDP_ONE_SEC_NS     1000000000ULL

struct minedge_xdp_cfg {
  __u32 enabled;            /* 0 = pass all, 1 = enforce blocklist + ratelimit */
  __u32 require_signed_bpf; /* informative flag for loader enforcement */
  __u32 syn_pps_limit;      /* 0 = unlimited */
  __u32 udp_pps_limit;      /* 0 = unlimited */
};

struct minedge_xdp_stats {
  __u64 dropped_packets;
  __u64 passed_packets;
  __u64 syn_dropped;
  __u64 udp_dropped;
  __u64 blocklist_dropped;
};

struct minedge_xdp_rl_state {
  __u64 window_start_ns;
  __u64 syn_count;
  __u64 udp_count;
};

struct minedge_lpm_v4_key {
  __u32 prefixlen;
  __u8  data[4];
};

struct minedge_lpm_v6_key {
  __u32 prefixlen;
  __u8  data[16];
};

#endif /* MINEDGE_XDP_COMMON_H */
