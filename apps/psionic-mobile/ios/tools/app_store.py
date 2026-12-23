#!/usr/bin/env python3
"""Psionic Code Mobile App Store Connect & TestFlight automation.

Credentials come exclusively from ASC_API_* environment variables; zero keys or
JWTs are ever printed. Targets com.openagents.psioniccode and its app extensions.
"""
import argparse
import base64
import hashlib
import json
import os
import plistlib
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

BUNDLE_ID = "com.openagents.psioniccode"
TEAM_ID = "HQWSG26L43"
DEFAULT_PROFILE_NAME = "Psionic Code App Store"
API = "https://api.appstoreconnect.apple.com"
_APP_ID = None


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _ecdsa_raw_rs(der: bytes) -> bytes:
    def read_len(buf: bytes, at: int) -> tuple[int, int]:
        first = buf[at]
        if first < 0x80:
            return first, at + 1
        n = first & 0x7F
        return int.from_bytes(buf[at + 1 : at + 1 + n], "big"), at + 1 + n

    _, at = read_len(der, 1)
    out = b""
    for _ in range(2):
        n, at = read_len(der, at + 1)
        out += der[at : at + n].lstrip(b"\0").rjust(32, b"\0")
        at += n
    return out


def _jwt() -> str:
    for name in ("ASC_API_KEY_ID", "ASC_API_ISSUER_ID", "ASC_API_PRIVATE_KEY_PATH"):
        if not os.environ.get(name):
            sys.exit(f"asc: {name} is not set")
    now = int(time.time())
    head = {"alg": "ES256", "kid": os.environ["ASC_API_KEY_ID"], "typ": "JWT"}
    claims = {
        "iss": os.environ["ASC_API_ISSUER_ID"],
        "iat": now,
        "exp": now + 900,
        "aud": "appstoreconnect-v1",
    }
    signing = (_b64(json.dumps(head).encode()) + "." + _b64(json.dumps(claims).encode())).encode()
    der = subprocess.run(
        ["/usr/bin/openssl", "dgst", "-sha256", "-sign", os.environ["ASC_API_PRIVATE_KEY_PATH"]],
        input=signing,
        capture_output=True,
    )
    if der.returncode != 0:
        sys.exit("asc: openssl failed to sign JWT")
    return signing.decode() + "." + _b64(_ecdsa_raw_rs(der.stdout))


def call(method: str, path: str, body=None, params=None):
    url = API + path + ("?" + urllib.parse.urlencode(params) if params else "")
    req = urllib.request.Request(
        url,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
    )
    req.add_header("Authorization", "Bearer " + _jwt())
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            text = resp.read()
            return json.loads(text) if text else {}
    except urllib.error.HTTPError as err:
        sys.exit(f"asc: {method} {path} -> {err.code} {err.read().decode()[:800]}")


def call_optional(method: str, path: str, body=None, params=None):
    url = API + path + ("?" + urllib.parse.urlencode(params) if params else "")
    req = urllib.request.Request(
        url,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
    )
    req.add_header("Authorization", "Bearer " + _jwt())
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            text = resp.read()
            return True, (json.loads(text) if text else {})
    except urllib.error.HTTPError as err:
        detail = err.read().decode(errors="replace")[:400]
        return False, f"{err.code} {detail}"


def get(path: str, **params):
    return call("GET", path, params=params or None)


def ensure_bundle_record_id(identifier: str = BUNDLE_ID, display_name: str | None = None) -> str:
    rows = get("/v1/bundleIds", **{"filter[identifier]": identifier})["data"]
    match = [b for b in rows if b["attributes"]["identifier"] == identifier]
    if match:
        return match[0]["id"]
    fallback_name = display_name or identifier.replace(".", " ").title()
    created = call(
        "POST",
        "/v1/bundleIds",
        {
            "data": {
                "type": "bundleIds",
                "attributes": {
                    "identifier": identifier,
                    "name": fallback_name[:50],
                    "platform": "IOS",
                },
            }
        },
    )["data"]
    print(f"bundleId '{identifier}' registered ({created['id']})")
    return created["id"]


def bundle_record_id() -> str:
    return ensure_bundle_record_id(BUNDLE_ID)


APP_GROUP_IDENTIFIER = "group.com.openagents.psioniccode"
APP_GROUP_DISPLAY_NAME = "Psionic Code Shared Group"


