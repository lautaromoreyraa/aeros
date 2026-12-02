from __future__ import annotations

import json
from datetime import UTC, datetime

import pytest

import push
from tests.push_vectors import (
    AS_PRIVATE,
    AS_PUBLIC,
    AUTH,
    FCM_ENDPOINT,
    KEYS,
    PLAINTEXT,
    RFC_BODY,
    SALT,
    UA_PUBLIC,
    b64url_decode,
    decrypt,
    parse_body,
    read_vapid,
    signature_verifies,
)

NOW = datetime(2026, 12, 2, 15, 30, tzinfo=UTC)
SUBJECT = "https://aer-os.health"


class Recorder:
    def __init__(self, status=201):
        self.status = status
        self.calls: list[tuple[str, bytes, dict]] = []

    def __call__(self, url, body, headers):
        self.calls.append((url, body, dict(headers)))
        return self.status


def send(payload, *, post, endpoint=FCM_ENDPOINT, **kwargs):
    return push.send_push(
        endpoint, KEYS, payload, AS_PRIVATE, SUBJECT, post=post, now=NOW, **kwargs
    )


@pytest.mark.parametrize(
    "url",
    [
        FCM_ENDPOINT,
        "https://updates.push.services.mozilla.com/wpush/v2/gAAAAABnb3Rva2Vu",
        "https://web.push.apple.com/QGxhdXRhcm8tdG9rZW4",
        "https://api.push.apple.com/3/device/abc",
        "https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB",
    ],
)
def test_endpoints_of_the_known_push_services_over_https_are_accepted(url):
    assert push.valid_endpoint(url) is True


@pytest.mark.parametrize(
    "url",
    [
        "http://fcm.googleapis.com/fcm/send/abc",
        "https://fcm.googleapis.com.evil.example/fcm/send/abc",
        "https://evil.example/fcm.googleapis.com/fcm/send/abc",
        "https://x@fcm.googleapis.com/fcm/send/abc",
        "https://fcm.googleapis.com:443/fcm/send/abc",
        "https://fcm.googleapis.com:8443/fcm/send/abc",
        "https://evilpush.apple.com/abc",
        "https://notify.windows.com.evil.example/w/",
        "https://updates.push.services.mozilla.com.evil.example/wpush/v2/abc",
        "ftp://fcm.googleapis.com/fcm/send/abc",
        "fcm.googleapis.com/fcm/send/abc",
        "",
    ],
)
def test_endpoints_off_the_known_hosts_or_with_userinfo_or_a_port_are_refused(url):
    assert push.valid_endpoint(url) is False


def test_an_endpoint_longer_than_1024_characters_is_refused():
    prefix = "https://fcm.googleapis.com/fcm/send/"
    exactly = prefix + "a" * (1024 - len(prefix))
    assert len(exactly) == 1024 and push.valid_endpoint(exactly) is True
    assert push.valid_endpoint(exactly + "a") is False


def test_the_allowed_push_hosts_are_a_published_constant():
    assert push.ALLOWED_PUSH_HOSTS


def test_encrypting_the_rfc_8291_example_gives_exactly_its_appendix_a_body():
    body = push.encrypt(PLAINTEXT, UA_PUBLIC, AUTH, salt=SALT, server_private_key=AS_PRIVATE)
    assert body == RFC_BODY


def test_an_encrypted_body_carries_a_random_salt_a_4096_record_and_the_server_key_as_keyid():
    first = push.encrypt(b"hola", UA_PUBLIC, AUTH)
    second = push.encrypt(b"hola", UA_PUBLIC, AUTH)
    salt, record_size, keyid, _ = parse_body(first)
    assert len(salt) == 16 and record_size == 4096
    assert len(keyid) == 65 and keyid[0] == 0x04
    assert parse_body(second)[0] != salt and parse_body(second)[2] != keyid
    assert decrypt(first) == b"hola" and decrypt(second) == b"hola"


def test_a_given_server_key_is_the_keyid_of_the_body():
    body = push.encrypt(b"hola", UA_PUBLIC, AUTH, server_private_key=AS_PRIVATE)
    assert parse_body(body)[2] == b64url_decode(AS_PUBLIC)
    assert decrypt(body) == b"hola"


def test_generated_keys_are_a_p256_scalar_and_its_uncompressed_point_in_base64url():
    private, public = push.generate_keys()
    assert "=" not in private and "=" not in public
    assert "+" not in private + public and "/" not in private + public
    assert len(b64url_decode(private)) == 32
    point = b64url_decode(public)
    assert len(point) == 65 and point[0] == 0x04
    assert push.public_key_of(private) == public
    assert push.generate_keys()[0] != private


