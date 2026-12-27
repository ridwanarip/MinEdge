use std::collections::BTreeMap;

use crate::contract::{MinedgeConfig, QosEngine, VlanConfig};
use crate::json::{parse_json, JsonValue};

fn qos_to_str(engine: QosEngine) -> &'static str {
    match engine {
        QosEngine::None => "none",
        QosEngine::Cake => "cake",
        QosEngine::AccelShaper => "accel-shaper",
        QosEngine::Libreqos => "libreqos",
    }
}

fn parse_qos_str(raw: &str) -> Result<QosEngine, String> {
    match raw {
        "none" => Ok(QosEngine::None),
        "cake" => Ok(QosEngine::Cake),
        "accel-shaper" => Ok(QosEngine::AccelShaper),
        "libreqos" => Ok(QosEngine::Libreqos),
        other => Err(format!("qos.engine tidak dikenal: '{other}'")),
    }
}

fn opt_str_json(val: &Option<String>) -> JsonValue {
    match val {
        Some(s) => JsonValue::Str(s.clone()),
        None => JsonValue::Null,
    }
}

fn get_opt_string(obj: &BTreeMap<String, JsonValue>, key: &str) -> Option<String> {
    obj.get(key).and_then(JsonValue::as_str).map(ToString::to_string)
}

