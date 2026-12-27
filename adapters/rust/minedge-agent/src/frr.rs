/// Auditor kebijakan statis FRRouting (RFC 8212, anti-bogon/CGNAT & BFD).
pub fn audit_frr_config(text: &str) -> Vec<String> {
    let mut errors = Vec::new();
    let active_lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('!'))
        .collect();

    let mut disables_rfc8212 = false;
    let mut denies_default = false;
    let mut denies_cgnat = false;
    let mut has_rm_in = false;
    let mut has_rm_out = false;
    let mut has_bfd_block = false;
    let mut has_neighbor_bfd = false;
    let mut has_detect_mult = false;
    let mut has_tx_interval = false;

    for line in &active_lines {
        let tokens: Vec<&str> = line.split_whitespace().collect();
        if tokens.is_empty() {
            continue;
        }

        if tokens.len() >= 3
            && tokens[0] == "no"
            && tokens[1] == "bgp"
            && tokens[2] == "ebgp-requires-policy"
        {
            disables_rfc8212 = true;
        }

        if tokens.len() >= 4 && tokens[0] == "ip" && tokens[1] == "prefix-list" {
            for win in tokens.windows(2) {
                if win[0] == "deny" && win[1] == "0.0.0.0/0" {
                    denies_default = true;
                }
                if win[0] == "deny" && win[1] == "100.64.0.0/10" {
                    denies_cgnat = true;
                }
            }
        }

        if tokens.len() >= 5 && tokens[0] == "neighbor" && tokens[2] == "route-map" {
            if tokens[4] == "in" {
                has_rm_in = true;
            }
            if tokens[4] == "out" {
                has_rm_out = true;
            }
        }

        if tokens[0] == "bfd" {
            has_bfd_block = true;
        }
        if tokens.len() >= 3 && tokens[0] == "neighbor" && tokens[2] == "bfd" {
            has_neighbor_bfd = true;
        }
        if tokens.len() >= 2
            && tokens[0] == "detect-multiplier"
            && tokens[1].chars().all(|c| c.is_ascii_digit())
        {
            has_detect_mult = true;
        }
        if tokens.len() >= 2
            && tokens[0] == "transmit-interval"
            && tokens[1].chars().all(|c| c.is_ascii_digit())
        {
            has_tx_interval = true;
        }
    }

    if disables_rfc8212 {
        errors.push("RFC 8212 dilanggar: 'no bgp ebgp-requires-policy' ditemukan.".to_string());
    }
    if !denies_default {
        errors.push("Prefix-list belum memblokir default route 0.0.0.0/0.".to_string());
    }
    if !denies_cgnat {
        errors.push("Prefix-list belum memblokir CGNAT RFC 6598 (100.64.0.0/10).".to_string());
    }
    if !has_rm_in {
        errors.push("BGP neighbor belum memasang route-map arah 'in' (RFC 8212).".to_string());
    }
    if !has_rm_out {
        errors.push("BGP neighbor belum memasang route-map arah 'out' (RFC 8212).".to_string());
    }
    if !has_bfd_block {
        errors.push("Blok konfigurasi BFD tidak ditemukan.".to_string());
    }
    if !has_neighbor_bfd {
        errors.push("BGP neighbor belum mengaktifkan BFD.".to_string());
    }
    if !has_detect_mult {
        errors.push("Profil BFD belum menetapkan detect-multiplier.".to_string());
    }
    if !has_tx_interval {
        errors.push("Profil BFD belum menetapkan transmit-interval.".to_string());
    }

    errors
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINEDGE_FRR: &str = include_str!("../../../../configs/frr/minedge-01.conf");

    #[test]
    fn minedge_frr_config_passes_audit() {
        assert!(audit_frr_config(MINEDGE_FRR).is_empty());
    }

    #[test]
    fn rejects_disabled_rfc8212_and_missing_cgnat_deny() {
        let bad = format!(
            "{}\nno bgp ebgp-requires-policy\n",
            MINEDGE_FRR.replace("100.64.0.0/10", "192.0.2.0/24")
        );
        let errs = audit_frr_config(&bad);
        assert!(errs.iter().any(|e| e.contains("RFC 8212")));
        assert!(errs.iter().any(|e| e.contains("100.64.0.0/10")));
    }

    #[test]
    fn rejects_missing_bfd() {
        let bad: String = MINEDGE_FRR
            .lines()
            .filter(|line| !line.contains("bfd"))
            .collect::<Vec<&str>>()
            .join("\n");
        let errs = audit_frr_config(&bad);
        assert!(errs.iter().any(|e| e.contains("BFD")));
    }
}
