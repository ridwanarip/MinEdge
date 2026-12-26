/* MinEdge OS — Stateless XDP DDoS & Blocklist Fast-Path (Linux 7.3 LTS)
 * License: Dual BSD/GPL (kompatibel Apache-2.0 repo & GPL BPF helpers)
 * Referensi skema: yang/minedge-xdp.yang
 */

#include <linux/bpf.h>
#include <linux/if_ether.h>
#include <linux/in.h>
#include <linux/ip.h>
#include <linux/ipv6.h>
#include <linux/tcp.h>
#include <linux/udp.h>
#include <stddef.h>
#include <bpf/bpf_endian.h>
#include <bpf/bpf_helpers.h>

#include "xdp_minedge_common.h"

#ifndef ETH_P_8021Q
#define ETH_P_8021Q 0x8100
#endif
#ifndef ETH_P_8021AD
#define ETH_P_8021AD 0x88A8
#endif

struct vlan_hdr {
  __be16 h_vlan_TCI;
  __be16 h_vlan_encapsulated_proto;
};

struct {
  __uint(type, BPF_MAP_TYPE_ARRAY);
  __uint(max_entries, 1);
  __type(key, __u32);
  __type(value, struct minedge_xdp_cfg);
} cfg_map SEC(".maps");

struct {
  __uint(type, BPF_MAP_TYPE_PERCPU_ARRAY);
  __uint(max_entries, 1);
  __type(key, __u32);
  __type(value, struct minedge_xdp_stats);
} stats_map SEC(".maps");

struct {
  __uint(type, BPF_MAP_TYPE_ARRAY);
  __uint(max_entries, 1);
  __type(key, __u32);
  __type(value, struct minedge_xdp_rl_state);
} rl_map SEC(".maps");

struct {
  __uint(type, BPF_MAP_TYPE_LPM_TRIE);
  __uint(max_entries, MINEDGE_XDP_MAX_BLOCKLIST);
  __uint(map_flags, BPF_F_NO_PREALLOC);
  __type(key, struct minedge_lpm_v4_key);
  __type(value, __u8);
} blocklist_v4 SEC(".maps");

struct {
  __uint(type, BPF_MAP_TYPE_LPM_TRIE);
  __uint(max_entries, MINEDGE_XDP_MAX_BLOCKLIST);
  __uint(map_flags, BPF_F_NO_PREALLOC);
  __type(key, struct minedge_lpm_v6_key);
  __type(value, __u8);
} blocklist_v6 SEC(".maps");

static __always_inline int check_ratelimit(const struct minedge_xdp_cfg *cfg,
                                           int is_syn, int is_udp,
                                           struct minedge_xdp_stats *stats) {
  __u32 key = 0;
  struct minedge_xdp_rl_state *rl = bpf_map_lookup_elem(&rl_map, &key);
  if (!rl)
    return 0;

  __u64 now = bpf_ktime_get_ns();
  __u64 prev_start = rl->window_start_ns;
  if (now - prev_start >= MINEDGE_XDP_ONE_SEC_NS) {
    if (__sync_val_compare_and_swap(&rl->window_start_ns, prev_start, now) == prev_start) {
      __sync_lock_test_and_set(&rl->syn_count, 0);
      __sync_lock_test_and_set(&rl->udp_count, 0);
    }
  }

  if (is_syn && cfg->syn_pps_limit > 0) {
    __u64 count = __sync_fetch_and_add(&rl->syn_count, 1) + 1;
    if (count > cfg->syn_pps_limit) {
      if (stats)
        stats->syn_dropped += 1;
      return 1;
    }
  }

  if (is_udp && cfg->udp_pps_limit > 0) {
    __u64 count = __sync_fetch_and_add(&rl->udp_count, 1) + 1;
    if (count > cfg->udp_pps_limit) {
      if (stats)
        stats->udp_dropped += 1;
      return 1;
    }
  }

  return 0;
}

