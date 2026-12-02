from __future__ import annotations

import json
from datetime import UTC, datetime

import h3
import pytest

import subscriber_alerts as sa
import subscriptions as s
from tests.push_vectors import KEYS, decrypt, new_vapid_key, read_vapid, signature_verifies

ORIGIN = h3.latlng_to_cell(-25.0, -61.0, 4)
AREA = (-69.0, -35.0, -53.0, -16.0)
NOW = datetime(2026, 11, 14, 6, 0, tzinfo=UTC)
TOKEN = "123456:BOT-TOKEN"


class AwsError(Exception):
    def __init__(self, code):
        self.response = {"Error": {"Code": code}}


class FakeS3:
    def __init__(self, files=None):
        self.files = files or {}
        self.objects: dict[str, dict] = {}

    def get_object(self, Bucket, Key):  # noqa: N803 (boto3 signature)
        if Key not in self.files:
            raise AwsError("NoSuchKey")
        return {
            "Body": type("Body", (), {"read": lambda _: json.dumps(self.files[Key]).encode()})()
        }

    def put_object(self, **kwargs):
        self.objects[kwargs["Key"]] = kwargs


class FakeSsm:
    def __init__(self, values):
        self.values = values

    def get_parameter(self, Name, WithDecryption):  # noqa: N803 (boto3 signature)
        if Name not in self.values:
            raise AwsError("ParameterNotFound")
        return {"Parameter": {"Value": self.values[Name]}}


class FakeSes:
    def __init__(self):
        self.calls = []

    def send_email(self, **kwargs):
        self.calls.append(kwargs)


def settings(**overrides):
    base = dict(bucket="data", web_url="https://aeros.example", area=AREA)
    base.update(overrides)
    return sa.SubscriberSettings(**base)


def report(cell=ORIGIN, persistent=True):
    """A `goes_latest.json` with one cell that GOES-19 saw burning in 2 of its 3 scans."""
    lat, lng = h3.cell_to_latlng(cell)
    return {
        "scans": ["2026-11-14T05:50:00Z", "2026-11-14T05:40:00Z", "2026-11-14T05:30:00Z"],
        "cells": [
            {
                "cell": cell,
                "lat": round(lat, 3),
                "lng": round(lng, 3),
                "confident_scans": 2,
                "last_seen": "2026-11-14T05:50:00Z",
                "persistent": persistent,
            }
        ],
    }


@pytest.fixture
def store():
    store = s.MemoryStore()
    service = s.Subscriptions(store, area=AREA)
    chat = service.create("telegram", None, [ORIGIN], language="en")
    service.confirm_telegram(chat.id, 4242)
    mail = service.create("email", "ana@example.com", [ORIGIN], language="en")
    service.confirm_with_token(mail.id, mail.token)
    return store


def posts():
    calls = []

    def post(url, body):
        calls.append((url, body))
        return {"ok": True}

    return post, calls


def parameters(**missing):
    values = {
        sa.alerts.TELEGRAM_TOKEN_PARAMETER: TOKEN,
        sa.alerts.EMAIL_FROM_PARAMETER: "alerts@aeros.example",
    }
    return FakeSsm({k: v for k, v in values.items() if k not in missing.values()})


def run(store, rep=None, **overrides):
    post, calls = posts()
    ses = FakeSes()
    args = dict(store=store, s3=FakeS3(), ssm=parameters(), ses=ses, post=post, now=NOW)
    args.update(overrides)
    summary = sa.run(rep or report(), args.pop("settings", settings()), **args)
    return summary, calls, ses


def test_every_subscriber_near_the_fire_is_told_on_the_channel_they_chose(store):
    summary, calls, ses = run(store)
    assert (summary["sent"], summary["failed"], summary["no_channel"]) == (2, 0, 0)
    assert [url.rsplit("/", 1)[1] for url, _ in calls] == ["sendMessage", "sendVenue"]
    (url, body) = calls[0]
    assert url == f"https://api.telegram.org/bot{TOKEN}/sendMessage" and body["chat_id"] == "4242"
    assert "Possible fire near you" in body["text"] and "send /stop in this chat" in body["text"]
    assert calls[1][1]["title"] == "Possible fire (approximate)"
    (mail,) = ses.calls
    assert mail["Destination"] == {"ToAddresses": ["ana@example.com"]}
    text = mail["Content"]["Simple"]["Body"]["Text"]["Data"]
    assert "https://www.google.com/maps?q=" in text
    assert (
        "https://aeros.example/api/alerts/subscriptions/" in text and "/unsubscribe?token=" in text
    )


def test_a_fire_that_did_not_persist_or_burns_elsewhere_tells_nobody(store):
    summary, calls, _ = run(store, report(persistent=False))
    assert summary["sent"] == 0 and calls == []
    far = h3.latlng_to_cell(-30.0, -60.0, 4)
    summary, calls, _ = run(store, report(far))
    assert summary["near"] == 0 and calls == []


