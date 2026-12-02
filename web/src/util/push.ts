export type PushSupport = "supported" | "ios-needs-install" | "unsupported";

export interface PushEnvironment {
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
  isIos: boolean;
  isStandalone: boolean;
}

export interface RememberedPush {
  id: string;
  token: string;
}

export const REMEMBERED_PUSH_KEY = "aeros.push";

export function base64UrlToBytes(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function pushSupport(env: PushEnvironment): PushSupport {
  if (env.isIos && !env.isStandalone) return "ios-needs-install";
  return env.hasServiceWorker && env.hasPushManager && env.hasNotification ? "supported" : "unsupported";
}

export function pushKeyUrl(base: string): string {
  return `${base.replace(/\/+$/, "")}/alerts/push-key`;
}

export function rememberedPush(raw: string | null): RememberedPush | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (
      value &&
      typeof value === "object" &&
      typeof (value as RememberedPush).id === "string" &&
      typeof (value as RememberedPush).token === "string"
    ) {
      return { id: (value as RememberedPush).id, token: (value as RememberedPush).token };
    }
  } catch {
    return null;
  }
  return null;
}

export function browserPushEnvironment(): PushEnvironment {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  const win = typeof window === "undefined" ? undefined : window;
  const userAgent = nav?.userAgent ?? "";
  const isIos = /iPad|iPhone|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && (nav?.maxTouchPoints ?? 0) > 1);
  const standaloneFlag = (nav as (Navigator & { standalone?: boolean }) | undefined)?.standalone === true;
  return {
    hasServiceWorker: Boolean(nav && "serviceWorker" in nav),
    hasPushManager: Boolean(win && "PushManager" in win),
    hasNotification: Boolean(win && "Notification" in win),
    isIos,
    isStandalone: standaloneFlag || Boolean(win?.matchMedia?.("(display-mode: standalone)").matches),
  };
}
