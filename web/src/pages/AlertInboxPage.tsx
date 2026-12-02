import { useEffect, useRef, useState } from "react";
import { hasPushOnThisDevice, unsubscribeFromPush } from "../api/push";
import { useI18n } from "../i18n/I18nContext";
import type { InboxAlert } from "../util/alertInbox";
import { readAll, readInbox } from "../util/inboxStore";

const ALERTS_API = (import.meta.env.VITE_ALERTS_API_URL as string | undefined)?.replace(/\/+$/, "");

interface Props {
  onBack: (section?: string) => void;
}

type TurnOff = "idle" | "working" | "done" | "failed";

function when(iso: string, language: string): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return iso;
  return new Intl.DateTimeFormat(language === "es" ? "es-AR" : "en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(time);
}

export function AlertInboxPage({ onBack }: Props) {
  const { lang, t } = useI18n();
  const [alerts, setAlerts] = useState<InboxAlert[] | null>(null);
  const [subscribed, setSubscribed] = useState(hasPushOnThisDevice);
  const [turnOff, setTurnOff] = useState<TurnOff>("idle");
  const heading = useRef<HTMLHeadingElement>(null);
  const status = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    window.scrollTo(0, 0);
    heading.current?.focus();
    const previousTitle = document.title;
    document.title = `${t.inbox.title} · aeros`;
    return () => {
      document.title = previousTitle;
    };
  }, [t.inbox.title]);

  useEffect(() => {
    let alive = true;
    void readInbox().then(async (list) => {
      if (!alive) return;
      setAlerts(list);
      await readAll();
      void (navigator as Navigator & { clearAppBadge?: () => Promise<void> }).clearAppBadge?.().catch(() => undefined);
    });
    return () => {
      alive = false;
    };
  }, []);

  const stop = async () => {
    if (!ALERTS_API) return;
    setTurnOff("working");
    try {
      await unsubscribeFromPush(ALERTS_API);
      setSubscribed(false);
      setTurnOff("done");
    } catch {
      setTurnOff("failed");
    }
    status.current?.focus();
  };

  const statusText =
    turnOff === "done"
      ? t.inbox.turnedOff
      : turnOff === "failed"
        ? t.inbox.turnOffFailed
        : subscribed
          ? t.inbox.on
          : t.inbox.off;

  return (
    <main className="inbox">
      <button type="button" className="inbox__back" onClick={() => onBack()}>
        ← {t.inbox.back}
      </button>
      <header className="inbox__head">
        <h1 className="inbox__title" ref={heading} tabIndex={-1}>
          {t.inbox.title}
        </h1>
        <p className="inbox__intro">{t.inbox.intro}</p>
      </header>
      <div className="inbox__state">
        <p ref={status} tabIndex={-1} role="status" className={subscribed ? "inbox__on" : "inbox__off"}>
          {statusText}
        </p>
        {subscribed ? (
          <button type="button" className="button inbox__stop" onClick={() => void stop()} disabled={turnOff === "working"}>
            {t.inbox.turnOff}
          </button>
        ) : (
          <button type="button" className="button inbox__stop" onClick={() => onBack("alerts")}>
            {t.inbox.turnOn}
          </button>
        )}
      </div>
      {alerts !== null && alerts.length === 0 && (
        <p className="inbox__empty">{subscribed ? t.inbox.empty : t.inbox.emptyOff}</p>
      )}
      {alerts !== null && alerts.length > 0 && (
        <ol className="inbox__list">
          {alerts.map((alert) => (
            <li key={alert.id} className={alert.read ? "inbox__item" : "inbox__item inbox__item--new"}>
              <p className="inbox__item-title">
                {alert.title}
                {!alert.read && <span className="inbox__new">{t.inbox.unread}</span>}
              </p>
              <p>{alert.body}</p>
              <p className="inbox__when">{when(alert.sentAt, lang)}</p>
            </li>
          ))}
        </ol>
      )}
    </main>
  );
}