def test_a_channel_without_its_parameter_is_counted_not_sent(store):
    summary, calls, _ = run(store, ssm=parameters(telegram=sa.alerts.TELEGRAM_TOKEN_PARAMETER))
    assert (summary["sent"], summary["no_channel"]) == (1, 1) and calls == []


def test_the_wind_file_is_used_when_it_exists_and_a_broken_one_never_stops_the_alert(store):
    grid = {"west": -69.0, "south": -35.0, "east": -53.0, "north": -16.0, "nx": 3, "ny": 3}
    wind = {
        "grid": grid,
        "hours": ["2026-11-14T06:00:00Z", "2026-11-14T07:00:00Z"],
        "u": [[10.0] * 9, [10.0] * 9],
        "v": [[0.0] * 9, [0.0] * 9],
    }
    with_wind = settings(wind_key="derived/wind.json")
    _, calls, _ = run(store, settings=with_wind, s3=FakeS3({"derived/wind.json": wind}))
    assert "The wind blows toward the east" in calls[0][1]["text"]

    class Exploding(FakeS3):
        def get_object(self, Bucket, Key):  # noqa: N803
            raise AwsError("InternalError")

    fresh = s.MemoryStore()
    service = s.Subscriptions(fresh, area=AREA)
    chat = service.create("telegram", None, [ORIGIN])
    service.confirm_telegram(chat.id, 1)
    summary, _, _ = run(fresh, settings=with_wind, s3=Exploding())
    assert summary["sent"] == 1


def test_pending_sign_ups_past_their_day_are_purged_on_every_run(store):
    service = s.Subscriptions(store, now=lambda: datetime(2026, 11, 1, tzinfo=UTC), area=AREA)
    stale = service.create("telegram", None, [ORIGIN])
    run(store)
    assert store.get(stale.id) is None


def test_the_settings_come_from_the_environment_or_are_off(monkeypatch):
    monkeypatch.delenv("SUBSCRIPTIONS_TABLE", raising=False)
    assert sa.SubscriberSettings.from_environment() is None
    monkeypatch.setenv("SUBSCRIPTIONS_TABLE", "t")
    monkeypatch.setenv("DATA_BUCKET", "data")
    monkeypatch.setenv("FIRMS_AREA", "-69,-35,-53,-16")
    monkeypatch.setenv("WIND_KEY", "derived/wind.json")
    found = sa.SubscriberSettings.from_environment()
    assert found.area == AREA and found.wind_key == "derived/wind.json"


RESISTENCIA = {"name": "Resistencia", "region": "Chaco", "lat": -27.45, "lng": -58.98}
FCM = "https://fcm.googleapis.com/fcm/send/device-a"
MOZILLA = "https://updates.push.services.mozilla.com/wpush/v2/device-b"


def near_resistencia():
    return report(h3.latlng_to_cell(-27.36, -58.98, 4))


def push_store(*endpoints, language="es"):
    store = s.MemoryStore()
    service = s.Subscriptions(store, area=AREA)
    for endpoint in endpoints:
        service.create(
            "push", address=endpoint, cells=(), language=language, place=RESISTENCIA, keys=KEYS
        )
    return store


class PushService:
    def __init__(self, statuses=None):
        self.statuses = statuses or {}
        self.calls: list[tuple[str, bytes, dict]] = []

    def __call__(self, url, body, headers):
        self.calls.append((url, body, dict(headers)))
        return self.statuses.get(url, 201)


def with_vapid(private_key):
    values = {
        sa.alerts.TELEGRAM_TOKEN_PARAMETER: TOKEN,
        sa.alerts.EMAIL_FROM_PARAMETER: "alerts@aeros.example",
        sa.alerts.VAPID_PRIVATE_KEY_PARAMETER: private_key,
    }
    return FakeSsm(values)


def test_the_vapid_parameters_have_fixed_names():
    assert sa.alerts.VAPID_PRIVATE_KEY_PARAMETER == "/aeros/alerts/vapid-private-key"
    assert sa.alerts.VAPID_PUBLIC_KEY_PARAMETER == "/aeros/alerts/vapid-public-key"
    assert settings().vapid_private_key_parameter == "/aeros/alerts/vapid-private-key"


def test_the_vapid_private_key_parameter_comes_from_the_environment(monkeypatch):
    monkeypatch.setenv("SUBSCRIPTIONS_TABLE", "t")
    monkeypatch.setenv("DATA_BUCKET", "data")
    monkeypatch.setenv("FIRMS_AREA", "-69,-35,-53,-16")
    monkeypatch.setenv("VAPID_PRIVATE_KEY_PARAMETER", "/other/vapid")
    assert sa.SubscriberSettings.from_environment().vapid_private_key_parameter == "/other/vapid"
    monkeypatch.delenv("VAPID_PRIVATE_KEY_PARAMETER")
    found = sa.SubscriberSettings.from_environment()
    assert found.vapid_private_key_parameter == sa.alerts.VAPID_PRIVATE_KEY_PARAMETER


