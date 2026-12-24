import { describe, expect, it } from "vitest";
import { joinCars, splitCars } from "@/lib/crm/cars";

describe("a meeting's car numbers", () => {
  it("keeps several cars in the one field, and reads an older single one as it was", () => {
    expect(joinCars(["12-345-67", " 89 012 34 "])).toBe("12-345-67, 89 012 34");
    expect(splitCars("12-345-67, 89 012 34")).toEqual(["12-345-67", "89 012 34"]);
    expect(splitCars("12-345-67")).toEqual(["12-345-67"]);
    expect(splitCars(null)).toEqual([]);
  });
  it("drops empty fields and the same car twice; nothing left is no car", () => {
    expect(joinCars(["", "12-345-67", "7654321"])).toBe("12-345-67, 7654321");
    expect(joinCars(["12-345-67", "12 345 67"])).toBe("12-345-67");
    expect(joinCars(["", " "])).toBeNull();
  });
  it("refuses what is not a car number, and more than six", () => {
    expect(joinCars(["12-345-67,89-012-34"])).toBe("12-345-67, 89-012-34"); // a comma separates
    expect(() => joinCars(["12/345"])).toThrow(/לא תקין/);
    expect(() => joinCars(["1", "2", "3", "4", "5", "6", "7"].map((n) => n + "1"))).toThrow(/עד 6/);
  });
});
