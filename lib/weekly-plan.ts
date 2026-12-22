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

export type WeeklyPlannedLike = { plannedDate?: string; mealSlot?: string; name?: string };

export function mealsForWeek<T extends WeeklyPlannedLike>(meals: T[], startKey: string) {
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
export function dedupeWeeklyMeals<T extends WeeklyPlannedLike>(meals: T[]): T[] {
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

// ─── Portion sizing ───────────────────────────────────────────────────
// A meal slot has a calorie budget. Dividing it between the foods and
// capping each portion is what made plans land far below the user's goal:
// a 550 kcal breakfast built from foods around 60 kcal/100g needs ~900g,
// the cap stopped it at 300g, and the shortfall was never recovered.
// allocateSlotGrams divides the budget, then hands any leftover calories
// to the foods that still have room, so the slot gets as close to its
// budget as the portion limits allow.

export type PortionFood = { caloriesPer100g: number };

export function allocateSlotGrams(
  foods: PortionFood[],
  shares: number[],
  targetCalories: number,
  minGrams: number,
  maxGrams: number,
): number[] {
  const count = foods.length;
  if (count === 0) return [];

  const kcalPerGram = foods.map(food => Math.max(0, Number(food.caloriesPer100g) || 0) / 100);
  const grams = foods.map((_, i) => {
    const share = Number(shares[i]) || 0;
    if (kcalPerGram[i] <= 0) return minGrams;
    const raw = (targetCalories * share) / kcalPerGram[i];
    return Math.min(Math.max(raw, minGrams), maxGrams);
  });

  // Hand the shortfall to foods with headroom until the budget is met or
  // every portion is at its cap.
  for (let pass = 0; pass < 8; pass++) {
    const achieved = grams.reduce((sum, g, i) => sum + g * kcalPerGram[i], 0);
    const deficit = targetCalories - achieved;
    if (deficit <= Math.max(1, targetCalories * 0.01)) break;

    const headroomCalories = grams.map((g, i) =>
      kcalPerGram[i] > 0 ? Math.max(0, maxGrams - g) * kcalPerGram[i] : 0,
    );
    const totalHeadroom = headroomCalories.reduce((sum, value) => sum + value, 0);
    if (totalHeadroom <= 0) break;

    const toAdd = Math.min(deficit, totalHeadroom);
    foods.forEach((_, i) => {
      if (headroomCalories[i] <= 0) return;
      const extra = (toAdd * headroomCalories[i]) / totalHeadroom / kcalPerGram[i];
      grams[i] = Math.min(maxGrams, grams[i] + extra);
    });
  }

  return grams.map(g => Math.min(maxGrams, Math.max(minGrams, Math.round(g / 5) * 5)));
}

/**
 * Keys for every meal slot that already has something logged as eaten, as
 * "date|slotlabel" (e.g. "2026-12-22|breakfast"). A plan must never put a
 * meal back into a slot the user has already eaten that day, which is how
 * breakfast, lunch and snack reappeared after being logged.
 */
export function eatenSlotKeys(
  history: Record<string, { type?: string; eaten?: boolean }[]> | null | undefined,
): Set<string> {
  const keys = new Set<string>();
  Object.entries(history || {}).forEach(([date, meals]) => {
    (meals || []).forEach(meal => {
      if (!meal || !meal.eaten) return;
      const label = String(meal.type || "").trim().toLowerCase();
      if (!label) return;
      keys.add(`${date}|${label}`);
    });
  });
  return keys;
}

/**
 * Remove planned meals that sit in a slot the user has already eaten that day.
 * Keeps a plan and the day's log from showing the same meal twice.
 */
export function dropEatenSlots<T extends { plannedDate?: string; mealSlot?: string }>(
  planned: T[],
  history: Record<string, { type?: string; eaten?: boolean }[]> | null | undefined,
): T[] {
  const eaten = eatenSlotKeys(history);
  if (eaten.size === 0) return planned;
  return planned.filter(meal =>
    !eaten.has(`${meal.plannedDate || ""}|${String(meal.mealSlot || "").trim().toLowerCase()}`));
}

/**
 * Collapse a day's log when the same planned meal was logged more than once.
 * Meals logged from a plan carry their slot label as the type ("Breakfast"),
 * and a plan only ever holds one row per food per slot, so two of those with
 * the same name on the same day are a double log, not a second helping. The
 * newest one is kept because it carries the current plan's portions.
 */
export function dedupeLoggedMeals<
  T extends { type?: string; name?: string; calories?: number; time?: string },
>(history: Record<string, T[]> | null | undefined): Record<string, T[]> {
  const slotLabels = new Set(["breakfast", "lunch", "dinner", "snack"]);
  const result: Record<string, T[]> = {};
  Object.entries(history || {}).forEach(([date, meals]) => {
    const seen = new Map<string, number>();
    (meals || []).forEach((meal, index) => {
      const label = String(meal?.type || "").trim().toLowerCase();
      if (!slotLabels.has(label)) return;
      seen.set(`${label}|${String(meal.name || "").trim().toLowerCase()}`, index);
    });
    result[date] = (meals || []).filter((meal, index) => {
      const label = String(meal?.type || "").trim().toLowerCase();
      if (!slotLabels.has(label)) return true;
      const key = `${label}|${String(meal.name || "").trim().toLowerCase()}`;
      return seen.get(key) === index;
    });
  });
  return result;
}
