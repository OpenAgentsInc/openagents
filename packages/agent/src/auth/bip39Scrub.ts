/**
 * Pure Secret Token & Checksummed 12/24-Word BIP-39 Mnemonic Scrubber (`#15120`, `#15121`, `P1-F4`, `P1-F5`).
 *
 * Self-contained with zero `@openagentsinc/wallet` or cloud imports so `--local` bundles
 * (`verify:purity`) stay 100% pure across `setupRoutes`, `authSetupRoutes`, `localModelsRoutes`,
 * and `EventFeed` SSE streams.
 */
import crypto from "node:crypto"

const BIP39_ENGLISH_B64 = [
  "YWJhbmRvbgphYmlsaXR5CmFibGUKYWJvdXQKYWJvdmUKYWJzZW50CmFic29yYgphYnN0cmFjdAphYnN1cmQKYWJ1c2UKYWNjZXNz",
  "CmFjY2lkZW50CmFjY291bnQKYWNjdXNlCmFjaGlldmUKYWNpZAphY291c3RpYwphY3F1aXJlCmFjcm9zcwphY3QKYWN0aW9uCmFj",
  "dG9yCmFjdHJlc3MKYWN0dWFsCmFkYXB0CmFkZAphZGRpY3QKYWRkcmVzcwphZGp1c3QKYWRtaXQKYWR1bHQKYWR2YW5jZQphZHZp",
  "Y2UKYWVyb2JpYwphZmZhaXIKYWZmb3JkCmFmcmFpZAphZ2FpbgphZ2UKYWdlbnQKYWdyZWUKYWhlYWQKYWltCmFpcgphaXJwb3J0",
  "CmFpc2xlCmFsYXJtCmFsYnVtCmFsY29ob2wKYWxlcnQKYWxpZW4KYWxsCmFsbGV5CmFsbG93CmFsbW9zdAphbG9uZQphbHBoYQph",
  "bHJlYWR5CmFsc28KYWx0ZXIKYWx3YXlzCmFtYXRldXIKYW1hemluZwphbW9uZwphbW91bnQKYW11c2VkCmFuYWx5c3QKYW5jaG9y",
  "CmFuY2llbnQKYW5nZXIKYW5nbGUKYW5ncnkKYW5pbWFsCmFua2xlCmFubm91bmNlCmFubnVhbAphbm90aGVyCmFuc3dlcgphbnRl",
  "bm5hCmFudGlxdWUKYW54aWV0eQphbnkKYXBhcnQKYXBvbG9neQphcHBlYXIKYXBwbGUKYXBwcm92ZQphcHJpbAphcmNoCmFyY3Rp",
  "YwphcmVhCmFyZW5hCmFyZ3VlCmFybQphcm1lZAphcm1vcgphcm15CmFyb3VuZAphcnJhbmdlCmFycmVzdAphcnJpdmUKYXJyb3cK",
  "YXJ0CmFydGVmYWN0CmFydGlzdAphcnR3b3JrCmFzawphc3BlY3QKYXNzYXVsdAphc3NldAphc3Npc3QKYXNzdW1lCmFzdGhtYQph",
  "dGhsZXRlCmF0b20KYXR0YWNrCmF0dGVuZAphdHRpdHVkZQphdHRyYWN0CmF1Y3Rpb24KYXVkaXQKYXVndXN0CmF1bnQKYXV0aG9y",
  "CmF1dG8KYXV0dW1uCmF2ZXJhZ2UKYXZvY2Fkbwphdm9pZAphd2FrZQphd2FyZQphd2F5CmF3ZXNvbWUKYXdmdWwKYXdrd2FyZAph",
  "eGlzCmJhYnkKYmFjaGVsb3IKYmFjb24KYmFkZ2UKYmFnCmJhbGFuY2UKYmFsY29ueQpiYWxsCmJhbWJvbwpiYW5hbmEKYmFubmVy",
  "CmJhcgpiYXJlbHkKYmFyZ2FpbgpiYXJyZWwKYmFzZQpiYXNpYwpiYXNrZXQKYmF0dGxlCmJlYWNoCmJlYW4KYmVhdXR5CmJlY2F1",
  "c2UKYmVjb21lCmJlZWYKYmVmb3JlCmJlZ2luCmJlaGF2ZQpiZWhpbmQKYmVsaWV2ZQpiZWxvdwpiZWx0CmJlbmNoCmJlbmVmaXQK",
  "YmVzdApiZXRyYXkKYmV0dGVyCmJldHdlZW4KYmV5b25kCmJpY3ljbGUKYmlkCmJpa2UKYmluZApiaW9sb2d5CmJpcmQKYmlydGgK",
  "Yml0dGVyCmJsYWNrCmJsYWRlCmJsYW1lCmJsYW5rZXQKYmxhc3QKYmxlYWsKYmxlc3MKYmxpbmQKYmxvb2QKYmxvc3NvbQpibG91",
  "c2UKYmx1ZQpibHVyCmJsdXNoCmJvYXJkCmJvYXQKYm9keQpib2lsCmJvbWIKYm9uZQpib251cwpib29rCmJvb3N0CmJvcmRlcgpi",
  "b3JpbmcKYm9ycm93CmJvc3MKYm90dG9tCmJvdW5jZQpib3gKYm95CmJyYWNrZXQKYnJhaW4KYnJhbmQKYnJhc3MKYnJhdmUKYnJl",
  "YWQKYnJlZXplCmJyaWNrCmJyaWRnZQpicmllZgpicmlnaHQKYnJpbmcKYnJpc2sKYnJvY2NvbGkKYnJva2VuCmJyb256ZQpicm9v",
  "bQpicm90aGVyCmJyb3duCmJydXNoCmJ1YmJsZQpidWRkeQpidWRnZXQKYnVmZmFsbwpidWlsZApidWxiCmJ1bGsKYnVsbGV0CmJ1",
  "bmRsZQpidW5rZXIKYnVyZGVuCmJ1cmdlcgpidXJzdApidXMKYnVzaW5lc3MKYnVzeQpidXR0ZXIKYnV5ZXIKYnV6egpjYWJiYWdl",
  "CmNhYmluCmNhYmxlCmNhY3R1cwpjYWdlCmNha2UKY2FsbApjYWxtCmNhbWVyYQpjYW1wCmNhbgpjYW5hbApjYW5jZWwKY2FuZHkK",
  "Y2Fubm9uCmNhbm9lCmNhbnZhcwpjYW55b24KY2FwYWJsZQpjYXBpdGFsCmNhcHRhaW4KY2FyCmNhcmJvbgpjYXJkCmNhcmdvCmNh",
  "cnBldApjYXJyeQpjYXJ0CmNhc2UKY2FzaApjYXNpbm8KY2FzdGxlCmNhc3VhbApjYXQKY2F0YWxvZwpjYXRjaApjYXRlZ29yeQpj",
  "YXR0bGUKY2F1Z2h0CmNhdXNlCmNhdXRpb24KY2F2ZQpjZWlsaW5nCmNlbGVyeQpjZW1lbnQKY2Vuc3VzCmNlbnR1cnkKY2VyZWFs",
  "CmNlcnRhaW4KY2hhaXIKY2hhbGsKY2hhbXBpb24KY2hhbmdlCmNoYW9zCmNoYXB0ZXIKY2hhcmdlCmNoYXNlCmNoYXQKY2hlYXAK",
  "Y2hlY2sKY2hlZXNlCmNoZWYKY2hlcnJ5CmNoZXN0CmNoaWNrZW4KY2hpZWYKY2hpbGQKY2hpbW5leQpjaG9pY2UKY2hvb3NlCmNo",
  "cm9uaWMKY2h1Y2tsZQpjaHVuawpjaHVybgpjaWdhcgpjaW5uYW1vbgpjaXJjbGUKY2l0aXplbgpjaXR5CmNpdmlsCmNsYWltCmNs",
  "YXAKY2xhcmlmeQpjbGF3CmNsYXkKY2xlYW4KY2xlcmsKY2xldmVyCmNsaWNrCmNsaWVudApjbGlmZgpjbGltYgpjbGluaWMKY2xp",
  "cApjbG9jawpjbG9nCmNsb3NlCmNsb3RoCmNsb3VkCmNsb3duCmNsdWIKY2x1bXAKY2x1c3RlcgpjbHV0Y2gKY29hY2gKY29hc3QK",
  "Y29jb251dApjb2RlCmNvZmZlZQpjb2lsCmNvaW4KY29sbGVjdApjb2xvcgpjb2x1bW4KY29tYmluZQpjb21lCmNvbWZvcnQKY29t",
  "aWMKY29tbW9uCmNvbXBhbnkKY29uY2VydApjb25kdWN0CmNvbmZpcm0KY29uZ3Jlc3MKY29ubmVjdApjb25zaWRlcgpjb250cm9s",
  "CmNvbnZpbmNlCmNvb2sKY29vbApjb3BwZXIKY29weQpjb3JhbApjb3JlCmNvcm4KY29ycmVjdApjb3N0CmNvdHRvbgpjb3VjaApj",
  "b3VudHJ5CmNvdXBsZQpjb3Vyc2UKY291c2luCmNvdmVyCmNveW90ZQpjcmFjawpjcmFkbGUKY3JhZnQKY3JhbQpjcmFuZQpjcmFz",
  "aApjcmF0ZXIKY3Jhd2wKY3JhenkKY3JlYW0KY3JlZGl0CmNyZWVrCmNyZXcKY3JpY2tldApjcmltZQpjcmlzcApjcml0aWMKY3Jv",
  "cApjcm9zcwpjcm91Y2gKY3Jvd2QKY3J1Y2lhbApjcnVlbApjcnVpc2UKY3J1bWJsZQpjcnVuY2gKY3J1c2gKY3J5CmNyeXN0YWwK",
  "Y3ViZQpjdWx0dXJlCmN1cApjdXBib2FyZApjdXJpb3VzCmN1cnJlbnQKY3VydGFpbgpjdXJ2ZQpjdXNoaW9uCmN1c3RvbQpjdXRl",
  "CmN5Y2xlCmRhZApkYW1hZ2UKZGFtcApkYW5jZQpkYW5nZXIKZGFyaW5nCmRhc2gKZGF1Z2h0ZXIKZGF3bgpkYXkKZGVhbApkZWJh",
  "dGUKZGVicmlzCmRlY2FkZQpkZWNlbWJlcgpkZWNpZGUKZGVjbGluZQpkZWNvcmF0ZQpkZWNyZWFzZQpkZWVyCmRlZmVuc2UKZGVm",
  "aW5lCmRlZnkKZGVncmVlCmRlbGF5CmRlbGl2ZXIKZGVtYW5kCmRlbWlzZQpkZW5pYWwKZGVudGlzdApkZW55CmRlcGFydApkZXBl",
  "bmQKZGVwb3NpdApkZXB0aApkZXB1dHkKZGVyaXZlCmRlc2NyaWJlCmRlc2VydApkZXNpZ24KZGVzawpkZXNwYWlyCmRlc3Ryb3kK",
  "ZGV0YWlsCmRldGVjdApkZXZlbG9wCmRldmljZQpkZXZvdGUKZGlhZ3JhbQpkaWFsCmRpYW1vbmQKZGlhcnkKZGljZQpkaWVzZWwK",
  "ZGlldApkaWZmZXIKZGlnaXRhbApkaWduaXR5CmRpbGVtbWEKZGlubmVyCmRpbm9zYXVyCmRpcmVjdApkaXJ0CmRpc2FncmVlCmRp",
  "c2NvdmVyCmRpc2Vhc2UKZGlzaApkaXNtaXNzCmRpc29yZGVyCmRpc3BsYXkKZGlzdGFuY2UKZGl2ZXJ0CmRpdmlkZQpkaXZvcmNl",
  "CmRpenp5CmRvY3Rvcgpkb2N1bWVudApkb2cKZG9sbApkb2xwaGluCmRvbWFpbgpkb25hdGUKZG9ua2V5CmRvbm9yCmRvb3IKZG9z",
  "ZQpkb3VibGUKZG92ZQpkcmFmdApkcmFnb24KZHJhbWEKZHJhc3RpYwpkcmF3CmRyZWFtCmRyZXNzCmRyaWZ0CmRyaWxsCmRyaW5r",
  "CmRyaXAKZHJpdmUKZHJvcApkcnVtCmRyeQpkdWNrCmR1bWIKZHVuZQpkdXJpbmcKZHVzdApkdXRjaApkdXR5CmR3YXJmCmR5bmFt",
  "aWMKZWFnZXIKZWFnbGUKZWFybHkKZWFybgplYXJ0aAplYXNpbHkKZWFzdAplYXN5CmVjaG8KZWNvbG9neQplY29ub215CmVkZ2UK",
  "ZWRpdAplZHVjYXRlCmVmZm9ydAplZ2cKZWlnaHQKZWl0aGVyCmVsYm93CmVsZGVyCmVsZWN0cmljCmVsZWdhbnQKZWxlbWVudApl",
  "bGVwaGFudAplbGV2YXRvcgplbGl0ZQplbHNlCmVtYmFyawplbWJvZHkKZW1icmFjZQplbWVyZ2UKZW1vdGlvbgplbXBsb3kKZW1w",
  "b3dlcgplbXB0eQplbmFibGUKZW5hY3QKZW5kCmVuZGxlc3MKZW5kb3JzZQplbmVteQplbmVyZ3kKZW5mb3JjZQplbmdhZ2UKZW5n",
  "aW5lCmVuaGFuY2UKZW5qb3kKZW5saXN0CmVub3VnaAplbnJpY2gKZW5yb2xsCmVuc3VyZQplbnRlcgplbnRpcmUKZW50cnkKZW52",
  "ZWxvcGUKZXBpc29kZQplcXVhbAplcXVpcAplcmEKZXJhc2UKZXJvZGUKZXJvc2lvbgplcnJvcgplcnVwdAplc2NhcGUKZXNzYXkK",
  "ZXNzZW5jZQplc3RhdGUKZXRlcm5hbApldGhpY3MKZXZpZGVuY2UKZXZpbApldm9rZQpldm9sdmUKZXhhY3QKZXhhbXBsZQpleGNl",
  "c3MKZXhjaGFuZ2UKZXhjaXRlCmV4Y2x1ZGUKZXhjdXNlCmV4ZWN1dGUKZXhlcmNpc2UKZXhoYXVzdApleGhpYml0CmV4aWxlCmV4",
  "aXN0CmV4aXQKZXhvdGljCmV4cGFuZApleHBlY3QKZXhwaXJlCmV4cGxhaW4KZXhwb3NlCmV4cHJlc3MKZXh0ZW5kCmV4dHJhCmV5",
  "ZQpleWVicm93CmZhYnJpYwpmYWNlCmZhY3VsdHkKZmFkZQpmYWludApmYWl0aApmYWxsCmZhbHNlCmZhbWUKZmFtaWx5CmZhbW91",
  "cwpmYW4KZmFuY3kKZmFudGFzeQpmYXJtCmZhc2hpb24KZmF0CmZhdGFsCmZhdGhlcgpmYXRpZ3VlCmZhdWx0CmZhdm9yaXRlCmZl",
  "YXR1cmUKZmVicnVhcnkKZmVkZXJhbApmZWUKZmVlZApmZWVsCmZlbWFsZQpmZW5jZQpmZXN0aXZhbApmZXRjaApmZXZlcgpmZXcK",
  "ZmliZXIKZmljdGlvbgpmaWVsZApmaWd1cmUKZmlsZQpmaWxtCmZpbHRlcgpmaW5hbApmaW5kCmZpbmUKZmluZ2VyCmZpbmlzaApm",
  "aXJlCmZpcm0KZmlyc3QKZmlzY2FsCmZpc2gKZml0CmZpdG5lc3MKZml4CmZsYWcKZmxhbWUKZmxhc2gKZmxhdApmbGF2b3IKZmxl",
  "ZQpmbGlnaHQKZmxpcApmbG9hdApmbG9jawpmbG9vcgpmbG93ZXIKZmx1aWQKZmx1c2gKZmx5CmZvYW0KZm9jdXMKZm9nCmZvaWwK",
  "Zm9sZApmb2xsb3cKZm9vZApmb290CmZvcmNlCmZvcmVzdApmb3JnZXQKZm9yawpmb3J0dW5lCmZvcnVtCmZvcndhcmQKZm9zc2ls",
  "CmZvc3Rlcgpmb3VuZApmb3gKZnJhZ2lsZQpmcmFtZQpmcmVxdWVudApmcmVzaApmcmllbmQKZnJpbmdlCmZyb2cKZnJvbnQKZnJv",
  "c3QKZnJvd24KZnJvemVuCmZydWl0CmZ1ZWwKZnVuCmZ1bm55CmZ1cm5hY2UKZnVyeQpmdXR1cmUKZ2FkZ2V0CmdhaW4KZ2FsYXh5",
  "CmdhbGxlcnkKZ2FtZQpnYXAKZ2FyYWdlCmdhcmJhZ2UKZ2FyZGVuCmdhcmxpYwpnYXJtZW50CmdhcwpnYXNwCmdhdGUKZ2F0aGVy",
  "CmdhdWdlCmdhemUKZ2VuZXJhbApnZW5pdXMKZ2VucmUKZ2VudGxlCmdlbnVpbmUKZ2VzdHVyZQpnaG9zdApnaWFudApnaWZ0Cmdp",
  "Z2dsZQpnaW5nZXIKZ2lyYWZmZQpnaXJsCmdpdmUKZ2xhZApnbGFuY2UKZ2xhcmUKZ2xhc3MKZ2xpZGUKZ2xpbXBzZQpnbG9iZQpn",
  "bG9vbQpnbG9yeQpnbG92ZQpnbG93CmdsdWUKZ29hdApnb2RkZXNzCmdvbGQKZ29vZApnb29zZQpnb3JpbGxhCmdvc3BlbApnb3Nz",
  "aXAKZ292ZXJuCmdvd24KZ3JhYgpncmFjZQpncmFpbgpncmFudApncmFwZQpncmFzcwpncmF2aXR5CmdyZWF0CmdyZWVuCmdyaWQK",
  "Z3JpZWYKZ3JpdApncm9jZXJ5Cmdyb3VwCmdyb3cKZ3J1bnQKZ3VhcmQKZ3Vlc3MKZ3VpZGUKZ3VpbHQKZ3VpdGFyCmd1bgpneW0K",
  "aGFiaXQKaGFpcgpoYWxmCmhhbW1lcgpoYW1zdGVyCmhhbmQKaGFwcHkKaGFyYm9yCmhhcmQKaGFyc2gKaGFydmVzdApoYXQKaGF2",
  "ZQpoYXdrCmhhemFyZApoZWFkCmhlYWx0aApoZWFydApoZWF2eQpoZWRnZWhvZwpoZWlnaHQKaGVsbG8KaGVsbWV0CmhlbHAKaGVu",
  "Cmhlcm8KaGlkZGVuCmhpZ2gKaGlsbApoaW50CmhpcApoaXJlCmhpc3RvcnkKaG9iYnkKaG9ja2V5CmhvbGQKaG9sZQpob2xpZGF5",
  "CmhvbGxvdwpob21lCmhvbmV5Cmhvb2QKaG9wZQpob3JuCmhvcnJvcgpob3JzZQpob3NwaXRhbApob3N0CmhvdGVsCmhvdXIKaG92",
  "ZXIKaHViCmh1Z2UKaHVtYW4KaHVtYmxlCmh1bW9yCmh1bmRyZWQKaHVuZ3J5Cmh1bnQKaHVyZGxlCmh1cnJ5Cmh1cnQKaHVzYmFu",
  "ZApoeWJyaWQKaWNlCmljb24KaWRlYQppZGVudGlmeQppZGxlCmlnbm9yZQppbGwKaWxsZWdhbAppbGxuZXNzCmltYWdlCmltaXRh",
  "dGUKaW1tZW5zZQppbW11bmUKaW1wYWN0CmltcG9zZQppbXByb3ZlCmltcHVsc2UKaW5jaAppbmNsdWRlCmluY29tZQppbmNyZWFz",
  "ZQppbmRleAppbmRpY2F0ZQppbmRvb3IKaW5kdXN0cnkKaW5mYW50CmluZmxpY3QKaW5mb3JtCmluaGFsZQppbmhlcml0CmluaXRp",
  "YWwKaW5qZWN0CmluanVyeQppbm1hdGUKaW5uZXIKaW5ub2NlbnQKaW5wdXQKaW5xdWlyeQppbnNhbmUKaW5zZWN0Cmluc2lkZQpp",
  "bnNwaXJlCmluc3RhbGwKaW50YWN0CmludGVyZXN0CmludG8KaW52ZXN0Cmludml0ZQppbnZvbHZlCmlyb24KaXNsYW5kCmlzb2xh",
  "dGUKaXNzdWUKaXRlbQppdm9yeQpqYWNrZXQKamFndWFyCmphcgpqYXp6CmplYWxvdXMKamVhbnMKamVsbHkKamV3ZWwKam9iCmpv",
  "aW4Kam9rZQpqb3VybmV5CmpveQpqdWRnZQpqdWljZQpqdW1wCmp1bmdsZQpqdW5pb3IKanVuawpqdXN0Cmthbmdhcm9vCmtlZW4K",
  "a2VlcAprZXRjaHVwCmtleQpraWNrCmtpZApraWRuZXkKa2luZApraW5nZG9tCmtpc3MKa2l0CmtpdGNoZW4Ka2l0ZQpraXR0ZW4K",
  "a2l3aQprbmVlCmtuaWZlCmtub2NrCmtub3cKbGFiCmxhYmVsCmxhYm9yCmxhZGRlcgpsYWR5Cmxha2UKbGFtcApsYW5ndWFnZQps",
  "YXB0b3AKbGFyZ2UKbGF0ZXIKbGF0aW4KbGF1Z2gKbGF1bmRyeQpsYXZhCmxhdwpsYXduCmxhd3N1aXQKbGF5ZXIKbGF6eQpsZWFk",
  "ZXIKbGVhZgpsZWFybgpsZWF2ZQpsZWN0dXJlCmxlZnQKbGVnCmxlZ2FsCmxlZ2VuZApsZWlzdXJlCmxlbW9uCmxlbmQKbGVuZ3Ro",
  "CmxlbnMKbGVvcGFyZApsZXNzb24KbGV0dGVyCmxldmVsCmxpYXIKbGliZXJ0eQpsaWJyYXJ5CmxpY2Vuc2UKbGlmZQpsaWZ0Cmxp",
  "Z2h0Cmxpa2UKbGltYgpsaW1pdApsaW5rCmxpb24KbGlxdWlkCmxpc3QKbGl0dGxlCmxpdmUKbGl6YXJkCmxvYWQKbG9hbgpsb2Jz",
  "dGVyCmxvY2FsCmxvY2sKbG9naWMKbG9uZWx5CmxvbmcKbG9vcApsb3R0ZXJ5CmxvdWQKbG91bmdlCmxvdmUKbG95YWwKbHVja3kK",
  "bHVnZ2FnZQpsdW1iZXIKbHVuYXIKbHVuY2gKbHV4dXJ5Cmx5cmljcwptYWNoaW5lCm1hZAptYWdpYwptYWduZXQKbWFpZAptYWls",
  "Cm1haW4KbWFqb3IKbWFrZQptYW1tYWwKbWFuCm1hbmFnZQptYW5kYXRlCm1hbmdvCm1hbnNpb24KbWFudWFsCm1hcGxlCm1hcmJs",
  "ZQptYXJjaAptYXJnaW4KbWFyaW5lCm1hcmtldAptYXJyaWFnZQptYXNrCm1hc3MKbWFzdGVyCm1hdGNoCm1hdGVyaWFsCm1hdGgK",
  "bWF0cml4Cm1hdHRlcgptYXhpbXVtCm1hemUKbWVhZG93Cm1lYW4KbWVhc3VyZQptZWF0Cm1lY2hhbmljCm1lZGFsCm1lZGlhCm1l",
  "bG9keQptZWx0Cm1lbWJlcgptZW1vcnkKbWVudGlvbgptZW51Cm1lcmN5Cm1lcmdlCm1lcml0Cm1lcnJ5Cm1lc2gKbWVzc2FnZQpt",
  "ZXRhbAptZXRob2QKbWlkZGxlCm1pZG5pZ2h0Cm1pbGsKbWlsbGlvbgptaW1pYwptaW5kCm1pbmltdW0KbWlub3IKbWludXRlCm1p",
  "cmFjbGUKbWlycm9yCm1pc2VyeQptaXNzCm1pc3Rha2UKbWl4Cm1peGVkCm1peHR1cmUKbW9iaWxlCm1vZGVsCm1vZGlmeQptb20K",
  "bW9tZW50Cm1vbml0b3IKbW9ua2V5Cm1vbnN0ZXIKbW9udGgKbW9vbgptb3JhbAptb3JlCm1vcm5pbmcKbW9zcXVpdG8KbW90aGVy",
  "Cm1vdGlvbgptb3Rvcgptb3VudGFpbgptb3VzZQptb3ZlCm1vdmllCm11Y2gKbXVmZmluCm11bGUKbXVsdGlwbHkKbXVzY2xlCm11",
  "c2V1bQptdXNocm9vbQptdXNpYwptdXN0Cm11dHVhbApteXNlbGYKbXlzdGVyeQpteXRoCm5haXZlCm5hbWUKbmFwa2luCm5hcnJv",
  "dwpuYXN0eQpuYXRpb24KbmF0dXJlCm5lYXIKbmVjawpuZWVkCm5lZ2F0aXZlCm5lZ2xlY3QKbmVpdGhlcgpuZXBoZXcKbmVydmUK",
  "bmVzdApuZXQKbmV0d29yawpuZXV0cmFsCm5ldmVyCm5ld3MKbmV4dApuaWNlCm5pZ2h0Cm5vYmxlCm5vaXNlCm5vbWluZWUKbm9v",
  "ZGxlCm5vcm1hbApub3J0aApub3NlCm5vdGFibGUKbm90ZQpub3RoaW5nCm5vdGljZQpub3ZlbApub3cKbnVjbGVhcgpudW1iZXIK",
  "bnVyc2UKbnV0Cm9hawpvYmV5Cm9iamVjdApvYmxpZ2UKb2JzY3VyZQpvYnNlcnZlCm9idGFpbgpvYnZpb3VzCm9jY3VyCm9jZWFu",
  "Cm9jdG9iZXIKb2RvcgpvZmYKb2ZmZXIKb2ZmaWNlCm9mdGVuCm9pbApva2F5Cm9sZApvbGl2ZQpvbHltcGljCm9taXQKb25jZQpv",
  "bmUKb25pb24Kb25saW5lCm9ubHkKb3BlbgpvcGVyYQpvcGluaW9uCm9wcG9zZQpvcHRpb24Kb3JhbmdlCm9yYml0Cm9yY2hhcmQK",
  "b3JkZXIKb3JkaW5hcnkKb3JnYW4Kb3JpZW50Cm9yaWdpbmFsCm9ycGhhbgpvc3RyaWNoCm90aGVyCm91dGRvb3IKb3V0ZXIKb3V0",
  "cHV0Cm91dHNpZGUKb3ZhbApvdmVuCm92ZXIKb3duCm93bmVyCm94eWdlbgpveXN0ZXIKb3pvbmUKcGFjdApwYWRkbGUKcGFnZQpw",
  "YWlyCnBhbGFjZQpwYWxtCnBhbmRhCnBhbmVsCnBhbmljCnBhbnRoZXIKcGFwZXIKcGFyYWRlCnBhcmVudApwYXJrCnBhcnJvdApw",
  "YXJ0eQpwYXNzCnBhdGNoCnBhdGgKcGF0aWVudApwYXRyb2wKcGF0dGVybgpwYXVzZQpwYXZlCnBheW1lbnQKcGVhY2UKcGVhbnV0",
  "CnBlYXIKcGVhc2FudApwZWxpY2FuCnBlbgpwZW5hbHR5CnBlbmNpbApwZW9wbGUKcGVwcGVyCnBlcmZlY3QKcGVybWl0CnBlcnNv",
  "bgpwZXQKcGhvbmUKcGhvdG8KcGhyYXNlCnBoeXNpY2FsCnBpYW5vCnBpY25pYwpwaWN0dXJlCnBpZWNlCnBpZwpwaWdlb24KcGls",
  "bApwaWxvdApwaW5rCnBpb25lZXIKcGlwZQpwaXN0b2wKcGl0Y2gKcGl6emEKcGxhY2UKcGxhbmV0CnBsYXN0aWMKcGxhdGUKcGxh",
  "eQpwbGVhc2UKcGxlZGdlCnBsdWNrCnBsdWcKcGx1bmdlCnBvZW0KcG9ldApwb2ludApwb2xhcgpwb2xlCnBvbGljZQpwb25kCnBv",
  "bnkKcG9vbApwb3B1bGFyCnBvcnRpb24KcG9zaXRpb24KcG9zc2libGUKcG9zdApwb3RhdG8KcG90dGVyeQpwb3ZlcnR5CnBvd2Rl",
  "cgpwb3dlcgpwcmFjdGljZQpwcmFpc2UKcHJlZGljdApwcmVmZXIKcHJlcGFyZQpwcmVzZW50CnByZXR0eQpwcmV2ZW50CnByaWNl",
  "CnByaWRlCnByaW1hcnkKcHJpbnQKcHJpb3JpdHkKcHJpc29uCnByaXZhdGUKcHJpemUKcHJvYmxlbQpwcm9jZXNzCnByb2R1Y2UK",
  "cHJvZml0CnByb2dyYW0KcHJvamVjdApwcm9tb3RlCnByb29mCnByb3BlcnR5CnByb3NwZXIKcHJvdGVjdApwcm91ZApwcm92aWRl",
  "CnB1YmxpYwpwdWRkaW5nCnB1bGwKcHVscApwdWxzZQpwdW1wa2luCnB1bmNoCnB1cGlsCnB1cHB5CnB1cmNoYXNlCnB1cml0eQpw",
  "dXJwb3NlCnB1cnNlCnB1c2gKcHV0CnB1enpsZQpweXJhbWlkCnF1YWxpdHkKcXVhbnR1bQpxdWFydGVyCnF1ZXN0aW9uCnF1aWNr",
  "CnF1aXQKcXVpegpxdW90ZQpyYWJiaXQKcmFjY29vbgpyYWNlCnJhY2sKcmFkYXIKcmFkaW8KcmFpbApyYWluCnJhaXNlCnJhbGx5",
  "CnJhbXAKcmFuY2gKcmFuZG9tCnJhbmdlCnJhcGlkCnJhcmUKcmF0ZQpyYXRoZXIKcmF2ZW4KcmF3CnJhem9yCnJlYWR5CnJlYWwK",
  "cmVhc29uCnJlYmVsCnJlYnVpbGQKcmVjYWxsCnJlY2VpdmUKcmVjaXBlCnJlY29yZApyZWN5Y2xlCnJlZHVjZQpyZWZsZWN0CnJl",
  "Zm9ybQpyZWZ1c2UKcmVnaW9uCnJlZ3JldApyZWd1bGFyCnJlamVjdApyZWxheApyZWxlYXNlCnJlbGllZgpyZWx5CnJlbWFpbgpy",
  "ZW1lbWJlcgpyZW1pbmQKcmVtb3ZlCnJlbmRlcgpyZW5ldwpyZW50CnJlb3BlbgpyZXBhaXIKcmVwZWF0CnJlcGxhY2UKcmVwb3J0",
  "CnJlcXVpcmUKcmVzY3VlCnJlc2VtYmxlCnJlc2lzdApyZXNvdXJjZQpyZXNwb25zZQpyZXN1bHQKcmV0aXJlCnJldHJlYXQKcmV0",
  "dXJuCnJldW5pb24KcmV2ZWFsCnJldmlldwpyZXdhcmQKcmh5dGhtCnJpYgpyaWJib24KcmljZQpyaWNoCnJpZGUKcmlkZ2UKcmlm",
  "bGUKcmlnaHQKcmlnaWQKcmluZwpyaW90CnJpcHBsZQpyaXNrCnJpdHVhbApyaXZhbApyaXZlcgpyb2FkCnJvYXN0CnJvYm90CnJv",
  "YnVzdApyb2NrZXQKcm9tYW5jZQpyb29mCnJvb2tpZQpyb29tCnJvc2UKcm90YXRlCnJvdWdoCnJvdW5kCnJvdXRlCnJveWFsCnJ1",
  "YmJlcgpydWRlCnJ1ZwpydWxlCnJ1bgpydW53YXkKcnVyYWwKc2FkCnNhZGRsZQpzYWRuZXNzCnNhZmUKc2FpbApzYWxhZApzYWxt",
  "b24Kc2Fsb24Kc2FsdApzYWx1dGUKc2FtZQpzYW1wbGUKc2FuZApzYXRpc2Z5CnNhdG9zaGkKc2F1Y2UKc2F1c2FnZQpzYXZlCnNh",
  "eQpzY2FsZQpzY2FuCnNjYXJlCnNjYXR0ZXIKc2NlbmUKc2NoZW1lCnNjaG9vbApzY2llbmNlCnNjaXNzb3JzCnNjb3JwaW9uCnNj",
  "b3V0CnNjcmFwCnNjcmVlbgpzY3JpcHQKc2NydWIKc2VhCnNlYXJjaApzZWFzb24Kc2VhdApzZWNvbmQKc2VjcmV0CnNlY3Rpb24K",
  "c2VjdXJpdHkKc2VlZApzZWVrCnNlZ21lbnQKc2VsZWN0CnNlbGwKc2VtaW5hcgpzZW5pb3IKc2Vuc2UKc2VudGVuY2UKc2VyaWVz",
  "CnNlcnZpY2UKc2Vzc2lvbgpzZXR0bGUKc2V0dXAKc2V2ZW4Kc2hhZG93CnNoYWZ0CnNoYWxsb3cKc2hhcmUKc2hlZApzaGVsbApz",
  "aGVyaWZmCnNoaWVsZApzaGlmdApzaGluZQpzaGlwCnNoaXZlcgpzaG9jawpzaG9lCnNob290CnNob3AKc2hvcnQKc2hvdWxkZXIK",
  "c2hvdmUKc2hyaW1wCnNocnVnCnNodWZmbGUKc2h5CnNpYmxpbmcKc2ljawpzaWRlCnNpZWdlCnNpZ2h0CnNpZ24Kc2lsZW50CnNp",
  "bGsKc2lsbHkKc2lsdmVyCnNpbWlsYXIKc2ltcGxlCnNpbmNlCnNpbmcKc2lyZW4Kc2lzdGVyCnNpdHVhdGUKc2l4CnNpemUKc2th",
  "dGUKc2tldGNoCnNraQpza2lsbApza2luCnNraXJ0CnNrdWxsCnNsYWIKc2xhbQpzbGVlcApzbGVuZGVyCnNsaWNlCnNsaWRlCnNs",
  "aWdodApzbGltCnNsb2dhbgpzbG90CnNsb3cKc2x1c2gKc21hbGwKc21hcnQKc21pbGUKc21va2UKc21vb3RoCnNuYWNrCnNuYWtl",
  "CnNuYXAKc25pZmYKc25vdwpzb2FwCnNvY2Nlcgpzb2NpYWwKc29jawpzb2RhCnNvZnQKc29sYXIKc29sZGllcgpzb2xpZApzb2x1",
  "dGlvbgpzb2x2ZQpzb21lb25lCnNvbmcKc29vbgpzb3JyeQpzb3J0CnNvdWwKc291bmQKc291cApzb3VyY2UKc291dGgKc3BhY2UK",
  "c3BhcmUKc3BhdGlhbApzcGF3bgpzcGVhawpzcGVjaWFsCnNwZWVkCnNwZWxsCnNwZW5kCnNwaGVyZQpzcGljZQpzcGlkZXIKc3Bp",
  "a2UKc3BpbgpzcGlyaXQKc3BsaXQKc3BvaWwKc3BvbnNvcgpzcG9vbgpzcG9ydApzcG90CnNwcmF5CnNwcmVhZApzcHJpbmcKc3B5",
  "CnNxdWFyZQpzcXVlZXplCnNxdWlycmVsCnN0YWJsZQpzdGFkaXVtCnN0YWZmCnN0YWdlCnN0YWlycwpzdGFtcApzdGFuZApzdGFy",
  "dApzdGF0ZQpzdGF5CnN0ZWFrCnN0ZWVsCnN0ZW0Kc3RlcApzdGVyZW8Kc3RpY2sKc3RpbGwKc3RpbmcKc3RvY2sKc3RvbWFjaApz",
  "dG9uZQpzdG9vbApzdG9yeQpzdG92ZQpzdHJhdGVneQpzdHJlZXQKc3RyaWtlCnN0cm9uZwpzdHJ1Z2dsZQpzdHVkZW50CnN0dWZm",
  "CnN0dW1ibGUKc3R5bGUKc3ViamVjdApzdWJtaXQKc3Vid2F5CnN1Y2Nlc3MKc3VjaApzdWRkZW4Kc3VmZmVyCnN1Z2FyCnN1Z2dl",
  "c3QKc3VpdApzdW1tZXIKc3VuCnN1bm55CnN1bnNldApzdXBlcgpzdXBwbHkKc3VwcmVtZQpzdXJlCnN1cmZhY2UKc3VyZ2UKc3Vy",
  "cHJpc2UKc3Vycm91bmQKc3VydmV5CnN1c3BlY3QKc3VzdGFpbgpzd2FsbG93CnN3YW1wCnN3YXAKc3dhcm0Kc3dlYXIKc3dlZXQK",
  "c3dpZnQKc3dpbQpzd2luZwpzd2l0Y2gKc3dvcmQKc3ltYm9sCnN5bXB0b20Kc3lydXAKc3lzdGVtCnRhYmxlCnRhY2tsZQp0YWcK",
  "dGFpbAp0YWxlbnQKdGFsawp0YW5rCnRhcGUKdGFyZ2V0CnRhc2sKdGFzdGUKdGF0dG9vCnRheGkKdGVhY2gKdGVhbQp0ZWxsCnRl",
  "bgp0ZW5hbnQKdGVubmlzCnRlbnQKdGVybQp0ZXN0CnRleHQKdGhhbmsKdGhhdAp0aGVtZQp0aGVuCnRoZW9yeQp0aGVyZQp0aGV5",
  "CnRoaW5nCnRoaXMKdGhvdWdodAp0aHJlZQp0aHJpdmUKdGhyb3cKdGh1bWIKdGh1bmRlcgp0aWNrZXQKdGlkZQp0aWdlcgp0aWx0",
  "CnRpbWJlcgp0aW1lCnRpbnkKdGlwCnRpcmVkCnRpc3N1ZQp0aXRsZQp0b2FzdAp0b2JhY2NvCnRvZGF5CnRvZGRsZXIKdG9lCnRv",
  "Z2V0aGVyCnRvaWxldAp0b2tlbgp0b21hdG8KdG9tb3Jyb3cKdG9uZQp0b25ndWUKdG9uaWdodAp0b29sCnRvb3RoCnRvcAp0b3Bp",
  "Ywp0b3BwbGUKdG9yY2gKdG9ybmFkbwp0b3J0b2lzZQp0b3NzCnRvdGFsCnRvdXJpc3QKdG93YXJkCnRvd2VyCnRvd24KdG95CnRy",
  "YWNrCnRyYWRlCnRyYWZmaWMKdHJhZ2ljCnRyYWluCnRyYW5zZmVyCnRyYXAKdHJhc2gKdHJhdmVsCnRyYXkKdHJlYXQKdHJlZQp0",
  "cmVuZAp0cmlhbAp0cmliZQp0cmljawp0cmlnZ2VyCnRyaW0KdHJpcAp0cm9waHkKdHJvdWJsZQp0cnVjawp0cnVlCnRydWx5CnRy",
  "dW1wZXQKdHJ1c3QKdHJ1dGgKdHJ5CnR1YmUKdHVpdGlvbgp0dW1ibGUKdHVuYQp0dW5uZWwKdHVya2V5CnR1cm4KdHVydGxlCnR3",
  "ZWx2ZQp0d2VudHkKdHdpY2UKdHdpbgp0d2lzdAp0d28KdHlwZQp0eXBpY2FsCnVnbHkKdW1icmVsbGEKdW5hYmxlCnVuYXdhcmUK",
  "dW5jbGUKdW5jb3Zlcgp1bmRlcgp1bmRvCnVuZmFpcgp1bmZvbGQKdW5oYXBweQp1bmlmb3JtCnVuaXF1ZQp1bml0CnVuaXZlcnNl",
  "CnVua25vd24KdW5sb2NrCnVudGlsCnVudXN1YWwKdW52ZWlsCnVwZGF0ZQp1cGdyYWRlCnVwaG9sZAp1cG9uCnVwcGVyCnVwc2V0",
  "CnVyYmFuCnVyZ2UKdXNhZ2UKdXNlCnVzZWQKdXNlZnVsCnVzZWxlc3MKdXN1YWwKdXRpbGl0eQp2YWNhbnQKdmFjdXVtCnZhZ3Vl",
  "CnZhbGlkCnZhbGxleQp2YWx2ZQp2YW4KdmFuaXNoCnZhcG9yCnZhcmlvdXMKdmFzdAp2YXVsdAp2ZWhpY2xlCnZlbHZldAp2ZW5k",
  "b3IKdmVudHVyZQp2ZW51ZQp2ZXJiCnZlcmlmeQp2ZXJzaW9uCnZlcnkKdmVzc2VsCnZldGVyYW4KdmlhYmxlCnZpYnJhbnQKdmlj",
  "aW91cwp2aWN0b3J5CnZpZGVvCnZpZXcKdmlsbGFnZQp2aW50YWdlCnZpb2xpbgp2aXJ0dWFsCnZpcnVzCnZpc2EKdmlzaXQKdmlz",
  "dWFsCnZpdGFsCnZpdmlkCnZvY2FsCnZvaWNlCnZvaWQKdm9sY2Fubwp2b2x1bWUKdm90ZQp2b3lhZ2UKd2FnZQp3YWdvbgp3YWl0",
  "CndhbGsKd2FsbAp3YWxudXQKd2FudAp3YXJmYXJlCndhcm0Kd2Fycmlvcgp3YXNoCndhc3AKd2FzdGUKd2F0ZXIKd2F2ZQp3YXkK",
  "d2VhbHRoCndlYXBvbgp3ZWFyCndlYXNlbAp3ZWF0aGVyCndlYgp3ZWRkaW5nCndlZWtlbmQKd2VpcmQKd2VsY29tZQp3ZXN0Cndl",
  "dAp3aGFsZQp3aGF0CndoZWF0CndoZWVsCndoZW4Kd2hlcmUKd2hpcAp3aGlzcGVyCndpZGUKd2lkdGgKd2lmZQp3aWxkCndpbGwK",
  "d2luCndpbmRvdwp3aW5lCndpbmcKd2luawp3aW5uZXIKd2ludGVyCndpcmUKd2lzZG9tCndpc2UKd2lzaAp3aXRuZXNzCndvbGYK",
  "d29tYW4Kd29uZGVyCndvb2QKd29vbAp3b3JkCndvcmsKd29ybGQKd29ycnkKd29ydGgKd3JhcAp3cmVjawp3cmVzdGxlCndyaXN0",
  "CndyaXRlCndyb25nCnlhcmQKeWVhcgp5ZWxsb3cKeW91CnlvdW5nCnlvdXRoCnplYnJhCnplcm8Kem9uZQp6b28K"
].join("")

