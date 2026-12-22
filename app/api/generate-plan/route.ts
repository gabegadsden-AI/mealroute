import { createClient } from "../../../lib/supabase/server";
import { computeEntitlement, SCHEMA_LAG_STATUS } from "../../../lib/entitlements";
import { sanitizeSlots, dedupePlanMeals, allocateSlotGrams } from "../../../lib/weekly-plan";

type GeneratePlanRequest = {
  days?: number;
  startDate?: string;
};

type PlanMeal = {
  date: string;
  slot: "breakfast" | "lunch" | "dinner" | "snack";
  foodName: string;
  grams: number;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
};

type GeneratedPlan = {
  meals: PlanMeal[];
  dailyTotals: { date: string; calories: number; protein: number; carbs: number; fat: number }[];
};

const round1 = (value: number) => Math.round((value + Number.EPSILON) * 10) / 10;

// Calorie distribution across meal slots
const SLOT_CALORIE_SHARE: Record<string, number> = {
  breakfast: 0.25,
  lunch: 0.30,
  dinner: 0.30,
  snack: 0.15,
};

const SLOT_MIN_GRAMS: Record<string, number> = {
  breakfast: 30,
  lunch: 50,
  dinner: 50,
  snack: 20,
};

// Upper bound per food. These were tight enough that meals built from
// ordinary whole foods (yoghurt, rice, chicken, vegetables) could not reach
// their calorie budget, so a 2,200 kcal goal produced ~1,200 kcal days.
const SLOT_MAX_GRAMS: Record<string, number> = {
  breakfast: 600,
  lunch: 700,
  dinner: 700,
  snack: 400,
};

const SLOT_LABELS: Record<string, string> = {
  breakfast: "Breakfast",
  lunch: "Lunch",
  dinner: "Dinner",
  snack: "Snack",
};

// Default calorie goal used when the user hasn't set one during onboarding.
const DEFAULT_CALORIE_GOAL = 2000;

// ─── Plan variation logic ─────────────────────────────────────────────
// Instead of dumping every food into every day, we rotate through the
// foods assigned to each slot so consecutive days look different.
//
//   1 food  → same every day (no choice)
//   2 foods → alternate (A, B, A, B, ...)
//   3 foods → 2 per day, rotating the pair (AB, BC, CA, AB, ...)
//   4+ foods → 2 per day, rotating the pair (AB, CD, AC, BD, ...)
//
// The slot's total calorie budget stays the same regardless of which
// foods are picked, so daily calorie totals stay consistent.

type Food = {
  name: string;
  caloriesPer100g: number;
  proteinPer100g: number;
  carbsPer100g: number;
  fatPer100g: number;
};

function pickFoodsForDay(slotFoods: Food[], dayIdx: number): { food: Food; share: number }[] {
  const count = slotFoods.length;
  if (count === 0) return [];
  if (count === 1) return [{ food: slotFoods[0], share: 1 }];

  // Rotate the running order so each day leads with a different food, then
  // weight the lead food heavier. Every day therefore looks different while
  // the slot's calorie budget stays exactly the same (shares always sum to 1).
  const ordered = slotFoods.map((_, i) => slotFoods[(i + dayIdx) % count]);
  const weights = ordered.map((_, i) => (i === 0 ? 2 : 1));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);

  return ordered.map((food, i) => ({ food, share: weights[i] / totalWeight }));
}



