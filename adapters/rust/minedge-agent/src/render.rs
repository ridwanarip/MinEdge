use std::collections::BTreeMap;
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};

use crate::contract::{validate_contract, MinedgeConfig, QosEngine};
use crate::json::{to_json_string, JsonValue};
use crate::transaction::write_atomic_secure;

fn is_safe_iface_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 15
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn ensure_valid(config: &MinedgeConfig, allow_profil_2: bool) -> Result<(), String> {
    let errors = validate_contract(config, allow_profil_2);
    if errors.is_empty() {
        Ok(())
    } else {
        Err(format!("Validasi kontrak gagal: {}", errors.join("; ")))
    }
}

fn parse_v4_cidr_parts(cidr: &str) -> Result<(u32, u8, u32), String> {
    let (ip_str, pref_str) = cidr
        .split_once('/')
        .ok_or_else(|| format!("CIDR IPv4 tidak valid '{cidr}'"))?;
    let ip: Ipv4Addr = ip_str
        .parse()
        .map_err(|e| format!("Alamat IPv4 tidak valid '{ip_str}': {e}"))?;
    let prefix: u8 = pref_str
        .parse()
        .map_err(|e| format!("Prefix IPv4 tidak valid '{pref_str}': {e}"))?;
    if prefix > 30 {
        return Err(format!("Subnet IPv4 '{cidr}' terlalu kecil untuk DHCP pool"));
    }
    let mask = if prefix == 0 {
        0
    } else {
        !0u32 << (32 - prefix)
    };
    let net = u32::from(ip) & mask;
    let bcast = net | !mask;
    Ok((net, prefix, bcast))
}

fn build_dhcp4_subnet(
    id: u16,
    cidr: &str,
    iface: &str,
    pool_start_offset: u32,
    pool_end_margin: u32,
) -> Result<JsonValue, String> {
    if !is_safe_iface_name(iface) {
        return Err(format!("Nama interface DHCP tidak valid: '{iface}'"));
    }
    let (net, _prefix, bcast) = parse_v4_cidr_parts(cidr)?;
    let size = bcast - net;
    let gw = Ipv4Addr::from(net + 1);
    let start_off = if size > pool_start_offset + pool_end_margin + 1 {
        pool_start_offset
    } else {
        2
    };
    let end_off = if size > start_off + pool_end_margin {
        size - pool_end_margin
    } else {
        size - 1
    };
    if start_off >= end_off {
        return Err(format!("Rentang pool DHCP tidak valid pada subnet '{cidr}'"));
    }
    let pool_start = Ipv4Addr::from(net + start_off);
    let pool_end = Ipv4Addr::from(net + end_off);

    let make_opt = |name: &str, data: &str| {
        let mut opt = BTreeMap::new();
        opt.insert("name".to_string(), JsonValue::Str(name.to_string()));
        opt.insert("data".to_string(), JsonValue::Str(data.to_string()));
        JsonValue::Object(opt)
    };

    let mut pool = BTreeMap::new();
    pool.insert("pool".to_string(), JsonValue::Str(format!("{pool_start} - {pool_end}")));

    let gw_str = gw.to_string();
    let mut subnet = BTreeMap::new();
    subnet.insert("id".to_string(), JsonValue::Number(f64::from(id)));
    subnet.insert("subnet".to_string(), JsonValue::Str(cidr.to_string()));
    subnet.insert("interface".to_string(), JsonValue::Str(iface.to_string()));
    subnet.insert("pools".to_string(), JsonValue::Array(vec![JsonValue::Object(pool)]));
    subnet.insert(
        "option-data".to_string(),
        JsonValue::Array(vec![
            make_opt("routers", &gw_str),
            make_opt("domain-name-servers", &gw_str),
            make_opt("ntp-servers", &gw_str),
        ]),
    );
    Ok(JsonValue::Object(subnet))
}

fn qos_engine_name(engine: QosEngine) -> &'static str {
    match engine {
        QosEngine::None => "none",
        QosEngine::Cake => "cake",
        QosEngine::AccelShaper => "accel-shaper",
        QosEngine::Libreqos => "libreqos",
    }
}