SEC("xdp")
int minedge_xdp_drop(struct xdp_md *ctx) {
  void *data = (void *)(long)ctx->data;
  void *data_end = (void *)(long)ctx->data_end;

  __u32 key = 0;
  struct minedge_xdp_cfg *cfg = bpf_map_lookup_elem(&cfg_map, &key);
  struct minedge_xdp_stats *stats = bpf_map_lookup_elem(&stats_map, &key);

  if (!cfg || !cfg->enabled) {
    if (stats)
      stats->passed_packets += 1;
    return XDP_PASS;
  }

  struct ethhdr *eth = data;
  if ((void *)(eth + 1) > data_end)
    return XDP_PASS;

  __u16 h_proto = bpf_ntohs(eth->h_proto);
  void *nh = (void *)(eth + 1);

  /* Bounded VLAN / QinQ parsing (max 2 tags) for eBPF verifier safety */
#pragma unroll
  for (int i = 0; i < MINEDGE_XDP_MAX_VLAN_DEPTH; i++) {
    if (h_proto != ETH_P_8021Q && h_proto != ETH_P_8021AD)
      break;
    struct vlan_hdr *vh = nh;
    if ((void *)(vh + 1) > data_end)
      return XDP_PASS;
    h_proto = bpf_ntohs(vh->h_vlan_encapsulated_proto);
    nh = (void *)(vh + 1);
  }

  int l4_proto = 0;
  void *l4 = NULL;

  if (h_proto == ETH_P_IP) {
    struct iphdr *iph = nh;
    if ((void *)(iph + 1) > data_end)
      return XDP_PASS;
    if (iph->ihl < 5)
      return XDP_DROP;

    struct minedge_lpm_v4_key lpm4 = { .prefixlen = 32, .data = {0} };
    __builtin_memcpy(lpm4.data, &iph->saddr, 4);
    if (bpf_map_lookup_elem(&blocklist_v4, &lpm4)) {
      if (stats) {
        stats->dropped_packets += 1;
        stats->blocklist_dropped += 1;
      }
      return XDP_DROP;
    }

    __u32 ihl_bytes = (__u32)iph->ihl * 4;
    if ((void *)iph + ihl_bytes > data_end)
      return XDP_PASS;
    l4_proto = iph->protocol;
    l4 = (void *)iph + ihl_bytes;
  } else if (h_proto == ETH_P_IPV6) {
    struct ipv6hdr *ip6h = nh;
    if ((void *)(ip6h + 1) > data_end)
      return XDP_PASS;

    struct minedge_lpm_v6_key lpm6 = { .prefixlen = 128, .data = {0} };
    __builtin_memcpy(lpm6.data, &ip6h->saddr, 16);
    if (bpf_map_lookup_elem(&blocklist_v6, &lpm6)) {
      if (stats) {
        stats->dropped_packets += 1;
        stats->blocklist_dropped += 1;
      }
      return XDP_DROP;
    }

    l4_proto = ip6h->nexthdr;
    l4 = (void *)(ip6h + 1);
  } else {
    if (stats)
      stats->passed_packets += 1;
    return XDP_PASS;
  }

  int is_syn = 0;
  int is_udp = 0;

  if (l4_proto == IPPROTO_TCP) {
    struct tcphdr *tcph = l4;
    if ((void *)(tcph + 1) <= data_end && tcph->syn && !tcph->ack)
      is_syn = 1;
  } else if (l4_proto == IPPROTO_UDP) {
    struct udphdr *udph = l4;
    if ((void *)(udph + 1) <= data_end)
      is_udp = 1;
  }

  if (check_ratelimit(cfg, is_syn, is_udp, stats)) {
    if (stats)
      stats->dropped_packets += 1;
    return XDP_DROP;
  }

  if (stats)
    stats->passed_packets += 1;
  return XDP_PASS;
}

char _license[] SEC("license") = "Dual BSD/GPL";
