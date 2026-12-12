import { describe, it, expect, vi } from "vitest";
import os from "os";
import path from "path";
import fs from "fs";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const {
  createPrinterDirectory, normalizeMac, parseArpTable, followAliases, isUnreachableError,
} = require("../electron/printerDirectory.js");

const MAC = "00:11:62:aa:bb:0c";

describe("parseArpTable", () => {
  it("reads Windows arp -a", () => {
    const t = `
Interface: 192.168.1.20 --- 0x5
  Internet Address      Physical Address      Type
  192.168.1.1           a0-b1-c2-d3-e4-f5     dynamic
  192.168.1.105         00-11-62-aa-bb-0c     dynamic
  192.168.1.255         ff-ff-ff-ff-ff-ff     static`;
    expect(parseArpTable(t)).toEqual([
      { ip: "192.168.1.1",   mac: "a0:b1:c2:d3:e4:f5" },
      { ip: "192.168.1.105", mac: MAC },
    ]);
  });
  it("reads macOS / Linux arp -a (short octets)", () => {
    const t = `? (192.168.1.105) at 0:11:62:aa:bb:c on en0 ifscope [ethernet]
? (192.168.1.9) at (incomplete) on en0 ifscope [ethernet]
? (10.0.0.7) at 00:11:62:aa:bb:0c [ether] on eth0`;
    expect(parseArpTable(t)).toEqual([
      { ip: "192.168.1.105", mac: MAC },
      { ip: "10.0.0.7",      mac: MAC },
    ]);
  });
});

describe("helpers", () => {
  it("normalizeMac", () => {
    expect(normalizeMac("00-11-62-AA-BB-0C")).toBe(MAC);
    expect(normalizeMac("ff:ff:ff:ff:ff:ff")).toBe("");
    expect(normalizeMac("nope")).toBe("");
  });
  it("followAliases handles chains and loops", () => {
    expect(followAliases({ a: "b", b: "c" }, "a")).toBe("c");
    expect(followAliases({ a: "b", b: "a" }, "a")).toBe("a");
  });
  it("isUnreachableError", () => {
    expect(isUnreachableError("connect ECONNREFUSED 192.168.1.5:9100")).toBe(true);
    expect(isUnreachableError("TCP timeout — check printer IP")).toBe(true);
    expect(isUnreachableError("Printer returned failure")).toBe(false);
  });
});

// Simulated network: arp table + which IPs answer on 9100
function fakeNet() {
  const net = { arp: {}, open: new Set() };
  const arpText = () => Object.entries(net.arp).map(([ip, mac]) => `  ${ip}   ${mac.replace(/:/g, "-")}   dynamic`).join("\n");
  return {
    net,
    readArp:   vi.fn(async () => arpText()),
    probe9100: vi.fn(async () => [...net.open]),
    subnets:   async () => ["192.168.1"],
  };
}

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pdir-")), "printer-directory.json");
}

describe("createPrinterDirectory — printer moves after DHCP change", () => {
  it("learns MAC, finds printer at new IP, remembers the move across restarts", async () => {
    const f = fakeNet();
    const file = tmpFile();
    f.net.arp["192.168.1.105"] = MAC; f.net.open.add("192.168.1.105");

    const dir = createPrinterDirectory({ file, ...f, log: () => {} });
    await dir.learn("192.168.1.105");
    expect(dir.macFor("192.168.1.105")).toBe(MAC);

    // Power cut: printer now at .108
    delete f.net.arp["192.168.1.105"]; f.net.open.clear();
    f.net.arp["192.168.1.108"] = MAC; f.net.open.add("192.168.1.108");

    expect(await dir.rediscover("192.168.1.105")).toBe("192.168.1.108");
    expect(dir.resolve("192.168.1.105")).toBe("192.168.1.108");

    // App restart: directory reloads from disk
    const dir2 = createPrinterDirectory({ file, ...f, log: () => {} });
    expect(dir2.resolve("192.168.1.105")).toBe("192.168.1.108");

    // Moves again: .108 → .111; old .105 alias follows
    delete f.net.arp["192.168.1.108"]; f.net.open.clear();
    f.net.arp["192.168.1.111"] = MAC; f.net.open.add("192.168.1.111");
    expect(await dir2.rediscover("192.168.1.105")).toBe("192.168.1.111");
    expect(dir2.resolve("192.168.1.105")).toBe("192.168.1.111");
    expect(dir2.resolve("192.168.1.108")).toBe("192.168.1.111");
  });

  it("unknown printer (MAC never learnt) → no scan, null", async () => {
    const f = fakeNet();
    const dir = createPrinterDirectory({ ...f, log: () => {} });
    expect(await dir.rediscover("192.168.1.50")).toBeNull();
    expect(f.probe9100).not.toHaveBeenCalled();
  });

  it("printer switched off → null, and no rescan for 30 s (cooldown)", async () => {
    const f = fakeNet();
    let t = 1_000_000;
    f.net.arp["192.168.1.105"] = MAC;
    const dir = createPrinterDirectory({ ...f, now: () => t, log: () => {} });
    await dir.learn("192.168.1.105");

    delete f.net.arp["192.168.1.105"];
    expect(await dir.rediscover("192.168.1.105")).toBeNull();
    expect(await dir.rediscover("192.168.1.105")).toBeNull();
    expect(f.probe9100).toHaveBeenCalledTimes(1);

    t += 31_000;
    f.net.arp["192.168.1.120"] = MAC; f.net.open.add("192.168.1.120");
    expect(await dir.rediscover("192.168.1.105")).toBe("192.168.1.120");
  });

  it("many failed prints at once → one network scan", async () => {
    const f = fakeNet();
    f.net.arp["192.168.1.105"] = MAC;
    const dir = createPrinterDirectory({ ...f, log: () => {} });
    await dir.learn("192.168.1.105");
    delete f.net.arp["192.168.1.105"];
    f.net.arp["192.168.1.108"] = MAC; f.net.open.add("192.168.1.108");
    const r = await Promise.all([1, 2, 3].map(() => dir.rediscover("192.168.1.105")));
    expect(r).toEqual(["192.168.1.108", "192.168.1.108", "192.168.1.108"]);
    expect(f.probe9100).toHaveBeenCalledTimes(1);
  });

  it("two printers swap IPs → re-learning keeps each MAC at its true IP", async () => {
    const f = fakeNet();
    const M2 = "00:11:62:aa:bb:99";
    f.net.arp = { "192.168.1.10": MAC, "192.168.1.11": M2 };
    const dir = createPrinterDirectory({ ...f, log: () => {} });
    await dir.learn("192.168.1.10"); await dir.learn("192.168.1.11");

    // Router swaps them
    f.net.arp = { "192.168.1.10": M2, "192.168.1.11": MAC };
    await dir.learn("192.168.1.10");
    await dir.learn("192.168.1.11");
    expect(dir.macFor("192.168.1.10")).toBe(M2);
    expect(dir.macFor("192.168.1.11")).toBe(MAC);
  });
});