/// Render ruleset `nftables` (`table inet minedge`) secara fail-closed dari `MinedgeConfig`.
pub fn render_nftables(config: &MinedgeConfig, allow_profil_2: bool) -> Result<String, String> {
    ensure_valid(config, allow_profil_2)?;

    for dev in &config.bypass_devices {
        if !is_safe_iface_name(dev) {
            return Err(format!("Nama device flowtable tidak aman: '{dev}'"));
        }
    }

    let cgnat = config
        .cgnat_ipv4_prefix
        .as_deref()
        .unwrap_or("100.64.0.0/16");
    let mgmt_v4 = config
        .management_ipv4
        .as_deref()
        .unwrap_or("10.250.0.0/24");
    let hotspot_vlan = config
        .vlans
        .iter()
        .find(|v| v.id == 300 || v.name == "hotspot-captive");
    let hotspot_pool = hotspot_vlan
        .and_then(|v| v.ipv4.as_deref())
        .unwrap_or("10.251.0.0/22");
    let hotspot_if = format!("br-lan.{}", hotspot_vlan.map_or(300, |v| v.id));
    let mgmt_if = format!("br-lan.{}", config.management_vlan_id);
    let bng_if = format!(
        "br-lan.{}",
        config
            .vlans
            .iter()
            .find(|v| v.name == "bng-subscribers")
            .map_or(200, |v| v.id)
    );

    let mut coa_v4 = Vec::new();
    let mut coa_v6 = Vec::new();
    for cidr in &config.coa_allowlist_cidrs {
        if cidr.contains(':') {
            coa_v6.push(cidr.as_str());
        } else {
            coa_v4.push(cidr.as_str());
        }
    }

    let use_flowtable = config.flowtable_enabled
        && config.qos_engine != QosEngine::Libreqos
        && !config.bypass_devices.is_empty();

    let mut out = String::new();
    out.push_str("#!/usr/sbin/nft -f\n");
    out.push_str("# Dihasilkan otomatis oleh minedge-agent (fail-closed)\n\n");
    out.push_str("flush ruleset\n\n");
    out.push_str("define WAN_IF = \"eth0\"\n");
    out.push_str("define CORE_IF = \"eth1\"\n");
    out.push_str("define HA_IF = \"eth3\"\n");
    out.push_str(&format!("define MGMT_IF = \"{mgmt_if}\"\n"));
    out.push_str(&format!("define BNG_IF = \"{bng_if}\"\n"));
    out.push_str(&format!("define HOTSPOT_IF = \"{hotspot_if}\"\n"));
    out.push_str(&format!("define CGNAT_POOL_V4 = {cgnat}\n"));
    out.push_str(&format!("define HOTSPOT_POOL_V4 = {hotspot_pool}\n\n"));

    out.push_str("table inet minedge {\n");
    out.push_str("    set blocked_ipv4 {\n        type ipv4_addr\n        flags interval, timeout\n    }\n\n");
    out.push_str("    set blocked_ipv6 {\n        type ipv6_addr\n        flags interval, timeout\n    }\n\n");
    out.push_str(&format!(
        "    set mgmt_allowlist_v4 {{\n        type ipv4_addr\n        flags interval\n        elements = {{ {mgmt_v4} }}\n    }}\n\n"
    ));

    out.push_str("    set coa_allowlist_v4 {\n        type ipv4_addr\n        flags interval\n");
    if !coa_v4.is_empty() {
        out.push_str(&format!("        elements = {{ {} }}\n", coa_v4.join(", ")));
    }
    out.push_str("    }\n\n");

    out.push_str("    set coa_allowlist_v6 {\n        type ipv6_addr\n        flags interval\n");
    if !coa_v6.is_empty() {
        out.push_str(&format!("        elements = {{ {} }}\n", coa_v6.join(", ")));
    }
    out.push_str("    }\n\n");

    out.push_str("    set shaped_pools_v4 {\n        type ipv4_addr\n        flags interval\n        elements = { $CGNAT_POOL_V4, $HOTSPOT_POOL_V4 }\n    }\n\n");

    if use_flowtable {
        let quoted: Vec<String> = config
            .bypass_devices
            .iter()
            .map(|d| format!("\"{d}\""))
            .collect();
        out.push_str(&format!(
            "    flowtable fasttrack_transit {{\n        hook ingress priority filter\n        devices = {{ {} }}\n    }}\n\n",
            quoted.join(", ")
        ));
    }

    out.push_str("    chain input {\n");
    out.push_str("        type filter hook input priority filter; policy drop;\n\n");
    out.push_str("        iif \"lo\" accept\n");
    out.push_str("        ct state established,related accept\n");
    out.push_str("        ct state invalid drop\n");
    out.push_str("        ip protocol icmp icmp type { echo-request, echo-reply, destination-unreachable, time-exceeded, parameter-problem } limit rate 20/second burst 40 packets accept\n");
    out.push_str("        ip6 nexthdr icmpv6 icmpv6 type { echo-request, echo-reply, destination-unreachable, packet-too-big, time-exceeded, parameter-problem, nd-router-solicit, nd-router-advert, nd-neighbor-solicit, nd-neighbor-advert } accept\n");
    out.push_str("        iifname $WAN_IF tcp dport 179 accept\n");
    out.push_str("        iifname $WAN_IF udp dport { 3784, 3785, 4784 } accept\n");
    out.push_str("        iifname { $WAN_IF, $CORE_IF } ip protocol ospf accept\n");
    out.push_str("        iifname $HA_IF ip protocol vrrp accept\n");
    out.push_str("        iifname $HA_IF udp dport { 3780, 3784, 3785, 4784 } accept\n");
    out.push_str("        iifname $WAN_IF udp dport { 500, 4500, 51820 } accept\n");
    out.push_str("        iifname $WAN_IF ip protocol esp accept\n");
    if config.coa_enabled {
        out.push_str("        ip saddr @coa_allowlist_v4 udp dport 3799 accept\n");
        out.push_str("        ip6 saddr @coa_allowlist_v6 udp dport 3799 accept\n");
    }
    out.push_str("        iifname $MGMT_IF ip saddr @mgmt_allowlist_v4 tcp dport { 22, 443, 830, 9339 } accept\n");
    out.push_str("        iifname { $MGMT_IF, $HOTSPOT_IF, $BNG_IF, \"ppp*\", \"ipoe*\" } udp dport { 53, 123 } accept\n");
    out.push_str("        iifname { $MGMT_IF, $HOTSPOT_IF, $BNG_IF, \"ppp*\", \"ipoe*\" } tcp dport 53 accept\n");
    out.push_str("        iifname { $MGMT_IF, $HOTSPOT_IF, $BNG_IF } udp dport { 67, 68 } accept\n");
    out.push_str("        iifname { $MGMT_IF, $BNG_IF, \"ppp*\", \"ipoe*\" } udp dport 547 accept\n");
    out.push_str("        iifname $HOTSPOT_IF tcp dport 2050 accept\n");
    out.push_str("    }\n\n");

    out.push_str("    chain forward {\n");
    out.push_str("        type filter hook forward priority filter; policy drop;\n\n");
    out.push_str("        tcp flags syn / syn,rst tcp option maxseg size set rt mtu\n");
    out.push_str("        iifname $HOTSPOT_IF ip saddr != $HOTSPOT_POOL_V4 drop\n");
    out.push_str("        iifname $BNG_IF ip saddr != $CGNAT_POOL_V4 drop\n");
    out.push_str("        iifname { \"ppp*\", \"ipoe*\" } ip saddr != $CGNAT_POOL_V4 drop\n");
    if use_flowtable {
        out.push_str("        iifname $CORE_IF oifname $WAN_IF ip saddr != @shaped_pools_v4 ip daddr != @shaped_pools_v4 ip protocol { tcp, udp } ct state established flow add @fasttrack_transit\n");
        out.push_str("        iifname $WAN_IF oifname $CORE_IF ip saddr != @shaped_pools_v4 ip daddr != @shaped_pools_v4 ip protocol { tcp, udp } ct state established flow add @fasttrack_transit\n");
    }
    out.push_str("        ct state established,related accept\n");
    out.push_str("        ct state invalid drop\n");
    out.push_str("        ip saddr @blocked_ipv4 drop\n");
    out.push_str("        ip6 saddr @blocked_ipv6 drop\n");
    out.push_str("        iifname $BNG_IF oifname $WAN_IF accept\n");
    out.push_str("        iifname { \"ppp*\", \"ipoe*\" } oifname $WAN_IF accept\n");
    out.push_str("        iifname $HOTSPOT_IF oifname $WAN_IF accept\n");
    out.push_str("        iifname $CORE_IF oifname $WAN_IF accept\n");
    out.push_str("        iifname $WAN_IF oifname $CORE_IF accept\n");
    out.push_str("        iifname \"wg0\" oifname { $CORE_IF, $MGMT_IF } accept\n");
    out.push_str("        iifname { $CORE_IF, $MGMT_IF } oifname \"wg0\" accept\n");
    out.push_str("        meta ipsec exists iifname $WAN_IF oifname { $CORE_IF, $MGMT_IF } accept\n");
    out.push_str("        rt ipsec exists iifname { $CORE_IF, $MGMT_IF } oifname $WAN_IF accept\n");
    out.push_str("    }\n\n");

    out.push_str("    chain postrouting {\n");
    out.push_str("        type nat hook postrouting priority srcnat; policy accept;\n\n");
    out.push_str("        oifname $WAN_IF ip saddr $CGNAT_POOL_V4 masquerade\n");
    out.push_str("        oifname $WAN_IF ip saddr $HOTSPOT_POOL_V4 masquerade\n");
    out.push_str("    }\n}\n");

    Ok(out)
}

