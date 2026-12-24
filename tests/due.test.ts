import { describe, expect, it } from "vitest";
import { DEFAULT_DUE, dueInput, dueMinutes } from "@/components/crm/DueChooser";

describe("when a task is due", () => {
  it("starts half an hour from now", () => {
    expect(DEFAULT_DUE).toEqual({ kind: "in", minutes: 30 });
    expect(dueInput(DEFAULT_DUE)).toEqual({ inMinutes: 30 });
  });
  it("takes minutes or hours typed by hand", () => {
    expect(dueMinutes({ kind: "custom", amount: "45", unit: "min" })).toBe(45);
    expect(dueMinutes({ kind: "custom", amount: "3", unit: "hour" })).toBe(180);
    expect(dueMinutes({ kind: "custom", amount: "1.5", unit: "hour" })).toBe(90);
    expect(dueMinutes({ kind: "custom", amount: "1,5", unit: "hour" })).toBe(90);
  });
  it("refuses nothing, zero, words and more than two weeks", () => {
    for (const amount of ["", "0", "-5", "abc"]) expect(dueInput({ kind: "custom", amount, unit: "min" })).toBeNull();
    expect(dueInput({ kind: "custom", amount: "400", unit: "hour" })).toBeNull();
    expect(dueInput({ kind: "custom", amount: "336", unit: "hour" })).toEqual({ inMinutes: 336 * 60 });
  });
  it("passes a day and a time as they are", () => {
    expect(dueInput({ kind: "at", day: "2026-12-22", time: "10:00" })).toEqual({ day: "2026-12-22", time: "10:00" });
    expect(dueInput({ kind: "at", day: "2026-12-22", time: "" })).toBeNull();
  });
});