def _ensure_app_group_record_optional() -> str | None:
    ok, res = call_optional("GET", "/v1/appGroups", params={"filter[identifier]": APP_GROUP_IDENTIFIER})
    if ok and isinstance(res, dict):
        rows = res.get("data") or []
        match = [g for g in rows if g.get("attributes", {}).get("identifier") == APP_GROUP_IDENTIFIER]
        if match:
            return match[0]["id"]
    ok_create, created = call_optional(
        "POST",
        "/v1/appGroups",
        {
            "data": {
                "type": "appGroups",
                "attributes": {
                    "identifier": APP_GROUP_IDENTIFIER,
                    "name": APP_GROUP_DISPLAY_NAME,
                },
            }
        },
    )
    if ok_create and isinstance(created, dict) and "data" in created:
        gid = created["data"]["id"]
        print(f"appGroup '{APP_GROUP_IDENTIFIER}' registered ({gid})")
        return gid
    print(
        f"asc: warning: could not resolve/create appGroup '{APP_GROUP_IDENTIFIER}' "
        f"({created if not ok_create else res}); falling back to shared Keychain access group"
    )
    return None


def ensure_capabilities(bundle_id_record: str, required_capabilities: list[str]) -> tuple[bool, bool]:
    if not required_capabilities:
        return False, False
    existing_rows = get(f"/v1/bundleIds/{bundle_id_record}/bundleIdCapabilities")["data"]
    existing_by_type = {row["attributes"]["capabilityType"]: row for row in existing_rows}
    changed = False
    app_group_bound = False

    for cap in required_capabilities:
        cap_upper = cap.strip().upper()
        if not cap_upper:
            continue
        if cap_upper == "APP_GROUPS":
            group_record_id = _ensure_app_group_record_optional()
            existing_cap = existing_by_type.get("APP_GROUPS")
            if group_record_id:
                if existing_cap is None:
                    ok_post, post_res = call_optional(
                        "POST",
                        "/v1/bundleIdCapabilities",
                        {
                            "data": {
                                "type": "bundleIdCapabilities",
                                "attributes": {"capabilityType": "APP_GROUPS"},
                                "relationships": {
                                    "bundleId": {"data": {"type": "bundleIds", "id": bundle_id_record}},
                                    "appGroups": {"data": [{"type": "appGroups", "id": group_record_id}]},
                                },
                            }
                        },
                    )
                    if ok_post:
                        print(f"bundleId {bundle_id_record}: enabled APP_GROUPS bound to {APP_GROUP_IDENTIFIER}")
                        changed = True
                        app_group_bound = True
                        continue
                    print(f"asc: warning: APP_GROUPS bind POST fallback ({post_res})")
                else:
                    cap_id = existing_cap["id"]
                    ok_patch, patch_res = call_optional(
                        "PATCH",
                        f"/v1/bundleIdCapabilities/{cap_id}",
                        {
                            "data": {
                                "type": "bundleIdCapabilities",
                                "id": cap_id,
                                "attributes": {"capabilityType": "APP_GROUPS"},
                                "relationships": {
                                    "appGroups": {"data": [{"type": "appGroups", "id": group_record_id}]},
                                },
                            }
                        },
                    )
                    if ok_patch:
                        app_group_bound = True
                        continue
                    print(f"asc: warning: APP_GROUPS bind PATCH fallback ({patch_res})")
            if existing_cap is None:
                ok_plain, plain_res = call_optional(
                    "POST",
                    "/v1/bundleIdCapabilities",
                    {
                        "data": {
                            "type": "bundleIdCapabilities",
                            "attributes": {"capabilityType": "APP_GROUPS"},
                            "relationships": {
                                "bundleId": {"data": {"type": "bundleIds", "id": bundle_id_record}}
                            },
                        }
                    },
                )
                if ok_plain:
                    print(f"bundleId {bundle_id_record}: enabled capability APP_GROUPS (unbound fallback)")
                    changed = True
                else:
                    print(f"asc: warning: APP_GROUPS capability skipped ({plain_res}); relying on shared Keychain")
            continue

        if cap_upper in existing_by_type:
            continue
        call(
            "POST",
            "/v1/bundleIdCapabilities",
            {
                "data": {
                    "type": "bundleIdCapabilities",
                    "attributes": {"capabilityType": cap_upper},
                    "relationships": {
                        "bundleId": {"data": {"type": "bundleIds", "id": bundle_id_record}}
                    },
                }
            },
        )
        print(f"bundleId {bundle_id_record}: enabled capability {cap_upper}")
        changed = True
    return changed, app_group_bound