/// Render konfigurasi JSON `ISC Kea 3.0.x` DHCPv4 dari `MinedgeConfig`.
pub fn render_kea_dhcp4(config: &MinedgeConfig, allow_profil_2: bool) -> Result<String, String> {
    ensure_valid(config, allow_profil_2)?;

    let mut interfaces = Vec::new();
    let mut subnets = Vec::new();

    if let Some(mgmt_cidr) = &config.management_ipv4 {
        let iface = format!("br-lan.{}", config.management_vlan_id);
        subnets.push(build_dhcp4_subnet(config.management_vlan_id, mgmt_cidr, &iface, 100, 55)?);
        interfaces.push(JsonValue::Str(iface));
    }

    if let Some(hs) = config
        .vlans
        .iter()
        .find(|v| v.id == 300 || v.name == "hotspot-captive")
    {
        if let Some(hs_cidr) = &hs.ipv4 {
            let iface = format!("br-lan.{}", hs.id);
            subnets.push(build_dhcp4_subnet(hs.id, hs_cidr, &iface, 20, 5)?);
            interfaces.push(JsonValue::Str(iface));
        }
    }

    if subnets.is_empty() {
        return Err("Tidak ada subnet IPv4 yang dapat dirender untuk Kea DHCPv4.".to_string());
    }

    let mut if_cfg = BTreeMap::new();
    if_cfg.insert("interfaces".to_string(), JsonValue::Array(interfaces));

    let mut ctrl_sock = BTreeMap::new();
    ctrl_sock.insert("socket-type".to_string(), JsonValue::Str("unix".to_string()));
    ctrl_sock.insert(
        "socket-name".to_string(),
        JsonValue::Str("/run/kea/kea4-ctrl-socket".to_string()),
    );

    let mut lease_db = BTreeMap::new();
    lease_db.insert("type".to_string(), JsonValue::Str("memfile".to_string()));
    lease_db.insert("persist".to_string(), JsonValue::Bool(true));
    lease_db.insert(
        "name".to_string(),
        JsonValue::Str("/var/lib/kea/kea-leases4.csv".to_string()),
    );
    lease_db.insert("lfc-interval".to_string(), JsonValue::Number(3600.0));

    let mut ddns = BTreeMap::new();
    ddns.insert("enable-updates".to_string(), JsonValue::Bool(false));

    let mut log_out = BTreeMap::new();
    log_out.insert("output".to_string(), JsonValue::Str("stdout".to_string()));
    log_out.insert("pattern".to_string(), JsonValue::Str("%-5p %m\n".to_string()));
    let mut logger = BTreeMap::new();
    logger.insert("name".to_string(), JsonValue::Str("kea-dhcp4".to_string()));
    logger.insert(
        "output-options".to_string(),
        JsonValue::Array(vec![JsonValue::Object(log_out)]),
    );
    logger.insert("severity".to_string(), JsonValue::Str("INFO".to_string()));

    let mut dhcp4 = BTreeMap::new();
    dhcp4.insert("interfaces-config".to_string(), JsonValue::Object(if_cfg));
    dhcp4.insert(
        "control-sockets".to_string(),
        JsonValue::Array(vec![JsonValue::Object(ctrl_sock)]),
    );
    dhcp4.insert("lease-database".to_string(), JsonValue::Object(lease_db));
    dhcp4.insert(
        "ddns-qualifying-suffix".to_string(),
        JsonValue::Str("minedge.local".to_string()),
    );
    dhcp4.insert(
        "ddns-replace-client-name".to_string(),
        JsonValue::Str("when-not-present".to_string()),
    );
    dhcp4.insert("ddns-override-client-update".to_string(), JsonValue::Bool(true));
    dhcp4.insert("dhcp-ddns".to_string(), JsonValue::Object(ddns));
    dhcp4.insert("renew-timer".to_string(), JsonValue::Number(900.0));
    dhcp4.insert("rebind-timer".to_string(), JsonValue::Number(1800.0));
    dhcp4.insert("valid-lifetime".to_string(), JsonValue::Number(3600.0));
    dhcp4.insert("subnet4".to_string(), JsonValue::Array(subnets));
    dhcp4.insert("loggers".to_string(), JsonValue::Array(vec![JsonValue::Object(logger)]));

    let mut root = BTreeMap::new();
    root.insert("Dhcp4".to_string(), JsonValue::Object(dhcp4));
    Ok(format!("{}\n", to_json_string(&JsonValue::Object(root))))
}

