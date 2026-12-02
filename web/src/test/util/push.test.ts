import { describe, expect, it } from "vitest";
import { base64UrlToBytes, pushKeyUrl, pushSupport, rememberedPush } from "../../util/push";

const VAPID_KEY = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
const AUTH = "BTBZMqHH6r4Tts7J_aSIgg";

const environment = (overrides: Partial<Parameters<typeof pushSupport>[0]> = {}) => ({
  hasServiceWorker: true,
  hasPushManager: true,
  hasNotification: true,
  isIos: false,
  isStandalone: false,
  ...overrides,
});

describe("base64UrlToBytes", () => {
  it("decodes an unpadded base64url VAPID key into its 65-byte point", () => {
    const bytes = base64UrlToBytes(VAPID_KEY);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(bytes)).toEqual(Array.from(Buffer.from(VAPID_KEY, "base64url")));
    expect(bytes.length).toBe(65);
    expect(bytes[0]).toBe(4);
  });

  it("decodes a 16-byte secret that needs padding", () => {
    expect(Array.from(base64UrlToBytes(AUTH))).toEqual(Array.from(Buffer.from(AUTH, "base64url")));
    expect(base64UrlToBytes(AUTH).length).toBe(16);
  });

  it("reads the url-safe characters - and _", () => {
    expect(Array.from(base64UrlToBytes("-_-_"))).toEqual([0xfb, 0xff, 0xbf]);
  });
});

describe("pushSupport", () => {
  it("is supported when the service worker, push manager and notifications exist", () => {
    expect(pushSupport(environment())).toBe("supported");
    expect(pushSupport(environment({ isIos: true, isStandalone: true }))).toBe("supported");
  });

  it("asks an iPhone to install the site first, even when the APIs are missing", () => {
    expect(pushSupport(environment({ isIos: true }))).toBe("ios-needs-install");
    expect(
      pushSupport(
        environment({ isIos: true, hasServiceWorker: false, hasPushManager: false, hasNotification: false }),
      ),
    ).toBe("ios-needs-install");
  });

  it("is unsupported when any of the three APIs is missing", () => {
    expect(pushSupport(environment({ hasServiceWorker: false }))).toBe("unsupported");
    expect(pushSupport(environment({ hasPushManager: false }))).toBe("unsupported");
    expect(pushSupport(environment({ hasNotification: false }))).toBe("unsupported");
    expect(pushSupport(environment({ isIos: true, isStandalone: true, hasPushManager: false }))).toBe(
      "unsupported",
    );
  });
});

describe("pushKeyUrl", () => {
  it("builds the push key URL without doubling slashes", () => {
    expect(pushKeyUrl("/api")).toBe("/api/alerts/push-key");
    expect(pushKeyUrl("/api/")).toBe("/api/alerts/push-key");
    expect(pushKeyUrl("https://aer-os.health/api//")).toBe("https://aer-os.health/api/alerts/push-key");
  });
});

describe("rememberedPush", () => {
  it("reads the id and token stored after signing up", () => {
    expect(rememberedPush(JSON.stringify({ id: "abc", token: "secret" }))).toEqual({ id: "abc", token: "secret" });
  });

  it("forgets anything else", () => {
    for (const raw of [
      null,
      "",
      "not json",
      "null",
      "[]",
      '"abc"',
      "42",
      JSON.stringify({ id: "abc" }),
      JSON.stringify({ token: "secret" }),
      JSON.stringify({ id: 1, token: "secret" }),
      JSON.stringify({ id: "abc", token: null }),
    ]) {
      expect(rememberedPush(raw)).toBeNull();
    }
  });
});