export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    const { data: authData, error: authError } = await supabase.auth.getUser();
    if (authError || !authData.user) {
      return Response.json({ error: "Sign in to generate a meal plan." }, { status: 401 });
    }
    const userId = authData.user.id;

    const body = (await request.json()) as GeneratePlanRequest;
    const startDate = body.startDate && /^\d{4}-\d{2}-\d{2}$/.test(body.startDate)
      ? body.startDate
      : new Date().toISOString().slice(0, 10);

    // Load user profile (including subscription state for the plan-length gate)
    let { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("calorie_goal,protein_goal_g,carbs_goal_g,fat_goal_g,primary_goal,suggested_calorie_goal,diet_type,allergies,trial_ends_at,subscription_status,current_period_end,is_grandfathered")
      .eq("user_id", userId)
      .single();

    if (profileError || !profile) {
      // Schema lag (subscription columns not migrated yet): retry without
      // them; entitlements then run in permissive mode.
      const retry = await supabase
        .from("profiles")
        .select("calorie_goal,protein_goal_g,carbs_goal_g,fat_goal_g,primary_goal,suggested_calorie_goal,diet_type,allergies")
        .eq("user_id", userId)
        .maybeSingle();
      if (retry.error || !retry.data) {
        return Response.json({ error: "Complete onboarding first so we know your calorie target." }, { status: 400 });
      }
      profile = { ...retry.data, subscription_status: SCHEMA_LAG_STATUS } as NonNullable<typeof profile>;
    }

    // Plan length gate: free plans cap at 3 days, Pro unlocks the full week.
    const entitlement = computeEntitlement(profile);
    const maxDays = entitlement.maxPlanDays;

    // Load user food preferences (palette)
    const { data: preferences, error: prefError } = await supabase
      .from("food_preferences")
      .select("food_name,calories_per_100g,protein_per_100g,carbs_per_100g,fat_per_100g,fibre_per_100g,category,preferred_slots")
      .eq("user_id", userId)
      .order("created_at", { ascending: true });

    if (prefError) throw prefError;

    if (!preferences || preferences.length < 1) {
      return Response.json({
        error: "Add at least 1 food to your palette first. Go to the Plan tab → My Foods."
      }, { status: 400 });
    }

    const numDays = Math.min(maxDays, Math.max(1, Math.round(Number(body.days) || 3)));

    // Build date list
    const dates: string[] = [];
    const [sy, sm, sd] = startDate.split("-").map(Number);
    for (let i = 0; i < numDays; i++) {
      const d = new Date(sy, sm - 1, sd + i);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      dates.push(`${y}-${m}-${day}`);
    }

    // Dietary restrictions — filter palette foods that conflict with diet type or allergies
    const dietType = (profile as any).diet_type || null;
    const allergies = Array.isArray((profile as any).allergies) ? (profile as any).allergies as string[] : [];

    // Name-keyword checks (categories like "Meat & seafood" mix fish and meat, so names are primary)
    const DIET_MEAT_KEYWORDS = ["chicken", "beef", "pork", "lamb", "steak", "mince", "bacon", "ham", "turkey", "veal", "meat"];
    const DIET_SEAFOOD_KEYWORDS = ["fish", "tuna", "salmon", "cod", "tilapia", "prawn", "shrimp", "seafood"];
    const DIET_ANIMAL_KEYWORDS = [...DIET_MEAT_KEYWORDS, ...DIET_SEAFOOD_KEYWORDS];
    const DIET_BLOCKED_KEYWORDS: Record<string, string[]> = {
      vegetarian: DIET_MEAT_KEYWORDS,
      vegan: DIET_ANIMAL_KEYWORDS,
      pescatarian: DIET_MEAT_KEYWORDS,
      halal: ["pork", "bacon", "ham", "lard", "gelatine", "gelatin"],
      keto: ["rice", "pasta", "bread", "noodle", "flour", "sugar", "oat", "cereal", "potato"],
      low_carb: ["rice", "pasta", "bread", "noodle", "flour", "sugar", "cereal", "potato"],
    };
    const VEGAN_DAIRY_EGG_KEYWORDS = ["milk", "cheese", "yogurt", "yoghurt", "butter", "cream", "egg", "honey", "whey"];
    const ALLERGY_KEYWORDS: Record<string, string[]> = {
      dairy: ["milk", "cheese", "yogurt", "yoghurt", "butter", "cream", "whey"],
      eggs: ["egg", "mayo", "mayonnaise"],
      fish: ["fish", "tuna", "salmon", "cod", "tilapia", "anchov"],
      shellfish: ["shrimp", "prawn", "crab", "lobster", "shellfish", "oyster", "mussel"],
      peanuts: ["peanut"],
      tree_nuts: ["almond", "cashew", "walnut", "pecan", "pistachio", "hazelnut", "macadamia"],
      gluten: ["wheat", "bread", "pasta", "noodle", "flour", "barley", "rye", "oat", "semolina"],
      soy: ["soy", "tofu", "edamame", "miso"],
      sesame: ["sesame", "tahini"],
    };

    function foodConflicts(food: { food_name?: string; category?: string }): string | null {
      const name = String(food.food_name || "").toLowerCase();
      const blockedDietKeywords: string[] = (dietType && DIET_BLOCKED_KEYWORDS[dietType]) || [];
      if (blockedDietKeywords.some(keyword => name.includes(keyword))) return "diet";
      if (dietType === "vegan" && VEGAN_DAIRY_EGG_KEYWORDS.some(keyword => name.includes(keyword))) return "diet";
      for (const allergy of allergies) {
        const keywords: string[] = ALLERGY_KEYWORDS[allergy] || [];
        if (keywords.some(keyword => name.includes(keyword))) return "allergy";
      }
      // Category fallback for foods whose names don't match keywords
      const category = String(food.category || "");
      if ((dietType === "vegetarian" || dietType === "vegan") && category === "Meat & seafood") return "diet";
      if (dietType === "vegan" && category === "Dairy & eggs") return "diet";
      return null;
    }

    const filteredPreferences = (preferences as any[]).filter(food => !foodConflicts(food));
    const skippedConflictFoods = (preferences as any[])
      .filter(food => foodConflicts(food))
      .map(food => String(food.food_name || ""));

    if (filteredPreferences.length < 1) {
      return Response.json({
        error: "All foods in your palette conflict with your dietary preferences. Add more compatible foods to your palette, or review Profile → Dietary preferences.",
      }, { status: 400 });
    }

    // Group foods by their assigned slots — respect the user's choices EXACTLY.
    const foodsBySlot: Record<string, Food[]> = {
      breakfast: [],
      lunch: [],
      dinner: [],
      snack: [],
    };

    let unassignedFoodNames: string[] = [];

    for (const food of filteredPreferences) {
      const foodObj: Food = {
        name: String(food.food_name || ""),
        caloriesPer100g: Number(food.calories_per_100g) || 0,
        proteinPer100g: Number(food.protein_per_100g) || 0,
        carbsPer100g: Number(food.carbs_per_100g) || 0,
        fatPer100g: Number(food.fat_per_100g) || 0,
      };

      const rawSlots = food.preferred_slots;
      // A food with no slot list belongs to every meal. Anything else is
      // sanitised: unknown slot names are dropped and repeated names collapse
      // to one, so a palette row like ["snack","snack"] can no longer put the
      // same food in the same meal twice.
      const slots: string[] = rawSlots === null || rawSlots === undefined
        ? ["breakfast", "lunch", "dinner", "snack"]
        : sanitizeSlots(rawSlots);

      if (slots.length === 0) {
        unassignedFoodNames.push(foodObj.name);
        continue;
      }

      for (const slot of slots) {
        if (!foodsBySlot[slot]) continue;
        // Guard against the same food name appearing twice in one slot
        // (duplicate palette rows from older builds).
        const already = foodsBySlot[slot].some(existing => existing.name.trim().toLowerCase() === foodObj.name.trim().toLowerCase());
        if (!already) foodsBySlot[slot].push(foodObj);
      }
    }

    const totalFoods = Object.values(foodsBySlot).reduce((sum, arr) => sum + arr.length, 0);
    if (totalFoods === 0) {
      return Response.json({
        error: "No foods are assigned to any meal slots yet. Go to My Foods and tap Breakfast, Lunch, Dinner, or Snack for each food."
      }, { status: 400 });
    }

    const emptySlots = ["breakfast", "lunch", "dinner", "snack"].filter(s => foodsBySlot[s].length === 0);

    // Use the user's calorie goal, or fall back to suggested, or default
    const rawCalorieGoal = Number(profile.calorie_goal);
    const rawSuggestedGoal = Number(profile.suggested_calorie_goal);
    const usedDefault = !rawCalorieGoal && !rawSuggestedGoal;
    const calorieGoal = Math.round(rawCalorieGoal || rawSuggestedGoal || DEFAULT_CALORIE_GOAL);

    // Build the plan with day-to-day rotation
    const allMeals: PlanMeal[] = [];

    for (let dayIdx = 0; dayIdx < dates.length; dayIdx++) {
      const date = dates[dayIdx];

      for (const slot of ["breakfast", "lunch", "dinner", "snack"]) {
        const slotFoods = foodsBySlot[slot];
        if (!slotFoods || slotFoods.length === 0) continue;

        // Pick which foods appear on this day, and in what proportion
        const dayFoods = pickFoodsForDay(slotFoods, dayIdx);

        const slotCalories = Math.round(calorieGoal * SLOT_CALORIE_SHARE[slot]);
        const minG = SLOT_MIN_GRAMS[slot] || 30;
        const maxG = SLOT_MAX_GRAMS[slot] || 300;

        // Size every portion against the slot's calorie budget together, so
        // leftover calories from a food that hit its cap go to the foods that
        // still have room instead of being lost.
        const gramsForSlot = allocateSlotGrams(
          dayFoods.map(item => item.food),
          dayFoods.map(item => item.share),
          slotCalories,
          minG,
          maxG,
        );

        for (const [foodIdx, { food }] of dayFoods.entries()) {
          const grams = gramsForSlot[foodIdx];

          const calories = Math.round((food.caloriesPer100g * grams) / 100);
          const protein = round1((food.proteinPer100g * grams) / 100);
          const carbs = round1((food.carbsPer100g * grams) / 100);
          const fat = round1((food.fatPer100g * grams) / 100);

          allMeals.push({
            date,
            slot: slot as "breakfast" | "lunch" | "dinner" | "snack",
            foodName: food.name,
            grams,
            calories,
            protein,
            carbs,
            fat,
          });
        }
      }
    }

    // Final safety net: one row per food per day + slot, so a meal can never
    // list the same food twice and inflate the day's calories.
    const planMeals = dedupePlanMeals(allMeals);

    // Calculate daily totals
    const dailyTotalsMap = new Map<string, { calories: number; protein: number; carbs: number; fat: number }>();
    for (const meal of planMeals) {
      const existing = dailyTotalsMap.get(meal.date) || { calories: 0, protein: 0, carbs: 0, fat: 0 };
      existing.calories += meal.calories;
      existing.protein = round1(existing.protein + meal.protein);
      existing.carbs = round1(existing.carbs + meal.carbs);
      existing.fat = round1(existing.fat + meal.fat);
      dailyTotalsMap.set(meal.date, existing);
    }

    const dailyTotals = Array.from(dailyTotalsMap.entries()).map(([date, totals]) => ({
      date,
      calories: Math.round(totals.calories),
      protein: round1(totals.protein),
      carbs: round1(totals.carbs),
      fat: round1(totals.fat),
    }));

    const result: GeneratedPlan & { warnings?: string[] } = { meals: planMeals, dailyTotals };

    const warnings: string[] = [];
    if (usedDefault) {
      warnings.push(`No calorie goal set in your profile — using a default of ${DEFAULT_CALORIE_GOAL} kcal/day. Go to Profile → Goals to set your personal target for accurate portions.`);
    }
    if (emptySlots.length > 0) {
      warnings.push(`No foods assigned to: ${emptySlots.map(s => SLOT_LABELS[s]).join(", ")}. Those meal slots will be empty in the plan.`);
    }
    if (skippedConflictFoods.length > 0) {
      warnings.push(`${skippedConflictFoods.length} palette food(s) skipped because they conflict with your dietary preferences: ${skippedConflictFoods.join(", ")}.`);
    }
    if (unassignedFoodNames.length > 0) {
      warnings.push(`${unassignedFoodNames.length} food(s) in your palette have no meal assigned and were skipped: ${unassignedFoodNames.join(", ")}.`);
    }
    if (warnings.length > 0) {
      (result as any).warnings = warnings;
    }

    // Log for debugging
    const slotSummary = ["breakfast", "lunch", "dinner", "snack"]
      .map(s => `${s}:${foodsBySlot[s].length}`)
      .join(" ");

    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("[generate-plan] Unhandled error:", error);
    const message = error instanceof Error ? error.message : "Plan generation failed.";
    return Response.json({ error: message }, { status: 500 });
  }
}
