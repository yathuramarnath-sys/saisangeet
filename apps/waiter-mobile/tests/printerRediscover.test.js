import { describe, it, expect, vi, beforeEach } from "vitest";
import { withPrinterRediscovery, updateSavedPrinterIp, askPosForPrinterIp } from "../src/lib/printerRediscover";

const okJson = (obj) => ({ ok: true, json: async () => obj });

describe("Captain printing survives printer IP change", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("captain_local_server_ip", "192.168.1.20");
    localStorage.setItem("captain_printers", JSON.stringify([{ name: "Kitchen", ip: "192.168.1.105" }]));
  });

  it("print fails → asks POS → saves new IP → retries and succeeds", async () => {
    const send = vi.fn(async (ip) => (ip === "192.168.1.108" ? { ok: true } : { ok: false, error: "ECONNREFUSED" }));
    const fetchFn = vi.fn(async () => okJson({ ip: "192.168.1.108" }));
    const moved = vi.fn();
    window.addEventListener("dinex:printer-moved", moved);

    const r = await withPrinterRediscovery(send, { fetchFn })("192.168.1.105", "DATA");

    expect(r.ok).toBe(true);
    expect(send.mock.calls.map((c) => c[0])).toEqual(["192.168.1.105", "192.168.1.108"]);
    expect(fetchFn.mock.calls[0][0]).toBe("http://192.168.1.20:4001/printers/resolve?ip=192.168.1.105&find=1");
    expect(JSON.parse(localStorage.getItem("captain_printers"))[0].ip).toBe("192.168.1.108");
    expect(moved).toHaveBeenCalled();
    window.removeEventListener("dinex:printer-moved", moved);
  });

  it("success first time → POS not asked", async () => {
    const fetchFn = vi.fn();
    const r = await withPrinterRediscovery(async () => ({ ok: true }), { fetchFn })("192.168.1.105", "D");
    expect(r.ok).toBe(true);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("POS not running / same IP → original failure returned, nothing saved", async () => {
    const send = vi.fn(async () => ({ ok: false, error: "timeout" }));
    const down = vi.fn(async () => { throw new Error("offline"); });
    expect((await withPrinterRediscovery(send, { fetchFn: down })("192.168.1.105", "D")).ok).toBe(false);
    const same = vi.fn(async () => okJson({ ip: "192.168.1.105" }));
    expect(await askPosForPrinterIp("192.168.1.105", { fetchFn: same })).toBeNull();
    expect(JSON.parse(localStorage.getItem("captain_printers"))[0].ip).toBe("192.168.1.105");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("no POS IP saved → returns null without calling fetch", async () => {
    localStorage.removeItem("captain_local_server_ip");
    const fetchFn = vi.fn();
    expect(await askPosForPrinterIp("1.2.3.4", { fetchFn })).toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("updateSavedPrinterIp updates both captain and pos lists", () => {
    localStorage.setItem("pos_printers", JSON.stringify([{ ip: "192.168.1.105" }, { ip: "x" }]));
    expect(updateSavedPrinterIp("192.168.1.105", "192.168.1.9")).toBe(2);
  });
});
