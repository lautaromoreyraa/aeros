import { describe, expect, it } from "vitest";
import {
  DIVERGING,
  EMBER,
  luminance,
  ratioScale,
  readableTextOn,
  sampleRamp,
  sqrtScale,
  toCss,
} from "../../util/colorRamp";

describe("sampleRamp", () => {
  it("returns the end stops at 0 and 1 and clamps outside", () => {
    expect(sampleRamp(EMBER, 0)).toEqual(EMBER[0]);
    expect(sampleRamp(EMBER, 1)).toEqual(EMBER[6]);
    expect(sampleRamp(EMBER, -3)).toEqual(EMBER[0]);
    expect(sampleRamp(EMBER, 7)).toEqual(EMBER[6]);
    expect(sampleRamp(EMBER, Number.NaN)).toEqual(EMBER[0]);
  });

  it("interpolates between neighbouring stops", () => {
    expect(sampleRamp([[0, 0, 0], [100, 200, 50]], 0.5)).toEqual([50, 100, 25]);
  });


  it("goes from white to dark orange, so more fire always reads darker and warmer", () => {
    expect(EMBER[0]).toEqual([255, 255, 255]);
    const steps = Array.from({ length: 31 }, (_, i) => luminance(sampleRamp(EMBER, i / 30)));
    for (let i = 1; i < steps.length; i++) expect(steps[i]!).toBeLessThan(steps[i - 1]!);
    const [r, g, b] = EMBER[EMBER.length - 1]!;
    expect(r).toBeGreaterThan(g * 2);
    expect(g).toBeGreaterThan(b * 4);
  });

  it("keeps every ember stop at 3:1 or more on the black dashboard, as graphics need", () => {
    for (const stop of EMBER) expect((luminance(stop) + 0.05) / 0.05).toBeGreaterThanOrEqual(3);
  });
});

describe("scales", () => {
  it("compresses skewed counts with a square root", () => {
    expect(sqrtScale(25, 100)).toBe(0.5);
    expect(sqrtScale(0, 100)).toBe(0);
    expect(sqrtScale(10, 0)).toBe(0);
    expect(sqrtScale(500, 100)).toBe(1);
  });

  it("puts half and double the usual at the same distance from neutral", () => {
    expect(ratioScale(1)).toBe(0.5);
    expect(0.5 - ratioScale(0.5)).toBeCloseTo(ratioScale(2) - 0.5, 12);
    expect(ratioScale(16)).toBe(1);
    expect(ratioScale(0)).toBe(0);
    expect(ratioScale(null)).toBe(0.5);
  });

  it("has a neutral grey in the middle of the diverging ramp", () => {
    const [r, g, b] = sampleRamp(DIVERGING, 0.5);
    expect(r).toBe(g);
    expect(g).toBe(b);
  });

});

describe("labels on swatches", () => {
  it("uses black on the white end and white on the dark orange end", () => {
    expect(readableTextOn(EMBER[0]!)).toBe("#000");
    expect(readableTextOn(EMBER[6]!)).toBe("#fff");
  });

  it("formats CSS colours", () => {
    expect(toCss([1, 2, 3])).toBe("rgb(1 2 3)");
    expect(toCss([1, 2, 3], 0.5)).toBe("rgb(1 2 3 / 0.5)");
  });
});
