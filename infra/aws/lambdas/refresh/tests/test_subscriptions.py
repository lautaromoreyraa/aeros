import base64
from datetime import UTC, datetime, timedelta
from itertools import count

import h3
import pytest

import subscriptions as s

AREA = (-69.0, -35.0, -53.0, -16.0)
ORIGIN = h3.latlng_to_cell(-25.0, -61.0, 4)
NEIGHBOR = h3.grid_ring(ORIGIN, 1)[0]
START = datetime(2026, 11, 14, 22, 0, tzinfo=UTC)


class Clock:
    def __init__(self):
        self.now = START

    def __call__(self):
        return self.now

    def advance(self, **kwargs):
        self.now += timedelta(**kwargs)


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def service(clock):
    ids, tokens = count(1), count(1)
    return s.Subscriptions(
        s.MemoryStore(),
        now=clock,
        make_id=lambda: f"id{next(ids)}",
        make_token=lambda: f"token{next(tokens)}",
        area=AREA,
    )


def test_a_new_subscription_is_pending_and_expires_in_a_day(service):
    sub = service.create("email", " Ana@Example.com ", [ORIGIN, NEIGHBOR], "chaco-1")
    assert (sub.status, sub.address, sub.cells, sub.zone_id) == (
        "pending",
        "ana@example.com",
        (ORIGIN, NEIGHBOR),
        "chaco-1",
    )
    assert sub.expires_at == "2026-11-15T22:00:00+00:00" and sub.confirmed_at is None
    assert service.confirmed() == []


def test_the_address_of_a_telegram_subscription_comes_only_from_the_bot(service):
    sub = service.create("telegram", "123456789", [ORIGIN])
    assert sub.address is None
    assert service.create("telegram", None, [ORIGIN]).address is None


def test_cells_are_deduplicated_and_must_be_valid_inside_the_area(service):
    assert service.create("telegram", None, [ORIGIN, ORIGIN, NEIGHBOR]).cells == (ORIGIN, NEIGHBOR)
    outside = h3.latlng_to_cell(40.0, -3.7, 4)
    wrong_resolution = h3.latlng_to_cell(-25.0, -61.0, 5)
    for cells, message in [
        ([], "at least one"),
        ("8499a1bffffffff", "at least one"),
        (["nope"], "valid H3"),
        ([wrong_resolution], "resolution 4"),
        ([outside], "outside the monitored area"),
        (list(h3.grid_disk(ORIGIN, 4)), "at most"),
    ]:
        with pytest.raises(s.InvalidSubscription, match=message):
            service.create("telegram", None, cells)


def test_the_channel_the_address_and_the_zone_are_validated(service):
    for channel in ("whatsapp", "sms"):
        with pytest.raises(s.InvalidSubscription):
            service.create(channel, "+5493624000000", [ORIGIN])
    for bad in (
        None,
        "",
        "ana",
        "ana@",
        "@example.com",
        "a b@example.com",
        "a@b",
        "x" * 300 + "@e.com",
    ):
        with pytest.raises(s.InvalidSubscription, match="e-mail"):
            service.create("email", bad, [ORIGIN])
    with pytest.raises(s.InvalidSubscription, match="zone_id"):
        service.create("telegram", None, [ORIGIN], zone_id="a b; drop")


def test_a_later_request_for_the_same_address_replaces_its_pending_one(service, clock):
    first = service.create("email", "ana@example.com", [ORIGIN])
    clock.advance(minutes=11)
    second = service.create("email", "ana@example.com", [NEIGHBOR])
    assert service.store.get(first.id) is None and service.store.get(second.id) is not None
    other = service.create("email", "luis@example.com", [ORIGIN])
    assert service.store.get(other.id) is not None


def test_an_address_cannot_be_mailed_again_within_the_cooldown(service, clock):
    first = service.create("email", "ana@example.com", [ORIGIN])
    with pytest.raises(s.Cooldown):
        service.create("email", "Ana@Example.com", [ORIGIN])
    assert service.store.get(first.id) is not None and len(service.store.all()) == 1
    clock.advance(minutes=10)
    assert service.create("email", "ana@example.com", [ORIGIN])


