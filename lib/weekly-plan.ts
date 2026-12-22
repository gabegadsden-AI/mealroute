export const mealSlots = ["breakfast", "lunch", "dinner", "snack"] as const;

export type MealSlot = (typeof mealSlots)[number];

export const mealSlotLabels: Record<MealSlot, string> = {
  breakfast: "Breakfast",
  lunch: "Lunch",
  dinner: "Dinner",
  snack: "Snack",
};

export type WeeklyPlannedMeal = {
  plannedDate?: string;
  mealSlot?: MealSlot;
};

export function isDateKey(value: unknown): value is string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return false;
  const [year, month, day] = String(value).split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

export function normalizeMealSlot(value: unknown): MealSlot | undefined {
  return mealSlots.includes(value as MealSlot) ? value as MealSlot : undefined;
}

function dateFromKey(key: string) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function dateKey(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function weekStartKey(dateOrKey: Date | string = new Date()) {
  const date = typeof dateOrKey === "string" ? dateFromKey(dateOrKey) : new Date(dateOrKey);
  const daysSinceMonday = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - daysSinceMonday);
  return dateKey(date);
}

export function shiftDateKey(key: string, days: number) {
  const date = dateFromKey(key);
  date.setDate(date.getDate() + days);
  return dateKey(date);
}

export function weekDateKeys(startKey: string) {
  return Array.from({ length: 7 }, (_, index) => shiftDateKey(startKey, index));
}

export function mealsForWeek<T extends WeeklyPlannedMeal & { name?: string }>(meals: T[], startKey: string) {
  const dates = new Set(weekDateKeys(startKey));
  const inWeek = meals.filter(meal => meal.plannedDate && dates.has(meal.plannedDate));
  // Plans saved before the duplicate-food fix can still hold two rows for the
  // same food in one slot. Always present them once so the week view, the day
  // totals and the grocery list agree.
  return dedupeWeeklyMeals(inWeek);
}

// ─── Plan de-duplication ──────────────────────────────────────────────
// A food can be assigned to the same meal slot more than once (older
// palette rows stored repeated slot names). That pushed the food into the
// slot once per entry, so breakfast/lunch/dinner/snack each listed the
// same food twice and the daily calories drifted. These helpers keep one
// entry per slot and one entry per food within a slot.

/** Keep valid meal slots only, in canonical order, with no repeats. */
export function sanitizeSlots(value: unknown): MealSlot[] {
  const raw = Array.isArray(value) ? value : value === null || value === undefined ? [] : [value];
  const picked = new Set(raw.map(item => normalizeMealSlot(item)).filter(Boolean) as MealSlot[]);
  return mealSlots.filter(slot => picked.has(slot));
}

export type DedupablePlanMeal = {
  date?: string;
  slot?: string;
  foodName?: string;
  calories?: number;
  protein?: number;
  carbs?: number;
  fat?: number;
  grams?: number;
};

/**
 * Collapse meals that describe the same food in the same day + slot.
 * Keeps the first occurrence so the plan never lists a food twice.
 */
export function dedupePlanMeals<T extends DedupablePlanMeal>(meals: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const meal of meals) {
    const key = [
      String(meal.date || ""),
      String(meal.slot || ""),
      String(meal.foodName || "").trim().toLowerCase(),
    ].join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(meal);
  }
  return out;
}

/**
 * Collapse weekly-plan meals that describe the same food on the same day in
 * the same slot. Keeps the first occurrence, so accepting a plan twice (or
 * accepting a plan that overlaps one already saved) cannot list a food twice.
 */
export function dedupeWeeklyMeals<T extends WeeklyPlannedMeal & { name?: string }>(meals: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const meal of meals) {
    // Only a dated, slotted meal can be a duplicate. Unscheduled items are
    // left exactly as the user left them.
    if (!meal.plannedDate || !meal.mealSlot) {
      out.push(meal);
      continue;
    }
    const key = [
      String(meal.plannedDate || ""),
      String(meal.mealSlot || ""),
      String(meal.name || "").trim().toLowerCase(),
    ].join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(meal);
  }
  return out;
}
