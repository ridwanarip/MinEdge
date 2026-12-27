use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

const RFC6598_ADDR: u32 = u32::from_be_bytes([100, 64, 0, 0]);
const RFC6598_PREFIX: u8 = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ipv4Net {
    network: u32,
    prefix: u8,
}

impl Ipv4Net {
    pub fn parse(raw: &str) -> Result<Self, String> {
        let (ip_str, prefix_str) = raw
            .split_once('/')
            .ok_or_else(|| format!("CIDR IPv4 tidak valid '{raw}' (format wajib addr/prefix)"))?;
        let ip: Ipv4Addr = ip_str
            .parse()
            .map_err(|e| format!("Alamat IPv4 tidak valid '{ip_str}': {e}"))?;
        let prefix: u8 = prefix_str
            .parse()
            .map_err(|e| format!("Prefix length IPv4 tidak valid '{prefix_str}': {e}"))?;
        if prefix > 32 {
            return Err(format!("Prefix length IPv4 melebihi 32: '{raw}'"));
        }
        let mask = ipv4_mask(prefix);
        Ok(Self {
            network: u32::from(ip) & mask,
            prefix,
        })
    }

    pub fn prefix_len(&self) -> u8 {
        self.prefix
    }

    pub fn overlaps(&self, other: &Self) -> bool {
        let self_mask = ipv4_mask(self.prefix);
        let other_mask = ipv4_mask(other.prefix);
        (self.network & other_mask) == other.network
            || (other.network & self_mask) == self.network
    }

    pub fn is_subnet_of(&self, supernet: &Self) -> bool {
        self.prefix >= supernet.prefix && (self.network & ipv4_mask(supernet.prefix)) == supernet.network
    }
}

