import { describe, it, expect } from "vitest";
import { parseWeightLine, qtyForItem, ScaleReader } from "../src/lib/weightScale";

describe("parseWeightLine — common scale output formats", () => {
  it.each([
    ["ST,GS,+  1.250kg",   1.25,  true ],
    ["US,GS,+  0.480kg",   0.48,  false],
    ["ST,NT,+0001.250kg",  1.25,  true ],
    ["   0.525 kg",        0.525, null ],
    ["W:  1250 g",         1.25,  null ],
    ["\x02  2.000KG\x03",  2,     null ],
    ["+ 0.75",             0.75,  null ],
    ["1,500 kg",           1.5,   null ],
    ["  0.000kg",          0,     null ],
    ["ST,GS,-  0.010kg",  -0.01,  true ],
  ])("%j → %d kg", (line, kg, stable) => {
    const r = parseWeightLine(line);
    expect(r).not.toBeNull();
    expect(r.kg).toBeCloseTo(kg, 3);
    expect(r.stable).toBe(stable);
  });

  it("uses grams when the scale sends no unit and setting says grams", () => {
    expect(parseWeightLine("01250", "g").kg).toBeCloseTo(1.25, 3);
  });

  it.each(["", "   ", "ERR", "OL", "----", "\x02\x03"])("ignores %j", (line) => {
    expect(parseWeightLine(line)).toBeNull();
  });
});

describe("qtyForItem — matches price × qty billing", () => {
  it("KG item → qty in kg", () => expect(qtyForItem({ unit: "KG" }, 1.25)).toBe(1.25));
  it("G item → qty in grams", () => expect(qtyForItem({ unit: "G" }, 1.25)).toBe(1250));
});

describe("ScaleReader frame splitting + stability", () => {
  it("splits chunks on CR/LF, keeps partial lines, uses scale flag", () => {
    const r = new ScaleReader({ unitIfMissing: "kg" });
    const got = [];
    r.onReading = (x) => got.push(x);
    r._ingest("ST,GS,+  1.2");
    r._ingest("50kg\r\nUS,GS,+  1.3");
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ kg: 1.25, stable: true });
    r._ingest("00kg\r\n");
    expect(got[1]).toMatchObject({ kg: 1.3, stable: false });
  });

  it("without a flag, is stable only after the same weight for 600 ms", () => {
    const r = new ScaleReader({ unitIfMissing: "kg" });
    const real = Date.now;
    let now = 1_000_000;
    Date.now = () => now;
    try {
      const got = [];
      r.onReading = (x) => got.push(x.stable);
      r._ingest(" 0.500 kg\n"); now += 300;
      r._ingest(" 0.500 kg\n"); now += 400;
      r._ingest(" 0.501 kg\n");
      r._ingest(" 0.700 kg\n");
      expect(got).toEqual([false, false, true, false]);
    } finally {
      Date.now = real;
    }
  });
});