fn get_string_list(obj: &BTreeMap<String, JsonValue>, key: &str) -> Vec<String> {
    obj.get(key)
        .and_then(JsonValue::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(JsonValue::as_str)
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default()
}

pub fn config_to_json(cfg: &MinedgeConfig) -> JsonValue {
    let mut mgmt = BTreeMap::new();
    mgmt.insert(
        "vlan_id".to_string(),
        JsonValue::Number(f64::from(cfg.management_vlan_id)),
    );
    mgmt.insert("ipv4".to_string(), opt_str_json(&cfg.management_ipv4));
    mgmt.insert("ipv6".to_string(), opt_str_json(&cfg.management_ipv6));

    let mut loopbacks = BTreeMap::new();
    loopbacks.insert(
        "ipv4_pool".to_string(),
        opt_str_json(&cfg.loopback_ipv4_pool),
    );

    let vlans = cfg
        .vlans
        .iter()
        .map(|v| {
            let mut m = BTreeMap::new();
            m.insert("id".to_string(), JsonValue::Number(f64::from(v.id)));
            m.insert("name".to_string(), JsonValue::Str(v.name.clone()));
            m.insert("ipv4".to_string(), opt_str_json(&v.ipv4));
            m.insert("ipv6".to_string(), opt_str_json(&v.ipv6));
            JsonValue::Object(m)
        })
        .collect();

    let mut cgnat = BTreeMap::new();
    cgnat.insert("prefix".to_string(), opt_str_json(&cfg.cgnat_ipv4_prefix));
    cgnat.insert(
        "flowtable_bypass".to_string(),
        JsonValue::Bool(cfg.cgnat_flowtable_bypass),
    );

    let mut pd = BTreeMap::new();
    pd.insert(
        "global_block".to_string(),
        opt_str_json(&cfg.ipv6_pd_global_block),
    );
    pd.insert(
        "delegation_size".to_string(),
        match cfg.ipv6_pd_delegation_size {
            Some(sz) => JsonValue::Number(f64::from(sz)),
            None => JsonValue::Null,
        },
    );

    let mut sub_pools = BTreeMap::new();
    sub_pools.insert("cgnat_ipv4".to_string(), JsonValue::Object(cgnat));
    sub_pools.insert("ipv6_pd".to_string(), JsonValue::Object(pd));

    let mut bng = BTreeMap::new();
    bng.insert("enabled".to_string(), JsonValue::Bool(cfg.bng_enabled));

    let mut aaa = BTreeMap::new();
    aaa.insert(
        "radius_servers".to_string(),
        JsonValue::Array(
            cfg.radius_servers
                .iter()
                .map(|s| JsonValue::Str(s.clone()))
                .collect(),
        ),
    );
    aaa.insert("coa_enabled".to_string(), JsonValue::Bool(cfg.coa_enabled));
    aaa.insert(
        "coa_allowlist_cidrs".to_string(),
        JsonValue::Array(
            cfg.coa_allowlist_cidrs
                .iter()
                .map(|s| JsonValue::Str(s.clone()))
                .collect(),
        ),
    );
    aaa.insert(
        "acct_interim_interval_sec".to_string(),
        JsonValue::Number(f64::from(cfg.acct_interim_interval_sec)),
    );

    let mut fastpath = BTreeMap::new();
    fastpath.insert(
        "flowtable_enabled".to_string(),
        JsonValue::Bool(cfg.flowtable_enabled),
    );
    fastpath.insert(
        "bypass_devices".to_string(),
        JsonValue::Array(
            cfg.bypass_devices
                .iter()
                .map(|s| JsonValue::Str(s.clone()))
                .collect(),
        ),
    );

    let mut qos = BTreeMap::new();
    qos.insert(
        "engine".to_string(),
        JsonValue::Str(qos_to_str(cfg.qos_engine).to_string()),
    );
    qos.insert("interface".to_string(), opt_str_json(&cfg.qos_interface));

    let mut root = BTreeMap::new();
    root.insert(
        "kernel_target".to_string(),
        JsonValue::Str(cfg.kernel_target.clone()),
    );
    root.insert("profile".to_string(), JsonValue::Str(cfg.profile.clone()));
    root.insert("management".to_string(), JsonValue::Object(mgmt));
    root.insert("loopbacks".to_string(), JsonValue::Object(loopbacks));
    root.insert("vlans".to_string(), JsonValue::Array(vlans));
    root.insert(
        "subscriber_pools".to_string(),
        JsonValue::Object(sub_pools),
    );
    root.insert("bng".to_string(), JsonValue::Object(bng));
    root.insert("aaa".to_string(), JsonValue::Object(aaa));
    root.insert("fastpath".to_string(), JsonValue::Object(fastpath));
    root.insert("qos".to_string(), JsonValue::Object(qos));
    JsonValue::Object(root)
}

pub fn config_from_json_value(value: &JsonValue) -> Result<MinedgeConfig, String> {
    let root = value
        .as_object()
        .ok_or_else(|| "Konfigurasi JSON harus berupa objek tingkat atas.".to_string())?;

    let mgmt = root.get("management").and_then(JsonValue::as_object);
    let loopbacks = root.get("loopbacks").and_then(JsonValue::as_object);
    let sub_pools = root.get("subscriber_pools").and_then(JsonValue::as_object);
    let cgnat = sub_pools
        .and_then(|s| s.get("cgnat_ipv4"))
        .and_then(JsonValue::as_object);
    let pd = sub_pools
        .and_then(|s| s.get("ipv6_pd"))
        .and_then(JsonValue::as_object);
    let bng = root.get("bng").and_then(JsonValue::as_object);
    let aaa = root.get("aaa").and_then(JsonValue::as_object);
    let fastpath = root.get("fastpath").and_then(JsonValue::as_object);
    let qos = root.get("qos").and_then(JsonValue::as_object);

    let mut vlans = Vec::new();
    if let Some(arr) = root.get("vlans").and_then(JsonValue::as_array) {
        for item in arr {
            if let Some(obj) = item.as_object() {
                let id = obj
                    .get("id")
                    .and_then(JsonValue::as_f64)
                    .ok_or_else(|| "Setiap entri vlans wajib memiliki 'id' angka.".to_string())?
                    as u16;
                let name = get_opt_string(obj, "name").unwrap_or_default();
                vlans.push(VlanConfig {
                    id,
                    name,
                    ipv4: get_opt_string(obj, "ipv4"),
                    ipv6: get_opt_string(obj, "ipv6"),
                });
            }
        }
    }

    let qos_engine = match qos.and_then(|q| q.get("engine")).and_then(JsonValue::as_str) {
        Some(raw) => parse_qos_str(raw)?,
        None => QosEngine::Cake,
    };

    Ok(MinedgeConfig {
        kernel_target: get_opt_string(root, "kernel_target").unwrap_or_default(),
        profile: get_opt_string(root, "profile").unwrap_or_default(),
        management_vlan_id: mgmt
            .and_then(|m| m.get("vlan_id"))
            .and_then(JsonValue::as_f64)
            .map(|n| n as u16)
            .unwrap_or(10),
        management_ipv4: mgmt.and_then(|m| get_opt_string(m, "ipv4")),
        management_ipv6: mgmt.and_then(|m| get_opt_string(m, "ipv6")),
        loopback_ipv4_pool: loopbacks.and_then(|l| get_opt_string(l, "ipv4_pool")),
        vlans,
        cgnat_ipv4_prefix: cgnat.and_then(|c| get_opt_string(c, "prefix")),
        cgnat_flowtable_bypass: cgnat
            .and_then(|c| c.get("flowtable_bypass"))
            .and_then(JsonValue::as_bool)
            .unwrap_or(false),
        ipv6_pd_global_block: pd.and_then(|p| get_opt_string(p, "global_block")),
        ipv6_pd_delegation_size: pd
            .and_then(|p| p.get("delegation_size"))
            .and_then(JsonValue::as_f64)
            .map(|n| n as u8),
        bng_enabled: bng
            .and_then(|b| b.get("enabled"))
            .and_then(JsonValue::as_bool)
            .unwrap_or(false),
        radius_servers: aaa
            .map(|a| get_string_list(a, "radius_servers"))
            .unwrap_or_default(),
        coa_enabled: aaa
            .and_then(|a| a.get("coa_enabled"))
            .and_then(JsonValue::as_bool)
            .unwrap_or(true),
        coa_allowlist_cidrs: aaa
            .map(|a| get_string_list(a, "coa_allowlist_cidrs"))
            .unwrap_or_default(),
        acct_interim_interval_sec: aaa
            .and_then(|a| a.get("acct_interim_interval_sec"))
            .and_then(JsonValue::as_f64)
            .map(|n| n as u32)
            .unwrap_or(300),
        flowtable_enabled: fastpath
            .and_then(|f| f.get("flowtable_enabled"))
            .and_then(JsonValue::as_bool)
            .unwrap_or(false),
        bypass_devices: fastpath
            .map(|f| get_string_list(f, "bypass_devices"))
            .unwrap_or_default(),
        qos_engine,
        qos_interface: qos.and_then(|q| get_opt_string(q, "interface")),
    })
}

pub fn parse_config_json(raw: &str) -> Result<MinedgeConfig, String> {
    let val = parse_json(raw)?;
    config_from_json_value(&val)
}

fn strip_yaml_comment(line: &str) -> &str {
    let mut in_double = false;
    let mut in_single = false;
    for (idx, ch) in line.char_indices() {
        match ch {
            '"' if !in_single => in_double = !in_double,
            '\'' if !in_double => in_single = !in_single,
            '#' if !in_double && !in_single => return &line[..idx],
            _ => {}
        }
    }
    line
}

fn unquote_yaml(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        trimmed[1..trimmed.len() - 1].to_string()
    } else {
        trimmed.to_string()
    }
}