fn ipv4_mask(prefix: u8) -> u32 {
    if prefix == 0 {
        0
    } else {
        !0u32 << (32 - prefix)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ipv6Net {
    network: u128,
    prefix: u8,
}

impl Ipv6Net {
    pub fn parse(raw: &str) -> Result<Self, String> {
        let (ip_str, prefix_str) = raw
            .split_once('/')
            .ok_or_else(|| format!("CIDR IPv6 tidak valid '{raw}' (format wajib addr/prefix)"))?;
        let ip: Ipv6Addr = ip_str
            .parse()
            .map_err(|e| format!("Alamat IPv6 tidak valid '{ip_str}': {e}"))?;
        let prefix: u8 = prefix_str
            .parse()
            .map_err(|e| format!("Prefix length IPv6 tidak valid '{prefix_str}': {e}"))?;
        if prefix > 128 {
            return Err(format!("Prefix length IPv6 melebihi 128: '{raw}'"));
        }
        let mask = ipv6_mask(prefix);
        Ok(Self {
            network: u128::from(ip) & mask,
            prefix,
        })
    }

    pub fn prefix_len(&self) -> u8 {
        self.prefix
    }

    pub fn overlaps(&self, other: &Self) -> bool {
        let self_mask = ipv6_mask(self.prefix);
        let other_mask = ipv6_mask(other.prefix);
        (self.network & other_mask) == other.network
            || (other.network & self_mask) == self.network
    }
}

fn ipv6_mask(prefix: u8) -> u128 {
    if prefix == 0 {
        0
    } else {
        !0u128 << (128 - prefix)
    }
}

fn parse_ip_prefix_len(raw: &str) -> Result<u8, String> {
    if raw.contains(':') {
        Ipv6Net::parse(raw).map(|n| n.prefix_len())
    } else {
        Ipv4Net::parse(raw).map(|n| n.prefix_len())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QosEngine {
    None,
    Cake,
    AccelShaper,
    Libreqos,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VlanConfig {
    pub id: u16,
    pub name: String,
    pub ipv4: Option<String>,
    pub ipv6: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MinedgeConfig {
    pub kernel_target: String,
    pub profile: String,
    pub management_vlan_id: u16,
    pub management_ipv4: Option<String>,
    pub management_ipv6: Option<String>,
    pub loopback_ipv4_pool: Option<String>,
    pub vlans: Vec<VlanConfig>,
    pub cgnat_ipv4_prefix: Option<String>,
    pub cgnat_flowtable_bypass: bool,
    pub ipv6_pd_global_block: Option<String>,
    pub ipv6_pd_delegation_size: Option<u8>,
    pub bng_enabled: bool,
    pub radius_servers: Vec<String>,
    pub coa_enabled: bool,
    pub coa_allowlist_cidrs: Vec<String>,
    pub acct_interim_interval_sec: u32,
    pub flowtable_enabled: bool,
    pub bypass_devices: Vec<String>,
    pub qos_engine: QosEngine,
    pub qos_interface: Option<String>,
}

impl MinedgeConfig {
    /// Baseline Profil 1 yang selaras dengan `configs/ipam/plan.yaml`.
    pub fn baseline_profil_1() -> Self {
        Self {
            kernel_target: "7.3-lts".to_string(),
            profile: "profil-1-kernel-only".to_string(),
            management_vlan_id: 10,
            management_ipv4: Some("10.250.0.0/24".to_string()),
            management_ipv6: Some("2001:db8:fa::/64".to_string()),
            loopback_ipv4_pool: Some("10.255.0.0/24".to_string()),
            vlans: vec![
                VlanConfig {
                    id: 10,
                    name: "mgmt-oob".to_string(),
                    ipv4: None,
                    ipv6: None,
                },
                VlanConfig {
                    id: 20,
                    name: "ha-heartbeat".to_string(),
                    ipv4: Some("10.250.20.0/30".to_string()),
                    ipv6: None,
                },
                VlanConfig {
                    id: 100,
                    name: "transit-upstream".to_string(),
                    ipv4: Some("198.51.100.0/30".to_string()),
                    ipv6: Some("2001:db8:100::/126".to_string()),
                },
                VlanConfig {
                    id: 200,
                    name: "bng-subscribers".to_string(),
                    ipv4: None,
                    ipv6: None,
                },
                VlanConfig {
                    id: 300,
                    name: "hotspot-captive".to_string(),
                    ipv4: Some("10.251.0.0/22".to_string()),
                    ipv6: None,
                },
            ],
            cgnat_ipv4_prefix: Some("100.64.0.0/16".to_string()),
            cgnat_flowtable_bypass: false,
            ipv6_pd_global_block: Some("2001:db8:1000::/40".to_string()),
            ipv6_pd_delegation_size: Some(56),
            bng_enabled: false,
            radius_servers: vec!["10.250.0.50".to_string(), "10.250.0.51".to_string()],
            coa_enabled: true,
            coa_allowlist_cidrs: vec!["10.250.0.50/32".to_string(), "10.250.0.51/32".to_string()],
            acct_interim_interval_sec: 300,
            flowtable_enabled: false,
            bypass_devices: Vec::new(),
            qos_engine: QosEngine::Cake,
            qos_interface: None,
        }
    }
}

/// Validasi kontrak fail-closed untuk IPAM, CGNAT RFC 6598, CoA, dan anti-konflik fast-path.
pub fn validate_contract(config: &MinedgeConfig, allow_profil_2: bool) -> Vec<String> {
    let mut errors = Vec::new();
    let rfc6598 = Ipv4Net {
        network: RFC6598_ADDR,
        prefix: RFC6598_PREFIX,
    };

    if config.kernel_target != "7.3-lts" {
        errors.push(format!(
            "kernel_target harus '7.3-lts' (ditemukan: '{}')",
            config.kernel_target
        ));
    }

    if !allow_profil_2 && config.profile != "profil-1-kernel-only" {
        errors.push(format!(
            "profile '{}' di luar cakupan MVP (wajib 'profil-1-kernel-only' atau izinkan profil 2)",
            config.profile
        ));
    }

    let mut v4_allocs: Vec<(String, Ipv4Net)> = Vec::new();
    let mut v6_allocs: Vec<(String, Ipv6Net)> = Vec::new();

    if let Some(raw) = config.management_ipv4.as_deref() {
        match Ipv4Net::parse(raw) {
            Ok(net) => v4_allocs.push(("management.ipv4".to_string(), net)),
            Err(e) => errors.push(format!("management.ipv4: {e}")),
        }
    }
    if let Some(raw) = config.management_ipv6.as_deref() {
        match Ipv6Net::parse(raw) {
            Ok(net) => v6_allocs.push(("management.ipv6".to_string(), net)),
            Err(e) => errors.push(format!("management.ipv6: {e}")),
        }
    }
    if let Some(raw) = config.loopback_ipv4_pool.as_deref() {
        match Ipv4Net::parse(raw) {
            Ok(net) => v4_allocs.push(("loopbacks.ipv4_pool".to_string(), net)),
            Err(e) => errors.push(format!("loopbacks.ipv4_pool: {e}")),
        }
    }

    let mut seen_vlans = HashSet::new();
    for vlan in &config.vlans {
        if !seen_vlans.insert(vlan.id) {
            errors.push(format!("VLAN ID duplikat terdeteksi: {}", vlan.id));
        }
        if vlan.id == config.management_vlan_id {
            continue;
        }
        if let Some(raw) = vlan.ipv4.as_deref() {
            match Ipv4Net::parse(raw) {
                Ok(net) => v4_allocs.push((format!("vlans[{}].ipv4", vlan.id), net)),
                Err(e) => errors.push(format!("vlans[{}].ipv4: {e}", vlan.id)),
            }
        }
        if let Some(raw) = vlan.ipv6.as_deref() {
            match Ipv6Net::parse(raw) {
                Ok(net) => v6_allocs.push((format!("vlans[{}].ipv6", vlan.id), net)),
                Err(e) => errors.push(format!("vlans[{}].ipv6: {e}", vlan.id)),
            }
        }
    }

    if let Some(raw) = config.cgnat_ipv4_prefix.as_deref() {
        match Ipv4Net::parse(raw) {
            Ok(net) => {
                if !net.is_subnet_of(&rfc6598) {
                    errors.push(format!(
                        "subscriber_pools.cgnat_ipv4.prefix '{raw}' wajib berada di dalam RFC 6598 (100.64.0.0/10)"
                    ));
                }
                v4_allocs.push(("subscriber_pools.cgnat_ipv4.prefix".to_string(), net));
            }
            Err(e) => errors.push(format!("subscriber_pools.cgnat_ipv4.prefix: {e}")),
        }
    }

    if let Some(raw) = config.ipv6_pd_global_block.as_deref() {
        match Ipv6Net::parse(raw) {
            Ok(net) => {
                if let Some(pd_size) = config.ipv6_pd_delegation_size {
                    if !(48..=64).contains(&pd_size) {
                        errors.push(
                            "subscriber_pools.ipv6_pd.delegation_size harus antara 48..64"
                                .to_string(),
                        );
                    } else if pd_size <= net.prefix_len() {
                        errors.push(format!(
                            "delegation_size (/{pd_size}) harus lebih panjang dari global_block (/{})",
                            net.prefix_len()
                        ));
                    }
                }
                v6_allocs.push(("subscriber_pools.ipv6_pd.global_block".to_string(), net));
            }
            Err(e) => errors.push(format!("subscriber_pools.ipv6_pd.global_block: {e}")),
        }
    }

    for i in 0..v4_allocs.len() {
        for j in (i + 1)..v4_allocs.len() {
            if v4_allocs[i].1.overlaps(&v4_allocs[j].1) {
                errors.push(format!(
                    "Overlap IPv4 terdeteksi: {} vs {}",
                    v4_allocs[i].0, v4_allocs[j].0
                ));
            }
        }
    }

    for i in 0..v6_allocs.len() {
        for j in (i + 1)..v6_allocs.len() {
            if v6_allocs[i].1.overlaps(&v6_allocs[j].1) {
                errors.push(format!(
                    "Overlap IPv6 terdeteksi: {} vs {}",
                    v6_allocs[i].0, v6_allocs[j].0
                ));
            }
        }
    }

    if config.bng_enabled && config.radius_servers.is_empty() {
        errors.push("aaa.radius_servers wajib berisi minimal 1 server saat BNG aktif".to_string());
    }
    for srv in &config.radius_servers {
        if srv.parse::<IpAddr>().is_err() {
            errors.push(format!("aaa.radius_servers: alamat IP tidak valid '{srv}'"));
        }
    }

    if config.coa_enabled && (config.bng_enabled || !config.coa_allowlist_cidrs.is_empty()) {
        if config.coa_allowlist_cidrs.is_empty() {
            errors.push(
                "aaa.coa_allowlist_cidrs wajib diisi saat BNG & CoA (UDP 3799) aktif".to_string(),
            );
        }
        for cidr in &config.coa_allowlist_cidrs {
            match parse_ip_prefix_len(cidr) {
                Ok(0) => {
                    errors.push(format!(
                        "Celah keamanan: coa_allowlist tidak boleh /0 ('{cidr}')"
                    ));
                }
                Ok(_) => {}
                Err(e) => errors.push(format!("aaa.coa_allowlist_cidrs: {e}")),
            }
        }
    }

    if config.flowtable_enabled {
        if config.bypass_devices.is_empty() {
            errors.push(
                "fastpath.bypass_devices wajib diisi interface fisik saat flowtable aktif"
                    .to_string(),
            );
        }
        for dev in &config.bypass_devices {
            if dev.starts_with("ppp") {
                errors.push(format!(
                    "fastpath.bypass_devices tidak boleh memakai interface virtual PPPoE: '{dev}'"
                ));
            }
        }
        if config.qos_engine == QosEngine::Libreqos {
            errors.push(
                "Konflik logika bisnis: matikan flowtable global saat memakai LibreQoS".to_string(),
            );
        }
        if matches!(config.qos_engine, QosEngine::Cake | QosEngine::AccelShaper)
            && config.bng_enabled
        {
            errors.push(
                "Konflik logika bisnis: trafik pelanggan BNG yang di-shape tidak boleh melewati flowtable"
                    .to_string(),
            );
        }
        if config.qos_engine == QosEngine::Cake {
            if let Some(qos_if) = &config.qos_interface {
                if config.bypass_devices.contains(qos_if) {
                    errors.push(format!(
                        "Konflik logika bisnis: flowtable tidak boleh terpasang pada interface CAKE '{qos_if}'"
                    ));
                }
            }
        }
    }

    if config.cgnat_flowtable_bypass && config.qos_engine != QosEngine::None {
        errors.push(
            "Konflik logika bisnis: subscriber_pools.cgnat_ipv4.flowtable_bypass tidak boleh true saat QoS aktif"
                .to_string(),
        );
    }

    errors
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valid_baseline_passes() {
        let cfg = MinedgeConfig::baseline_profil_1();
        assert!(validate_contract(&cfg, false).is_empty());
    }

    #[test]
    fn rejects_non_7_3_kernel_and_profil_2() {
        let mut cfg = MinedgeConfig::baseline_profil_1();
        cfg.kernel_target = "6.12-lts".to_string();
        cfg.profile = "profil-2-vpp-dpdk".to_string();
        let errs = validate_contract(&cfg, false);
        assert!(errs.iter().any(|e| e.contains("7.3-lts")));
        assert!(errs.iter().any(|e| e.contains("MVP")));
    }

    #[test]
    fn rejects_cgnat_outside_rfc6598() {
        let mut cfg = MinedgeConfig::baseline_profil_1();
        cfg.cgnat_ipv4_prefix = Some("192.168.50.0/24".to_string());
        let errs = validate_contract(&cfg, false);
        assert!(errs.iter().any(|e| e.contains("RFC 6598")));
    }

    #[test]
    fn detects_ipv4_and_ipv6_overlap_and_duplicate_vlan() {
        let mut cfg = MinedgeConfig::baseline_profil_1();
        cfg.vlans.push(VlanConfig {
            id: 200,
            name: "dup".to_string(),
            ipv4: Some("10.250.0.128/25".to_string()),
            ipv6: Some("2001:db8:fa::/80".to_string()),
        });
        let errs = validate_contract(&cfg, false);
        assert!(errs.iter().any(|e| e.contains("duplikat")));
        assert!(errs.iter().any(|e| e.contains("Overlap IPv4")));
        assert!(errs.iter().any(|e| e.contains("Overlap IPv6")));
    }

    #[test]
    fn rejects_wildcard_coa_allowlist() {
        let mut cfg = MinedgeConfig::baseline_profil_1();
        cfg.bng_enabled = true;
        cfg.coa_allowlist_cidrs = vec!["0.0.0.0/0".to_string()];
        let errs = validate_contract(&cfg, false);
        assert!(errs.iter().any(|e| e.contains("/0")));
    }

    #[test]
    fn rejects_flowtable_conflicts() {
        let mut cfg = MinedgeConfig::baseline_profil_1();
        cfg.flowtable_enabled = true;
        cfg.bypass_devices = vec!["eth0".to_string(), "pppoe-100".to_string()];
        cfg.qos_engine = QosEngine::Libreqos;
        cfg.cgnat_flowtable_bypass = true;
        let errs = validate_contract(&cfg, false);
        assert!(errs.iter().any(|e| e.contains("PPPoE")));
        assert!(errs.iter().any(|e| e.contains("LibreQoS")));
        assert!(errs.iter().any(|e| e.contains("flowtable_bypass")));
    }

    #[test]
    fn allows_profil_2_with_explicit_flag() {
        let mut cfg = MinedgeConfig::baseline_profil_1();
        cfg.profile = "profil-2-vpp-dpdk".to_string();
        assert!(validate_contract(&cfg, false).iter().any(|e| e.contains("MVP")));
        assert!(validate_contract(&cfg, true).is_empty());
    }

    #[test]
    fn rejects_invalid_ipv6_pd_size() {
        let mut cfg = MinedgeConfig::baseline_profil_1();
        cfg.ipv6_pd_delegation_size = Some(40);
        let errs = validate_contract(&cfg, false);
        assert!(errs.iter().any(|e| e.contains("delegation_size")));
    }

    #[test]
    fn rejects_empty_coa_allowlist_and_invalid_radius_ip() {
        let mut cfg = MinedgeConfig::baseline_profil_1();
        cfg.bng_enabled = true;
        cfg.coa_allowlist_cidrs.clear();
        cfg.radius_servers = vec!["bukan-ip".to_string()];
        let errs = validate_contract(&cfg, false);
        assert!(errs.iter().any(|e| e.contains("coa_allowlist")));
        assert!(errs.iter().any(|e| e.contains("alamat IP tidak valid")));
    }

    #[test]
    fn rejects_flowtable_on_cake_interface_without_bng() {
        let mut cfg = MinedgeConfig::baseline_profil_1();
        cfg.bng_enabled = false;
        cfg.flowtable_enabled = true;
        cfg.bypass_devices = vec!["eth0".to_string()];
        cfg.qos_engine = QosEngine::Cake;
        cfg.qos_interface = Some("eth0".to_string());
        let errs = validate_contract(&cfg, false);
        assert!(errs.iter().any(|e| e.contains("interface CAKE")));
    }
}
