use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::ExitCode;

use minedge_agent::billing::{build_coa_request, compute_session_usage};
use minedge_agent::config_io::{parse_config_json, parse_config_yaml};
use minedge_agent::contract::{validate_contract, MinedgeConfig};
use minedge_agent::frr::audit_frr_config;
use minedge_agent::json::{to_json_string, JsonValue};
use minedge_agent::render::{
    render_bundle, render_cake_script, render_kea_dhcp4, render_nftables, render_yang_instance_json,
};
use minedge_agent::transaction::TransactionManager;

fn print_validation_json(errors: &[String]) {
    let mut root = BTreeMap::new();
    root.insert("valid".to_string(), JsonValue::Bool(errors.is_empty()));
    root.insert(
        "errors".to_string(),
        JsonValue::Array(errors.iter().cloned().map(JsonValue::Str).collect()),
    );
    println!("{}", to_json_string(&JsonValue::Object(root)));
}

fn print_usage() {
    eprintln!("Penggunaan:");
    eprintln!("  minedge-agent validate-defaults");
    eprintln!("  minedge-agent validate-contract --json|--yaml <file> [--allow-profil-2]");
    eprintln!("  minedge-agent audit-frr <file.conf>");
    eprintln!("  minedge-agent calc-usage <in_octets> <in_gigawords> <out_octets> <out_gigawords>");
    eprintln!(
        "  minedge-agent build-coa --user <name> [--session-id <id>] [--framed-ip <ip>] [--nas-ip <ip>]"
    );
    eprintln!(
        "  minedge-agent render --json|--yaml <file> --target <nftables|kea4|cake|yang-json|all> [--out-dir <dir>] [--allow-profil-2]"
    );
    eprintln!(
        "  minedge-agent commit-dry-run --json|--yaml <file> [--frr <file.conf>] [--state <tx.json>] [--operator <name>] [--allow-profil-2]"
    );
    eprintln!("  minedge-agent audit-log --state <tx.json>");
}

fn load_config(path: &str, is_yaml: bool) -> Result<MinedgeConfig, String> {
    let raw = fs::read_to_string(path).map_err(|err| format!("gagal membaca '{path}': {err}"))?;
    if is_yaml {
        parse_config_yaml(&raw)
    } else {
        parse_config_json(&raw)
    }
}

