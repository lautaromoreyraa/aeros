from __future__ import annotations

import base64
import hashlib
import hmac
import json

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

PLAINTEXT_B64 = "V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24"
AS_PUBLIC = (
    "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"
)
AS_PRIVATE = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"
UA_PUBLIC = (
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"
)
UA_PRIVATE = "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94"
SALT_B64 = "DGv6ra1nlYgDCS1FRnbzlw"
AUTH = "BTBZMqHH6r4Tts7J_aSIgg"
HEADER_B64 = (
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml"
    "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"
)
CIPHERTEXT_B64 = "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ"
SECTION_5_BODY_B64 = (
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml"
    "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT"
    "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
)

KEYS = {"p256dh": UA_PUBLIC, "auth": AUTH}
FCM_ENDPOINT = "https://fcm.googleapis.com/fcm/send/dXJsLXNhZmUtdG9rZW4"
MOZILLA_ENDPOINT = "https://updates.push.services.mozilla.com/wpush/v2/gAAAAABnb3Rva2Vu"


def b64url_decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def b64url_encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode().rstrip("=")


PLAINTEXT = b64url_decode(PLAINTEXT_B64)
SALT = b64url_decode(SALT_B64)
RFC_BODY = b64url_decode(HEADER_B64) + b64url_decode(CIPHERTEXT_B64)


def _hmac(key: bytes, data: bytes) -> bytes:
    return hmac.new(key, data, hashlib.sha256).digest()


def private_key_from(raw: str) -> ec.EllipticCurvePrivateKey:
    return ec.derive_private_key(int.from_bytes(b64url_decode(raw), "big"), ec.SECP256R1())


def public_point(key: ec.EllipticCurvePrivateKey) -> bytes:
    return key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )


def new_vapid_key() -> tuple[str, str]:
    key = ec.generate_private_key(ec.SECP256R1())
    raw = key.private_numbers().private_value.to_bytes(32, "big")
    return b64url_encode(raw), b64url_encode(public_point(key))


def parse_body(body: bytes) -> tuple[bytes, int, bytes, bytes]:
    salt = body[:16]
    record_size = int.from_bytes(body[16:20], "big")
    key_length = body[20]
    keyid = body[21 : 21 + key_length]
    return salt, record_size, keyid, body[21 + key_length :]


def decrypt(body: bytes, ua_private: str = UA_PRIVATE, auth: str = AUTH) -> bytes:
    salt, _, keyid, ciphertext = parse_body(body)
    receiver = private_key_from(ua_private)
    sender = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), keyid)
    shared = receiver.exchange(ec.ECDH(), sender)
    key_info = b"WebPush: info\x00" + public_point(receiver) + keyid
    ikm = _hmac(_hmac(b64url_decode(auth), shared), key_info + b"\x01")
    prk = _hmac(salt, ikm)
    cek = _hmac(prk, b"Content-Encoding: aes128gcm\x00\x01")[:16]
    nonce = _hmac(prk, b"Content-Encoding: nonce\x00\x01")[:12]
    padded = AESGCM(cek).decrypt(nonce, ciphertext, None).rstrip(b"\x00")
    assert padded.endswith(b"\x02")
    return padded[:-1]


def read_vapid(authorization: str) -> tuple[dict, dict, bytes, str, bytes]:
    assert authorization.startswith("vapid ")
    fields = dict(part.strip().split("=", 1) for part in authorization[len("vapid ") :].split(","))
    header_b64, claims_b64, signature_b64 = fields["t"].split(".")
    header = json.loads(b64url_decode(header_b64))
    claims = json.loads(b64url_decode(claims_b64))
    signed = f"{header_b64}.{claims_b64}".encode()
    return header, claims, b64url_decode(signature_b64), fields["k"], signed


def signature_verifies(public_key: str, signature: bytes, signed: bytes) -> bool:
    key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), b64url_decode(public_key))
    der = encode_dss_signature(
        int.from_bytes(signature[:32], "big"), int.from_bytes(signature[32:], "big")
    )
    try:
        key.verify(der, signed, ec.ECDSA(hashes.SHA256()))
    except Exception:
        return False
    return True
