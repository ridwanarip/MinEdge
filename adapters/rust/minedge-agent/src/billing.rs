use std::collections::BTreeMap;
use std::net::IpAddr;

pub const UINT32_MOD: u64 = 1u64 << 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionUsage {
    pub total_input_bytes: u128,
    pub total_output_bytes: u128,
    pub total_bytes: u128,
}

/// Menghitung total byte dari pasangan `Octets` (uint32) + `Gigawords` (RFC 2869).
pub fn compute_total_bytes(octets: u64, gigawords: u64) -> Result<u128, String> {
    if octets >= UINT32_MOD {
        return Err(format!(
            "octets melebihi batas uint32 ({octets} >= {UINT32_MOD}); cek field gigawords"
        ));
    }
    let high = u128::from(gigawords)
        .checked_mul(u128::from(UINT32_MOD))
        .ok_or_else(|| "overflow perhitungan gigawords".to_string())?;
    high.checked_add(u128::from(octets))
        .ok_or_else(|| "overflow perhitungan total byte".to_string())
}

pub fn compute_session_usage(
    acct_input_octets: u64,
    acct_input_gigawords: u64,
    acct_output_octets: u64,
    acct_output_gigawords: u64,
) -> Result<SessionUsage, String> {
    let total_input_bytes = compute_total_bytes(acct_input_octets, acct_input_gigawords)?;
    let total_output_bytes = compute_total_bytes(acct_output_octets, acct_output_gigawords)?;
    let total_bytes = total_input_bytes
        .checked_add(total_output_bytes)
        .ok_or_else(|| "overflow total input+output byte".to_string())?;
    Ok(SessionUsage {
        total_input_bytes,
        total_output_bytes,
        total_bytes,
    })
}

/// Menyusun atribut CoA/Disconnect RFC 5176 aman (wajib Acct-Session-Id atau Framed-IP-Address).
pub fn build_coa_request(
    username: &str,
    acct_session_id: Option<&str>,
    framed_ip: Option<&str>,
    nas_ip: Option<&str>,
    attributes: Option<&BTreeMap<String, String>>,
) -> Result<BTreeMap<String, String>, String> {
    let user = username.trim();
    if user.is_empty() {
        return Err("User-Name wajib diisi untuk request CoA/Disconnect.".to_string());
    }

    let session_id = acct_session_id.unwrap_or("").trim();
    let ip_str = framed_ip.unwrap_or("").trim();
    if session_id.is_empty() && ip_str.is_empty() {
        return Err(
            "CoA/Disconnect wajib menyertakan Acct-Session-Id atau Framed-IP-Address untuk mencegah salah sasaran."
                .to_string(),
        );
    }

    let mut payload = BTreeMap::new();
    payload.insert("User-Name".to_string(), user.to_string());
    if !session_id.is_empty() {
        payload.insert("Acct-Session-Id".to_string(), session_id.to_string());
    }
    if !ip_str.is_empty() {
        ip_str
            .parse::<IpAddr>()
            .map_err(|e| format!("Framed-IP-Address tidak valid '{ip_str}': {e}"))?;
        payload.insert("Framed-IP-Address".to_string(), ip_str.to_string());
    }
    if let Some(nas) = nas_ip {
        let nas_trimmed = nas.trim();
        if !nas_trimmed.is_empty() {
            nas_trimmed
                .parse::<IpAddr>()
                .map_err(|e| format!("NAS-IP-Address tidak valid '{nas_trimmed}': {e}"))?;
            payload.insert("NAS-IP-Address".to_string(), nas_trimmed.to_string());
        }
    }
    if let Some(attrs) = attributes {
        for (k, v) in attrs {
            payload.insert(k.clone(), v.clone());
        }
    }
    Ok(payload)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gigawords_over_4gb_accuracy() {
        assert_eq!(compute_total_bytes(500, 3).unwrap(), 12_884_902_388);
        let usage = compute_session_usage(1024, 2, 2048, 5).unwrap();
        assert_eq!(usage.total_input_bytes, 2 * u128::from(UINT32_MOD) + 1024);
        assert_eq!(usage.total_output_bytes, 5 * u128::from(UINT32_MOD) + 2048);
        assert_eq!(
            usage.total_bytes,
            usage.total_input_bytes + usage.total_output_bytes
        );
    }

    #[test]
    fn rejects_octets_overflow_uint32() {
        assert!(compute_total_bytes(UINT32_MOD, 0).is_err());
    }

    #[test]
    fn coa_requires_session_or_ip() {
        assert!(build_coa_request("budi@minedge", None, None, None, None).is_err());
        let req = build_coa_request(
            "budi@minedge",
            Some("sess-001"),
            Some("100.64.0.25"),
            Some("10.255.0.1"),
            None,
        )
        .unwrap();
        assert_eq!(req.get("Acct-Session-Id").map(String::as_str), Some("sess-001"));
        assert_eq!(
            req.get("Framed-IP-Address").map(String::as_str),
            Some("100.64.0.25")
        );
    }

    #[test]
    fn coa_rejects_empty_user_and_invalid_ips() {
        assert!(build_coa_request("   ", Some("sess-1"), None, None, None).is_err());
        assert!(build_coa_request("budi", None, Some("999.1.1.1"), None, None).is_err());
        assert!(build_coa_request("budi", Some("sess-1"), None, Some("not-an-ip"), None).is_err());
    }
}
