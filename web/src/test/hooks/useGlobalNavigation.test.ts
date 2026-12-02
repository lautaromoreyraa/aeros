import { describe, expect, it } from "vitest";
import { nextViewInfo } from "../../hooks/useGlobalNavigation";

describe("nextViewInfo", () => {
  it("keeps the same object while panning does not change the resolution or the cell count", () => {
    const previous = { resolution: 3, visibleCount: 120 };
    const panned = { resolution: 3, visibleCount: 120, longitude: -60, latitude: -24, zoom: 5.1 };
    expect(nextViewInfo(previous, panned)).toBe(previous);
  });

  it("returns a new view when the resolution or the cell count changes", () => {
    const previous = { resolution: 3, visibleCount: 120 };
    expect(nextViewInfo(previous, { resolution: 4, visibleCount: 120 })).toEqual({ resolution: 4, visibleCount: 120 });
    expect(nextViewInfo(previous, { resolution: 3, visibleCount: 98 })).toEqual({ resolution: 3, visibleCount: 98 });
  });

  it("stores only the resolution and the count, not the camera", () => {
    const view = { resolution: 2, visibleCount: 40, longitude: 10, latitude: 20, zoom: 3 };
    expect(nextViewInfo(null, view)).toEqual({ resolution: 2, visibleCount: 40 });
  });
});
