export interface InboxAlert {
  id: string;
  title: string;
  body: string;
  url: string;
  sentAt: string;
  read: boolean;
}

export const INBOX_URL = "/#inbox";
export const INBOX_MAX = 50;
const SITE = "https://aer-os.health";

export function addAlert(list: InboxAlert[], alert: InboxAlert, max = INBOX_MAX): InboxAlert[] {
  const others = list.filter((entry) => entry.id !== alert.id);
  return [alert, ...others].sort((a, b) => b.sentAt.localeCompare(a.sentAt)).slice(0, max);
}

export function unreadCount(list: InboxAlert[]): number {
  return list.filter((entry) => !entry.read).length;
}

export function markAllRead(list: InboxAlert[]): InboxAlert[] {
  return list.map((entry) => ({ ...entry, read: true }));
}

function safeUrl(value: unknown): string {
  if (typeof value !== "string") return INBOX_URL;
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  if (value === SITE || value.startsWith(`${SITE}/`)) return value;
  return INBOX_URL;
}

export function alertFromPayload(payload: unknown, receivedAt: string): InboxAlert | null {
  if (!payload || typeof payload !== "object") return null;
  const data = payload as Record<string, unknown>;
  const { title, body, id } = data;
  if (typeof title !== "string" || !title || typeof body !== "string" || !body || typeof id !== "string" || !id) {
    return null;
  }
  return {
    id,
    title,
    body,
    url: safeUrl(data.url),
    sentAt: typeof data.sent_at === "string" && data.sent_at ? data.sent_at : receivedAt,
    read: false,
  };
}