@pytest.mark.parametrize(
    "address",
    ["Foo<victim@example.com>", '"a b"@example.com', "a,b@example.com", "a;b@example.com", "a@b"],
)
def test_addresses_that_ses_would_read_as_a_name_plus_an_address_are_refused(service, address):
    with pytest.raises(s.InvalidSubscription):
        service.create("email", address, [ORIGIN])


def test_confirming_a_new_subscription_replaces_the_old_one_of_the_same_chat(service):
    for _ in range(2):
        sub = service.create("telegram", None, [ORIGIN])
        service.confirm_telegram(sub.id, 42)
    assert [x.id for x in service.confirmed()] == [sub.id]


def test_confirming_a_new_subscription_replaces_the_old_one_of_the_same_address(service, clock):
    old = service.create("email", "ana@example.com", [ORIGIN])
    service.confirm_with_token(old.id, old.token)
    clock.advance(minutes=11)
    new = service.create("email", "ana@example.com", [NEIGHBOR])
    service.confirm_with_token(new.id, new.token)
    assert [x.id for x in service.confirmed()] == [new.id]


def test_ids_and_tokens_are_long_unguessable_and_different():
    real = s.Subscriptions(s.MemoryStore())
    a, b = (real.create("email", f"a{i}@example.com", [ORIGIN]) for i in range(2))
    assert len(a.id) >= 12 and len(a.token) >= 32
    assert a.id != b.id and a.token != b.token and a.id != a.token


def test_the_email_link_confirms_with_the_right_token_only(service):
    sub = service.create("email", "ana@example.com", [ORIGIN])
    with pytest.raises(s.NotFound):
        service.confirm_with_token(sub.id, "bad-token")
    with pytest.raises(s.NotFound):
        service.confirm_with_token("unknown", sub.token)
    confirmed = service.confirm_with_token(sub.id, sub.token)
    assert confirmed.status == "confirmed" and confirmed.expires_at is None
    assert confirmed.confirmed_at == "2026-11-14T22:00:00+00:00"
    assert [x.id for x in service.confirmed()] == [sub.id]
    assert service.confirm_with_token(sub.id, sub.token) == confirmed


def test_a_link_that_expired_does_not_confirm(service, clock):
    sub = service.create("email", "ana@example.com", [ORIGIN])
    clock.advance(hours=24, minutes=1)
    with pytest.raises(s.NotFound):
        service.confirm_with_token(sub.id, sub.token)
    assert service.store.get(sub.id) is None


def test_the_bot_confirms_a_telegram_subscription_with_the_chat_that_pressed_start(service):
    sub = service.create("telegram", None, [ORIGIN])
    confirmed = service.confirm_telegram(sub.id, 987654321)
    assert confirmed.address == "987654321" and confirmed.status == "confirmed"
    assert [x.address for x in service.confirmed()] == ["987654321"]
    assert service.confirm_telegram(sub.id, "987654321") == confirmed
    assert service.confirm_telegram(sub.id, 555) is None


def test_telegram_confirmation_rejects_unknown_expired_or_other_channel_links(service, clock):
    assert service.confirm_telegram("unknown", 1) is None
    mail = service.create("email", "ana@example.com", [ORIGIN])
    assert service.confirm_telegram(mail.id, 1) is None
    sub = service.create("telegram", None, [ORIGIN])
    assert service.confirm_telegram(sub.id, "not-a-number") is None
    clock.advance(days=2)
    assert service.confirm_telegram(sub.id, 1) is None


def test_unsubscribing_needs_the_token_and_does_not_say_why_it_failed(service):
    sub = service.create("email", "ana@example.com", [ORIGIN])
    service.confirm_with_token(sub.id, sub.token)
    assert not service.unsubscribe(sub.id, "bad") and not service.unsubscribe("unknown", sub.token)
    assert len(service.confirmed()) == 1
    assert service.unsubscribe(sub.id, sub.token)
    assert service.confirmed() == []


def test_stop_in_the_bot_removes_every_subscription_of_that_chat(service):
    sub = service.create("telegram", None, [ORIGIN])
    service.confirm_telegram(sub.id, 42)
    other = service.create("telegram", None, [ORIGIN])
    service.confirm_telegram(other.id, 43)
    assert service.unsubscribe_chat(42) == 1
    assert [x.address for x in service.confirmed()] == ["43"]
    assert service.unsubscribe_chat(42) == 0


