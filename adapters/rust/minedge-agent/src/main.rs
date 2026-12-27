use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::process::ExitCode;

use minedge_agent::billing::{build_coa_request, compute_session_usage};
use minedge_agent::config_io::{parse_config_json, parse_config_yaml};
use minedge_agent::contract::{validate_contract, MinedgeConfig};
use minedge_agent::frr::audit_frr_config;
use minedge_agent::json::{to_json_string, JsonValue};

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

    let raw = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(err) => {
            print_validation_json(&[format!("gagal membaca '{path}': {err}")]);
            return ExitCode::FAILURE;
        }
    };
    let cfg = match if is_yaml {
        parse_config_yaml(&raw)
    } else {
        parse_config_json(&raw)
    } {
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
        _ => {
            print_usage();
            ExitCode::FAILURE
        }
    }
}
