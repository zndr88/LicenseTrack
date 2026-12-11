"""
auth.py - password hashing and signed tokens for human sign-in.

Used by the login, session, OIDC and user routes and by the request
dependencies. It provides:

- bcrypt password hashing and verification;
- HS256-signed access tokens (``create_access_token`` / ``decode_access_token``);
- the signed session cookie and the short-lived OIDC flow cookie.

The HS256 signing is written with the standard library (``hmac`` and
``hashlib``) on purpose. LicenseTrack only ever issues and checks its own
tokens with one shared secret, so a full JWT library adds nothing here.
Verification always uses HS256 and ignores the ``alg`` field of the token,
which rules out algorithm-switching attacks, and signatures are compared in
constant time. ``joserfc`` is used only to validate ID tokens from an external
OIDC provider (see ``routes/auth_oidc.py``).
"""

import base64
import hashlib
import hmac
import json
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any

import bcrypt
from fastapi import Response

from app.config import settings


# ---------------------------------------------------------------------------
# Password hashing
# ---------------------------------------------------------------------------


def hash_password(plain: str) -> str:
    """Return a bcrypt hash of *plain* (truncated to 72 bytes, bcrypt's limit)."""
    plain_truncated = plain.encode()[:72]
    return bcrypt.hashpw(plain_truncated, bcrypt.gensalt()).decode()


def verify_password(plain: str, hashed: str) -> bool:
    """Return True if *plain* matches the bcrypt *hashed* password."""
    plain_truncated = plain.encode()[:72]
    return bcrypt.checkpw(plain_truncated, hashed.encode())


# ---------------------------------------------------------------------------
# JWT helpers (HS256, stdlib only)
# ---------------------------------------------------------------------------


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _b64url_decode(data: str) -> bytes:
    padding = 4 - len(data) % 4
    if padding != 4:
        data += "=" * padding
    return base64.urlsafe_b64decode(data)


def _hs256_sign(signing_input: str, secret: str) -> bytes:
    return hmac.new(secret.encode(), signing_input.encode(), hashlib.sha256).digest()


# ---------------------------------------------------------------------------
# Public JWT API
# ---------------------------------------------------------------------------


class JWTError(Exception):
    """Raised when a token cannot be decoded or has expired."""


OIDC_FLOW_COOKIE = "license_lifecycle_oidc_flow"


def create_access_token(
    user_id: int,
    role: str,
    *,
    security_version: int = 0,
    lifetime_minutes: int | None = None,
    session_id: str | None = None,
) -> str:
    """Return a signed human-session JWT with an authoritative bounded lifetime."""
    issued_at = datetime.now(timezone.utc)
    expire = issued_at + timedelta(minutes=lifetime_minutes or settings.TOKEN_EXPIRY)
    header = {"alg": "HS256", "typ": "JWT"}
    payload: dict[str, Any] = {
        "sub": str(user_id),
        "role": role,
        "iat": int(issued_at.timestamp()),
        "security_version": int(security_version),
        "exp": int(expire.timestamp()),
    }
    if session_id:
        payload["session_id"] = session_id
    header_b64 = _b64url_encode(json.dumps(header, separators=(",", ":")).encode())
    payload_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode())
    signing_input = f"{header_b64}.{payload_b64}"
    sig = _hs256_sign(signing_input, settings.JWT_SECRET)
    return f"{signing_input}.{_b64url_encode(sig)}"


def decode_access_token(token: str, *, verify_expiry: bool = True) -> dict[str, Any]:
    """Decode and verify *token*; raise JWTError on failure or expiry."""
    try:
        parts = token.split(".")
        if len(parts) != 3:
            raise JWTError("Malformed token")

        header_b64, payload_b64, sig_b64 = parts
        signing_input = f"{header_b64}.{payload_b64}"

        expected_sig = _hs256_sign(signing_input, settings.JWT_SECRET)
        actual_sig = _b64url_decode(sig_b64)
        if not hmac.compare_digest(expected_sig, actual_sig):
            raise JWTError("Invalid token signature")

        payload: dict[str, Any] = json.loads(_b64url_decode(payload_b64))

        if verify_expiry and "exp" in payload:
            if datetime.now(timezone.utc).timestamp() > payload["exp"]:
                raise JWTError("Token has expired")

        return payload
    except JWTError:
        raise
    except Exception as exc:
        raise JWTError(f"Token decode error: {exc}") from exc


def _sign_payload(payload: dict[str, Any], secret: str) -> str:
    payload_json = json.dumps(payload, separators=(",", ":")).encode()
    payload_b64 = _b64url_encode(payload_json)
    sig = _hs256_sign(payload_b64, secret)
    return f"{payload_b64}.{_b64url_encode(sig)}"


def _verify_signed_payload(token: str, secret: str) -> dict[str, Any]:
    try:
        payload_b64, sig_b64 = token.split(".", 1)
        expected_sig = _hs256_sign(payload_b64, secret)
        actual_sig = _b64url_decode(sig_b64)
        if not hmac.compare_digest(expected_sig, actual_sig):
            raise JWTError("Invalid signature")
        return json.loads(_b64url_decode(payload_b64))
    except JWTError:
        raise
    except Exception as exc:
        raise JWTError(f"Signed payload decode error: {exc}") from exc


def decode_session_cookie(token: str) -> dict[str, Any]:
    if token.count(".") == 2:
        return decode_access_token(token)  # Pre-migration JWT cookie.
    payload = _verify_signed_payload(token, settings.JWT_SECRET)
    if not payload.get("session_id"):
        raise JWTError("Invalid session cookie")
    return payload


def set_session_cookie(response: Response, token: str) -> None:
    payload = decode_access_token(token)
    max_age = max(0, int(payload["exp"] - datetime.now(timezone.utc).timestamp()))
    if payload.get("session_id"):
        # Stable browser-session cookie. The database owns sliding expiry.
        token = _sign_payload({key: payload[key] for key in ("sub", "session_id")}, settings.JWT_SECRET)
        max_age = None
    response.set_cookie(
        key=settings.SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        secure=settings.SESSION_COOKIE_SECURE,
        samesite="lax",
        max_age=max_age,
        path="/",
    )


def build_oidc_flow_cookie(state: str, nonce: str) -> str:
    expires_at = int(datetime.now(timezone.utc).timestamp()) + 600
    payload: dict[str, Any] = {
        "state": state,
        "nonce": nonce,
        "exp": expires_at,
    }
    return _sign_payload(payload, settings.EFFECTIVE_OIDC_STATE_SECRET)


def parse_oidc_flow_cookie(token: str) -> dict[str, Any]:
    payload = _verify_signed_payload(token, settings.EFFECTIVE_OIDC_STATE_SECRET)
    if datetime.now(timezone.utc).timestamp() > payload.get("exp", 0):
        raise JWTError("OIDC flow state expired")
    return payload


def set_oidc_flow_cookie(response: Response, state: str, nonce: str) -> None:
    response.set_cookie(
        key=OIDC_FLOW_COOKIE,
        value=build_oidc_flow_cookie(state, nonce),
        httponly=True,
        secure=settings.SESSION_COOKIE_SECURE,
        samesite="lax",
        max_age=600,
        path="/",
    )


def clear_oidc_flow_cookie(response: Response) -> None:
    response.delete_cookie(
        key=OIDC_FLOW_COOKIE,
        httponly=True,
        secure=settings.SESSION_COOKIE_SECURE,
        samesite="lax",
        path="/",
    )


def generate_oidc_state() -> str:
    return secrets.token_urlsafe(32)


def generate_oidc_nonce() -> str:
    return secrets.token_urlsafe(32)
