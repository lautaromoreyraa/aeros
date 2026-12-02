import { INBOX_URL, alertFromPayload } from "./util/alertInbox";
import { saveAlert, unreadCount } from "./util/inboxStore";

interface ExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}

interface PushEvent extends ExtendableEvent {
  data: { json(): unknown; text(): string } | null;
}

interface NotificationEvent extends ExtendableEvent {
  notification: Notification & { data?: { url?: string } };
}

interface WindowClientLike {
  url: string;
  focus(): Promise<unknown>;
  navigate(url: string): Promise<unknown>;
}

interface ServiceWorkerScope {
  registration: ServiceWorkerRegistration;
  clients: {
    matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<WindowClientLike[]>;
    openWindow(url: string): Promise<unknown>;
    claim(): Promise<void>;
  };
  skipWaiting(): Promise<void>;
  addEventListener(type: "install" | "activate", listener: (event: ExtendableEvent) => void): void;
  addEventListener(type: "push", listener: (event: PushEvent) => void): void;
  addEventListener(type: "notificationclick", listener: (event: NotificationEvent) => void): void;
  navigator: Navigator & { setAppBadge?: (count: number) => Promise<void> };
}

const sw = self as unknown as ServiceWorkerScope;

sw.addEventListener("install", (event) => event.waitUntil(sw.skipWaiting()));
sw.addEventListener("activate", (event) => event.waitUntil(sw.clients.claim()));

function readPayload(event: PushEvent): unknown {
  try {
    return event.data?.json() ?? null;
  } catch {
    return null;
  }
}

async function showAlert(payload: unknown): Promise<void> {
  const alert = alertFromPayload(payload, new Date().toISOString());
  if (!alert) return;
  const list = await saveAlert(alert);
  await sw.navigator.setAppBadge?.(unreadCount(list)).catch(() => undefined);
  await sw.registration.showNotification(alert.title, {
    body: alert.body,
    tag: alert.id,
    requireInteraction: true,
    data: { url: alert.url },
  });
}

sw.addEventListener("push", (event) => event.waitUntil(showAlert(readPayload(event))));

async function openInbox(url: string): Promise<void> {
  const target = new URL(url, sw.registration.scope).href;
  const windows = await sw.clients.matchAll({ type: "window", includeUncontrolled: true });
  const open = windows[0];
  if (open) {
    await open.navigate(target).catch(() => undefined);
    await open.focus();
    return;
  }
  await sw.clients.openWindow(target);
}

sw.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openInbox(event.notification.data?.url ?? INBOX_URL));
});
