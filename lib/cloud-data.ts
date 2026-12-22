import type { SupabaseClient } from "@supabase/supabase-js";
import { dedupeLoggedMeals, dropEatenSlots, isDateKey, normalizeMealSlot, type MealSlot } from "./weekly-plan";

export type CloudMeal = {
  id: number;
  type: string;
  name: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  time: string;
  eaten: boolean;
  locked?: boolean;
  color: string;
  ingredients?: CloudMealIngredient[];
  plannedDate?: string;
  mealSlot?: MealSlot;
};

export type CloudMealIngredient = {
  name: string;
  amountGrams: number;
  calories?: number;
  protein?: number;
  carbs?: number;
  fat?: number;
  fibre?: number;
};

export type CloudMealHistory = Record<string, CloudMeal[]>;

export type CloudSavedProduct = {
  id: string;
  productName: string;
  energyValue: number;
  energyUnit: "kcal" | "kJ";
  carbs: number;
  protein: number;
  fat: number;
  fibre: number;
  updatedAt: number;
};

function numberValue(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function optionalNumberValue(value: unknown): number | undefined {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : undefined;
}

/**
 * Normalise a database date value to a "YYYY-MM-DD" key.
 * Handles three scenarios:
 *   1. Already a date key string ("2026-08-26") → returned as-is
 *   2. An ISO timestamp string ("2026-08-26T00:00:00.000Z") → truncated to date
 *   3. A Date object → formatted with local components
 * Returns null if the value can't be parsed.
 */
function toDateKey(value: unknown): string | null {
  if (value == null) return null;
  const str: string = String(value);
  // Already a date key?
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const [y, m, d] = str.split("-").map(Number);
    const date = new Date(y, m - 1, d);
    if (date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d) return str;
  }
  // ISO timestamp? Extract the date portion.
  const match = str.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  // Date object?
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, "0");
    const d = String(value.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  return null;
}

function totalsFor(meals: CloudMeal[]) {
  return meals.filter(meal => meal.eaten).reduce((totals, meal) => ({
    calories: totals.calories + meal.calories,
    protein: totals.protein + meal.protein,
    carbs: totals.carbs + meal.carbs,
    fat: totals.fat + meal.fat,
    meals: totals.meals + 1,
  }), { calories: 0, protein: 0, carbs: 0, fat: 0, meals: 0 });
}

function normalizeMealIngredients(raw: unknown): CloudMealIngredient[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item: any) => ({
      name: String(item?.name || "").replace(/\s+/g, " ").trim().slice(0, 160),
      amountGrams: numberValue(item?.amountGrams),
      calories: optionalNumberValue(item?.calories),
      protein: optionalNumberValue(item?.protein),
      carbs: optionalNumberValue(item?.carbs),
      fat: optionalNumberValue(item?.fat),
      fibre: optionalNumberValue(item?.fibre),
    }))
    .filter(item => item.name && item.amountGrams > 0 && item.amountGrams <= 5000);
}

