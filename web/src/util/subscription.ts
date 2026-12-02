
export type Channel = "push" | "telegram" | "email";

export const CHANNELS: { value: Channel; label: string }[] = [
  { value: "push", label: "Notifications" },
  { value: "telegram", label: "Telegram" },
  { value: "email", label: "Email" },
];

export interface BrowserPushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface Place {
  name: string;
  region?: string;
  country?: string;
  lat: number;
  lng: number;
}

export interface SubscriptionRequest {
  channel: Channel;
  place?: Place;
  address?: string;
  keys?: { p256dh: string; auth: string };
  language: "es" | "en";
}

export interface SubscriptionAnswer {
  id: string;
  status: string;
  confirm_url?: string;
  token?: string;
  place?: Place;
}

export function answeredPlace(answer: SubscriptionAnswer): Place | null {
  const place = answer.place;
  return place && typeof place.name === "string" && Number.isFinite(place.lat) && Number.isFinite(place.lng)
    ? place
    : null;
}

export function canSignUp(_channel: Channel, place: Place | null): boolean {
  return place !== null;
}

export function placeLabel(place: Place): string {
  const parts = [place.name, place.region, place.country].filter((part): part is string => Boolean(part));
  return parts.filter((part, index) => parts.indexOf(part) === index).join(", ");
}

export function normalizeEmail(raw: string): { address: string } | { error: string } {
  const value = raw.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
    ? { address: value.toLowerCase() }
    : { error: "Enter an email address like name@example.org." };
}

export function alertLanguage(browserLanguage: string | undefined): "es" | "en" {
  return (browserLanguage ?? "").toLowerCase().startsWith("en") ? "en" : "es";
}

export function placeFromPosition(lat: number, lng: number): Place {
  return { name: "My location", lat: Math.round(lat * 100) / 100, lng: Math.round(lng * 100) / 100 };
}

export function placesUrl(base: string, query: string, language: "es" | "en"): string {
  return `${base.replace(/\/+$/, "")}/alerts/places?${new URLSearchParams({ q: query.trim(), language })}`;
}

export function subscriptionRequest(
  channel: Channel,
  place: Place | null,
  language: "es" | "en",
  address?: string,
  pushSubscription?: BrowserPushSubscription,
): SubscriptionRequest {
  if (channel === "push" && pushSubscription) {
    return {
      channel,
      ...(place && { place }),
      language,
      address: pushSubscription.endpoint,
      keys: pushSubscription.keys,
    };
  }
  return {
    channel,
    ...(place && { place }),
    language,
    ...(channel === "email" && address && { address }),
  };
}

export function telegramLink(answer: SubscriptionAnswer): string | null {
  const url = answer.confirm_url;
  return url && /^https:\/\/t\.me\/[A-Za-z0-9_]{5,32}\?start=[A-Za-z0-9_-]{1,64}$/.test(url) ? url : null;
}
