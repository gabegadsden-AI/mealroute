import { describe, expect, it } from "vitest";
import { dedupePlanMeals, dedupeWeeklyMeals, mealsForWeek, sanitizeSlots } from "../lib/weekly-plan";

// Regression: accepting a 5-day plan listed the same food twice in
// breakfast, lunch, dinner and snack. Root cause was a palette row whose
// preferred_slots array repeated a slot name, so the generator pushed the
// food into that slot once per entry. These helpers make repeats impossible.

describe("sanitizeSlots", () => {
  it("collapses a repeated slot name to one entry", () => {
    expect(sanitizeSlots(["snack", "snack"])).toEqual(["snack"]);
  });

  it("keeps every slot once when the whole list is repeated", () => {
    expect(sanitizeSlots(["breakfast", "lunch", "dinner", "snack", "breakfast", "lunch", "dinner", "snack"]))
      .toEqual(["breakfast", "lunch", "dinner", "snack"]);
  });

  it("returns slots in canonical meal order regardless of input order", () => {
    expect(sanitizeSlots(["snack", "breakfast", "dinner"])).toEqual(["breakfast", "dinner", "snack"]);
  });

  it("drops unknown slot names", () => {
    expect(sanitizeSlots(["breakfast", "brunch", 42, null])).toEqual(["breakfast"]);
  });

  it("treats a missing or empty list as no slots", () => {
    expect(sanitizeSlots(null)).toEqual([]);
    expect(sanitizeSlots(undefined)).toEqual([]);
    expect(sanitizeSlots([])).toEqual([]);
  });

  it("accepts a single slot string", () => {
    expect(sanitizeSlots("lunch")).toEqual(["lunch"]);
  });
});

describe("dedupePlanMeals", () => {
  const oats = { date: "2026-12-22", slot: "breakfast", foodName: "Rolled oats", calories: 300 };

  it("keeps one row per food per day and slot", () => {
    const out = dedupePlanMeals([oats, { ...oats }]);
    expect(out).toHaveLength(1);
  });

  it("ignores case and surrounding whitespace in food names", () => {
    const out = dedupePlanMeals([oats, { ...oats, foodName: "  ROLLED OATS " }]);
    expect(out).toHaveLength(1);
  });

  it("keeps the same food in different slots", () => {
    const out = dedupePlanMeals([oats, { ...oats, slot: "lunch" }]);
    expect(out).toHaveLength(2);
  });

  it("keeps the same food on different days", () => {
    const out = dedupePlanMeals([oats, { ...oats, date: "2026-12-23" }]);
    expect(out).toHaveLength(2);
  });

  it("keeps genuinely different foods in one slot", () => {
    const out = dedupePlanMeals([oats, { ...oats, foodName: "Greek yoghurt" }]);
    expect(out).toHaveLength(2);
  });

  it("preserves the first occurrence's numbers", () => {
    const out = dedupePlanMeals([oats, { ...oats, calories: 999 }]);
    expect(out[0].calories).toBe(300);
  });

  it("leaves a clean plan untouched and in order", () => {
    const plan = [
      { date: "2026-12-22", slot: "breakfast", foodName: "Oats" },
      { date: "2026-12-22", slot: "lunch", foodName: "Chicken" },
      { date: "2026-12-23", slot: "breakfast", foodName: "Oats" },
    ];
    expect(dedupePlanMeals(plan)).toEqual(plan);
  });
});

describe("dedupeWeeklyMeals", () => {
  const saved = { plannedDate: "2026-12-22", mealSlot: "dinner" as const, name: "Salmon fillet" };

  it("stops the same food landing twice in a saved slot", () => {
    expect(dedupeWeeklyMeals([saved, { ...saved, id: 2 }])).toHaveLength(1);
  });

  it("keeps different foods in the same slot", () => {
    expect(dedupeWeeklyMeals([saved, { ...saved, name: "Broccoli" }])).toHaveLength(2);
  });

  it("keeps the same food on another day", () => {
    expect(dedupeWeeklyMeals([saved, { ...saved, plannedDate: "2026-12-23" }])).toHaveLength(2);
  });
});

describe("mealsForWeek de-duplication", () => {
  const start = "2026-12-21";
  const base = { plannedDate: "2026-12-22", mealSlot: "breakfast" as const, type: "Planned meal", calories: 300 };

  it("lists a food once per day and slot even when the saved plan holds two rows", () => {
    const week = mealsForWeek(
      [
        { ...base, id: 1, name: "Rolled oats" },
        { ...base, id: 2, name: "Rolled oats" },
        { ...base, id: 3, name: "Greek yoghurt" },
      ],
      start,
    );
    expect(week.map(meal => meal.name)).toEqual(["Rolled oats", "Greek yoghurt"]);
  });

  it("keeps the same food in different slots and different days", () => {
    const week = mealsForWeek(
      [
        { ...base, id: 1, name: "Chicken" },
        { ...base, id: 2, name: "Chicken", mealSlot: "dinner" as const },
        { ...base, id: 3, name: "Chicken", plannedDate: "2026-12-23" },
      ],
      start,
    );
    expect(week).toHaveLength(3);
  });

  it("treats names case-insensitively and ignores surrounding spaces", () => {
    const week = mealsForWeek(
      [
        { ...base, id: 1, name: "Brown Rice" },
        { ...base, id: 2, name: "  brown rice " },
      ],
      start,
    );
    expect(week).toHaveLength(1);
  });

  it("still drops meals outside the requested week", () => {
    const week = mealsForWeek([{ ...base, id: 1, name: "Oats", plannedDate: "2026-12-30" }], start);
    expect(week).toHaveLength(0);
  });
});