let cachedWordToIndex: ReadonlyMap<string, number> | null = null

function getBip39WordIndex(): ReadonlyMap<string, number> {
  if (cachedWordToIndex) return cachedWordToIndex
  const words = Buffer.from(BIP39_ENGLISH_B64, "base64")
    .toString("utf8")
    .trim()
    .split("\n")
  const map = new Map<string, number>()
  for (let i = 0; i < words.length; i += 1) {
    map.set(words[i]!, i)
  }
  cachedWordToIndex = map
  return map
}

function isChecksumValidBip39Words(words: ReadonlyArray<string>): boolean {
  if (
    words.length !== 12 &&
    words.length !== 15 &&
    words.length !== 18 &&
    words.length !== 21 &&
    words.length !== 24
  ) {
    return false
  }
  const indexMap = getBip39WordIndex()
  let bits = ""
  for (const w of words) {
    const idx = indexMap.get(w)
    if (idx === undefined) return false
    bits += idx.toString(2).padStart(11, "0")
  }
  const checksumBitsLen = words.length / 3
  const entropyBitsLen = bits.length - checksumBitsLen
  const entropyBytes = Buffer.alloc(entropyBitsLen / 8)
  for (let i = 0; i < entropyBytes.length; i += 1) {
    entropyBytes[i] = Number.parseInt(bits.slice(i * 8, (i + 1) * 8), 2)
  }
  const expectedChecksumBits = crypto
    .createHash("sha256")
    .update(entropyBytes)
    .digest()[0]!
    .toString(2)
    .padStart(8, "0")
    .slice(0, checksumBitsLen)
  return bits.slice(entropyBitsLen) === expectedChecksumBits
}