/** Keep one planned meal per day + slot + food, preserving the first row. */
function dedupePlanned(meals: CloudMeal[]): CloudMeal[] {
  const seen = new Set<string>();
  const out: CloudMeal[] = [];
  for (const meal of meals) {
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

export async function loadCloudState(supabase: SupabaseClient, userId: string) {
  const [mealsResult, productsResult] = await Promise.all([
    supabase
      .from("meal_entries")
      .select("client_key,client_id,entry_kind,meal_date,meal_slot,meal_type,name,calories,protein,carbs,fat,meal_time,eaten,locked,color,ingredients")
      .eq("user_id", userId)
      .order("created_at", { ascending: true }),
    supabase
      .from("saved_packaged_products")
      .select("product_key,product_name,energy_value,energy_unit,carbs,protein,fat,fibre,updated_at")
      .eq("user_id", userId)
      .order("updated_at", { ascending: false }),
  ]);

  if (mealsResult.error) throw mealsResult.error;
  if (productsResult.error) throw productsResult.error;

  const days: CloudMealHistory = {};
  const plannedRows: CloudMeal[] = [];

  (mealsResult.data || []).forEach(row => {
    const dateKey = toDateKey(row.meal_date);
    const meal: CloudMeal = {
      id: numberValue(row.client_id),
      type: String(row.meal_type || "Logged meal"),
      name: String(row.name || "Meal"),
      calories: numberValue(row.calories),
      protein: numberValue(row.protein),
      carbs: numberValue(row.carbs),
      fat: numberValue(row.fat),
      time: String(row.meal_time || ""),
      eaten: Boolean(row.eaten),
      locked: row.locked ? true : undefined,
      color: String(row.color || "salmon"),
      ingredients: normalizeMealIngredients(row.ingredients),
      plannedDate: row.entry_kind === "planned" ? (dateKey || undefined) : undefined,
      mealSlot: row.entry_kind === "planned" ? normalizeMealSlot(row.meal_slot) : undefined,
    };
    if (row.entry_kind === "planned") {
      plannedRows.push(meal);
      return;
    }
    if (!dateKey) return; // skip rows with unparseable dates
    days[dateKey] = [...(days[dateKey] || []), meal];
  });

  // A meal the user already logged as eaten must not also sit in the plan for
  // the same day and slot: that is what made breakfast, lunch and snack appear
  // twice. Drop those planned rows on load and delete them, so the state heals
  // on every device without the user removing each item by hand.
  const openPlannedRows = dropEatenSlots(plannedRows, days);

  // The same planned meal can be logged twice (a double tap, or logging it
  // again after a plan re-added it). Show one, and delete the extras.
  const loggedDays = dedupeLoggedMeals(days);
  const droppedLogKeys = new Set<string>();
  Object.entries(days).forEach(([date, meals]) => {
    const kept = new Set(loggedDays[date] || []);
    meals.forEach(meal => { if (!kept.has(meal)) droppedLogKeys.add(`daily:${date}:${meal.id}`); });
  });

  // A plan saved before the duplicate-food fix can hold two rows for the same
  // food in the same slot. Show it once, and delete the extra rows so the
  // duplicate never comes back on the next launch or on another device.
  const planned = dedupePlanned(openPlannedRows);
  if (planned.length < plannedRows.length || droppedLogKeys.size) {
    const keepKeys = new Set(planned.map(meal => `planned:${meal.id}`));
    const staleKeys = (mealsResult.data || [])
      .filter(row => row.entry_kind === "planned")
      .map(row => String(row.client_key || ""))
      .filter(key => key && !keepKeys.has(key));
    if (staleKeys.length) {
      try {
        await supabase
          .from("meal_entries")
          .delete()
          .eq("user_id", userId)
          .eq("entry_kind", "planned")
          .in("client_key", staleKeys);
      } catch {
        // Display stays correct even when the cleanup write fails.
      }
    }
    if (droppedLogKeys.size) {
      try {
        await supabase
          .from("meal_entries")
          .delete()
          .eq("user_id", userId)
          .eq("entry_kind", "daily")
          .in("client_key", [...droppedLogKeys]);
      } catch {
        // Display stays correct even when the cleanup write fails.
      }
    }
  }

  const savedProducts: CloudSavedProduct[] = (productsResult.data || []).map(row => ({
    id: String(row.product_key),
    productName: String(row.product_name),
    energyValue: numberValue(row.energy_value),
    energyUnit: row.energy_unit === "kJ" ? "kJ" : "kcal",
    carbs: numberValue(row.carbs),
    protein: numberValue(row.protein),
    fat: numberValue(row.fat),
    fibre: numberValue(row.fibre),
    updatedAt: new Date(row.updated_at).getTime(),
  }));

  return { days: loggedDays, planned, savedProducts };
}

export async function syncCloudMeals(
  supabase: SupabaseClient,
  userId: string,
  days: CloudMealHistory,
  planned: CloudMeal[],
) {
  const mealRows = [
    ...Object.entries(days).flatMap(([date, meals]) => meals.map(meal => ({
      user_id: userId,
      client_key: `daily:${date}:${meal.id}`,
      client_id: meal.id,
      entry_kind: "daily",
      meal_date: date,
      meal_type: meal.type,
      name: meal.name,
      calories: meal.calories,
      protein: meal.protein,
      carbs: meal.carbs,
      fat: meal.fat,
      meal_time: meal.time,
      eaten: meal.eaten,
      locked: Boolean(meal.locked),
      color: meal.color,
      ingredients: normalizeMealIngredients(meal.ingredients),
      meal_slot: null,
    }))),
    ...planned.map(meal => ({
      user_id: userId,
      client_key: `planned:${meal.id}`,
      client_id: meal.id,
      entry_kind: "planned",
      meal_date: meal.plannedDate || null,
      meal_slot: meal.mealSlot || null,
      meal_type: meal.type,
      name: meal.name,
      calories: meal.calories,
      protein: meal.protein,
      carbs: meal.carbs,
      fat: meal.fat,
      meal_time: meal.time,
      eaten: meal.eaten,
      locked: Boolean(meal.locked),
      color: meal.color,
      ingredients: normalizeMealIngredients(meal.ingredients),
    })),
  ];

  if (mealRows.length) {
    const { error } = await supabase
      .from("meal_entries")
      .upsert(mealRows, { onConflict: "user_id,client_key" });
    if (error) throw error;
  }

  const activePlannedKeys = new Set(planned.map(meal => `planned:${meal.id}`));
  const { data: storedPlanned, error: plannedReadError } = await supabase
    .from("meal_entries")
    .select("client_key")
    .eq("user_id", userId)
    .eq("entry_kind", "planned");
  if (plannedReadError) throw plannedReadError;
  const stalePlannedKeys = (storedPlanned || [])
    .map(row => String(row.client_key || ""))
    .filter(key => key && !activePlannedKeys.has(key));
  if (stalePlannedKeys.length) {
    const { error } = await supabase
      .from("meal_entries")
      .delete()
      .eq("user_id", userId)
      .eq("entry_kind", "planned")
      .in("client_key", stalePlannedKeys);
    if (error) throw error;
  }

  const totalRows = Object.entries(days).map(([date, meals]) => {
    const totals = totalsFor(meals);
    return {
      user_id: userId,
      total_date: date,
      calories: totals.calories,
      protein: totals.protein,
      carbs: totals.carbs,
      fat: totals.fat,
      meals_logged: totals.meals,
    };
  });

  if (totalRows.length) {
    const { error } = await supabase
      .from("daily_nutrition_totals")
      .upsert(totalRows, { onConflict: "user_id,total_date" });
    if (error) throw error;
  }
}

export async function syncCloudProducts(
  supabase: SupabaseClient,
  userId: string,
  products: CloudSavedProduct[],
) {
  if (!products.length) return;
  const rows = products.map(product => ({
    user_id: userId,
    product_key: product.id,
    product_name: product.productName,
    energy_value: product.energyValue,
    energy_unit: product.energyUnit,
    carbs: product.carbs,
    protein: product.protein,
    fat: product.fat,
    fibre: product.fibre,
    updated_at: new Date(product.updatedAt).toISOString(),
  }));
  const { error } = await supabase
    .from("saved_packaged_products")
    .upsert(rows, { onConflict: "user_id,product_key" });
  if (error) throw error;
}

export async function setLocalImportStatus(
  supabase: SupabaseClient,
  userId: string,
  status: "imported" | "skipped",
) {
  const { error } = await supabase
    .from("profiles")
    .update({
      local_import_status: status,
      local_imported_at: status === "imported" ? new Date().toISOString() : null,
    })
    .eq("user_id", userId);
  if (error) throw error;
}
