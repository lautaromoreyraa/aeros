import { describe, expect, it } from "vitest";
import * as subscription from "../../util/subscription";
import {
  CHANNELS,
  alertLanguage,
  answeredPlace,
  canSignUp,
  normalizeEmail,
  placeFromPosition,
  placeLabel,
  placesUrl,
  subscriptionRequest,
  telegramLink,
  type SubscriptionAnswer,
} from "../../util/subscription";

const RESISTENCIA = { name: "Resistencia", region: "Chaco", country: "Argentina", lat: -27.45, lng: -58.99 };
const BROWSER_SUBSCRIPTION = {
  endpoint: "https://fcm.googleapis.com/fcm/send/dXJsLXNhZmUtdG9rZW4",
  keys: {
    p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
    auth: "BTBZMqHH6r4Tts7J_aSIgg",
  },
};

describe("normalizeEmail", () => {
  it("lower-cases a valid email and rejects a malformed one", () => {
    expect(normalizeEmail(" Brigada@Chaco.gob.ar ")).toEqual({ address: "brigada@chaco.gob.ar" });
    expect(normalizeEmail("brigada@")).toHaveProperty("error");
  });
});

describe("channels", () => {
  it("offers push first, then Telegram and e-mail, and no SMS", () => {
    expect(CHANNELS[0]?.value).toBe("push");
    expect(CHANNELS.map((channel) => channel.value).sort()).toEqual(["email", "push", "telegram"]);
  });

  it("has no phone number normalization left", () => {
    expect("normalizePhone" in subscription).toBe(false);
  });
});

describe("subscriptionRequest", () => {
  it("sends the town, never cells or zones", () => {
    const body = subscriptionRequest("telegram", RESISTENCIA, "es");
    expect(body).toEqual({ channel: "telegram", place: RESISTENCIA, language: "es" });
    expect(body).not.toHaveProperty("cells");
  });

  it("carries the browser endpoint as the address and its keys for push", () => {
    expect(subscriptionRequest("push", RESISTENCIA, "es", undefined, BROWSER_SUBSCRIPTION)).toEqual({
      channel: "push",
      place: RESISTENCIA,
      language: "es",
      address: BROWSER_SUBSCRIPTION.endpoint,
      keys: BROWSER_SUBSCRIPTION.keys,
    });
  });

  it("carries an address for e-mail, never for Telegram", () => {
    expect(subscriptionRequest("email", RESISTENCIA, "en", "a@b.co")).toHaveProperty("address", "a@b.co");
    expect(subscriptionRequest("telegram", RESISTENCIA, "es", "a@b.co")).not.toHaveProperty("address");
    expect(subscriptionRequest("telegram", RESISTENCIA, "es")).not.toHaveProperty("keys");
  });
});

describe("canSignUp", () => {
  it("needs a town for every channel", () => {
    expect(canSignUp("push", null)).toBe(false);
    expect(canSignUp("telegram", null)).toBe(false);
    expect(canSignUp("email", null)).toBe(false);
    expect(canSignUp("sms" as never, null)).toBe(false);
    expect(canSignUp("push", RESISTENCIA)).toBe(true);
    expect(canSignUp("telegram", RESISTENCIA)).toBe(true);
    expect(canSignUp("email", RESISTENCIA)).toBe(true);
  });
});

describe("answeredPlace", () => {
  it("reads the town the service chose and ignores a malformed one", () => {
    expect(answeredPlace({ id: "x", status: "subscribed", place: RESISTENCIA })).toEqual(RESISTENCIA);
    expect(answeredPlace({ id: "x", status: "subscribed" })).toBeNull();
    const broken = { id: "x", status: "subscribed", place: { name: "Resistencia" } } as never;
    expect(answeredPlace(broken)).toBeNull();
  });

  it("accepts the token a push sign-up answers", () => {
    const answer: SubscriptionAnswer = { id: "x", status: "subscribed", token: "secret", place: RESISTENCIA };
    expect(answeredPlace(answer)).toEqual(RESISTENCIA);
  });
});

it("labels a town without repeating parts", () => {
  expect(placeLabel(RESISTENCIA)).toBe("Resistencia, Chaco, Argentina");
  expect(placeLabel({ name: "Asunción", region: "Asunción", country: "Paraguay", lat: 0, lng: 0 })).toBe(
    "Asunción, Paraguay",
  );
});

it("speaks Spanish unless the browser is in English", () => {
  expect(alertLanguage("en-US")).toBe("en");
  expect(alertLanguage("es-AR")).toBe("es");
  expect(alertLanguage("pt-BR")).toBe("es");
  expect(alertLanguage(undefined)).toBe("es");
});

it("rounds a shared position to about 1 km", () => {
  expect(placeFromPosition(-27.45678, -58.98712)).toEqual({ name: "My location", lat: -27.46, lng: -58.99 });
});

it("builds the town search URL", () => {
  expect(placesUrl("/api/", " Resistencia ", "es")).toBe("/api/alerts/places?q=Resistencia&language=es");
});

describe("telegramLink", () => {
  it("offers only a t.me start link", () => {
    expect(telegramLink({ id: "x", status: "p", confirm_url: "https://t.me/aeros_fire_alerts_bot?start=abc_1" })).toBe(
      "https://t.me/aeros_fire_alerts_bot?start=abc_1",
    );
    expect(telegramLink({ id: "x", status: "p", confirm_url: "https://evil.example/t.me" })).toBeNull();
    expect(telegramLink({ id: "x", status: "p" })).toBeNull();
  });
});
