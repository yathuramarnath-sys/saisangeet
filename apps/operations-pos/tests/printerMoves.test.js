import { describe, it, expect, beforeEach } from "vitest";
import { applyPrinterMove, replacePrinterIp, replaceIpInAssignments, printerNameForIp } from "../src/lib/printerMoves";

describe("printerMoves — saved printer IPs follow a move", () => {
  beforeEach(() => localStorage.clear());

  it("updates pos_printers and the label printer, leaves others", () => {
    localStorage.setItem("pos_printers", JSON.stringify([
      { id: 1, name: "Kitchen", ip: "192.168.1.105" },
      { id: 2, name: "Bill",    ip: "192.168.1.106" },
    ]));
    localStorage.setItem("pos_label_printer", JSON.stringify({ ip: "192.168.1.105", winName: "" }));
    expect(printerNameForIp("192.168.1.105")).toBe("Kitchen");
    expect(applyPrinterMove("192.168.1.105", "192.168.1.108")).toBe(2);
    const list = JSON.parse(localStorage.getItem("pos_printers"));
    expect(list.map((p) => p.ip)).toEqual(["192.168.1.108", "192.168.1.106"]);
    expect(JSON.parse(localStorage.getItem("pos_label_printer")).ip).toBe("192.168.1.108");
  });

  it("no-op for same IP / missing data", () => {
    expect(applyPrinterMove("a", "a")).toBe(0);
    expect(replacePrinterIp(null, "a", "b")).toEqual({ list: [], changed: 0 });
  });

  it("updates device assignments + station map", () => {
    const out = replaceIpInAssignments({
      devices: [{ id: 1, ip: "10.0.0.5" }],
      stationMap: { Grill: { id: 1, ip: "10.0.0.5" }, Bar: { id: 2, ip: "10.0.0.6" } },
      other: 1,
    }, "10.0.0.5", "10.0.0.9");
    expect(out.devices[0].ip).toBe("10.0.0.9");
    expect(out.stationMap.Grill.ip).toBe("10.0.0.9");
    expect(out.stationMap.Bar.ip).toBe("10.0.0.6");
    expect(out.other).toBe(1);
  });
});
