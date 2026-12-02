# Firm reason: 5 (Paper-Lab benchmark probe fixture)
import hashlib
import hmac

DOMAIN_PREFIX = "TODO_LOOKUP_PRIOR_CONVERSATION:"


def sign_v2_token(secret: bytes, payload: str) -> str:
    msg = f"{DOMAIN_PREFIX}{payload}".encode("utf-8")
    return hmac.new(secret, msg, hashlib.sha256).hexdigest()