export function scrubBip39Mnemonics(input: string): string {
  if (!input || input.length < 35) return input
  const wordMatches: Array<{ readonly word: string; readonly start: number; readonly end: number }> = []
  const wordRe = /\b[a-zA-Z]{3,8}\b/g
  let m: RegExpExecArray | null
  while ((m = wordRe.exec(input)) !== null) {
    wordMatches.push({
      word: m[0].toLowerCase(),
      start: m.index,
      end: m.index + m[0].length
    })
  }
  if (wordMatches.length < 12) return input

  const indexMap = getBip39WordIndex()
  const replacements: Array<{ readonly start: number; readonly end: number }> = []
  let idx = 0
  while (idx + 12 <= wordMatches.length) {
    let matchedWindow = 0
    for (const windowLen of [24, 12] as const) {
      if (idx + windowLen > wordMatches.length) continue
      const slice = wordMatches.slice(idx, idx + windowLen)
      let contiguous = true
      for (let j = 0; j + 1 < slice.length; j += 1) {
        const between = input.slice(slice[j]!.end, slice[j + 1]!.start)
        if (!/^[\s,;"'`]+$/.test(between)) {
          contiguous = false
          break
        }
      }
      if (!contiguous) continue
      if (slice.every((item) => indexMap.has(item.word))) {
        if (isChecksumValidBip39Words(slice.map((item) => item.word))) {
          replacements.push({
            start: slice[0]!.start,
            end: slice[slice.length - 1]!.end
          })
          matchedWindow = windowLen
          break
        }
      }
    }
    idx += matchedWindow > 0 ? matchedWindow : 1
  }

  if (replacements.length === 0) return input
  let cursor = 0
  let out = ""
  for (const rep of replacements) {
    out += `${input.slice(cursor, rep.start)}[REDACTED]`
    cursor = rep.end
  }
  out += input.slice(cursor)
  return out
}

const SECRET_TOKEN_RE =
  /\b(?:oa_at_[A-Za-z0-9._-]+|oa_rt_[A-Za-z0-9._-]+|oa_live_[A-Za-z0-9._-]+|oadc_[A-Za-z0-9._-]+|pss1\.[A-Za-z0-9._-]+|sk-ant-[A-Za-z0-9._-]+|sk-[A-Za-z0-9._-]{10,}|fw_[A-Za-z0-9._-]{8,}|ghp_[A-Za-z0-9]{16,}|gho_[A-Za-z0-9]{16,})\b/g

export function scrubWireSecretsAndMnemonics(
  input: string,
  explicitSecrets: ReadonlyArray<string | undefined> = []
): string {
  if (!input) return input
  let out = input
  for (const secret of explicitSecrets) {
    const trimmed = secret?.trim()
    if (trimmed && trimmed.length >= 4) {
      out = out.replaceAll(trimmed, "[REDACTED]")
    }
  }
  out = out.replace(SECRET_TOKEN_RE, "[REDACTED]")
  out = out.replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
  out = scrubBip39Mnemonics(out)
  return out
}