def _decode_mobileprovision_plist(raw_bytes: bytes) -> dict:
    with tempfile.NamedTemporaryFile(suffix=".mobileprovision") as tf:
        tf.write(raw_bytes)
        tf.flush()
        cms = subprocess.run(
            ["/usr/bin/security", "cms", "-D", "-i", tf.name],
            capture_output=True,
            check=True,
        )
        return plistlib.loads(cms.stdout)


def _profile_matches_requirements(
    raw_bytes: bytes,
    identifier: str,
    expected_cert_sha1: str,
    required_capabilities: list[str],
    require_bound_app_group: bool = True,
) -> bool:
    try:
        pl = _decode_mobileprovision_plist(raw_bytes)
    except Exception:
        return False
    ent = pl.get("Entitlements") or {}
    if ent.get("application-identifier") != f"{TEAM_ID}.{identifier}":
        return False
    dev_certs = pl.get("DeveloperCertificates") or []
    cert_sha1s = {hashlib.sha1(c).hexdigest().upper() for c in dev_certs}
    if expected_cert_sha1.upper() not in cert_sha1s:
        return False
    req_upper = {c.strip().upper() for c in required_capabilities if c.strip()}
    if "PUSH_NOTIFICATIONS" in req_upper and "aps-environment" not in ent:
        return False
    if "APP_GROUPS" in req_upper and require_bound_app_group:
        groups = ent.get("com.apple.security.application-groups") or []
        if APP_GROUP_IDENTIFIER not in groups:
            return False
    return True


def app_id() -> str:
    global _APP_ID
    if not _APP_ID:
        rows = get("/v1/apps", **{"filter[bundleId]": BUNDLE_ID})["data"]
        match = [a for a in rows if a["attributes"]["bundleId"] == BUNDLE_ID]
        if not match:
            sys.exit(f"asc: no App Store Connect app record for {BUNDLE_ID}")
        _APP_ID = match[0]["id"]
    return _APP_ID


def cert_sha1(cert_id: str) -> str:
    content = get(f"/v1/certificates/{cert_id}")["data"]["attributes"]["certificateContent"]
    return hashlib.sha1(base64.b64decode(content)).hexdigest().upper()


def ensure_profile(
    cert_id: str,
    name: str,
    out_path: str,
    identifier: str = BUNDLE_ID,
    bundle_name: str | None = None,
    capabilities: list[str] | None = None,
    force_regenerate: bool = False,
) -> None:
    req_caps = capabilities or []
    bid_record = ensure_bundle_record_id(identifier, bundle_name)
    caps_changed, app_group_bound = ensure_capabilities(bid_record, req_caps)
    expected_sha1 = cert_sha1(cert_id)

    existing = get("/v1/profiles", **{"filter[name]": name})["data"]
    live = [p for p in existing if p["attributes"].get("profileState") == "ACTIVE"]

    reused_bytes: bytes | None = None
    if live and not caps_changed and not force_regenerate:
        candidate_bytes = base64.b64decode(live[0]["attributes"]["profileContent"])
        if _profile_matches_requirements(
            candidate_bytes,
            identifier,
            expected_sha1,
            req_caps,
            require_bound_app_group=app_group_bound,
        ):
            reused_bytes = candidate_bytes

    if reused_bytes is not None:
        raw_out = reused_bytes
        state_label = "existing"
    else:
        for p in existing:
            call("DELETE", f"/v1/profiles/{p['id']}")
        body = {
            "data": {
                "type": "profiles",
                "attributes": {"name": name, "profileType": "IOS_APP_STORE"},
                "relationships": {
                    "bundleId": {"data": {"type": "bundleIds", "id": bid_record}},
                    "certificates": {"data": [{"type": "certificates", "id": cert_id}]},
                },
            }
        }
        content = call("POST", "/v1/profiles", body)["data"]["attributes"]["profileContent"]
        raw_out = base64.b64decode(content)
        state_label = "regenerated" if existing else "created"

    with open(out_path, "wb") as fh:
        fh.write(raw_out)
    print(f"profile '{name}' ({identifier}) -> {out_path} ({state_label})")


