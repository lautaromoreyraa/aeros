import { describe, expect, it } from "vitest";
import { type InboxAlert, addAlert, alertFromPayload, markAllRead, unreadCount } from "../../util/alertInbox";

const alert = (id: string, sentAt: string, read = false): InboxAlert => ({
  id,
  title: "Posible incendio cerca",
  body: `Aviso ${id}`,
  url: "/#inbox",
  sentAt,
  read,
});

const hour = (h: number) => `2026-12-02T${String(h).padStart(2, "0")}:00:00Z`;

const without = (value: Record<string, unknown>, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));

const payload = {
  title: "Posible incendio cerca",
  body: "El satélite GOES-19 ve calor cerca de Resistencia.",
  url: "https://aer-os.health/#inbox",
  tag: "aeros-fire",
  id: "alert-1",
  sent_at: "2026-12-02T15:30:00+00:00",
};

describe("addAlert", () => {
  it("puts the newest first, whatever order they arrive in", () => {
    const list = addAlert(addAlert([], alert("noon", hour(12))), alert("morning", hour(9)));
    expect(list.map((a) => a.id)).toEqual(["noon", "morning"]);
    const later = addAlert(list, alert("evening", hour(18)));
    expect(later.map((a) => a.id)).toEqual(["evening", "noon", "morning"]);
  });

  it("does not keep a second entry of the same alert", () => {
    const list = addAlert([alert("a", hour(10))], alert("a", hour(10)));
    expect(list.filter((a) => a.id === "a")).toHaveLength(1);
    expect(list).toHaveLength(1);
  });

  it("keeps at most 50 by default and drops the oldest", () => {
    let list: InboxAlert[] = [];
    for (let minute = 0; minute < 50; minute += 1) {
      list = addAlert(list, alert(`m${minute}`, `2026-12-02T10:${String(minute).padStart(2, "0")}:00Z`));
    }
    expect(list).toHaveLength(50);
    const full = addAlert(list, alert("new", hour(12)));
    expect(full).toHaveLength(50);
    expect(full[0]?.id).toBe("new");
    expect(full.some((a) => a.id === "m0")).toBe(false);
    expect(full.some((a) => a.id === "m1")).toBe(true);
  });

  it("honours a smaller limit", () => {
    const list = [alert("b", hour(10)), alert("a", hour(9))];
    expect(addAlert(list, alert("c", hour(11)), 2).map((a) => a.id)).toEqual(["c", "b"]);
    expect(addAlert(list, alert("old", hour(8)), 2).map((a) => a.id)).toEqual(["b", "a"]);
  });

  it("returns a new list and leaves the given one alone", () => {
    const list = Object.freeze([alert("a", hour(9))]) as InboxAlert[];
    const copy = structuredClone(list);
    const next = addAlert(list, alert("b", hour(10)));
    expect(next).not.toBe(list);
    expect(list).toEqual(copy);
  });
});

describe("unreadCount and markAllRead", () => {
  it("counts the unread ones", () => {
    expect(unreadCount([])).toBe(0);
    expect(unreadCount([alert("a", hour(9)), alert("b", hour(10), true), alert("c", hour(11))])).toBe(2);
  });

  it("marks every alert read in a new list", () => {
    const list = [alert("a", hour(9)), alert("b", hour(10), true)];
    const copy = structuredClone(list);
    const read = markAllRead(list);
    expect(read).not.toBe(list);
    expect(read.every((a) => a.read)).toBe(true);
    expect(read.map((a) => a.id)).toEqual(["a", "b"]);
    expect(list).toEqual(copy);
    expect(unreadCount(read)).toBe(0);
  });
});

describe("alertFromPayload", () => {
  const RECEIVED = "2026-12-02T15:31:00.000Z";

  it("turns the server payload into an unread alert", () => {
    expect(alertFromPayload(payload, RECEIVED)).toEqual({
      id: "alert-1",
      title: payload.title,
      body: payload.body,
      url: "https://aer-os.health/#inbox",
      sentAt: "2026-12-02T15:30:00+00:00",
      read: false,
    });
  });

  it("uses the time it was received when the payload has no sent_at", () => {
    expect(alertFromPayload(without(payload, "sent_at"), RECEIVED)?.sentAt).toBe(RECEIVED);
  });

  it("accepts a same-origin relative url", () => {
    expect(alertFromPayload({ ...payload, url: "/#inbox" }, RECEIVED)?.url).toBe("/#inbox");
    expect(alertFromPayload({ ...payload, url: "/global?x=1#inbox" }, RECEIVED)?.url).toBe("/global?x=1#inbox");
  });

  it("falls back to the alerts page for a url off the site", () => {
    for (const url of [
      "https://evil.example/#inbox",
      "http://aer-os.health/#inbox",
      "https://aer-os.health.evil.example/#inbox",
      "//evil.example/#inbox",
      "javascript:alert(1)",
      "data:text/html,hi",
      42,
      undefined,
    ]) {
      expect(alertFromPayload({ ...payload, url }, RECEIVED)).toMatchObject({ id: "alert-1", url: "/#inbox" });
    }
  });

  it("rejects a payload without a title, a body or an id", () => {
    for (const field of ["title", "body", "id"] as const) {
      expect(alertFromPayload(without(payload, field), RECEIVED)).toBeNull();
      expect(alertFromPayload({ ...payload, [field]: 7 }, RECEIVED)).toBeNull();
    }
  });

  it("rejects anything that is not an object", () => {
    for (const value of [null, undefined, "alert", 5, [payload]]) {
      expect(alertFromPayload(value, RECEIVED)).toBeNull();
    }
  });
});
