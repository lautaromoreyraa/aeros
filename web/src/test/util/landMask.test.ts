import { describe, expect, it } from "vitest";
import { isLand } from "../../util/landMask";

describe("isLand", () => {
  it("finds land on every inhabited continent", () => {
    expect(isLand(-25, -60)).toBe(true);
    expect(isLand(40, -4)).toBe(true);
    expect(isLand(36, 138)).toBe(true);
    expect(isLand(0, 22)).toBe(true);
    expect(isLand(-25, 134)).toBe(true);
    expect(isLand(40, -100)).toBe(true);
  });

  it("finds water in the open oceans", () => {
    expect(isLand(0, -140)).toBe(false);
    expect(isLand(-25, -30)).toBe(false);
    expect(isLand(-20, 80)).toBe(false);
  });

  it("drops the polar caps where no fire is mapped", () => {
    expect(isLand(-75, 0)).toBe(false);
    expect(isLand(88, 0)).toBe(false);
  });

  it("wraps longitudes past the antimeridian onto the same mask", () => {
    expect(isLand(-25, -60 + 360)).toBe(isLand(-25, -60));
    expect(isLand(36, 138 - 360)).toBe(isLand(36, 138));
  });

  it("keeps the southern coasts in place, where a dropped character once shifted every bit", () => {
    expect(isLand(-45.4, -68.7)).toBe(true);
    expect(isLand(-42, 146.5)).toBe(true);
    expect(isLand(-30, 25)).toBe(true);
    expect(isLand(-43.5, 171)).toBe(true);
    expect(isLand(-38.5, -56.5)).toBe(false);
    expect(isLand(-46, -64)).toBe(false);
    expect(isLand(-35, -56.5)).toBe(false);
  });
});