/// Render skrip `tc` + `CAKE` idempoten hanya bila `qos_engine == QosEngine::Cake`.
pub fn render_cake_script(config: &MinedgeConfig, allow_profil_2: bool) -> Result<String, String> {
    ensure_valid(config, allow_profil_2)?;
    if config.qos_engine != QosEngine::Cake {
        return Err(format!(
            "Menolak render skrip CAKE karena qos_engine='{}' (mencegah double shaping).",
            qos_engine_name(config.qos_engine)
        ));
    }
    let iface = config.qos_interface.as_deref().unwrap_or("eth0");
    if !is_safe_iface_name(iface) {
        return Err(format!("Nama interface QoS tidak aman: '{iface}'"));
    }

    Ok(format!(
        "#!/usr/bin/env bash\n\
         # Dihasilkan otomatis oleh minedge-agent (pemilik shaping tunggal: CAKE)\n\
         set -euo pipefail\n\
         IFACE=\"{iface}\"\n\
         UP_MBIT=\"${{UP_MBIT:-100}}\"\n\
         DOWN_MBIT=\"${{DOWN_MBIT:-100}}\"\n\
         IFB_DEV=\"ifb-${{IFACE}}\"\n\
         tc qdisc replace dev \"${{IFACE}}\" root cake bandwidth \"${{UP_MBIT}}mbit\" diffserv4 dual-srchost nat wash ack-filter rtt 20ms\n\
         ip link show \"${{IFB_DEV}}\" >/dev/null 2>&1 || ip link add name \"${{IFB_DEV}}\" type ifb\n\
         ip link set dev \"${{IFB_DEV}}\" up\n\
         tc qdisc replace dev \"${{IFACE}}\" handle ffff: ingress\n\
         tc filter replace dev \"${{IFACE}}\" parent ffff: protocol all u32 match u32 0 0 action mirred egress redirect dev \"${{IFB_DEV}}\"\n\
         tc qdisc replace dev \"${{IFB_DEV}}\" root cake bandwidth \"${{DOWN_MBIT}}mbit\" diffserv4 dual-dsthost nat wash ingress rtt 20ms\n"
    ))
}

