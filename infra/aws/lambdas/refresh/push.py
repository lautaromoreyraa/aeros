"""Web Push: an encrypted message to a browser, signed with the site's VAPID key.

A browser that accepts notifications hands the site an endpoint on its push
service (Google, Mozilla, Apple or Microsoft) and two keys. The message is
encrypted for those keys (RFC 8291, `aes128gcm`) so the push service cannot
read it, and the request carries a short JWT signed with the site's key
(RFC 8292) so the service knows who sends it. Sending is free on every one of
those services.

Only endpoints on the known push services are accepted: the endpoint comes
from the browser, and taking any URL would let anybody make the Lambda post
to an address of their choosing.

Nothing here talks to the network: `post` is injected, so every rule is
tested without one.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
from collections.abc import Callable, Mapping
from datetime import datetime, timedelta
from urllib.parse import urlsplit

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

ALLOWED_PUSH_HOSTS = (
    "fcm.googleapis.com",
    "updates.push.services.mozilla.com",
    "web.push.apple.com",
)
ALLOWED_PUSH_SUFFIXES = (".push.apple.com", ".notify.windows.com")
MAX_ENDPOINT_LENGTH = 1024
RECORD_SIZE = 4096
MAX_BODY_BYTES = 4096
JWT_LIFETIME = timedelta(hours=12)

Post = Callable[[str, bytes, Mapping[str, str]], int]


class PushError(Exception):
    """The push service refused the message; the text never carries the endpoint."""

    def __init__(self, message: str, status: int | None = None) -> None:
        super().__init__(message)
        self.status = status

    @property
    def refused(self) -> bool:
        """A 4xx: the push service will not take this subscription, unlike a 5xx or a timeout."""
        return self.status is not None and 400 <= self.status < 500


class PushGone(PushError):
    """The browser dropped this subscription: it will never receive anything again."""


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def valid_endpoint(url: str) -> bool:
    if not isinstance(url, str) or len(url) > MAX_ENDPOINT_LENGTH:
        return False
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return False
    if parts.scheme != "https" or port is not None or "@" in parts.netloc:
        return False
    host = (parts.hostname or "").lower()
    if parts.netloc.lower() != host:
        return False
    return host in ALLOWED_PUSH_HOSTS or any(host.endswith(s) for s in ALLOWED_PUSH_SUFFIXES)


def _private_key(private: str) -> ec.EllipticCurvePrivateKey:
    return ec.derive_private_key(int.from_bytes(_unb64(private), "big"), ec.SECP256R1())


def _public_bytes(key: ec.EllipticCurvePrivateKey) -> bytes:
    return key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )


def generate_keys() -> tuple[str, str]:
    key = ec.generate_private_key(ec.SECP256R1())
    scalar = key.private_numbers().private_value.to_bytes(32, "big")
    return _b64(scalar), _b64(_public_bytes(key))


def public_key_of(private: str) -> str:
    return _b64(_public_bytes(_private_key(private)))


def _hmac(key: bytes, data: bytes) -> bytes:
    return hmac.new(key, data, hashlib.sha256).digest()


def encrypt(
    payload: bytes,
    p256dh: str,
    auth: str,
    *,
    salt: bytes | None = None,
    server_private_key: str | None = None,
) -> bytes:
    """RFC 8291: one aes128gcm record, with the server's public key as the key id."""
    ua_public = _unb64(p256dh)
    auth_secret = _unb64(auth)
    salt = salt if salt is not None else os.urandom(16)
    server = (
        _private_key(server_private_key)
        if server_private_key
        else ec.generate_private_key(ec.SECP256R1())
    )
    as_public = _public_bytes(server)
    peer = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua_public)
    shared = server.exchange(ec.ECDH(), peer)

    prk_key = _hmac(auth_secret, shared)
    ikm = _hmac(prk_key, b"WebPush: info\x00" + ua_public + as_public + b"\x01")
    prk = _hmac(salt, ikm)
    cek = _hmac(prk, b"Content-Encoding: aes128gcm\x00\x01")[:16]
    nonce = _hmac(prk, b"Content-Encoding: nonce\x00\x01")[:12]

    ciphertext = AESGCM(cek).encrypt(nonce, payload + b"\x02", None)
    header = salt + RECORD_SIZE.to_bytes(4, "big") + bytes([len(as_public)]) + as_public
    return header + ciphertext


def vapid_authorization(endpoint: str, private_key: str, subject: str, now: datetime) -> str:
    """RFC 8292: `vapid t=<ES256 JWT>, k=<public key>`."""
    parts = urlsplit(endpoint)
    claims = {
        "aud": f"{parts.scheme}://{parts.netloc}",
        "exp": int((now + JWT_LIFETIME).timestamp()),
        "sub": subject,
    }
    header = {"typ": "JWT", "alg": "ES256"}
    signing_input = (
        _b64(json.dumps(header, separators=(",", ":")).encode())
        + "."
        + _b64(json.dumps(claims, separators=(",", ":")).encode())
    )
    key = _private_key(private_key)
    r, s = decode_dss_signature(key.sign(signing_input.encode(), ec.ECDSA(hashes.SHA256())))
    signature = r.to_bytes(32, "big") + s.to_bytes(32, "big")
    return f"vapid t={signing_input}.{_b64(signature)}, k={_b64(_public_bytes(key))}"


def send_push(
    endpoint: str,
    keys: Mapping[str, str],
    payload: Mapping,
    private_key: str,
    subject: str,
    *,
    post: Post,
    now: datetime,
    ttl: int = 43200,
) -> None:
    if not valid_endpoint(endpoint):
        raise PushError("the endpoint is not on a known push service")
    data = json.dumps(dict(payload), separators=(",", ":"), ensure_ascii=False).encode()
    body = encrypt(data, keys["p256dh"], keys["auth"])
    if len(body) > MAX_BODY_BYTES:
        raise PushError("the message is too large for a push")
    status = post(
        endpoint,
        body,
        {
            "Content-Encoding": "aes128gcm",
            "Content-Type": "application/octet-stream",
            "TTL": str(ttl),
            "Urgency": "high",
            "Authorization": vapid_authorization(endpoint, private_key, subject, now),
        },
    )
    if status in (404, 410):
        raise PushGone(f"the push service answered {status}", status)
    if not 200 <= status < 300:
        raise PushError(f"the push service answered {status}", status)


def http_post(url: str, body: bytes, headers: Mapping[str, str]) -> int:
    """The real `Post`, with the standard library."""
    import urllib.error
    import urllib.request

    request = urllib.request.Request(url, data=body, headers=dict(headers), method="POST")
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            return int(response.status)
    except urllib.error.HTTPError as exc:
        return int(exc.code)