def test_pending_subscriptions_are_purged_after_their_day_and_confirmed_ones_stay(service, clock):
    kept = service.create("email", "ana@example.com", [ORIGIN])
    service.confirm_with_token(kept.id, kept.token)
    service.create("telegram", None, [ORIGIN])
    clock.advance(hours=25)
    assert service.purge_expired() == 1
    assert [x.id for x in service.store.all()] == [kept.id]


def test_what_the_notifier_told_a_subscriber_is_kept_and_survives_serialization(service):
    sub = service.create("email", "ana@example.com", [ORIGIN])
    service.confirm_with_token(sub.id, sub.token)
    memory = {"window": "2026-11-08/2026-11-14", "cells": [ORIGIN], "ratio": 3.3, "weather": "high"}
    service.remember(sub.id, memory)
    stored = service.store.get(sub.id)
    assert stored.memory == memory
    assert s.Subscription.from_dict(stored.to_dict()) == stored
    service.remember("unknown", memory)


def test_the_language_is_spanish_by_default_and_english_when_asked(service):
    assert service.create("email", "a@example.com", [ORIGIN]).language == "es"
    assert service.create("email", "b@example.com", [ORIGIN], language="en-GB").language == "en"
    assert service.create("email", "c@example.com", [ORIGIN], language="pt-BR").language == "es"


def test_the_app_language_of_whoever_presses_start_wins_over_the_sites(service):
    sub = service.create("telegram", None, [ORIGIN], language="es")
    assert service.confirm_telegram(sub.id, 42, "en-US").language == "en"
    other = service.create("telegram", None, [ORIGIN], language="en")
    assert service.confirm_telegram(other.id, 43).language == "en"


def test_a_subscription_stored_before_languages_existed_reads_as_spanish():
    old = {
        "id": "i",
        "channel": "email",
        "address": "a@example.com",
        "cells": [ORIGIN],
        "zone_id": None,
        "status": "confirmed",
        "token": "t",
        "created_at": "n",
        "expires_at": None,
        "confirmed_at": None,
        "memory": None,
    }
    assert s.Subscription.from_dict(old).language == "es"


def test_a_town_can_carry_a_custom_radius_km(service):
    place_with_radius = {
        "name": "Resistencia",
        "lat": -27.45,
        "lng": -58.98,
        "radius_km": 15.0,
    }
    sub = service.create("email", "ana@example.com", [], place=place_with_radius)
    assert sub.place["radius_km"] == 15.0


RESISTENCIA = {
    "name": "Resistencia",
    "region": "Chaco",
    "country": "Argentina",
    "lat": -27.45,
    "lng": -58.98,
}
ENDPOINT = "https://fcm.googleapis.com/fcm/send/dXJsLXNhZmUtdG9rZW4"
OTHER_ENDPOINT = "https://updates.push.services.mozilla.com/wpush/v2/gAAAAABnb3Rva2Vu"
P256DH = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"
AUTH = "BTBZMqHH6r4Tts7J_aSIgg"
OFF_CURVE = base64.urlsafe_b64encode(b"" + b"" * 64).rstrip(b"=").decode()
KEYS = {"p256dh": P256DH, "auth": AUTH}


def create_push(service, endpoint=ENDPOINT, **overrides):
    args = dict(cells=(), language="es", place=RESISTENCIA, keys=KEYS)
    args.update(overrides)
    return service.create("push", address=endpoint, **args)


def test_the_channels_are_telegram_email_and_push():
    assert s.CHANNELS == ("telegram", "email", "push")


def test_a_push_subscription_counts_at_once_because_the_browser_prompt_is_the_opt_in(service):
    sub = create_push(service)
    assert sub.channel == "push" and sub.address == ENDPOINT
    assert sub.keys == KEYS
    assert sub.status == "confirmed"
    assert sub.confirmed_at is not None and sub.expires_at is None
    assert sub.place["name"] == "Resistencia" and sub.language == "es"
    assert [x.id for x in service.confirmed()] == [sub.id]


