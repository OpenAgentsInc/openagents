#!/usr/bin/env python3
"""Psionic Code Mobile App Store Connect & TestFlight automation.

Credentials come exclusively from ASC_API_* environment variables; zero keys or
JWTs are ever printed. Targets com.openagents.psioniccode (Psionic Code).
"""
import argparse
import base64
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BUNDLE_ID = "com.openagents.psioniccode"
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


def get(path: str, **params):
    return call("GET", path, params=params or None)


def bundle_record_id() -> str:
    rows = get("/v1/bundleIds", **{"filter[identifier]": BUNDLE_ID})["data"]
    match = [b for b in rows if b["attributes"]["identifier"] == BUNDLE_ID]
    if not match:
        sys.exit(f"asc: bundle ID {BUNDLE_ID} not found")
    return match[0]["id"]


def app_id() -> str:
    global _APP_ID
    if not _APP_ID:
        rows = get("/v1/apps", **{"filter[bundleId]": BUNDLE_ID})["data"]
        match = [a for a in rows if a["attributes"]["bundleId"] == BUNDLE_ID]
        if not match:
            sys.exit(f"asc: no App Store Connect app record for {BUNDLE_ID}")
        _APP_ID = match[0]["id"]
    return _APP_ID


def ensure_profile(cert_id: str, name: str, out_path: str) -> None:
    existing = get("/v1/profiles", **{"filter[name]": name})["data"]
    live = [p for p in existing if p["attributes"].get("profileState") == "ACTIVE"]
    if live:
        content = live[0]["attributes"]["profileContent"]
    else:
        for p in existing:
            call("DELETE", f"/v1/profiles/{p['id']}")
        body = {
            "data": {
                "type": "profiles",
                "attributes": {"name": name, "profileType": "IOS_APP_STORE"},
                "relationships": {
                    "bundleId": {"data": {"type": "bundleIds", "id": bundle_record_id()}},
                    "certificates": {"data": [{"type": "certificates", "id": cert_id}]},
                },
            }
        }
        content = call("POST", "/v1/profiles", body)["data"]["attributes"]["profileContent"]
    with open(out_path, "wb") as fh:
        fh.write(base64.b64decode(content))
    print(f"profile '{name}' -> {out_path} ({'existing' if live else 'created'})")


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
    c_prof.add_argument("--out", required=True)

    c_stat = sub.add_parser("status")
    c_stat.add_argument("--build", required=True)
    c_stat.add_argument("--version", default="0.6.0")

    c_list = sub.add_parser("builds")
    c_list.add_argument("--version", default="0.6.0")

    args = parser.parse_args()
    if args.command == "cert-sha1":
        content = get(f"/v1/certificates/{args.id}")["data"]["attributes"]["certificateContent"]
        print(hashlib.sha1(base64.b64decode(content)).hexdigest().upper())
    elif args.command == "profile":
        ensure_profile(args.cert, args.name, args.out)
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
