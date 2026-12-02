import { type Place, type SubscriptionAnswer, subscriptionRequest } from "../util/subscription";
import { REMEMBERED_PUSH_KEY, base64UrlToBytes, pushKeyUrl, rememberedPush } from "../util/push";
import { sha256Hex, signedJsonPost } from "./signedPost";

export class PushDenied extends Error {}

const SERVICE_WORKER_URL = "/sw.js";

async function serviceError(response: Response): Promise<Error> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === "string") return new Error(`${body.error.charAt(0).toUpperCase()}${body.error.slice(1)}.`);
  } catch {
    return new Error(`The alert service answered ${response.status}.`);
  }
  return new Error(`The alert service answered ${response.status}.`);
}

function readRemembered() {
  try {
    return rememberedPush(window.localStorage.getItem(REMEMBERED_PUSH_KEY));
  } catch {
    return null;
  }
}

function remember(id: string, token: string) {
  try {
    window.localStorage.setItem(REMEMBERED_PUSH_KEY, JSON.stringify({ id, token }));
  } catch {
    return;
  }
}

function forget() {
  try {
    window.localStorage.removeItem(REMEMBERED_PUSH_KEY);
  } catch {
    return;
  }
}

export function hasPushOnThisDevice(): boolean {
  return readRemembered() !== null;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register(SERVICE_WORKER_URL);
  return navigator.serviceWorker.ready;
}

export async function subscribeToPush(api: string, place: Place, language: "es" | "en"): Promise<SubscriptionAnswer> {
  const keyResponse = await fetch(pushKeyUrl(api));
  if (!keyResponse.ok) throw await serviceError(keyResponse);
  const { public_key: publicKey } = (await keyResponse.json()) as { public_key?: unknown };
  if (typeof publicKey !== "string") throw new Error("The alert service did not send its key.");

  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new PushDenied();

  const worker = await registration();
  const existing = await worker.pushManager.getSubscription();
  if (existing) await existing.unsubscribe();
  const subscription = await worker.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: base64UrlToBytes(publicKey) as BufferSource,
  });
  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) throw new Error("The browser gave an incomplete subscription.");

  const body = JSON.stringify(
    subscriptionRequest("push", place, language, undefined, {
      endpoint: json.endpoint,
      keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
    }),
  );
  const response = await fetch(`${api.replace(/\/+$/, "")}/alerts/subscriptions`, await signedJsonPost(body));
  if (!response.ok) {
    await subscription.unsubscribe().catch(() => false);
    throw await serviceError(response);
  }
  const answer = (await response.json()) as SubscriptionAnswer;
  if (answer.token) remember(answer.id, answer.token);
  return answer;
}

export async function unsubscribeFromPush(api: string): Promise<void> {
  const saved = readRemembered();
  if (saved) {
    const url = `${api.replace(/\/+$/, "")}/alerts/subscriptions/${encodeURIComponent(saved.id)}?token=${encodeURIComponent(saved.token)}`;
    const response = await fetch(url, { method: "DELETE", headers: { "x-amz-content-sha256": await sha256Hex("") } });
    if (!response.ok && response.status !== 404) throw await serviceError(response);
  }
  const worker = await navigator.serviceWorker.getRegistration();
  const subscription = await worker?.pushManager.getSubscription();
  await subscription?.unsubscribe();
  forget();
}