def test_nothing_of_sms_is_left_in_the_subscriber_alerts():
    import dataclasses
    import importlib.util

    names = {field.name for field in dataclasses.fields(sa.SubscriberSettings)}
    assert not [name for name in names if "twilio" in name or "httpsms" in name]
    assert not [name for name in dir(sa.alerts) if "TWILIO" in name or "HTTPSMS" in name]
    assert importlib.util.find_spec("sms") is None


def test_a_push_subscriber_gets_an_encrypted_alert_that_opens_the_alerts_page():
    import alert_text

    private, public = new_vapid_key()
    store = push_store(FCM, language="en")
    pushes = PushService()
    summary, _, _ = run(store, near_resistencia(), ssm=with_vapid(private), post_push=pushes)
    assert summary["sent"] == 1 and summary["failed"] == 0
    ((url, body, headers),) = pushes.calls
    assert url == FCM
    assert headers["Content-Encoding"] == "aes128gcm"
    payload = json.loads(decrypt(body).decode("utf-8"))
    assert set(payload) == {"title", "body", "url", "tag", "id", "sent_at"}
    assert (payload["title"], payload["body"]) == alert_text.fire_push("en", "Resistencia")
    assert payload["url"].startswith("https://aeros.example")
    assert payload["url"].endswith("/#inbox")
    assert payload["tag"] == "aeros-fire"
    assert isinstance(payload["id"], str) and payload["id"]
    assert datetime.fromisoformat(payload["sent_at"].replace("Z", "+00:00"))
    _, claims, signature, key, signed = read_vapid(headers["Authorization"])
    assert key == public and signature_verifies(public, signature, signed)
    assert claims["sub"] == "https://aeros.example"
    assert claims["aud"] == "https://fcm.googleapis.com"


def test_every_push_alert_has_its_own_id():
    private, _ = new_vapid_key()
    pushes = PushService()
    run(push_store(FCM, MOZILLA), near_resistencia(), ssm=with_vapid(private), post_push=pushes)
    ids = [json.loads(decrypt(body))["id"] for _, body, _ in pushes.calls]
    assert len(ids) == 2 and ids[0] != ids[1]


def test_the_vapid_subject_falls_back_to_the_public_site_without_a_web_url():
    private, _ = new_vapid_key()
    pushes = PushService()
    run(
        push_store(FCM),
        near_resistencia(),
        settings=settings(web_url=""),
        ssm=with_vapid(private),
        post_push=pushes,
    )
    ((_, _, headers),) = pushes.calls
    assert read_vapid(headers["Authorization"])[1]["sub"] == "https://aer-os.health"


def test_a_push_subscription_the_browser_dropped_is_deleted_and_the_rest_still_get_theirs():
    private, _ = new_vapid_key()
    store = push_store(FCM, MOZILLA)
    gone_id = next(sub.id for sub in store.all() if sub.address == FCM)
    pushes = PushService({FCM: 410})
    summary, _, _ = run(store, near_resistencia(), ssm=with_vapid(private), post_push=pushes)
    assert {url for url, _, _ in pushes.calls} == {FCM, MOZILLA}
    assert store.get(gone_id) is None
    assert [sub.address for sub in store.all()] == [MOZILLA]
    assert (summary["sent"], summary["failed"], summary["gone"]) == (1, 1, 1)


def test_a_push_service_error_keeps_the_subscription():
    private, _ = new_vapid_key()
    store = push_store(FCM)
    summary, _, _ = run(
        store, near_resistencia(), ssm=with_vapid(private), post_push=PushService({FCM: 500})
    )
    assert summary["failed"] == 1 and len(store.all()) == 1


def test_push_subscribers_have_no_channel_without_the_vapid_key():
    pushes = PushService()
    summary, _, _ = run(push_store(FCM), near_resistencia(), post_push=pushes)
    assert (summary["sent"], summary["no_channel"]) == (0, 1) and pushes.calls == []


def test_a_push_subscription_refused_three_runs_in_a_row_is_deleted():
    private, _ = new_vapid_key()
    store = push_store(FCM)
    refusing = PushService({FCM: 400})
    for _ in range(2):
        run(store, near_resistencia(), ssm=with_vapid(private), post_push=refusing)
        assert len(store.all()) == 1
    summary, _, _ = run(store, near_resistencia(), ssm=with_vapid(private), post_push=refusing)
    assert store.all() == [] and summary["gone"] == 1


def test_a_push_service_outage_never_counts_toward_deleting_a_subscription():
    private, _ = new_vapid_key()
    store = push_store(FCM)
    for _ in range(5):
        run(store, near_resistencia(), ssm=with_vapid(private), post_push=PushService({FCM: 503}))
    assert len(store.all()) == 1


def test_a_delivered_push_clears_the_refusals_counted_before():
    private, _ = new_vapid_key()
    store = push_store(FCM)
    for _ in range(2):
        run(store, near_resistencia(), ssm=with_vapid(private), post_push=PushService({FCM: 400}))
    run(store, near_resistencia(), ssm=with_vapid(private), post_push=PushService())
    (subscription,) = store.all()
    assert "push_refusals" not in (subscription.memory or {})