fn run_validate_contract(args: &[String]) -> ExitCode {
    let mut json_path: Option<&str> = None;
    let mut yaml_path: Option<&str> = None;
    let mut allow_profil_2 = false;
    let mut idx = 0;
    while idx < args.len() {
        match args[idx].as_str() {
            "--json" if idx + 1 < args.len() => {
                json_path = Some(&args[idx + 1]);
                idx += 2;
            }
            "--yaml" if idx + 1 < args.len() => {
                yaml_path = Some(&args[idx + 1]);
                idx += 2;
            }
            "--allow-profil-2" => {
                allow_profil_2 = true;
                idx += 1;
            }
            _ => {
                print_usage();
                return ExitCode::FAILURE;
            }
        }
    }

    let (path, is_yaml) = match (json_path, yaml_path) {
        (Some(p), None) => (p, false),
        (None, Some(p)) => (p, true),
        _ => {
            print_usage();
            return ExitCode::FAILURE;
        }
    };

    let cfg = match load_config(path, is_yaml) {
        Ok(c) => c,
        Err(err) => {
            print_validation_json(&[err]);
            return ExitCode::FAILURE;
        }
    };

    let errors = validate_contract(&cfg, allow_profil_2);
    print_validation_json(&errors);
    if errors.is_empty() {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}

fn run_render(args: &[String]) -> ExitCode {
    let mut json_path: Option<&str> = None;
    let mut yaml_path: Option<&str> = None;
    let mut target: Option<&str> = None;
    let mut out_dir: Option<&str> = None;
    let mut allow_profil_2 = false;
    let mut idx = 0;
    while idx < args.len() {
        match args[idx].as_str() {
            "--json" if idx + 1 < args.len() => {
                json_path = Some(&args[idx + 1]);
                idx += 2;
            }
            "--yaml" if idx + 1 < args.len() => {
                yaml_path = Some(&args[idx + 1]);
                idx += 2;
            }
            "--target" if idx + 1 < args.len() => {
                target = Some(&args[idx + 1]);
                idx += 2;
            }
            "--out-dir" if idx + 1 < args.len() => {
                out_dir = Some(&args[idx + 1]);
                idx += 2;
            }
            "--allow-profil-2" => {
                allow_profil_2 = true;
                idx += 1;
            }
            _ => {
                print_usage();
                return ExitCode::FAILURE;
            }
        }
    }

    let (path, is_yaml) = match (json_path, yaml_path) {
        (Some(p), None) => (p, false),
        (None, Some(p)) => (p, true),
        _ => {
            print_usage();
            return ExitCode::FAILURE;
        }
    };
    let Some(tgt) = target else {
        print_usage();
        return ExitCode::FAILURE;
    };

    let cfg = match load_config(path, is_yaml) {
        Ok(c) => c,
        Err(err) => {
            print_validation_json(&[err]);
            return ExitCode::FAILURE;
        }
    };

    let result = match tgt {
        "nftables" => render_nftables(&cfg, allow_profil_2),
        "kea4" => render_kea_dhcp4(&cfg, allow_profil_2),
        "cake" => render_cake_script(&cfg, allow_profil_2),
        "yang-json" => render_yang_instance_json(&cfg, allow_profil_2),
        "all" => {
            let Some(dir) = out_dir else {
                eprintln!("Target 'all' membutuhkan --out-dir <dir>.");
                return ExitCode::FAILURE;
            };
            match render_bundle(&cfg, &PathBuf::from(dir), allow_profil_2) {
                Ok(files) => {
                    let mut root = BTreeMap::new();
                    root.insert("ok".to_string(), JsonValue::Bool(true));
                    root.insert(
                        "files".to_string(),
                        JsonValue::Array(
                            files
                                .into_iter()
                                .map(|p| JsonValue::Str(p.to_string_lossy().into_owned()))
                                .collect(),
                        ),
                    );
                    println!("{}", to_json_string(&JsonValue::Object(root)));
                    return ExitCode::SUCCESS;
                }
                Err(err) => {
                    print_validation_json(&[err]);
                    return ExitCode::FAILURE;
                }
            }
        }
        _ => {
            print_usage();
            return ExitCode::FAILURE;
        }
    };

    match result {
        Ok(content) => {
            print!("{content}");
            ExitCode::SUCCESS
        }
        Err(err) => {
            print_validation_json(&[err]);
            ExitCode::FAILURE
        }
    }
}

fn run_commit_dry_run(args: &[String]) -> ExitCode {
    let mut json_path: Option<&str> = None;
    let mut yaml_path: Option<&str> = None;
    let mut frr_path: Option<&str> = None;
    let mut state_path: Option<&str> = None;
    let mut operator = "cli-operator";
    let mut allow_profil_2 = false;
    let mut idx = 0;
    while idx < args.len() {
        match args[idx].as_str() {
            "--json" if idx + 1 < args.len() => {
                json_path = Some(&args[idx + 1]);
                idx += 2;
            }
            "--yaml" if idx + 1 < args.len() => {
                yaml_path = Some(&args[idx + 1]);
                idx += 2;
            }
            "--frr" if idx + 1 < args.len() => {
                frr_path = Some(&args[idx + 1]);
                idx += 2;
            }
            "--state" if idx + 1 < args.len() => {
                state_path = Some(&args[idx + 1]);
                idx += 2;
            }
            "--operator" if idx + 1 < args.len() => {
                operator = &args[idx + 1];
                idx += 2;
            }
            "--allow-profil-2" => {
                allow_profil_2 = true;
                idx += 1;
            }
            _ => {
                print_usage();
                return ExitCode::FAILURE;
            }
        }
    }

    let (path, is_yaml) = match (json_path, yaml_path) {
        (Some(p), None) => (p, false),
        (None, Some(p)) => (p, true),
        _ => {
            print_usage();
            return ExitCode::FAILURE;
        }
    };

    let cfg = match load_config(path, is_yaml) {
        Ok(c) => c,
        Err(err) => {
            print_validation_json(&[err]);
            return ExitCode::FAILURE;
        }
    };
    let frr_text = match frr_path {
        Some(p) => match fs::read_to_string(p) {
            Ok(text) => Some(text),
            Err(err) => {
                print_validation_json(&[format!("gagal membaca '{p}': {err}")]);
                return ExitCode::FAILURE;
            }
        },
        None => None,
    };

    let mut txm = match TransactionManager::new(
        MinedgeConfig::baseline_profil_1(),
        vec![
            (
                "nftables-render".to_string(),
                Box::new(move |c| render_nftables(c, allow_profil_2).map(|_| ())),
            ),
            (
                "kea4-render".to_string(),
                Box::new(move |c| render_kea_dhcp4(c, allow_profil_2).map(|_| ())),
            ),
            (
                "yang-json-render".to_string(),
                Box::new(move |c| render_yang_instance_json(c, allow_profil_2).map(|_| ())),
            ),
        ],
        None,
        state_path.map(PathBuf::from),
    ) {
        Ok(m) => m,
        Err(err) => {
            print_validation_json(&[err]);
            return ExitCode::FAILURE;
        }
    };

    let res = txm.commit(cfg, operator, frr_text.as_deref(), None, allow_profil_2);
    let mut root = BTreeMap::new();
    root.insert("ok".to_string(), JsonValue::Bool(res.ok));
    root.insert("tx_id".to_string(), JsonValue::Str(res.tx_id));
    root.insert(
        "status".to_string(),
        JsonValue::Str(format!("{:?}", res.status)),
    );
    root.insert(
        "errors".to_string(),
        JsonValue::Array(res.errors.into_iter().map(JsonValue::Str).collect()),
    );
    println!("{}", to_json_string(&JsonValue::Object(root)));
    if res.ok {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}

fn run_audit_log(args: &[String]) -> ExitCode {
    if args.len() != 2 || args[0] != "--state" {
        print_usage();
        return ExitCode::FAILURE;
    }
    let state_path = PathBuf::from(&args[1]);
    let txm = match TransactionManager::new(
        MinedgeConfig::baseline_profil_1(),
        Vec::new(),
        None,
        Some(state_path),
    ) {
        Ok(m) => m,
        Err(err) => {
            print_validation_json(&[err]);
            return ExitCode::FAILURE;
        }
    };

    let entries: Vec<JsonValue> = txm
        .audit_log
        .iter()
        .map(|entry| {
            let mut m = BTreeMap::new();
            m.insert("tx_id".to_string(), JsonValue::Str(entry.tx_id.clone()));
            m.insert(
                "operator".to_string(),
                JsonValue::Str(entry.operator.clone()),
            );
            m.insert("action".to_string(), JsonValue::Str(entry.action.clone()));
            m.insert("detail".to_string(), JsonValue::Str(entry.detail.clone()));
            m.insert("ts".to_string(), JsonValue::Number(entry.ts));
            JsonValue::Object(m)
        })
        .collect();
    let mut root = BTreeMap::new();
    root.insert("entries".to_string(), JsonValue::Array(entries));
    println!("{}", to_json_string(&JsonValue::Object(root)));
    ExitCode::SUCCESS
}

fn run_build_coa(args: &[String]) -> ExitCode {
    let mut user: Option<&str> = None;
    let mut session_id: Option<&str> = None;
    let mut framed_ip: Option<&str> = None;
    let mut nas_ip: Option<&str> = None;
    let mut idx = 0;
    while idx < args.len() {
        match args[idx].as_str() {
            "--user" if idx + 1 < args.len() => {
                user = Some(&args[idx + 1]);
                idx += 2;
            }
            "--session-id" if idx + 1 < args.len() => {
                session_id = Some(&args[idx + 1]);
                idx += 2;
            }
            "--framed-ip" if idx + 1 < args.len() => {
                framed_ip = Some(&args[idx + 1]);
                idx += 2;
            }
            "--nas-ip" if idx + 1 < args.len() => {
                nas_ip = Some(&args[idx + 1]);
                idx += 2;
            }
            _ => {
                print_usage();
                return ExitCode::FAILURE;
            }
        }
    }

    let Some(username) = user else {
        print_usage();
        return ExitCode::FAILURE;
    };

    match build_coa_request(username, session_id, framed_ip, nas_ip, None) {
        Ok(payload) => {
            let obj: BTreeMap<String, JsonValue> = payload
                .into_iter()
                .map(|(k, v)| (k, JsonValue::Str(v)))
                .collect();
            println!("{}", to_json_string(&JsonValue::Object(obj)));
            ExitCode::SUCCESS
        }
        Err(err) => {
            print_validation_json(&[err]);
            ExitCode::FAILURE
        }
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("validate-defaults") => {
            let errors = validate_contract(&MinedgeConfig::baseline_profil_1(), false);
            print_validation_json(&errors);
            if errors.is_empty() {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
        Some("validate-contract") => run_validate_contract(&args[1..]),
        Some("audit-frr") => {
            let Some(path) = args.get(1) else {
                print_usage();
                return ExitCode::FAILURE;
            };
            let content = match fs::read_to_string(path) {
                Ok(text) => text,
                Err(err) => {
                    print_validation_json(&[format!("gagal membaca '{path}': {err}")]);
                    return ExitCode::FAILURE;
                }
            };
            let errors = audit_frr_config(&content);
            print_validation_json(&errors);
            if errors.is_empty() {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
        Some("calc-usage") if args.len() == 5 => {
            let parse_u64 = |idx: usize| args[idx].parse::<u64>();
            let (Ok(io), Ok(ig), Ok(oo), Ok(og)) =
                (parse_u64(1), parse_u64(2), parse_u64(3), parse_u64(4))
            else {
                eprintln!("Semua parameter calc-usage harus integer >= 0.");
                return ExitCode::FAILURE;
            };
            match compute_session_usage(io, ig, oo, og) {
                Ok(usage) => {
                    println!(
                        "{{\"total_input_bytes\": {}, \"total_output_bytes\": {}, \"total_bytes\": {}}}",
                        usage.total_input_bytes, usage.total_output_bytes, usage.total_bytes
                    );
                    ExitCode::SUCCESS
                }
                Err(err) => {
                    eprintln!("Error: {err}");
                    ExitCode::FAILURE
                }
            }
        }
        Some("build-coa") => run_build_coa(&args[1..]),
        Some("render") => run_render(&args[1..]),
        Some("commit-dry-run") => run_commit_dry_run(&args[1..]),
        Some("audit-log") => run_audit_log(&args[1..]),
        _ => {
            print_usage();
            ExitCode::FAILURE
        }
    }
}
