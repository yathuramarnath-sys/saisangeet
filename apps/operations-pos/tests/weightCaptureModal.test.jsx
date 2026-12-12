import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, fireEvent, cleanup } from "@testing-library/react";

// Simulated scale: the test pushes readings through `emit`
let emit = null;
vi.mock("../src/lib/weightScale", async (orig) => {
  const real = await orig();
  class FakeReader {
    constructor() { this.onReading = null; }
    async start() { emit = (r) => this.onReading?.(r); }
    async stop() {}
  }
  return { ...real, ScaleReader: FakeReader, getScaleConfig: () => ({}) };
});

import { WeightCaptureModal } from "../src/components/WeightCaptureModal";

describe("WeightCaptureModal (simulated scale)", () => {
  beforeEach(() => { emit = null; });
  afterEach(() => cleanup());

  it("shows live weight + amount and adds on Enter only when stable (KG item)", async () => {
    const onConfirm = vi.fn();
    render(<WeightCaptureModal item={{ name: "Kaju Katli", unit: "KG", price: 800 }} onConfirm={onConfirm} onClose={() => {}} />);
    await act(async () => {});

    act(() => emit({ kg: 0.5, stable: false }));
    expect(screen.getByText("0.500 kg")).toBeTruthy();
    expect(screen.getByText("Moving… wait")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Enter" });
    expect(onConfirm).not.toHaveBeenCalled();

    act(() => emit({ kg: 0.5, stable: true }));
    expect(screen.getByText("₹400.00")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Enter" });
    expect(onConfirm).toHaveBeenCalledWith(0.5);
  });

  it("gram item gets qty in grams; typed weight overrides the scale", async () => {
    const onConfirm = vi.fn();
    render(<WeightCaptureModal item={{ name: "Saffron", unit: "G", price: 2 }} onConfirm={onConfirm} onClose={() => {}} />);
    await act(async () => {});
    act(() => emit({ kg: 0.01, stable: true }));
    fireEvent.change(screen.getByPlaceholderText("e.g. 0.750"), { target: { value: "0.025" } });
    expect(screen.getByText("₹50.00")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Enter" });
    expect(onConfirm).toHaveBeenCalledWith(25);
  });

  it("Esc cancels", async () => {
    const onClose = vi.fn();
    render(<WeightCaptureModal item={{ name: "X", unit: "KG", price: 1 }} onConfirm={() => {}} onClose={onClose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});