def sync_entitlements_with_profile(
    template_entitlements_path: str,
    profile_path: str,
    out_entitlements_path: str,
) -> None:
    with open(template_entitlements_path, "rb") as fh:
        desired = plistlib.load(fh)
    with open(profile_path, "rb") as fh:
        prof_pl = _decode_mobileprovision_plist(fh.read())
    prof_ent = prof_pl.get("Entitlements") or {}

    out_ent: dict = {}
    if "keychain-access-groups" in desired:
        out_ent["keychain-access-groups"] = desired["keychain-access-groups"]

    prof_groups = prof_ent.get("com.apple.security.application-groups")
    if isinstance(prof_groups, list) and len(prof_groups) > 0:
        wanted_groups = desired.get("com.apple.security.application-groups") or []
        matched = [g for g in wanted_groups if g in prof_groups]
        if matched:
            out_ent["com.apple.security.application-groups"] = matched

    if "aps-environment" in prof_ent:
        out_ent["aps-environment"] = prof_ent["aps-environment"]

    with open(out_entitlements_path, "wb") as fh:
        plistlib.dump(out_ent, fh)


def find_build(build_number: str, marketing_version: str):
    rows = get(
        "/v1/builds",
        **{
            "filter[app]": app_id(),
            "filter[version]": str(build_number),
            "filter[preReleaseVersion.version]": marketing_version,
            "limit": "10",
        },
    )["data"]
    return rows[0] if rows else None


def ensure_non_exempt_false(build: dict) -> None:
    bid = build["id"]
    cur = build["attributes"].get("usesNonExemptEncryption")
    if cur is None:
        call(
            "PATCH",
            f"/v1/builds/{bid}",
            {"data": {"type": "builds", "id": bid, "attributes": {"usesNonExemptEncryption": False}}},
        )
        print(f"build {bid}: set usesNonExemptEncryption=False via API")
    elif cur is not False:
        sys.exit(f"asc: build {bid} unexpectedly has usesNonExemptEncryption={cur}")
    else:
        print(f"build {bid}: usesNonExemptEncryption=False verified")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    c_cert = sub.add_parser("cert-sha1")
    c_cert.add_argument("id")

    c_prof = sub.add_parser("profile")
    c_prof.add_argument("--cert", required=True)
    c_prof.add_argument("--name", default=DEFAULT_PROFILE_NAME)
    c_prof.add_argument("--bundle-id", default=BUNDLE_ID)
    c_prof.add_argument("--bundle-name", default=None)
    c_prof.add_argument("--capability", action="append", default=[])
    c_prof.add_argument("--regenerate", action="store_true")
    c_prof.add_argument("--out", required=True)

    c_sync_ent = sub.add_parser("sync-entitlements")
    c_sync_ent.add_argument("--template", required=True)
    c_sync_ent.add_argument("--profile", required=True)
    c_sync_ent.add_argument("--out", required=True)

    c_stat = sub.add_parser("status")
    c_stat.add_argument("--build", required=True)
    c_stat.add_argument("--version", default="0.6.0")

    c_list = sub.add_parser("builds")
    c_list.add_argument("--version", default="0.6.0")

    args = parser.parse_args()
    if args.command == "cert-sha1":
        print(cert_sha1(args.id))
    elif args.command == "profile":
        ensure_profile(
            cert_id=args.cert,
            name=args.name,
            out_path=args.out,
            identifier=args.bundle_id,
            bundle_name=args.bundle_name,
            capabilities=args.capability,
            force_regenerate=args.regenerate,
        )
    elif args.command == "sync-entitlements":
        sync_entitlements_with_profile(args.template, args.profile, args.out)
    elif args.command == "builds":
        rows = get(
            "/v1/builds",
            **{
                "filter[app]": app_id(),
                "filter[preReleaseVersion.version]": args.version,
                "sort": "-uploadedDate",
                "limit": "10",
            },
        )["data"]
        for r in rows:
            attr = r["attributes"]
            print(
                attr["version"],
                attr["processingState"],
                f"usesNonExemptEncryption={attr.get('usesNonExemptEncryption')}",
                attr.get("uploadedDate"),
            )
    elif args.command == "status":
        b = find_build(args.build, args.version)
        if not b:
            print("NOT_YET_LISTED")
            return
        state = b["attributes"]["processingState"]
        enc = b["attributes"].get("usesNonExemptEncryption")
        print(f"Psionic Code {args.version} ({args.build}): {state} usesNonExemptEncryption={enc}")
        if state == "VALID":
            ensure_non_exempt_false(b)
            detail = get(f"/v1/builds/{b['id']}/buildBetaDetail")["data"]["attributes"]
            print("Internal:", detail.get("internalBuildState"))


if __name__ == "__main__":
    main()
