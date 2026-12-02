"""Runs the subscriber fire alert inside a Lambda: loads what it needs and sends.

`fire_alerts.notify` takes plain values; this is the AWS side of it, called by
`goes_watch` when GOES-19 sees a fire that persists. It reads the optional wind
file from the data bucket (a missing one only means the message has no wind
line), builds a sender for each channel that is configured, and hands
everything to `fire_alerts`.

The e-mail sender and the Telegram token are the ones the fixed-list alert
already uses (Parameter Store, read on every run). A channel whose parameter is
missing has no sender, and its subscribers are counted as `no_channel`.
"""

from __future__ import annotations

import logging
import os
import secrets
from dataclasses import dataclass, replace
from datetime import UTC, datetime

import alerts
import fire_alerts
import notifier
import push
from alerts_api import unsubscribe_url
from subscriptions import Store, Subscriptions

logger = logging.getLogger()

DEFAULT_SUBJECT = "https://aer-os.health"
MAX_PUSH_REFUSALS = 3


@dataclass(frozen=True)
class SubscriberSettings:
    bucket: str
    web_url: str
    area: tuple[float, float, float, float]
    wind_key: str | None = None
    email_from_parameter: str = alerts.EMAIL_FROM_PARAMETER
    resend_key_parameter: str = alerts.RESEND_KEY_PARAMETER
    telegram_token_parameter: str = alerts.TELEGRAM_TOKEN_PARAMETER
    fire_radius_km: float | None = None
    vapid_private_key_parameter: str = alerts.VAPID_PRIVATE_KEY_PARAMETER

    @classmethod
    def from_environment(cls) -> SubscriberSettings | None:
        """None when the table is not configured: subscriber alerts are simply off."""
        if not os.environ.get("SUBSCRIPTIONS_TABLE"):
            return None
        env = os.environ
        radius = float(env["ALERT_FIRE_RADIUS_KM"]) if env.get("ALERT_FIRE_RADIUS_KM") else None
        return cls(
            bucket=env["DATA_BUCKET"],
            web_url=env.get("ALERT_WEB_URL", ""),
            area=tuple(float(v) for v in env["FIRMS_AREA"].split(",")),  # type: ignore[arg-type]
            wind_key=env.get("WIND_KEY") or None,
            email_from_parameter=env.get("ALERT_EMAIL_FROM_PARAMETER", alerts.EMAIL_FROM_PARAMETER),
            resend_key_parameter=env.get("ALERT_RESEND_KEY_PARAMETER", alerts.RESEND_KEY_PARAMETER),
            telegram_token_parameter=env.get(
                "ALERT_TELEGRAM_TOKEN_PARAMETER", alerts.TELEGRAM_TOKEN_PARAMETER
            ),
            fire_radius_km=radius,
            vapid_private_key_parameter=env.get(
                "VAPID_PRIVATE_KEY_PARAMETER", alerts.VAPID_PRIVATE_KEY_PARAMETER
            ),
        )


def _optional_file(s3, bucket: str, key: str | None, what: str) -> dict | None:
    """The wind file is a bonus: whatever goes wrong, the alert still goes."""
    if not key:
        return None
    try:
        return alerts.load_state(s3, bucket, key)
    except Exception as exc:
        logger.warning("%s unavailable, alerting without it: %s", what, type(exc).__name__)
        return None


def run(
    report: dict,
    settings: SubscriberSettings,
    *,
    store: Store,
    s3,
    ssm,
    ses=None,
    post: alerts.Post | None = None,
    post_push: push.Post | None = None,
    now: datetime | None = None,
) -> dict:
    """Tells each subscriber about the possible fires near them in a GOES-19 report."""
    clock = {"now": lambda: now} if now else {}
    subscriptions = Subscriptions(store, area=settings.area, **clock)
    subscriptions.purge_expired()

    senders: dict[str, fire_alerts.Sender] = {}
    pin_senders: dict[str, fire_alerts.PinSender] = {}
    token = alerts.read_optional_parameter(ssm, settings.telegram_token_parameter)
    if token:
        http = post or alerts._http_post
        senders["telegram"] = notifier.telegram_sender(http, token)

        def pin(subscription, lat: float, lng: float, title: str, address: str) -> None:
            alerts.send_telegram_venue(
                http, token, str(subscription.address), lat, lng, title, address
            )

        pin_senders["telegram"] = pin
    send = alerts.email_sender_from_parameters(
        ssm,
        from_parameter=settings.email_from_parameter,
        resend_key_parameter=settings.resend_key_parameter,
        ses=ses,
    )
    if send:
        senders["email"] = notifier.mail_sender(send)
    gone: list[str] = []
    vapid_key = alerts.read_optional_parameter(ssm, settings.vapid_private_key_parameter)
    if vapid_key:
        senders["push"] = _push_sender(
            vapid_key,
            settings.web_url or DEFAULT_SUBJECT,
            post_push or push.http_post,
            now,
            store,
            gone,
        )

    summary = fire_alerts.notify(
        report,
        subscriptions,
        senders,
        pin_senders=pin_senders,
        wind_field=_optional_file(s3, settings.bucket, settings.wind_key, "wind"),
        web_url=settings.web_url,
        unsubscribe_url=lambda subscription: unsubscribe_url(settings.web_url, subscription),
        now=now,
        radius_km=settings.fire_radius_km,
    )
    summary["gone"] = len(gone)
    return summary


def _push_sender(
    private_key: str,
    web_url: str,
    post: push.Post,
    now: datetime | None,
    store: Store,
    gone: list[str],
):
    def send(subscription, title: str, body: str) -> None:
        when = now or datetime.now(UTC)
        payload = {
            "title": title,
            "body": body,
            "url": f"{web_url.rstrip('/')}/#inbox",
            "tag": "aeros-fire",
            "id": secrets.token_urlsafe(9),
            "sent_at": when.isoformat(timespec="seconds"),
        }
        try:
            push.send_push(
                str(subscription.address),
                subscription.keys or {},
                payload,
                private_key,
                web_url,
                post=post,
                now=when,
            )
        except push.PushGone:
            store.delete(subscription.id)
            gone.append(subscription.id)
            raise
        except push.PushError as exc:
            if exc.refused:
                _count_refusal(store, subscription, gone)
            raise

    return send


def _count_refusal(store: Store, subscription, gone: list[str]) -> None:
    """Three 4xx in a row and the subscription goes: a fake endpoint must not stay forever."""
    memory = dict(subscription.memory or {})
    refusals = int(memory.get(fire_alerts.PUSH_REFUSALS, 0)) + 1
    if refusals >= MAX_PUSH_REFUSALS:
        store.delete(subscription.id)
        gone.append(subscription.id)
        return
    memory[fire_alerts.PUSH_REFUSALS] = refusals
    store.put(replace(subscription, memory=memory))
