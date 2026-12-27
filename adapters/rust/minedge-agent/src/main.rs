use std::env;
use std::fs;
use std::process::ExitCode;

use minedge_agent::billing::compute_session_usage;
use minedge_agent::contract::{validate_contract, MinedgeConfig};
use minedge_agent::frr::audit_frr_config;

fn json_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out
}

fn print_validation_json(errors: &[String]) {
    let items: Vec<String> = errors
        .iter()
        .map(|e| format!("\"{}\"", json_escape(e)))
        .collect();
    println!(
        "{{\"valid\": {}, \"errors\": [{}]}}",
        errors.is_empty(),
        items.join(", ")
    );
}

fn print_usage() {
    eprintln!("Penggunaan:");
    eprintln!("  minedge-agent validate-defaults");
    eprintln!("  minedge-agent audit-frr <file.conf>");
    eprintln!("  minedge-agent calc-usage <in_octets> <in_gigawords> <out_octets> <out_gigawords>");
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
        _ => {
            print_usage();
            ExitCode::FAILURE
        }
    }
}