fn parse_yaml_bool(raw: &str) -> Result<bool, String> {
    match unquote_yaml(raw).to_ascii_lowercase().as_str() {
        "true" => Ok(true),
        "false" => Ok(false),
        other => Err(format!("nilai boolean YAML tidak valid: '{other}'")),
    }
}

/// Parser subset YAML terfokus (tanpa dependensi eksternal) untuk `configs/ipam/plan.yaml`.
pub fn parse_config_yaml(raw: &str) -> Result<MinedgeConfig, String> {
    let mut cfg = MinedgeConfig {
        kernel_target: String::new(),
        profile: String::new(),
        management_vlan_id: 10,
        management_ipv4: None,
        management_ipv6: None,
        loopback_ipv4_pool: None,
        vlans: Vec::new(),
        cgnat_ipv4_prefix: None,
        cgnat_flowtable_bypass: false,
        ipv6_pd_global_block: None,
        ipv6_pd_delegation_size: None,
        bng_enabled: false,
        radius_servers: Vec::new(),
        coa_enabled: true,
        coa_allowlist_cidrs: Vec::new(),
        acct_interim_interval_sec: 300,
        flowtable_enabled: false,
        bypass_devices: Vec::new(),
        qos_engine: QosEngine::Cake,
        qos_interface: None,
    };

    let mut path_stack: Vec<(usize, String)> = Vec::new();
    let mut current_list_key: Option<String> = None;

    for raw_line in raw.lines() {
        let without_comment = strip_yaml_comment(raw_line);
        let trimmed = without_comment.trim();
        if trimmed.is_empty() {
            continue;
        }
        let indent = without_comment
            .chars()
            .take_while(|c| *c == ' ')
            .count();

        if let Some(item_rest) = trimmed.strip_prefix("- ") {
            let item = item_rest.trim();
            while let Some((last_indent, _)) = path_stack.last() {
                if indent <= *last_indent {
                    path_stack.pop();
                } else {
                    break;
                }
            }
            let section = path_stack
                .iter()
                .map(|(_, k)| k.as_str())
                .collect::<Vec<&str>>()
                .join(".");

            if section == "vlans" {
                if let Some((k, v)) = item.split_once(':') {
                    let mut vlan = VlanConfig {
                        id: 0,
                        name: String::new(),
                        ipv4: None,
                        ipv6: None,
                    };
                    apply_vlan_field(&mut vlan, k.trim(), v.trim())?;
                    cfg.vlans.push(vlan);
                }
            } else if let Some(list_key) = current_list_key.as_deref() {
                let val = unquote_yaml(item);
                match (section.as_str(), list_key) {
                    ("aaa", "radius_servers") => cfg.radius_servers.push(val),
                    ("aaa", "coa_allowlist_cidrs") => cfg.coa_allowlist_cidrs.push(val),
                    ("fastpath", "bypass_devices") => cfg.bypass_devices.push(val),
                    _ => {}
                }
            }
            continue;
        }

        let Some((raw_key, raw_val)) = trimmed.split_once(':') else {
            continue;
        };
        let key = raw_key.trim();
        let val = raw_val.trim();

        while let Some((last_indent, _)) = path_stack.last() {
            if indent <= *last_indent {
                path_stack.pop();
            } else {
                break;
            }
        }

        let section = path_stack
            .iter()
            .map(|(_, k)| k.as_str())
            .collect::<Vec<&str>>()
            .join(".");

        if section == "vlans" && indent >= 4 {
            if let Some(last_vlan) = cfg.vlans.last_mut() {
                apply_vlan_field(last_vlan, key, val)?;
                continue;
            }
        }

        if val.is_empty() {
            current_list_key = None;
            match (section.as_str(), key) {
                ("aaa", "radius_servers")
                | ("aaa", "coa_allowlist_cidrs")
                | ("fastpath", "bypass_devices") => {
                    current_list_key = Some(key.to_string());
                }
                _ => {
                    path_stack.push((indent, key.to_string()));
                }
            }
            continue;
        }

        current_list_key = None;
        let scalar = unquote_yaml(val);
        match (section.as_str(), key) {
            ("", "kernel_target") => cfg.kernel_target = scalar,
            ("", "profile") => cfg.profile = scalar,
            ("management", "vlan_id") => {
                cfg.management_vlan_id = scalar
                    .parse::<u16>()
                    .map_err(|e| format!("management.vlan_id tidak valid: {e}"))?;
            }
            ("management", "ipv4") => cfg.management_ipv4 = Some(scalar),
            ("management", "ipv6") => cfg.management_ipv6 = Some(scalar),
            ("loopbacks", "ipv4_pool") => cfg.loopback_ipv4_pool = Some(scalar),
            ("subscriber_pools.cgnat_ipv4", "prefix") => cfg.cgnat_ipv4_prefix = Some(scalar),
            ("subscriber_pools.cgnat_ipv4", "flowtable_bypass") => {
                cfg.cgnat_flowtable_bypass = parse_yaml_bool(val)?;
            }
            ("subscriber_pools.ipv6_pd", "global_block") => {
                cfg.ipv6_pd_global_block = Some(scalar);
            }
            ("subscriber_pools.ipv6_pd", "delegation_size") => {
                cfg.ipv6_pd_delegation_size = Some(
                    scalar
                        .parse::<u8>()
                        .map_err(|e| format!("delegation_size tidak valid: {e}"))?,
                );
            }
            ("bng", "enabled") => cfg.bng_enabled = parse_yaml_bool(val)?,
            ("aaa", "acct_interim_interval_sec") => {
                cfg.acct_interim_interval_sec = scalar
                    .parse::<u32>()
                    .map_err(|e| format!("acct_interim_interval_sec tidak valid: {e}"))?;
            }
            ("aaa", "coa_enabled") => cfg.coa_enabled = parse_yaml_bool(val)?,
            ("fastpath", "flowtable_enabled") => {
                cfg.flowtable_enabled = parse_yaml_bool(val)?;
            }
            ("qos", "engine") => cfg.qos_engine = parse_qos_str(&scalar)?,
            ("qos", "interface") => cfg.qos_interface = Some(scalar),
            _ => {}
        }
    }

    Ok(cfg)
}

