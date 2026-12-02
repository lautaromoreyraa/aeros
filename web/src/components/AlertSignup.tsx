import { type FormEvent, useId, useMemo, useState } from "react";
import { useI18n } from "../i18n/I18nContext";
import { PushDenied, subscribeToPush } from "../api/push";
import { signedJsonPost } from "../api/signedPost";
import { browserPushEnvironment, pushSupport } from "../util/push";
import {
  type Channel,
  type Place,
  type SubscriptionAnswer,
  canSignUp,
  normalizeEmail,
  placeFromPosition,
  placeLabel,
  placesUrl,
  subscriptionRequest,
  telegramLink,
} from "../util/subscription";

const ALERTS_API = (import.meta.env.VITE_ALERTS_API_URL as string | undefined)?.replace(/\/+$/, "");

type Status =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "telegram"; link: string | null }
  | { kind: "email" }
  | { kind: "push" }
  | { kind: "error"; message: string; retry: boolean };

async function failure(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === "string") return `${body.error.charAt(0).toUpperCase()}${body.error.slice(1)}.`;
  } catch {
  }
  return `The alert service answered ${response.status}.`;
}

export function AlertSignup() {
  const { lang, t } = useI18n();
  const id = useId();
  const language = lang === "es" ? "es" : "en";
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Place[] | null>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const support = useMemo(() => pushSupport(browserPushEnvironment()), []);
  const [channel, setChannel] = useState<Channel>(support === "supported" ? "push" : "telegram");
  const [email, setEmail] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const channels: { value: Channel; label: string }[] = [
    { value: "push", label: t.signup.pushLabel },
    { value: "telegram", label: "Telegram" },
    { value: "email", label: lang === "es" ? "Correo electrónico" : "Email" },
  ];
  const pushBlocked = channel === "push" && support !== "supported";

  const search = async () => {
    if (!ALERTS_API || query.trim().length < 2) return setHint(t.signup.minLetters);
    setHint(t.signup.lookingUp);
    try {
      const response = await fetch(placesUrl(ALERTS_API, query, language));
      if (!response.ok) throw new Error(await failure(response));
      const places = ((await response.json()) as { places?: Place[] }).places ?? [];
      setFound(places);
      setPlace(places.length === 1 ? places[0]! : null);
      setHint(places.length ? null : t.signup.notFound);
    } catch (error) {
      setHint(error instanceof Error ? error.message : String(error));
    }
  };

  const locate = () => {
    if (!("geolocation" in navigator)) return setHint(t.signup.noGeolocation);
    setHint(t.signup.findingLocation);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setPlace(placeFromPosition(coords.latitude, coords.longitude));
        setFound(null);
        setHint(null);
      },
      () => setHint(t.signup.locationDenied),
      { enableHighAccuracy: false, timeout: 10000 },
    );
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ALERTS_API || !place || !canSignUp(channel, place) || pushBlocked) return;
    if (channel === "push") {
      setFieldError(null);
      setStatus({ kind: "sending" });
      try {
        await subscribeToPush(ALERTS_API, place, language);
        setStatus({ kind: "push" });
      } catch (error) {
        const denied = error instanceof PushDenied;
        setStatus({
          kind: "error",
          message: denied ? t.signup.pushDenied : error instanceof Error ? error.message : String(error),
          retry: !denied,
        });
      }
      return;
    }
    let address: string | undefined;
    if (channel === "email") {
      const checked = normalizeEmail(email);
      if ("error" in checked) return setFieldError(checked.error);
      address = checked.address;
    }
    setFieldError(null);
    setStatus({ kind: "sending" });
    try {
      const body = JSON.stringify(subscriptionRequest(channel, place, language, address));
      const response = await fetch(`${ALERTS_API}/alerts/subscriptions`, await signedJsonPost(body));
      if (!response.ok) throw new Error(await failure(response));
      const answer = (await response.json()) as SubscriptionAnswer;
      setStatus(channel === "telegram" ? { kind: "telegram", link: telegramLink(answer) } : { kind: "email" });
    } catch (error) {
      setStatus({ kind: "error", message: error instanceof Error ? error.message : String(error), retry: true });
    }
  };

  if (status.kind === "telegram")
    return (
      <div className="signup signup--done" role="status">
        <p className="signup__title">{t.signup.telegramConfirmTitle}</p>
        {status.link ? (
          <>
            <p>{t.signup.telegramConfirmBody(place ? placeLabel(place) : "")}</p>
            <a className="landing__cta" href={status.link} target="_blank" rel="noopener noreferrer">
              {t.signup.telegramBtn}
            </a>
          </>
        ) : (
          <p>{t.signup.telegramNotConnected}</p>
        )}
      </div>
    );
  if (status.kind === "push")
    return (
      <div className="signup signup--done" role="status">
        <p className="signup__title">{t.signup.pushDoneTitle}</p>
        <p>{t.signup.pushDoneBody(place ? placeLabel(place) : "")}</p>
        <a className="landing__cta" href="#inbox">
          {t.signup.inboxLink}
        </a>
      </div>
    );
  if (status.kind === "email")
    return (
      <div className="signup signup--done" role="status">
        <p className="signup__title">{t.signup.emailConfirmTitle}</p>
        <p>{t.signup.emailConfirmBody(place ? placeLabel(place) : "")}</p>
      </div>
    );

  return (
    <form className="signup" onSubmit={submit} noValidate>
      <fieldset className="signup__group">
        <legend>{t.signup.townGroup}</legend>
        <div className="signup__row">
          <input
            type="text"
            aria-label={t.signup.townGroup}
            placeholder={t.signup.townPlaceholder}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void search();
              }
            }}
          />
          <button type="button" className="signup__locate" onClick={() => void search()} disabled={!ALERTS_API}>
            {t.signup.findBtn}
          </button>
          <button type="button" className="signup__locate" onClick={locate} disabled={!ALERTS_API}>
            {t.signup.useLocation}
          </button>
        </div>
        {found && found.length > 1 && (
          <div className="signup__channels" role="radiogroup" aria-label={lang === "es" ? "Localidades coincidentes" : "Matching towns"}>
            {found.map((option) => (
              <label key={`${option.lat},${option.lng},${option.name}`} className="signup__channel">
                <input type="radio" name={`${id}-place`} checked={place === option} onChange={() => setPlace(option)} />
                {placeLabel(option)}
              </label>
            ))}
          </div>
        )}
        {place && <p className="signup__hint">{t.signup.radiusHint(placeLabel(place))}</p>}
        {hint && <p className="signup__hint">{hint}</p>}
      </fieldset>

      <fieldset className="signup__group">
        <legend>{t.signup.channelGroup}</legend>
        <div className="signup__channels">
          {channels.map((entry) => (
            <label key={entry.value} className={`signup__channel signup__channel--${entry.value}`}>
              <input
                type="radio"
                name={`${id}-channel`}
                checked={channel === entry.value}
                onChange={() => {
                  setChannel(entry.value);
                  setFieldError(null);
                }}
              />
              {entry.label}
            </label>
          ))}
        </div>
      </fieldset>

      {channel === "push" && (
        <p className="signup__hint" id={`${id}-push-hint`}>
          {support === "ios-needs-install"
            ? t.signup.pushIosInstall
            : support === "unsupported"
              ? t.signup.pushUnsupported
              : t.signup.pushHint}
        </p>
      )}

      {channel === "email" && (
        <label className="signup__group" htmlFor={`${id}-address`}>
          <span className="signup__label">{t.signup.emailLabel}</span>
          <input
            id={`${id}-address`}
            type="email"
            autoComplete="email"
            placeholder={t.signup.emailPlaceholder}
            value={email}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={fieldError ? `${id}-error` : undefined}
            onChange={(event) => setEmail(event.target.value)}
          />
          {fieldError && (
            <span id={`${id}-error`} className="signup__error">
              {fieldError}
            </span>
          )}
        </label>
      )}

      <button type="submit" className="landing__cta" disabled={!ALERTS_API || !canSignUp(channel, place) || pushBlocked || status.kind === "sending"}
        aria-describedby={pushBlocked ? `${id}-push-hint` : undefined}
      >
        {status.kind === "sending" ? t.signup.submitting : t.signup.submitBtn}
      </button>
      {!ALERTS_API && (
        <p className="signup__hint">{t.signup.serviceClosed}</p>
      )}
      {status.kind === "error" && (
        <p className="signup__error" role="alert">
          {status.message}
          {status.retry && ` ${t.fireReport.tryAgainLater}`}
        </p>
      )}
    </form>
  );
}