/// Render instance data **RFC 7951 JSON** yang selaras dengan `yang-models/minedge-services.yang`.
pub fn render_yang_instance_json(
    config: &MinedgeConfig,
    allow_profil_2: bool,
) -> Result<String, String> {
    ensure_valid(config, allow_profil_2)?;

    let mut fastpath = BTreeMap::new();
    fastpath.insert(
        "flowtable-enabled".to_string(),
        JsonValue::Bool(config.flowtable_enabled),
    );
    if !config.bypass_devices.is_empty() {
        fastpath.insert(
            "bypass-devices".to_string(),
            JsonValue::Array(
                config
                    .bypass_devices
                    .iter()
                    .cloned()
                    .map(JsonValue::Str)
                    .collect(),
            ),
        );
    }

    let mut qos = BTreeMap::new();
    qos.insert(
        "engine".to_string(),
        JsonValue::Str(qos_engine_name(config.qos_engine).to_string()),
    );
    qos.insert("default-rtt-ms".to_string(), JsonValue::Number(20.0));

    let access_vlan = config
        .vlans
        .iter()
        .find(|v| v.name == "bng-subscribers")
        .map_or(200, |v| v.id);
    let mut radius = BTreeMap::new();
    if !config.radius_servers.is_empty() {
        radius.insert(
            "server-ip".to_string(),
            JsonValue::Array(
                config
                    .radius_servers
                    .iter()
                    .cloned()
                    .map(JsonValue::Str)
                    .collect(),
            ),
        );
    }
    radius.insert(
        "acct-interim-interval".to_string(),
        JsonValue::Number(f64::from(config.acct_interim_interval_sec)),
    );
    radius.insert("coa-enabled".to_string(), JsonValue::Bool(config.coa_enabled));
    radius.insert("coa-udp-port".to_string(), JsonValue::Number(3799.0));
    if !config.coa_allowlist_cidrs.is_empty() {
        radius.insert(
            "coa-allowlist".to_string(),
            JsonValue::Array(
                config
                    .coa_allowlist_cidrs
                    .iter()
                    .cloned()
                    .map(JsonValue::Str)
                    .collect(),
            ),
        );
    }

    let mut bng = BTreeMap::new();
    bng.insert("enabled".to_string(), JsonValue::Bool(config.bng_enabled));
    bng.insert("access-vlan".to_string(), JsonValue::Number(f64::from(access_vlan)));
    if let Some(cgnat) = &config.cgnat_ipv4_prefix {
        bng.insert("cgnat-pool".to_string(), JsonValue::Str(cgnat.clone()));
    }
    if let Some(pd_block) = &config.ipv6_pd_global_block {
        bng.insert("ipv6-pd-block".to_string(), JsonValue::Str(pd_block.clone()));
    }
    if let Some(pd_size) = config.ipv6_pd_delegation_size {
        bng.insert("ipv6-pd-size".to_string(), JsonValue::Number(f64::from(pd_size)));
    }
    bng.insert("radius".to_string(), JsonValue::Object(radius));

    let mut dhcp = BTreeMap::new();
    dhcp.insert("enabled".to_string(), JsonValue::Bool(true));
    dhcp.insert("ddns-sync".to_string(), JsonValue::Bool(true));

    let hotspot_vlan_id = config
        .vlans
        .iter()
        .find(|v| v.id == 300 || v.name == "hotspot-captive")
        .map_or(300, |v| v.id);
    let mut hotspot = BTreeMap::new();
    hotspot.insert("enabled".to_string(), JsonValue::Bool(false));
    hotspot.insert(
        "interface".to_string(),
        JsonValue::Str(format!("br-lan.{hotspot_vlan_id}")),
    );

    let mut inner = BTreeMap::new();
    inner.insert("fastpath".to_string(), JsonValue::Object(fastpath));
    inner.insert("qos".to_string(), JsonValue::Object(qos));
    inner.insert("bng".to_string(), JsonValue::Object(bng));
    inner.insert("dhcp".to_string(), JsonValue::Object(dhcp));
    inner.insert("hotspot".to_string(), JsonValue::Object(hotspot));

    let mut root = BTreeMap::new();
    root.insert(
        "minedge-services:minedge-services".to_string(),
        JsonValue::Object(inner),
    );
    Ok(format!("{}\n", to_json_string(&JsonValue::Object(root))))
}