def test_the_public_key_of_the_rfc_server_private_key_is_its_public_key():
    assert push.public_key_of(AS_PRIVATE) == AS_PUBLIC


def test_the_vapid_header_is_an_es256_jwt_for_the_push_service_signed_with_the_key():
    value = push.vapid_authorization(
        "https://fcm.googleapis.com/fcm/send/abc?x=1", AS_PRIVATE, SUBJECT, NOW
    )
    header, claims, signature, key, signed = read_vapid(value)
    assert header == {"typ": "JWT", "alg": "ES256"}
    assert claims == {
        "aud": "https://fcm.googleapis.com",
        "exp": int(NOW.timestamp()) + 12 * 3600,
        "sub": SUBJECT,
    }
    assert isinstance(claims["exp"], int)
    assert key == AS_PUBLIC
    assert len(signature) == 64
    assert signature_verifies(AS_PUBLIC, signature, signed)
    assert not signature_verifies(AS_PUBLIC, signature, signed + b"x")


def test_the_vapid_audience_is_the_scheme_and_host_of_each_endpoint():
    value = push.vapid_authorization(
        "https://updates.push.services.mozilla.com/wpush/v2/abc", AS_PRIVATE, SUBJECT, NOW
    )
    assert read_vapid(value)[1]["aud"] == "https://updates.push.services.mozilla.com"


def test_a_push_posts_the_encrypted_compact_json_with_the_web_push_headers():
    post = Recorder(201)
    payload = {"title": "Posible incendio cerca", "body": "Cerca de Sáenz Peña", "id": "a1"}
    assert send(payload, post=post) is None
    ((url, body, headers),) = post.calls
    assert url == FCM_ENDPOINT
    assert headers["Content-Encoding"] == "aes128gcm"
    assert headers["Content-Type"] == "application/octet-stream"
    assert headers["TTL"] == "43200"
    assert headers["Urgency"] == "high"
    _, claims, signature, key, signed = read_vapid(headers["Authorization"])
    assert claims["aud"] == "https://fcm.googleapis.com" and claims["sub"] == SUBJECT
    assert key == AS_PUBLIC and signature_verifies(AS_PUBLIC, signature, signed)
    plaintext = decrypt(body)
    assert json.loads(plaintext.decode("utf-8")) == payload
    assert b": " not in plaintext and b", " not in plaintext


def test_the_ttl_of_a_push_can_be_shorter():
    post = Recorder(201)
    send({"id": "a"}, post=post, ttl=60)
    assert post.calls[0][2]["TTL"] == "60"


@pytest.mark.parametrize("status", [200, 201, 202, 204])
def test_any_2xx_answer_is_a_delivered_push(status):
    assert send({"id": "a"}, post=Recorder(status)) is None


@pytest.mark.parametrize("status", [404, 410])
def test_a_subscription_the_push_service_forgot_raises_push_gone(status):
    with pytest.raises(push.PushGone):
        send({"id": "a"}, post=Recorder(status))


@pytest.mark.parametrize("status", [400, 401, 403, 413, 429, 500, 503])
def test_any_other_answer_raises_a_push_error_with_the_status_but_not_the_endpoint(status):
    with pytest.raises(push.PushError) as caught:
        send({"id": "a"}, post=Recorder(status))
    assert not isinstance(caught.value, push.PushGone)
    message = str(caught.value)
    assert str(status) in message
    assert "fcm.googleapis.com" not in message and "dXJsLXNhZmUtdG9rZW4" not in message


def test_an_endpoint_that_is_not_a_known_push_service_is_refused_before_posting():
    post = Recorder(201)
    with pytest.raises(push.PushError):
        send({"id": "a"}, post=post, endpoint="https://evil.example/push")
    assert post.calls == []


def test_a_payload_whose_encrypted_body_would_exceed_4096_bytes_is_refused_before_posting():
    post = Recorder(201)
    fits = {"b": "x" * 3985}
    assert len(json.dumps(fits, separators=(",", ":"))) + 103 == 4096
    send(fits, post=post)
    assert len(post.calls[0][1]) == 4096
    too_big = {"b": "x" * 3986}
    with pytest.raises(push.PushError):
        send(too_big, post=post)
    assert len(post.calls) == 1


@pytest.mark.parametrize("status", [400, 401, 403, 413, 429])
def test_a_4xx_answer_is_a_refusal_the_caller_can_count(status):
    with pytest.raises(push.PushError) as caught:
        send({"id": "a"}, post=Recorder(status))
    assert caught.value.status == status and caught.value.refused


@pytest.mark.parametrize("status", [500, 502, 503])
def test_a_5xx_answer_is_not_a_refusal(status):
    with pytest.raises(push.PushError) as caught:
        send({"id": "a"}, post=Recorder(status))
    assert not caught.value.refused