fn apply_vlan_field(vlan: &mut VlanConfig, key: &str, raw_val: &str) -> Result<(), String> {
    let val = unquote_yaml(raw_val);
    match key {
        "id" => {
            vlan.id = val
                .parse::<u16>()
                .map_err(|e| format!("vlans[].id tidak valid '{val}': {e}"))?;
        }
        "name" => vlan.name = val,
        "ipv4" => vlan.ipv4 = Some(val),
        "ipv6" => vlan.ipv6 = Some(val),
        _ => {}
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::validate_contract;
    use crate::json::to_json_string;

    const PLAN_YAML: &str = include_str!("../../../../configs/ipam/plan.yaml");

    #[test]
    fn parses_real_ipam_plan_yaml_and_validates() {
        let cfg = parse_config_yaml(PLAN_YAML).unwrap();
        assert_eq!(cfg.kernel_target, "7.3-lts");
        assert_eq!(cfg.profile, "profil-1-kernel-only");
        assert_eq!(cfg.vlans.len(), 5);
        assert_eq!(cfg.cgnat_ipv4_prefix.as_deref(), Some("100.64.0.0/16"));
        assert_eq!(cfg.radius_servers.len(), 2);
        assert_eq!(cfg.coa_allowlist_cidrs.len(), 2);
        assert!(validate_contract(&cfg, false).is_empty());
    }

    #[test]
    fn round_trips_config_through_json() {
        let baseline = MinedgeConfig::baseline_profil_1();
        let encoded = to_json_string(&config_to_json(&baseline));
        let decoded = parse_config_json(&encoded).unwrap();
        assert_eq!(decoded, baseline);
    }
}
