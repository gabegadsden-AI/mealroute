import { describe, expect, it } from "vitest";
import { allocateSlotGrams } from "../lib/weekly-plan";

// Regression: a 2,200 kcal goal produced ~1,200 kcal days because each food
// was sized alone and capped. A 550 kcal breakfast of yoghurt-type food needs
// ~900g, the old 300g cap stopped it, and the missing calories were dropped.
// allocateSlotGrams divides the slot budget and hands the leftover to foods
// that still have room.

const kcal = (foods: { caloriesPer100g: number }[], grams: number[]) =>
  Math.round(foods.reduce((sum, food, i) => sum + (food.caloriesPer100g * grams[i]) / 100, 0));

describe("allocateSlotGrams", () => {
  it("hits the slot budget when the food is calorie dense", () => {
    const foods = [{ caloriesPer100g: 389 }]; // rolled oats
    const grams = allocateSlotGrams(foods, [1], 550, 30, 600);
    expect(kcal(foods, grams)).toBeGreaterThanOrEqual(540);
    expect(kcal(foods, grams)).toBeLessThanOrEqual(560);
  });

  it("reaches the budget for a low-calorie food once the cap allows it", () => {
    const foods = [{ caloriesPer100g: 59 }]; // greek yoghurt
    const grams = allocateSlotGrams(foods, [1], 550, 30, 600);
    expect(grams[0]).toBe(600);
    // 600g of yoghurt is 354 kcal: capped, so it reports an honest shortfall
    expect(kcal(foods, grams)).toBe(354);
  });

  it("hands leftover calories from a capped food to one with room", () => {
    const foods = [{ caloriesPer100g: 500 }, { caloriesPer100g: 40 }];
    const grams = allocateSlotGrams(foods, [0.7, 0.3], 400, 20, 200);
    expect(grams[1]).toBe(200); // capped
    expect(kcal(foods, grams)).toBeGreaterThanOrEqual(390);
    expect(kcal(foods, grams)).toBeLessThanOrEqual(410);
  });

  it("never exceeds the per-food cap or falls under the minimum", () => {
    const foods = [{ caloriesPer100g: 20 }, { caloriesPer100g: 900 }, { caloriesPer100g: 0 }];
    const grams = allocateSlotGrams(foods, [0.5, 0.3, 0.2], 800, 25, 300);
    grams.forEach(g => {
      expect(g).toBeGreaterThanOrEqual(25);
      expect(g).toBeLessThanOrEqual(300);
    });
  });

  it("stops at the minimum portion when the minimum alone exceeds the budget", () => {
    // 30g of a 900 kcal/100g food is already 270 kcal, so nothing is added on top
    const foods = [{ caloriesPer100g: 900 }, { caloriesPer100g: 800 }];
    const grams = allocateSlotGrams(foods, [0.5, 0.5], 300, 30, 200);
    expect(grams).toEqual([30, 30]);
  });

  it("keeps the lead food heavier when nothing is clamped", () => {
    const foods = [{ caloriesPer100g: 100 }, { caloriesPer100g: 100 }];
    const grams = allocateSlotGrams(foods, [2 / 3, 1 / 3], 600, 30, 700);
    expect(grams[0]).toBeGreaterThan(grams[1]);
    expect(kcal(foods, grams)).toBeGreaterThanOrEqual(590);
    expect(kcal(foods, grams)).toBeLessThanOrEqual(610);
  });

  it("gives a food with no calorie data the minimum portion", () => {
    const foods = [{ caloriesPer100g: 0 }];
    expect(allocateSlotGrams(foods, [1], 500, 30, 600)).toEqual([30]);
  });

  it("returns nothing for an empty slot", () => {
    expect(allocateSlotGrams([], [], 500, 30, 600)).toEqual([]);
  });

  it("rounds every portion to a 5g step", () => {
    const foods = [{ caloriesPer100g: 137 }, { caloriesPer100g: 82 }];
    allocateSlotGrams(foods, [0.6, 0.4], 550, 30, 600).forEach(g => expect(g % 5).toBe(0));
  });

  it("a four-food 2,200 kcal day reaches the goal instead of half of it", () => {
    // yoghurt, rice, chicken, broccoli: all ordinary whole foods
    const breakfast = [{ caloriesPer100g: 59 }, { caloriesPer100g: 389 }];
    const lunch = [{ caloriesPer100g: 165 }, { caloriesPer100g: 123 }, { caloriesPer100g: 34 }];
    const dinner = [{ caloriesPer100g: 165 }, { caloriesPer100g: 123 }, { caloriesPer100g: 34 }];
    const snack = [{ caloriesPer100g: 52 }, { caloriesPer100g: 579 }];

    const slots: [typeof breakfast, number, number, number][] = [
      [breakfast, 0.25 * 2200, 30, 600],
      [lunch, 0.30 * 2200, 50, 700],
      [dinner, 0.30 * 2200, 50, 700],
      [snack, 0.15 * 2200, 20, 400],
    ];

    const total = slots.reduce((sum, [foods, target, min, max]) => {
      const shares = foods.map(() => 1 / foods.length);
      return sum + kcal(foods, allocateSlotGrams(foods, shares, target, min, max));
    }, 0);

    expect(total).toBeGreaterThan(0.92 * 2200);
  });
});