def test_a_push_subscription_takes_the_cells_around_its_town(service):
    sub = create_push(service)
    expected = h3.grid_disk(h3.latlng_to_cell(-27.45, -58.98, s.RESOLUTION), s.PLACE_RING)
    assert set(sub.cells) == set(expected) and len(sub.cells) == 7


def test_a_push_subscription_needs_a_town(service):
    with pytest.raises(s.InvalidSubscription):
        create_push(service, place=None)
    assert service.store.all() == []


@pytest.mark.parametrize(
    "endpoint",
    [
        None,
        "",
        "http://fcm.googleapis.com/fcm/send/abc",
        "https://fcm.googleapis.com.evil.example/fcm/send/abc",
        "https://x@fcm.googleapis.com/fcm/send/abc",
        "https://fcm.googleapis.com:443/fcm/send/abc",
        "https://evil.example/push",
        "https://fcm.googleapis.com/" + "a" * 1100,
    ],
)
def test_a_push_endpoint_that_is_not_a_known_push_service_is_refused(service, endpoint):
    with pytest.raises(s.InvalidSubscription):
        create_push(service, endpoint=endpoint)
    assert service.store.all() == []


@pytest.mark.parametrize(
    "keys",
    [
        None,
        [P256DH, AUTH],
        "keys",
        {"auth": AUTH},
        {"p256dh": P256DH},
        {"p256dh": P256DH[:-2], "auth": AUTH},
        {"p256dh": "A" + P256DH[1:], "auth": AUTH},
        {"p256dh": P256DH, "auth": AUTH[:-2]},
        {"p256dh": P256DH, "auth": AUTH + "AAAA"},
        {"p256dh": "!!!" + P256DH[3:], "auth": AUTH},
        {"p256dh": P256DH, "auth": "!!!!!!!!!!!!!!!!!!!!!!"},
        {"p256dh": 5, "auth": AUTH},
        {"p256dh": OFF_CURVE, "auth": AUTH},
    ],
)
def test_push_keys_must_be_a_p256_point_and_a_16_byte_secret(service, keys):
    with pytest.raises(s.InvalidSubscription):
        create_push(service, keys=keys)
    assert service.store.all() == []


def test_one_push_subscription_per_endpoint(service, clock):
    first = create_push(service)
    other = create_push(service, endpoint=OTHER_ENDPOINT)
    clock.advance(minutes=1)
    second = create_push(service, language="en")
    assert {x.id for x in service.store.all()} == {other.id, second.id}
    assert service.store.get(first.id) is None


def test_recent_push_sign_ups_count_only_push_subscriptions_inside_the_window(service, clock):
    create_push(service)
    clock.advance(minutes=40)
    create_push(service, endpoint=OTHER_ENDPOINT)
    service.create("email", "ana@example.com", [ORIGIN])
    service.create("telegram", None, [ORIGIN])
    assert service.recent_push_sign_ups(timedelta(hours=1)) == 2
    clock.advance(minutes=30)
    assert service.recent_push_sign_ups(timedelta(hours=1)) == 1
    assert service.recent_push_sign_ups(timedelta(minutes=10)) == 0


def test_a_push_subscription_survives_serialization_with_its_keys(service):
    sub = create_push(service)
    assert s.Subscription.from_dict(sub.to_dict()) == sub
    assert s.Subscription.from_dict(sub.to_dict()).keys == KEYS


def test_a_row_stored_before_push_existed_reads_with_no_keys():
    old = {
        "id": "i",
        "channel": "telegram",
        "address": "42",
        "cells": [ORIGIN],
        "zone_id": None,
        "status": "confirmed",
        "token": "t",
        "created_at": "n",
        "expires_at": None,
        "confirmed_at": None,
        "memory": None,
        "language": "es",
        "place": None,
    }
    assert s.Subscription.from_dict(old).keys is None


def test_nothing_of_sms_is_left_in_subscriptions():
    import importlib.util

    assert not hasattr(s, "normalize_phone")
    for name in ("answer_sms", "recent_sms_sign_ups", "replace_older"):
        assert not hasattr(s.Subscriptions, name)
    assert importlib.util.find_spec("area_codes") is None
