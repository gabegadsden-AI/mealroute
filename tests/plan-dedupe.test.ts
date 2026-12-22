import { describe, expect, it } from "vitest";
import { dedupeLoggedMeals, dedupePlanMeals, dedupeWeeklyMeals, dropEatenSlots, eatenSlotKeys, mealsForWeek, sanitizeSlots } from "../lib/weekly-plan";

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

describe("eatenSlotKeys", () => {
  const history = {
    "2026-12-22": [
      { type: "Breakfast", eaten: true },
      { type: "Lunch", eaten: true },
      { type: "Snack", eaten: false },
    ],
    "2026-12-21": [{ type: "Dinner", eaten: true }],
  };

  it("keys every slot already eaten, by date and slot", () => {
    const keys = eatenSlotKeys(history);
    expect(keys.has("2026-12-22|breakfast")).toBe(true);
    expect(keys.has("2026-12-22|lunch")).toBe(true);
    expect(keys.has("2026-12-21|dinner")).toBe(true);
  });

  it("ignores meals that are not marked eaten", () => {
    expect(eatenSlotKeys(history).has("2026-12-22|snack")).toBe(false);
  });

  it("does not treat the same slot on another day as eaten", () => {
    expect(eatenSlotKeys(history).has("2026-12-23|breakfast")).toBe(false);
  });

  it("is empty for a missing or empty history", () => {
    expect(eatenSlotKeys(null).size).toBe(0);
    expect(eatenSlotKeys({}).size).toBe(0);
    expect(eatenSlotKeys({ "2026-12-22": [] }).size).toBe(0);
  });
});

describe("accepting a plan into a day that already has eaten meals", () => {
  // Mirrors handleAcceptPlan: skip incoming meals for eaten slots and drop any
  // stale planned rows already sitting in those slots.
  const eaten = eatenSlotKeys({
    "2026-12-22": [
      { type: "Breakfast", eaten: true },
      { type: "Lunch", eaten: true },
      { type: "Snack", eaten: true },
    ],
  });
  const slotKey = (date?: string, slot?: string) => `${date}|${slot}`;
  const incoming = [
    { plannedDate: "2026-12-22", mealSlot: "breakfast", name: "Oats" },
    { plannedDate: "2026-12-22", mealSlot: "lunch", name: "Chicken" },
    { plannedDate: "2026-12-22", mealSlot: "snack", name: "Apple" },
    { plannedDate: "2026-12-22", mealSlot: "dinner", name: "Salmon" },
  ];

  it("only plans the meal that has not been eaten yet", () => {
    const toSave = incoming.filter(meal => !eaten.has(slotKey(meal.plannedDate, meal.mealSlot)));
    expect(toSave.map(meal => meal.name)).toEqual(["Salmon"]);
  });

  it("removes stale planned rows for eaten slots as well", () => {
    const existing = [
      { plannedDate: "2026-12-22", mealSlot: "breakfast", name: "Oats" },
      { plannedDate: "2026-12-22", mealSlot: "dinner", name: "Salmon" },
    ];
    const incomingSlots = new Set(incoming.map(meal => slotKey(meal.plannedDate, meal.mealSlot)));
    const untouched = existing.filter(meal =>
      !eaten.has(slotKey(meal.plannedDate, meal.mealSlot)) && !incomingSlots.has(slotKey(meal.plannedDate, meal.mealSlot)));
    expect(untouched).toHaveLength(0);
  });

  it("still plans every slot on a day with nothing logged", () => {
    const toSave = incoming.filter(meal => !eaten.has(slotKey("2026-12-23", meal.mealSlot)));
    expect(toSave).toHaveLength(4);
  });
});

describe("dropEatenSlots", () => {
  const history = { "2026-12-22": [{ type: "Breakfast", eaten: true }, { type: "Dinner", eaten: false }] };
  const planned = [
    { plannedDate: "2026-12-22", mealSlot: "breakfast", name: "Oats" },
    { plannedDate: "2026-12-22", mealSlot: "dinner", name: "Salmon" },
    { plannedDate: "2026-12-23", mealSlot: "breakfast", name: "Oats" },
  ];

  it("drops planned meals from a slot already eaten that day", () => {
    expect(dropEatenSlots(planned, history).map(m => `${m.plannedDate}|${m.mealSlot}`))
      .toEqual(["2026-12-22|dinner", "2026-12-23|breakfast"]);
  });

  it("keeps the slot when the logged meal was not eaten", () => {
    expect(dropEatenSlots(planned, history).some(m => m.mealSlot === "dinner")).toBe(true);
  });

  it("leaves the plan untouched when nothing has been eaten", () => {
    expect(dropEatenSlots(planned, {})).toHaveLength(3);
    expect(dropEatenSlots(planned, null)).toHaveLength(3);
  });

  it("keeps planned meals that have no date or slot", () => {
    const loose = [{ plannedDate: undefined, mealSlot: undefined, name: "Soup" }];
    expect(dropEatenSlots(loose, history)).toHaveLength(1);
  });
});

describe("dedupeLoggedMeals", () => {
  const day = (type: string, name: string, calories: number) => ({ type, name, calories });

  it("keeps one entry when the same planned meal was logged twice", () => {
    const history = { "2026-12-22": [
      day("Breakfast", "Oatmeal", 113),
      day("Breakfast", "Egg whites", 43),
      day("Breakfast", "Oatmeal", 185),
    ] };
    const out = dedupeLoggedMeals(history)["2026-12-22"];
    expect(out.map(m => m.name)).toEqual(["Egg whites", "Oatmeal"]);
  });

  it("keeps the newest copy, which carries the current plan's portion", () => {
    const history = { "2026-12-22": [day("Lunch", "Tuna wrap", 99), day("Lunch", "Tuna wrap", 430)] };
    expect(dedupeLoggedMeals(history)["2026-12-22"]).toEqual([day("Lunch", "Tuna wrap", 430)]);
  });

  it("leaves manually logged and recipe meals alone", () => {
    const history = { "2026-12-22": [
      day("Logged meal", "Coffee", 5),
      day("Logged meal", "Coffee", 5),
      day("Recipe", "Chilli", 600),
      day("Recipe", "Chilli", 600),
    ] };
    expect(dedupeLoggedMeals(history)["2026-12-22"]).toHaveLength(4);
  });

  it("keeps the same food in different slots and on different days", () => {
    const history = {
      "2026-12-22": [day("Breakfast", "Banana", 100), day("Snack", "Banana", 100)],
      "2026-12-23": [day("Breakfast", "Banana", 100)],
    };
    const out = dedupeLoggedMeals(history);
    expect(out["2026-12-22"]).toHaveLength(2);
    expect(out["2026-12-23"]).toHaveLength(1);
  });

  it("handles a missing history", () => {
    expect(dedupeLoggedMeals(null)).toEqual({});
    expect(dedupeLoggedMeals({ "2026-12-22": [] })["2026-12-22"]).toEqual([]);
  });
});
