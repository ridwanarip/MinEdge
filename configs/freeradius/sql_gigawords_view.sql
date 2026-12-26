-- minedge — View Akuntansi Billing 64-bit Anti-Bug >4 GB (Langkah 5.2)
-- Menghitung byte secara akurat memakai RFC 2869 Gigawords:
--   total = (Gigawords * 2^32) + Octets
-- Menyimpan IPv4, IPv6 prefix, Delegated IPv6 Prefix, dan Acct-Session-Id untuk CoA tepat sasaran.

CREATE OR REPLACE VIEW v_minedge_subscriber_usage AS
SELECT
    acctsessionid,
    username,
    nasipaddress,
    framedipaddress,
    framedipv6prefix,
    delegatedipv6prefix,
    acctstarttime,
    acctupdatetime,
    acctstoptime,
    acctsessiontime,
    (COALESCE(acctinputgigawords, 0)::numeric * 4294967296) + COALESCE(acctinputoctets, 0)::numeric AS total_input_bytes,
    (COALESCE(acctoutputgigawords, 0)::numeric * 4294967296) + COALESCE(acctoutputoctets, 0)::numeric AS total_output_bytes,
    (
        (COALESCE(acctinputgigawords, 0)::numeric * 4294967296) + COALESCE(acctinputoctets, 0)::numeric +
        (COALESCE(acctoutputgigawords, 0)::numeric * 4294967296) + COALESCE(acctoutputoctets, 0)::numeric
    ) AS total_bytes
FROM radacct;