/// Tulis seluruh artefak adapter yang relevan secara atomik (`0600` + `sync_all` + `rename`).
pub fn render_bundle(
    config: &MinedgeConfig,
    out_dir: &Path,
    allow_profil_2: bool,
) -> Result<Vec<PathBuf>, String> {
    let nft = render_nftables(config, allow_profil_2)?;
    let kea4 = render_kea_dhcp4(config, allow_profil_2)?;
    let yang_json = render_yang_instance_json(config, allow_profil_2)?;

    let mut written = Vec::new();
    let nft_path = out_dir.join("minedge.nft");
    write_atomic_secure(&nft_path, nft.as_bytes())?;
    written.push(nft_path);

    let kea_path = out_dir.join("kea-dhcp4.conf");
    write_atomic_secure(&kea_path, kea4.as_bytes())?;
    written.push(kea_path);

    let yang_path = out_dir.join("minedge-services.instance.json");
    write_atomic_secure(&yang_path, yang_json.as_bytes())?;
    written.push(yang_path);

    if config.qos_engine == QosEngine::Cake {
        let cake = render_cake_script(config, allow_profil_2)?;
        let cake_path = out_dir.join("apply-cake.sh");
        write_atomic_secure(&cake_path, cake.as_bytes())?;
        written.push(cake_path);
    }

    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse_json;

    #[test]
    fn nftables_omits_flowtable_for_libreqos() {
        let mut cfg = MinedgeConfig::baseline_profil_1();
        cfg.qos_engine = QosEngine::Libreqos;
        cfg.flowtable_enabled = false;
        let rendered = render_nftables(&cfg, false).unwrap();
        assert!(rendered.contains("table inet minedge"));
        assert!(rendered.contains("10.250.0.50/32"));
        assert!(!rendered.contains("flowtable fasttrack_transit"));
    }

    #[test]
    fn nftables_includes_flowtable_for_non_shaped_bypass_devices() {
        let mut cfg = MinedgeConfig::baseline_profil_1();
        cfg.qos_engine = QosEngine::None;
        cfg.flowtable_enabled = true;
        cfg.bypass_devices = vec!["eth0".to_string(), "eth1".to_string()];
        let rendered = render_nftables(&cfg, false).unwrap();
        assert!(rendered.contains("flowtable fasttrack_transit"));
        assert!(rendered.contains("\"eth0\", \"eth1\""));
    }

    #[test]
    fn nftables_rejects_invalid_contract() {
        let mut cfg = MinedgeConfig::baseline_profil_1();
        cfg.cgnat_ipv4_prefix = Some("192.168.10.0/24".to_string());
        assert!(render_nftables(&cfg, false).is_err());
    }

    #[test]
    fn kea4_emits_valid_kea3_json() {
        let cfg = MinedgeConfig::baseline_profil_1();
        let rendered = render_kea_dhcp4(&cfg, false).unwrap();
        let parsed = parse_json(&rendered).unwrap();
        let dhcp4 = parsed
            .as_object()
            .and_then(|m| m.get("Dhcp4"))
            .and_then(JsonValue::as_object)
            .unwrap();
        assert!(dhcp4.get("control-sockets").and_then(JsonValue::as_array).is_some());
        let subnets = dhcp4.get("subnet4").and_then(JsonValue::as_array).unwrap();
        assert_eq!(subnets.len(), 2);
    }

    #[test]
    fn cake_script_refuses_non_cake_engine() {
        let mut cfg = MinedgeConfig::baseline_profil_1();
        cfg.qos_engine = QosEngine::Libreqos;
        assert!(render_cake_script(&cfg, false).is_err());
    }

    #[test]
    fn cake_script_renders_for_cake_engine() {
        let mut cfg = MinedgeConfig::baseline_profil_1();
        cfg.qos_interface = Some("eth2".to_string());
        let script = render_cake_script(&cfg, false).unwrap();
        assert!(script.contains("IFACE=\"eth2\""));
        assert!(script.contains("ifb-"));
        assert!(script.contains("dual-srchost"));
    }

    #[test]
    fn yang_instance_json_matches_rfc7951_structure() {
        let cfg = MinedgeConfig::baseline_profil_1();
        let rendered = render_yang_instance_json(&cfg, false).unwrap();
        let parsed = parse_json(&rendered).unwrap();
        let root = parsed
            .as_object()
            .and_then(|m| m.get("minedge-services:minedge-services"))
            .and_then(JsonValue::as_object)
            .unwrap();
        assert_eq!(
            root.get("qos")
                .and_then(JsonValue::as_object)
                .and_then(|q| q.get("engine"))
                .and_then(JsonValue::as_str),
            Some("cake")
        );
        assert_eq!(
            root.get("bng")
                .and_then(JsonValue::as_object)
                .and_then(|b| b.get("cgnat-pool"))
                .and_then(JsonValue::as_str),
            Some("100.64.0.0/16")
        );
    }

    #[test]
    fn render_bundle_writes_all_expected_files() {
        let cfg = MinedgeConfig::baseline_profil_1();
        let out_dir = std::env::temp_dir().join(format!("minedge-render-{}", std::process::id()));
        let paths = render_bundle(&cfg, &out_dir, false).unwrap();
        assert_eq!(paths.len(), 4);
        assert!(out_dir.join("minedge.nft").exists());
        assert!(out_dir.join("kea-dhcp4.conf").exists());
        assert!(out_dir.join("minedge-services.instance.json").exists());
        assert!(out_dir.join("apply-cake.sh").exists());
        let _ = std::fs::remove_dir_all(&out_dir);
    }
}
