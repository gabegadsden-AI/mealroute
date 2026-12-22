"use client";
import { Progress } from "./components/Progress";
import { Today } from "./components/Today";
import { Plan } from "./components/Plan";
import { Grocery } from "./components/Grocery";
import { Modal } from "./components/Modal";
import { Brand, profileInitials } from "./components/ProfileEditors";
import ProfileCompletionBanner from "./components/ProfileCompletionBanner";

import LegalFooter from "./components/LegalFooter";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  loadCloudState,
  setLocalImportStatus,
  syncCloudMeals,
  syncCloudProducts,
} from "../lib/cloud-data";
import {
  activityLabels,
  cmToImperial,
  goalLabels,
  suggestedCalories,
  type Activity,
  type Goal,
} from "../lib/calorie-goal";
import {
  macroCalories,
  macroPercentages,
  suggestedMacroTargets,
  type MacroTargets,
} from "../lib/macro-targets";
import {
  calculateManualNutrition,
  customFoodKey,
  loadRecentFoods,
  packagedProductFood,
  saveRecentFood,
  type ManualFoodItem,
} from "../lib/manual-food";
import {
  createCustomGroceryItem,
  deleteCustomGroceryItem,
  reconcilePlannedGroceryItems,
  setGroceryItemChecked,
  sortGroceryItems,
  type GroceryCategory,
  type GroceryItem,
  type GroceryUnit,
  type PlannedIngredient,
} from "../lib/grocery-list";
import { profileSelect, legacyProfileSelect, type MealRouteProfile } from "../lib/profile";
import { createClient } from "../lib/supabase/client";
import {
  loadWeightLogs,
  removeWeightLog,
  upsertWeightLog,
  weightInUnit,
  weightToKg,
  type WeightLog,
} from "../lib/weight-progress";
import {
  DEFAULT_WATER_GOAL_ML,
  MAX_DAILY_WATER_ML,
  MAX_WATER_GOAL_ML,
  MIN_WATER_GOAL_ML,
  loadWaterDays,
  upsertWaterDay,
  waterDaysByDate,
  type WaterDay,
} from "../lib/water-tracking";
import {
  isDateKey,
  mealSlotLabels,
  mealSlots,
  mealsForWeek,
  normalizeMealSlot,
  shiftDateKey,
  weekDateKeys,
  weekStartKey,
  sanitizeSlots,
  dedupePlanMeals,
  dedupeLoggedMeals,
  dedupeWeeklyMeals,
  dropEatenSlots,
  eatenSlotKeys,
  type MealSlot,
} from "../lib/weekly-plan";
import {
  loadFoodPreferences,
  addFoodPreference,
  deleteFoodPreference,
  updateFoodPreferenceSlots,
  type FoodPreference,
} from "../lib/food-preferences";
import FoodPalette, { type PaletteFood } from "./components/FoodPalette";
import PlanReview, { type PlanMeal, type GeneratedPlan } from "./components/PlanReview";
import { WeeklySummary } from "./components/WeeklySummary";
import { RecipeCreator } from "./components/RecipeCreator";
import { UpgradePrompt, type UpgradeFeature } from "./components/UpgradePrompt";
import { PlanBanner } from "./components/PlanBanner";
import { computeEntitlement, PRO_PRICE_MONTHLY_USD, PRO_PRICE_ANNUAL_USD, SCHEMA_LAG_STATUS } from "../lib/entitlements";
import { type Recipe } from "../lib/recipes";
import { initAnalytics, identifyUser, resetUser, trackScreenView, trackEvent } from "../lib/analytics";

import {
  localDateKey,
  weekRangeLabel,
  normalizeStoredMeal,
  normalizeStoredIngredients,
  normalizeMealList,
  normalizeStoredHistory,
  userStorageKey,
  readStorageJson,
  persistMealHistory,
  normalizeSavedProducts,
  readLegacyImportData,
  hasLegacyImportData,
  mergeMealLists,
  mergeMealHistory,
  mergeSavedProducts,
  dateFromKey,
  foodEmoji,
  mealTotals,
  numericValue,
  nutritionValue,
  normalizeLabel,
  gramValue,
  normalizeAnalysis,
  rescaleAnalysisToReview,
  SAVED_PRODUCTS_KEY,
  DAILY_MEALS_KEY,
  MEAL_HISTORY_KEY,
  LEGACY_IMPORT_DECISION_KEY,
  GROCERY_WEEK_KEY,
  type Tab,
  type PlanSubView,
  type Meal,
  type LabelNutrition,
  type SavedPackagedProduct,
  type LabelNutritionDraft,
  type AnalysisIngredient,
  type FoodAnalysis,
  type ReviewIngredient,
  type MealReview,
  type MealHistory,
  type StoredMealHistory,
  type LegacyImportData,
  type ProfileGoalUpdate,
  type ProfileMacroUpdate,
  type ProfileDietaryUpdate,
  type ProfileNotificationsUpdate,
  type WeightSaveResult,
} from "../lib/app-utils";
import { preparePhoto, PhotoPrepError, photoErrorMessage } from "../lib/photo-prep";

// ─── Capture-in-flight marker ────────────────────────────────────────
// Android can unload the page while the camera activity is in front. A
// reload wipes the pending file, so the photo silently disappears and the
// scan screen never opens. Recording the intent lets us explain that on
// return instead of doing nothing.
const APP_BOOT_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const PENDING_CAPTURE_KEY = "mealroute.pendingCapture";
const PENDING_CAPTURE_MAX_AGE_MS = 5 * 60 * 1000;

function markCaptureOpen() {
  try {
    window.sessionStorage.setItem(PENDING_CAPTURE_KEY, JSON.stringify({ boot: APP_BOOT_ID, at: Date.now(), left: false }));
  } catch {
    // Private mode / storage disabled — the flow still works without it.
  }
}

// A cancelled camera never unloads the page; a discarded tab does. Flipping
// this flag on pagehide is what separates "the photo was lost" from "the user
// simply backed out", so we never cry wolf.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    try {
      const raw = window.sessionStorage.getItem(PENDING_CAPTURE_KEY);
      if (!raw) return;
      const marker = JSON.parse(raw) as { boot?: string; at?: number; left?: boolean };
      if (marker?.boot !== APP_BOOT_ID) return;
      window.sessionStorage.setItem(PENDING_CAPTURE_KEY, JSON.stringify({ ...marker, left: true }));
    } catch {
      // ignore
    }
  });
}

function clearCaptureMarker() {
  try {
    window.sessionStorage.removeItem(PENDING_CAPTURE_KEY);
  } catch {
    // ignore
  }
}

function readStaleCaptureMarker(): boolean {
  try {
    const raw = window.sessionStorage.getItem(PENDING_CAPTURE_KEY);
    if (!raw) return false;
    window.sessionStorage.removeItem(PENDING_CAPTURE_KEY);
    const marker = JSON.parse(raw) as { boot?: string; at?: number; left?: boolean };
    // Same page load, or a page that never actually unloaded, means the user
    // simply cancelled the camera: stay quiet.
    if (!marker?.boot || marker.boot === APP_BOOT_ID) return false;
    if (!marker.left) return false;
    if (!marker.at || Date.now() - marker.at > PENDING_CAPTURE_MAX_AGE_MS) return false;
    return true;
  } catch {
    return false;
  }
}

const navItems: { id: Tab; label: string; icon: string }[] = [
  { id: "today", label: "Today", icon: "⌂" }, { id: "plan", label: "My Plan", icon: "▦" },
  { id: "grocery", label: "Grocery", icon: "✓" },
  { id: "recipes", label: "Recipes", icon: "🍳" },
  { id: "progress", label: "History", icon: "↗" },
];

export default function Home() {
  const [tab, setTabState] = useState<Tab>("today");
  function setTab(next: Tab) { trackScreenView(next); setTabState(next); }
  const [profile, setProfile] = useState<MealRouteProfile | null>(null);
  const [userId, setUserId] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);
  const [dataReady, setDataReady] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const dataReadyRef = useRef(false);
  const acceptingPlanRef = useRef(false);
  const loggingPlannedRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    dataReadyRef.current = dataReady;
  }, [dataReady]);
  const [mealHistory, setMealHistory] = useState<MealHistory>({});
  const [plannedMeals, setPlannedMeals] = useState<Meal[]>([]);
  const [resumeTick, setResumeTick] = useState(0);

  // A meal already logged as eaten must never show up in the plan for that day.
  // Computed at render so a cached page, a resumed app or a slow sync cannot
  // bring breakfast, lunch or a snack back after it has been eaten.
  const visiblePlannedMeals = useMemo(
    () => dropEatenSlots(plannedMeals, mealHistory),
    [plannedMeals, mealHistory, resumeTick],
  );

  useEffect(() => {
    if (visiblePlannedMeals.length === plannedMeals.length) return;
    setPlannedMeals(visiblePlannedMeals);
    void saveMealState(mealHistory, visiblePlannedMeals, "");
  }, [visiblePlannedMeals, plannedMeals.length, mealHistory]);

  useEffect(() => {
    const clean = dedupeLoggedMeals(mealHistory);
    const before = Object.values(mealHistory).reduce((total, meals) => total + meals.length, 0);
    const after = Object.values(clean).reduce((total, meals) => total + meals.length, 0);
    if (after === before) return;
    setMealHistory(clean);
    void saveMealState(clean, plannedMeals, "");
  }, [mealHistory, plannedMeals]);

  useEffect(() => {
    const recheck = () => { if (!document.hidden) setResumeTick(tick => tick + 1); };
    document.addEventListener("visibilitychange", recheck);
    window.addEventListener("focus", recheck);
    return () => {
      document.removeEventListener("visibilitychange", recheck);
      window.removeEventListener("focus", recheck);
    };
  }, []);
  const [planWeekStart, setPlanWeekStart] = useState("");
  const [groceryWeekStart, setGroceryWeekStart] = useState("");
  const [savedProducts, setSavedProducts] = useState<SavedPackagedProduct[]>([]);
  const [recentFoods, setRecentFoods] = useState<ManualFoodItem[]>([]);
  const [weightLogs, setWeightLogs] = useState<WeightLog[]>([]);
  const [waterHistory, setWaterHistory] = useState<Record<string, WaterDay>>({});
  const [legacyImport, setLegacyImport] = useState<LegacyImportData | null>(null);
  const [importingLegacy, setImportingLegacy] = useState(false);
  const [selectedDate, setSelectedDate] = useState("");
  const [modal, setModal] = useState<null | "water" | "log" | "scan" | "clarify" | "result" | "profile" | "goals" | "macros" | "weight" | "dietary" | "notifications" | "manual" | "barcode" | "previous" | "appendIngredient">(null);
  const [editingMealContext, setEditingMealContext] = useState<{ meal: Meal; date: string } | null>(null);
  const [manualStartMode, setManualStartMode] = useState<"search" | "saved" | "custom">("search");
  const [manualInitialFood, setManualInitialFood] = useState<ManualFoodItem | null>(null);
  const [toast, setToast] = useState("");
  const [upgradeFeature, setUpgradeFeature] = useState<UpgradeFeature | null>(null);
  const [groceryItems, setGroceryItems] = useState<GroceryItem[]>([]);
  const [groceryReady, setGroceryReady] = useState(false);
  const [range, setRange] = useState("Week");
  const [uploadedPhoto, setUploadedPhoto] = useState<string | null>(null);
  const [uploadedData, setUploadedData] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<FoodAnalysis | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisError, setAnalysisError] = useState("");
  const [preparingPhoto, setPreparingPhoto] = useState(false);
  const lastPhotoRef = useRef<File | null>(null);
  const [foodPalette, setFoodPalette] = useState<FoodPreference[]>([]);
  const [planSubView, setPlanSubView] = useState<PlanSubView>("week");
  const [focusPlanDate, setFocusPlanDate] = useState("");
  const [generatingPlan, setGeneratingPlan] = useState(false);
  const [generatedPlan, setGeneratedPlan] = useState<GeneratedPlan | null>(null);
  const [planError, setPlanError] = useState("");
  const [shareUrl, setShareUrl] = useState("");
  const [sharingPlan, setSharingPlan] = useState(false);

  const meals = selectedDate ? mealHistory[selectedDate] || [] : [];
  const totals = mealTotals(meals);
  const consumed = totals.calories;
  const protein = totals.protein;
  const carbs = totals.carbs;
  const fat = totals.fat;
  const micros = totals.micros;
  const water = selectedDate ? waterHistory[selectedDate]?.amount_ml || 0 : 0;
  const waterGoal = Number(profile?.water_goal_ml || DEFAULT_WATER_GOAL_ML);
  const target = Number(profile?.calorie_goal || profile?.suggested_calorie_goal || 1850);
  const previousMeals = useMemo(() => {
    const today = localDateKey();
    const byName = new Map<string, { meal: Meal; date: string; count: number }>();
    Object.keys(mealHistory)
      .sort()
      .reverse()
      .forEach(date => {
        (mealHistory[date] || []).forEach(meal => {
          const key = meal.name.trim().toLowerCase();
          const existing = byName.get(key);
          if (existing) {
            existing.count += 1;
            return;
          }
          byName.set(key, { meal, date, count: 1 });
        });
      });
    return Array.from(byName.values()).slice(0, 30).map(entry => ({
      ...entry.meal,
      emoji: foodEmoji(entry.meal.name, entry.meal.type),
      lastLoggedLabel: entry.date === today ? "today" : dateFromKey(entry.date).toLocaleDateString([], { day: "numeric", month: "short" }),
      timesLogged: entry.count,
    }));
  }, [mealHistory]);
  const suggestedMacros = useMemo(
    () => suggestedMacroTargets(target, profile?.primary_goal || null),
    [target, profile?.primary_goal],
  );
  const macroTargets = useMemo<MacroTargets>(() => {
    if (
      profile?.macro_targets_custom
      && profile.protein_goal_g !== null
      && profile.carbs_goal_g !== null
      && profile.fat_goal_g !== null
      && Number(profile.protein_goal_g) >= 0
      && Number(profile.carbs_goal_g) >= 0
      && Number(profile.fat_goal_g) >= 0
    ) {
      return {
        protein: Number(profile.protein_goal_g),
        carbs: Number(profile.carbs_goal_g),
        fat: Number(profile.fat_goal_g),
      };
    }
    return suggestedMacros;
  }, [profile?.macro_targets_custom, profile?.protein_goal_g, profile?.carbs_goal_g, profile?.fat_goal_g, suggestedMacros]);
  const pct = Math.min(100, Math.round((consumed / target) * 100));

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("upgraded") === "1") {
      notify("Welcome to MealRoute Pro! 🎉 Everything is unlocked.");
      window.history.replaceState({}, "", window.location.pathname);
    } else if (params.get("manage") === "1") {
      window.history.replaceState({}, "", window.location.pathname);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Boot watchdog: the loader must never sit forever with no explanation.
  // If the account hasn't loaded within 20s, or the device goes offline
  // mid-load, surface an actionable screen instead of a static picture.
  useEffect(() => {
    if (dataReady || loadFailed) return;

    const timer = window.setTimeout(() => {
      if (!dataReadyRef.current) setLoadFailed(true);
    }, 20000);

    const onOffline = () => setLoadFailed(true);
    window.addEventListener("offline", onOffline);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("offline", onOffline);
    };
  }, [dataReady, loadFailed]);

  // If Android unloaded the page while the camera was open, the photo is gone
  // and nothing would happen on return. Explain it and offer the two ways out.
  useEffect(() => {
    if (!dataReady) return;
    if (!readStaleCaptureMarker()) return;
    setAnalysis(null);
    setUploadedData(null);
    setUploadedPhoto(null);
    lastPhotoRef.current = null;
    setPreparingPhoto(false);
    setAnalysisError("The camera closed before the photo reached MealRoute, so it wasn't saved. Take the photo again, or choose one from your library.");
    setModal("scan");
  }, [dataReady]);

  useEffect(() => {
    let active = true;

    async function loadAccount() {
      const supabase = createClient();
      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (!active) return;

      if (userError || !userData.user) {
        window.location.replace("/auth/login");
        return;
      }

      let { data, error } = await supabase
        .from("profiles")
        .select(profileSelect)
        .eq("user_id", userData.user.id)
        .maybeSingle();

      if (!active) return;
      if (error) {
        // Schema lag (subscription columns not migrated yet) or a transient
        // failure: retry without the subscription columns so the app still
        // loads. Entitlements fall back to permissive mode in that case.
        const retry = await supabase
          .from("profiles")
          .select(legacyProfileSelect)
          .eq("user_id", userData.user.id)
          .maybeSingle();
        if (!active) return;
        if (retry.error || !retry.data) {
          // Hard failure: show an actionable error screen — never a silent
          // infinite loader.
          notify("Your account could not be loaded. Check your connection and retry.");
          setLoadFailed(true);
          return;
        }
        data = {
          ...retry.data,
          trial_ends_at: null,
          subscription_status: SCHEMA_LAG_STATUS,
          subscription_interval: null,
          current_period_end: null,
          is_grandfathered: null,
        } as typeof data;
      }
      if (!data?.onboarding_completed) {
        window.location.replace("/onboarding");
        return;
      }

      const loadedProfile = data as MealRouteProfile;
      const today = localDateKey();
      const currentPlanWeek = weekStartKey(today);
      const historyCacheKey = userStorageKey(MEAL_HISTORY_KEY, userData.user.id);
      const productsCacheKey = userStorageKey(SAVED_PRODUCTS_KEY, userData.user.id);
      const groceryWeekCacheKey = userStorageKey(GROCERY_WEEK_KEY, userData.user.id);
      let initialGroceryWeek = currentPlanWeek;
      try {
        const storedGroceryWeek = window.localStorage.getItem(groceryWeekCacheKey);
        if (isDateKey(storedGroceryWeek)) initialGroceryWeek = weekStartKey(storedGroceryWeek);
      } catch {
        // The current week remains available when browser storage is unavailable.
      }

      setProfile(loadedProfile);
      setUserId(userData.user.id);
      initAnalytics();
      identifyUser(userData.user.id, { signup_date: userData.user.created_at || "" });
      setSelectedDate(today);
      setPlanWeekStart(currentPlanWeek);
      setGroceryWeekStart(initialGroceryWeek);

      try {
        const cloud = await loadCloudState(supabase, userData.user.id);
        if (!active) return;
        const cloudDays = cloud.days as MealHistory;
        if (!cloudDays[today]) cloudDays[today] = [];
        const cloudPlan = cloud.planned as Meal[];
        const cloudProducts = cloud.savedProducts as SavedPackagedProduct[];
        setMealHistory(cloudDays);
        setPlannedMeals(cloudPlan);
        setSavedProducts(cloudProducts);
        try {
          const accountGrocery = await reconcilePlannedGroceryItems(supabase, userData.user.id, mealsForWeek(cloudPlan, initialGroceryWeek));
          if (!active) return;
          setGroceryItems(accountGrocery);
        } catch {
          if (!active) return;
          notify("Your grocery list could not be loaded. Your meals and plan are still available.");
        } finally {
          if (active) setGroceryReady(true);
        }
        persistMealHistory(cloudDays, cloudPlan, historyCacheKey);
        try {
          window.localStorage.setItem(productsCacheKey, JSON.stringify(cloudProducts));
        } catch {
          // Supabase remains the source of truth when browser storage is unavailable.
        }
      } catch {
        if (!active) return;
        const cachedHistory = normalizeStoredHistory(readStorageJson(historyCacheKey, null));
        const cachedProducts = normalizeSavedProducts(readStorageJson(productsCacheKey, []));
        const cachedDays = cachedHistory?.days || { [today]: [] };
        if (!cachedDays[today]) cachedDays[today] = [];
        setMealHistory(dedupeLoggedMeals(cachedDays));
        // The cached copy can hold meals that were since logged, so heal it too.
        setPlannedMeals(dropEatenSlots(cachedHistory?.planned || [], cachedDays));
        setSavedProducts(cachedProducts);
        setGroceryReady(true);
        notify("Cloud data is temporarily unavailable. Showing this account’s last saved copy.");
      }

      try {
        const cloudWeightLogs = await loadWeightLogs(supabase, userData.user.id);
        if (!active) return;
        setWeightLogs(cloudWeightLogs);
      } catch {
        if (!active) return;
        notify("Weight history could not be loaded. Your meals and targets are still available.");
      }

      try {
        const cloudWaterDays = await loadWaterDays(supabase, userData.user.id);
        if (!active) return;
        setWaterHistory(waterDaysByDate(cloudWaterDays));
      } catch {
        if (!active) return;
        notify("Water history could not be loaded. Your meals and targets are still available.");
      }

      try {
        const cloudRecentFoods = await loadRecentFoods(supabase, userData.user.id);
        if (!active) return;
        setRecentFoods(cloudRecentFoods);
      } catch {
        if (!active) return;
        notify("Recent foods could not be loaded. Food search is still available.");
      }

      try {
        const cloudPalette = await loadFoodPreferences(supabase, userData.user.id);
        if (!active) return;
        setFoodPalette(cloudPalette);
      } catch {
        if (!active) return;
        // Food palette is optional — plan generation will prompt to add foods.
      }

      if (loadedProfile.local_import_status !== "imported") {
        try {
          const legacy = readLegacyImportData();
          const importDecision = window.localStorage.getItem(userStorageKey(LEGACY_IMPORT_DECISION_KEY, userData.user.id));
          if (hasLegacyImportData(legacy) && importDecision !== "skipped") {
            setLegacyImport(legacy);
          }
        } catch {
          notify("MealRoute could not check this browser for older data.");
        }
      }

      if (active) setDataReady(true);
    }

    loadAccount().catch((err) => {
      console.error("[loadAccount] unexpected failure", err);
      setLoadFailed(true);
    });
    return () => {
      active = false;
    };
  }, []);

  async function handleAddPaletteFood(food: Omit<PaletteFood, "id">) {
    const supabase = createClient();
    const { data: userData } = await supabase.auth.getUser();
    if (!userData.user) return;
    const added = await addFoodPreference(supabase, userData.user.id, {
      foodName: food.foodName,
      fdcId: food.fdcId,
      caloriesPer100g: food.caloriesPer100g,
      proteinPer100g: food.proteinPer100g,
      carbsPer100g: food.carbsPer100g,
      fatPer100g: food.fatPer100g,
      fibrePer100g: food.fibrePer100g,
      category: food.category,
      preferredSlots: food.preferredSlots,
    });
    setFoodPalette(prev => [...prev, added]);
    notify(`${food.foodName} added to your food palette`);
  }

  async function handleDeletePaletteFood(id: string) {
    const supabase = createClient();
    const { data: userData } = await supabase.auth.getUser();
    if (!userData.user) return;
    await deleteFoodPreference(supabase, userData.user.id, id);
    setFoodPalette(prev => prev.filter(item => item.id !== id));
  }

  async function handleUpdatePaletteSlots(id: string, slots: string[]) {
    const supabase = createClient();
    const { data: userData } = await supabase.auth.getUser();
    if (!userData.user) return;
    // Never store a repeated or unknown slot name — that is what used to make
    // a food appear twice in the same meal of a generated plan.
    const clean = sanitizeSlots(slots);
    await updateFoodPreferenceSlots(supabase, userData.user.id, id, clean);
    setFoodPalette(prev => prev.map(item =>
      item.id === id ? { ...item, preferredSlots: clean } : item
    ));
    notify("Meal assignment saved");
  }

  async function handleGeneratePlan(days: number) {
    trackEvent("plan_generate", { days });
    setGeneratingPlan(true);
    setPlanError("");
    try {
      const res = await fetch("/api/generate-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ days, startDate: localDateKey() }),
      });
      const data = await res.json();
      if (data.error) {
        setPlanError(data.error);
        return;
      }
      setGeneratedPlan(data as GeneratedPlan);
      setPlanSubView("review");
    } catch {
      setPlanError("Could not generate plan. Please try again.");
    } finally {
      setGeneratingPlan(false);
    }
  }

  async function handleAcceptPlan(acceptedMeals?: PlanMeal[]) {
    // Guard against a double tap: two runs would save the whole plan twice.
    if (acceptingPlanRef.current) return;
    if (!generatedPlan) return;
    acceptingPlanRef.current = true;
    try {
    trackEvent("plan_accept", { meals: acceptedMeals?.length || 0 });
    // One row per food per day + slot, even if the plan arrives with repeats.
    const incomingMeals = dedupePlanMeals(acceptedMeals || generatedPlan.meals);
    // A meal the user has already logged as eaten stays eaten: accepting a plan
    // must not put breakfast, lunch or a snack back into a slot they finished.
    const eatenKeys = eatenSlotKeys(mealHistory);
    const slotKeyFor = (date?: string, slot?: string) =>
      `${date || ""}|${slot ? mealSlotLabels[slot as MealSlot].toLowerCase() : ""}`;
    const mealsToSave = incomingMeals.filter(meal => !eatenKeys.has(slotKeyFor(meal.date, meal.slot)));
    const skippedEatenSlots = incomingMeals.length - mealsToSave.length;
    const baseId = Date.now();
    const newPlanned: Meal[] = mealsToSave.map((meal: PlanMeal, idx: number) => ({
      id: baseId * 1000 + idx,
      type: "Planned meal",
      name: meal.foodName,
      calories: meal.calories,
      protein: meal.protein,
      carbs: meal.carbs,
      fat: meal.fat,
      time: "",
      eaten: false,
      color: "salmon",
      plannedDate: meal.date,
      mealSlot: meal.slot as MealSlot,
    }));

    // A newly accepted plan replaces whatever was already planned for the
    // slots it covers, so regenerating actually applies the new portions
    // instead of keeping the older, lower-calorie rows.
    const incomingSlots = new Set(newPlanned.map(meal => `${meal.plannedDate}|${meal.mealSlot}`));
    const untouchedPlan = plannedMeals.filter(meal => {
      if (eatenKeys.has(slotKeyFor(meal.plannedDate, meal.mealSlot))) return false;
      return !incomingSlots.has(`${meal.plannedDate}|${meal.mealSlot}`);
    });
    const mergedPlan = dedupeWeeklyMeals([...untouchedPlan, ...newPlanned]);
    setPlannedMeals(mergedPlan);
    const saved = await saveMealState(mealHistory, mergedPlan, "AI plan accepted and saved to your weekly plan");
    if (saved) await refreshGroceryForPlan(mergedPlan);

    setGeneratedPlan(null);
    setPlanSubView("week");
    const mealCount = new Set(newPlanned.map(meal => `${meal.plannedDate}|${meal.mealSlot}`)).size;
    const skippedNote = skippedEatenSlots > 0 ? " Meals you already logged today were left alone." : "";
    notify(`Plan accepted! ${mealCount} ${mealCount === 1 ? "meal" : "meals"} added to your weekly plan.${skippedNote}`);
    } finally {
      acceptingPlanRef.current = false;
    }
  }

  function handleRejectPlan() {
    trackEvent("plan_reject");
    setGeneratedPlan(null);
    setPlanSubView("week");
    notify("Plan discarded. Try generating again with different foods.");
  }

  function handleRegenerateMeal(date: string, slot: string) {
    // Phase 2: individual meal regeneration via AI
    // For now, just remove the meal from the generated plan
    if (!generatedPlan) return;
    const updated = {
      ...generatedPlan,
      meals: generatedPlan.meals.filter(m => !(m.date === date && m.slot === slot)),
    };
    // Recalculate daily totals
    const totalsMap = new Map<string, { calories: number; protein: number; carbs: number; fat: number }>();
    for (const m of updated.meals) {
      const t = totalsMap.get(m.date) || { calories: 0, protein: 0, carbs: 0, fat: 0 };
      t.calories += Math.round(m.calories);
      t.protein = Math.round((t.protein + m.protein) * 10) / 10;
      t.carbs = Math.round((t.carbs + m.carbs) * 10) / 10;
      t.fat = Math.round((t.fat + m.fat) * 10) / 10;
      totalsMap.set(m.date, t);
    }
    updated.dailyTotals = Array.from(totalsMap.entries()).map(([date, t]) => ({
      date,
      calories: Math.round(t.calories),
      protein: Math.round(t.protein * 10) / 10,
      carbs: Math.round(t.carbs * 10) / 10,
      fat: Math.round(t.fat * 10) / 10,
    }));
    setGeneratedPlan(updated);
    notify("Meal removed. Accept the plan without it or start over.");
  }

  function notify(message: string) {
    setToast(message);
    window.setTimeout(() => setToast(""), 2200);
  }

  async function openBillingPortal() {
    try {
      const res = await fetch("/api/stripe/portal", { method: "POST" });
      const data = await res.json();
      if (data.url) { window.location.href = data.url; return; }
      notify(data.error || "Could not open billing portal.");
    } catch {
      notify("Could not open billing portal.");
    }
  }

  async function sharePlan() {
    if (!isPro) { setUpgradeFeature("planSharing"); return; }
    if (!plannedMeals.length) {
      notify("Add meals to your plan before sharing.");
      return;
    }
    setSharingPlan(true);
    try {
      const weekMeals = mealsForWeek(plannedMeals, planWeekStart);
      const mealsToShare = (weekMeals.length ? weekMeals : plannedMeals).map(m => ({
        id: m.id, type: m.type, name: m.name, calories: m.calories,
        protein: m.protein, carbs: m.carbs, fat: m.fat, time: m.time,
        color: m.color, ingredients: m.ingredients, plannedDate: m.plannedDate,
        mealSlot: m.mealSlot,
      }));
      const res = await fetch("/api/share-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          meals: mealsToShare,
          planTitle: `MealRoute Plan — ${weekRangeLabel(planWeekStart)}`,
          weekStart: planWeekStart,
        }),
      });
      const data = await res.json();
      if (data.error) {
        notify(data.error);
      } else {
        setShareUrl(data.shareUrl);
        notify("Share link created! 📋");
        trackEvent("plan_share", { meals: plannedMeals.length });
      }
    } catch {
      notify("Could not create share link.");
    } finally {
      setSharingPlan(false);
    }
  }

  function logRecipe(recipe: Recipe) {
    trackEvent("recipe_log", { name: recipe.name, backdated: Boolean(selectedDate && selectedDate !== localDateKey()) });
    const date = selectedDate || localDateKey();
    const newMeal: Meal = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      type: "Recipe",
      name: recipe.name,
      calories: recipe.caloriesPerServing,
      protein: recipe.proteinPerServing,
      carbs: recipe.carbsPerServing,
      fat: recipe.fatPerServing,
      fibre: recipe.fibrePerServing,
      time: "",
      eaten: false,
      locked: false,
      color: "salmon",
      ingredients: recipe.ingredients.map(ing => ({ name: ing.name, amountGrams: ing.grams })),
      micros: recipe.micros && Object.values(recipe.micros).some(v => v > 0) ? recipe.micros : undefined,
    };
    const updated = { ...mealHistory, [date]: [...(mealHistory[date] || []), newMeal] };
    setMealHistory(updated);
    setSelectedDate(date);
    const loggedForLabel = dateFromKey(date).toLocaleDateString([], { day: "numeric", month: "short" });
    saveMealState(updated, plannedMeals, date === localDateKey() ? `Logged 1 serving of ${recipe.name} 🍽️` : `Logged 1 serving of ${recipe.name} for ${loggedForLabel} 🍽️`);
    setTab("today");
  }

  async function saveMealState(days: MealHistory, planned: Meal[], successMessage: string) {
    if (!userId) {
      notify("Your account is still loading. Please try again.");
      return false;
    }
    const cacheSaved = persistMealHistory(days, planned, userStorageKey(MEAL_HISTORY_KEY, userId));
    try {
      await syncCloudMeals(createClient(), userId, days, planned);
      notify(successMessage);
      return true;
    } catch {
      notify(cacheSaved
        ? "Saved on this device. MealRoute will need another update to sync it to your account."
        : "This change could not be saved. Please check your connection and try again.");
      return false;
    }
  }

  async function refreshGroceryForPlan(planned: Meal[], startKey = planWeekStart || weekStartKey()) {
    if (!userId) return false;
    const activeStartKey = isDateKey(startKey) ? weekStartKey(startKey) : weekStartKey();
    try {
      const items = await reconcilePlannedGroceryItems(createClient(), userId, mealsForWeek(planned, activeStartKey));
      setGroceryItems(items);
      setGroceryWeekStart(activeStartKey);
      try {
        window.localStorage.setItem(userStorageKey(GROCERY_WEEK_KEY, userId), activeStartKey);
      } catch {
        // The displayed list remains correct for this session when browser storage is unavailable.
      }
      setGroceryReady(true);
      return true;
    } catch {
      notify("Your plan was saved, but the grocery list could not be refreshed.");
      return false;
    }
  }

  async function toggleGroceryItem(itemKey: string) {
    if (!userId) return;
    const current = groceryItems.find(item => item.itemKey === itemKey);
    if (!current) return;
    const nextChecked = !current.checked;
    setGroceryItems(items => items.map(item => item.itemKey === itemKey ? { ...item, checked: nextChecked } : item));
    try {
      await setGroceryItemChecked(createClient(), userId, itemKey, nextChecked);
    } catch {
      setGroceryItems(items => items.map(item => item.itemKey === itemKey ? { ...item, checked: current.checked } : item));
      notify("That grocery change could not be saved. Please try again.");
    }
  }

  async function addCustomGroceryItem(values: {
    name: string;
    quantity: number;
    unit: GroceryUnit;
    category: GroceryCategory;
  }) {
    if (!userId) return "Your account is still loading. Please try again.";
    const name = values.name.replace(/\s+/g, " ").trim();
    if (!name) return "Enter an item name.";
    if (name.length > 160) return "Keep the grocery item name under 160 characters.";
    if (!Number.isFinite(values.quantity) || values.quantity <= 0 || values.quantity > 100000) {
      return "Enter a quantity greater than zero.";
    }

    const item: GroceryItem = {
      itemKey: `custom:${crypto.randomUUID()}`,
      name,
      quantity: Math.round((values.quantity + Number.EPSILON) * 10) / 10,
      unit: values.unit,
      category: values.category,
      sourceType: "custom",
      checked: false,
    };
    try {
      const saved = await createCustomGroceryItem(createClient(), userId, item);
      setGroceryItems(items => sortGroceryItems([...items, saved]));
      notify(`${saved.name} added to your grocery list`);
      return "";
    } catch {
      return "This grocery item could not be saved. Please try again.";
    }
  }

  async function removeCustomGroceryItem(itemKey: string) {
    if (!userId) return;
    const existing = groceryItems.find(item => item.itemKey === itemKey && item.sourceType === "custom");
    if (!existing) return;
    setGroceryItems(items => items.filter(item => item.itemKey !== itemKey));
    try {
      await deleteCustomGroceryItem(createClient(), userId, itemKey);
      notify(`${existing.name} removed`);
    } catch {
      setGroceryItems(items => sortGroceryItems([...items, existing]));
      notify("That grocery item could not be removed. Please try again.");
    }
  }

  async function saveProductState(products: SavedPackagedProduct[]) {
    if (!userId) return;
    try {
      window.localStorage.setItem(userStorageKey(SAVED_PRODUCTS_KEY, userId), JSON.stringify(products));
    } catch {
      // Supabase remains the source of truth when browser storage is unavailable.
    }
    try {
      await syncCloudProducts(createClient(), userId, products);
    } catch {
      notify("The nutrition label was kept on this device, but account sync needs another update.");
    }
  }

  async function saveProfileGoals(values: ProfileGoalUpdate) {
    if (!userId) return "Your account is still loading. Please try again.";
    const supabase = createClient();
    const { data, error } = await supabase
      .from("profiles")
      .update(values)
      .eq("user_id", userId)
      .select(profileSelect)
      .single();

    if (error || !data) {
      return "Your goals could not be saved. Please check your connection and try again.";
    }

    setProfile(data as MealRouteProfile);
    notify("Your goals and daily calorie target are updated");
    return "";
  }

  async function saveProfileMacros(values: ProfileMacroUpdate) {
    if (!userId) return "Your account is still loading. Please try again.";
    const supabase = createClient();
    const { data, error } = await supabase
      .from("profiles")
      .update(values)
      .eq("user_id", userId)
      .select(profileSelect)
      .single();

    if (error || !data) {
      return "Your macro targets could not be saved. Please check your connection and try again.";
    }

    setProfile(data as MealRouteProfile);
    notify("Your protein, carbohydrate, and fat targets are updated");
    return "";
  }

  async function saveProfileDietary(values: ProfileDietaryUpdate) {
    if (!userId) return "Your account is still loading. Please try again.";
    const supabase = createClient();
    const { data, error } = await supabase
      .from("profiles")
      .update(values)
      .eq("user_id", userId)
      .select(profileSelect)
      .single();

    if (error || !data) {
      return "Your dietary preferences could not be saved. Please check your connection and try again.";
    }

    setProfile(data as MealRouteProfile);
    trackEvent("dietary_prefs_saved", { diet_type: values.diet_type || "none", allergies: values.allergies.length });
    notify("Your dietary preferences are updated");
    return "";
  }

  async function saveProfileNotifications(values: ProfileNotificationsUpdate) {
    if (!userId) return "Your account is still loading. Please try again.";
    const supabase = createClient();
    const { data, error } = await supabase
      .from("profiles")
      .update(values)
      .eq("user_id", userId)
      .select(profileSelect)
      .single();

    if (error || !data) {
      return "Your notification settings could not be saved. Please check your connection and try again.";
    }

    setProfile(data as MealRouteProfile);
    const prefs = values.notification_prefs || {};
    trackEvent("notification_settings_saved", { meals: Boolean(prefs.meals), water: Boolean(prefs.water), weekly: Boolean(prefs.weekly) });
    notify("Your notification settings are updated");
    return "";
  }

  async function saveWeightEntry(loggedOn: string, weightKg: number): Promise<WeightSaveResult> {
    if (!userId) {
      return { error: "Your account is still loading. Please try again.", profileUpdated: false };
    }

    try {
      const supabase = createClient();
      const saved = await upsertWeightLog(supabase, userId, loggedOn, weightKg);
      const nextLogs = [...weightLogs.filter(log => log.logged_on !== saved.logged_on), saved]
        .sort((a, b) => a.logged_on.localeCompare(b.logged_on));
      setWeightLogs(nextLogs);

      const latest = nextLogs[nextLogs.length - 1];
      let profileUpdated = false;
      if (latest?.id === saved.id) {
        const { data, error } = await supabase
          .from("profiles")
          .update({ weight_kg: latest.weight_kg })
          .eq("user_id", userId)
          .select(profileSelect)
          .single();

        if (!error && data) {
          setProfile(data as MealRouteProfile);
          profileUpdated = true;
        }
      }

      notify("Weight saved to your account");
      return { error: "", profileUpdated };
    } catch {
      return {
        error: "Your weight could not be saved. Check your connection and try again.",
        profileUpdated: false,
      };
    }
  }

  async function deleteWeightEntry(logId: string) {
    if (!userId) return "Your account is still loading. Please try again.";

    try {
      const supabase = createClient();
      await removeWeightLog(supabase, userId, logId);
      const nextLogs = weightLogs.filter(log => log.id !== logId);
      setWeightLogs(nextLogs);

      const latest = nextLogs[nextLogs.length - 1];
      if (latest) {
        const { data, error } = await supabase
          .from("profiles")
          .update({ weight_kg: latest.weight_kg })
          .eq("user_id", userId)
          .select(profileSelect)
          .single();
        if (!error && data) setProfile(data as MealRouteProfile);
      }

      notify("Weight entry removed");
      return "";
    } catch {
      return "This weight entry could not be removed. Please try again.";
    }
  }

  async function importLegacyData() {
    if (!userId || !legacyImport || importingLegacy) return;
    setImportingLegacy(true);
    const mergedDays = mergeMealHistory(mealHistory, legacyImport.days);
    const mergedPlan = mergeMealLists(plannedMeals, legacyImport.planned);
    const mergedProducts = mergeSavedProducts(savedProducts, legacyImport.savedProducts);
    const supabase = createClient();

    try {
      await Promise.all([
        syncCloudMeals(supabase, userId, mergedDays, mergedPlan),
        syncCloudProducts(supabase, userId, mergedProducts),
      ]);
      await setLocalImportStatus(supabase, userId, "imported");
      setMealHistory(mergedDays);
      setPlannedMeals(mergedPlan);
      setSavedProducts(mergedProducts);
      await refreshGroceryForPlan(mergedPlan);
      setProfile(current => current ? { ...current, local_import_status: "imported" } : current);
      setLegacyImport(null);
      persistMealHistory(mergedDays, mergedPlan, userStorageKey(MEAL_HISTORY_KEY, userId));
      try {
        window.localStorage.setItem(userStorageKey(SAVED_PRODUCTS_KEY, userId), JSON.stringify(mergedProducts));
        window.localStorage.removeItem(MEAL_HISTORY_KEY);
        window.localStorage.removeItem(DAILY_MEALS_KEY);
        window.localStorage.removeItem(SAVED_PRODUCTS_KEY);
        window.localStorage.removeItem(userStorageKey(LEGACY_IMPORT_DECISION_KEY, userId));
      } catch {
        // The cloud import succeeded even if this browser blocks local storage cleanup.
      }
      notify("Your earlier MealRoute data is now saved to this account.");
    } catch {
      notify("Your earlier data could not be imported. Nothing was removed; please try again.");
    } finally {
      setImportingLegacy(false);
    }
  }

  async function skipLegacyImport() {
    if (!userId || importingLegacy) return;
    setImportingLegacy(true);
    try {
      await setLocalImportStatus(createClient(), userId, "skipped");
      try {
        window.localStorage.setItem(userStorageKey(LEGACY_IMPORT_DECISION_KEY, userId), "skipped");
      } catch {
        // The cloud status still records the user’s choice.
      }
      setProfile(current => current ? { ...current, local_import_status: "skipped" } : current);
      setLegacyImport(null);
      notify("This account will start with its own MealRoute data.");
    } catch {
      notify("MealRoute could not save that choice. Please try again.");
    } finally {
      setImportingLegacy(false);
    }
  }

  async function logout() {
    trackEvent("logout");
    resetUser();
    if (loggingOut) return;
    setLoggingOut(true);
    const supabase = createClient();
    const { error } = await supabase.auth.signOut();
    if (error) {
      setLoggingOut(false);
      notify("MealRoute could not log you out. Please try again.");
      return;
    }
    window.location.replace("/auth/login");
  }

  async function markMeal(id: number) {
    const date = selectedDate || localDateKey();
    const nextMeals = (mealHistory[date] || []).map(meal => meal.id === id ? { ...meal, eaten: !meal.eaten } : meal);
    const nextHistory = { ...mealHistory, [date]: nextMeals };
    setMealHistory(nextHistory);
    await saveMealState(nextHistory, plannedMeals, "This day’s progress is saved to your account");
  }

  async function updatePlannedMealSchedule(id: number, plannedDate: string | null, mealSlot?: MealSlot) {
    if (plannedDate !== null && (!isDateKey(plannedDate) || !normalizeMealSlot(mealSlot))) {
      return "Choose a valid date and meal slot.";
    }
    const nextPlan = plannedMeals.map(meal => meal.id === id
      ? plannedDate === null
        ? { ...meal, plannedDate: undefined, mealSlot: undefined }
        : { ...meal, plannedDate, mealSlot }
      : meal);
    setPlannedMeals(nextPlan);
    const saved = await saveMealState(mealHistory, nextPlan, plannedDate === null ? "Meal returned to Unscheduled" : "Meal scheduled in your weekly plan");
    if (saved) await refreshGroceryForPlan(nextPlan);
    return saved ? "" : "The schedule was kept on this device, but account sync needs another update.";
  }

  async function removePlannedMeal(id: number) {
    const meal = plannedMeals.find(item => item.id === id);
    if (!meal) return;
    const nextPlan = plannedMeals.filter(item => item.id !== id);
    setPlannedMeals(nextPlan);
    const saved = await saveMealState(mealHistory, nextPlan, `${meal.name} removed from My Plan`);
    if (saved) await refreshGroceryForPlan(nextPlan);
  }

  async function logPlannedMeal(id: number) {
    // A second tap while the first is still saving would log the same meal twice.
    if (loggingPlannedRef.current.has(id)) return;
    loggingPlannedRef.current.add(id);
    try {
    trackEvent("planned_meal_log", { meal_name: plannedMeals.find(m => m.id === id)?.name || null });
    const meal = plannedMeals.find(item => item.id === id);
    if (!meal) return;
    const today = localDateKey();
    const { plannedDate: _plannedDate, mealSlot, ...mealDetails } = meal;
    const loggedMeal: Meal = {
      ...mealDetails,
      id: Date.now(),
      type: mealSlot ? mealSlotLabels[mealSlot] : "Logged meal",
      time: new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
      eaten: true,
      locked: undefined,
    };
    const nextHistory = { ...mealHistory, [today]: [...(mealHistory[today] || []), loggedMeal] };
    const nextPlan = plannedMeals.filter(item => item.id !== id);
    setMealHistory(nextHistory);
    setPlannedMeals(nextPlan);
    setSelectedDate(today);
    const saved = await saveMealState(nextHistory, nextPlan, `${meal.name} logged as eaten today`);
    if (saved) await refreshGroceryForPlan(nextPlan);
    setTab("today");
    } finally {
      loggingPlannedRef.current.delete(id);
    }
  }

  async function logPreviousMeal(source: Meal) {
    trackEvent("previous_meal_log", { meal_name: source.name, backdated: Boolean(selectedDate && selectedDate !== localDateKey()) });
    const date = selectedDate || localDateKey();
    const { plannedDate: _plannedDate, mealSlot: _mealSlot, locked: _locked, ...mealDetails } = source;
    const loggedMeal: Meal = {
      ...mealDetails,
      id: Date.now(),
      type: "Logged meal",
      time: new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
      eaten: true,
    };
    const nextHistory = { ...mealHistory, [date]: [...(mealHistory[date] || []), loggedMeal] };
    setMealHistory(nextHistory);
    setSelectedDate(date);
    setModal(null);
    setTab("today");
    const loggedForLabel = dateFromKey(date).toLocaleDateString([], { day: "numeric", month: "short" });
    await saveMealState(nextHistory, plannedMeals, date === localDateKey() ? `${source.name} logged again and saved to your account` : `${source.name} logged for ${loggedForLabel} and saved to your account`);
  }

  function openAddIngredient(meal: Meal) {
    trackEvent("meal_add_ingredient_open", { meal_name: meal.name });
    setEditingMealContext({ meal, date: selectedDate || localDateKey() });
    setModal("appendIngredient");
  }

  function appendIngredientNutrition(meal: Meal, food: ManualFoodItem, nutrition: ReturnType<typeof calculateManualNutrition>): Meal {
    return {
      ...meal,
      ingredients: [...(meal.ingredients || []), {
        name: food.name,
        amountGrams: nutrition.grams,
        calories: nutrition.calories,
        protein: nutrition.protein,
        carbs: nutrition.carbs,
        fat: nutrition.fat,
        fibre: nutrition.fibre,
      }],
      calories: Math.round(meal.calories + nutrition.calories),
      protein: Math.round((meal.protein + nutrition.protein) * 10) / 10,
      carbs: Math.round((meal.carbs + nutrition.carbs) * 10) / 10,
      fat: Math.round((meal.fat + nutrition.fat) * 10) / 10,
      fibre: Math.round(((meal.fibre || 0) + nutrition.fibre) * 10) / 10,
    };
  }

  function ingredientMacros(ingredient?: PlannedIngredient) {
    return {
      calories: ingredient?.calories || 0,
      protein: ingredient?.protein || 0,
      carbs: ingredient?.carbs || 0,
      fat: ingredient?.fat || 0,
      fibre: ingredient?.fibre || 0,
    };
  }

  function applyIngredientMacroDelta(meal: Meal, oldIngredient: PlannedIngredient, newIngredient: PlannedIngredient | null): Meal {
    const old = ingredientMacros(oldIngredient);
    const next = ingredientMacros(newIngredient || undefined);
    return {
      ...meal,
      calories: Math.max(0, Math.round(meal.calories - old.calories + next.calories)),
      protein: Math.max(0, Math.round((meal.protein - old.protein + next.protein) * 10) / 10),
      carbs: Math.max(0, Math.round((meal.carbs - old.carbs + next.carbs) * 10) / 10),
      fat: Math.max(0, Math.round((meal.fat - old.fat + next.fat) * 10) / 10),
      fibre: typeof meal.fibre === "number" ? Math.max(0, Math.round((meal.fibre - old.fibre + next.fibre) * 10) / 10) : (next.fibre || meal.fibre),
    };
  }

  async function addIngredientToMeal(food: ManualFoodItem, grams: number) {
    if (!editingMealContext) return false;
    const { meal, date } = editingMealContext;
    const nutrition = calculateManualNutrition(food, grams);
    const updatedMeal = appendIngredientNutrition(meal, food, nutrition);
    const dayMeals = (mealHistory[date] || []).map(item => item.id === meal.id ? updatedMeal : item);
    const nextHistory = { ...mealHistory, [date]: dayMeals };
    setMealHistory(nextHistory);
    trackEvent("meal_add_ingredient", { meal_name: meal.name, food_name: food.name, grams: nutrition.grams });
    const saved = await saveMealState(nextHistory, plannedMeals, `${food.name} added to ${meal.name}`);
    if (saved) {
      setModal(null);
      setEditingMealContext(null);
    }
    return saved;
  }

  async function addManualFoodToExistingMeal(mealId: number, food: ManualFoodItem, grams: number) {
    const date = selectedDate || localDateKey();
    const target = (mealHistory[date] || []).find(item => item.id === mealId);
    if (!target) return false;
    const nutrition = calculateManualNutrition(food, grams);
    const updatedMeal = appendIngredientNutrition(target, food, nutrition);
    const dayMeals = (mealHistory[date] || []).map(item => item.id === mealId ? updatedMeal : item);
    const nextHistory = { ...mealHistory, [date]: dayMeals };
    setMealHistory(nextHistory);
    trackEvent("meal_add_ingredient", { meal_name: target.name, food_name: food.name, grams: nutrition.grams, source: "log_meal_merge" });
    const saved = await saveMealState(nextHistory, plannedMeals, `${food.name} added to ${target.name}`);
    if (saved) setModal(null);
    return saved;
  }

  async function updateMealIngredient(meal: Meal, date: string, index: number, newGrams: number) {
    const ingredient = meal.ingredients?.[index];
    if (!ingredient || typeof ingredient.calories !== "number" || !ingredient.amountGrams || !Number.isFinite(newGrams) || newGrams <= 0) return false;
    const ratio = newGrams / ingredient.amountGrams;
    const updatedIngredient: PlannedIngredient = {
      name: ingredient.name,
      amountGrams: Math.round(newGrams * 10) / 10,
      calories: Math.round(ingredient.calories * ratio),
      protein: ingredient.protein !== undefined ? Math.round(ingredient.protein * ratio * 10) / 10 : undefined,
      carbs: ingredient.carbs !== undefined ? Math.round(ingredient.carbs * ratio * 10) / 10 : undefined,
      fat: ingredient.fat !== undefined ? Math.round(ingredient.fat * ratio * 10) / 10 : undefined,
      fibre: ingredient.fibre !== undefined ? Math.round(ingredient.fibre * ratio * 10) / 10 : undefined,
    };
    let updatedMeal = applyIngredientMacroDelta(meal, ingredient, updatedIngredient);
    updatedMeal = { ...updatedMeal, ingredients: (meal.ingredients || []).map((item, i) => i === index ? updatedIngredient : item) };
    const dayMeals = (mealHistory[date] || []).map(m => m.id === meal.id ? updatedMeal : m);
    const nextHistory = { ...mealHistory, [date]: dayMeals };
    setMealHistory(nextHistory);
    trackEvent("meal_edit_ingredient", { meal_name: meal.name, ingredient: ingredient.name });
    return await saveMealState(nextHistory, plannedMeals, `${ingredient.name} updated in ${meal.name}`);
  }

  async function removeMealIngredient(meal: Meal, date: string, index: number) {
    const ingredient = meal.ingredients?.[index];
    if (!ingredient || typeof ingredient.calories !== "number") return false;
    const remainingIngredients = (meal.ingredients || []).filter((_, i) => i !== index);
    if (remainingIngredients.length === 0) {
      return deleteLoggedMeal(meal, date);
    }
    let updatedMeal = applyIngredientMacroDelta(meal, ingredient, null);
    updatedMeal = { ...updatedMeal, ingredients: remainingIngredients };
    const dayMeals = (mealHistory[date] || []).map(m => m.id === meal.id ? updatedMeal : m);
    const nextHistory = { ...mealHistory, [date]: dayMeals };
    setMealHistory(nextHistory);
    trackEvent("meal_edit_ingredient_remove", { meal_name: meal.name, ingredient: ingredient.name });
    return await saveMealState(nextHistory, plannedMeals, `${ingredient.name} removed from ${meal.name}`);
  }

  async function deleteLoggedMeal(meal: Meal, date: string) {
    const dayMeals = (mealHistory[date] || []).filter(m => m.id !== meal.id);
    const nextHistory = { ...mealHistory, [date]: dayMeals };
    setMealHistory(nextHistory);
    trackEvent("meal_deleted", { meal_name: meal.name });
    return await saveMealState(nextHistory, plannedMeals, `${meal.name} removed from your log`);
  }

  async function openWeeklyGrocery(startKey: string) {
    setPlanWeekStart(startKey);
    await refreshGroceryForPlan(plannedMeals, startKey);
    setTab("grocery");
  }

  async function saveWaterTotal(amountMl: number) {
    if (!userId) return "Your account is still loading. Please try again.";
    const date = selectedDate || localDateKey();
    const amount = Math.round(amountMl);
    if (!Number.isFinite(amount) || amount < 0 || amount > MAX_DAILY_WATER_ML) {
      return `Enter a daily total between 0 and ${MAX_DAILY_WATER_ML.toLocaleString()} ml.`;
    }

    const previous = waterHistory[date];
    setWaterHistory(current => ({
      ...current,
      [date]: previous
        ? { ...previous, amount_ml: amount }
        : { id: `pending-${date}`, user_id: userId, log_date: date, amount_ml: amount, created_at: "", updated_at: "" },
    }));

    try {
      const saved = await upsertWaterDay(createClient(), userId, date, amount);
      setWaterHistory(current => ({ ...current, [date]: saved }));
      notify(`Water saved for ${date === localDateKey() ? "today" : dateFromKey(date).toLocaleDateString([], { day: "numeric", month: "short" })}`);
      trackEvent("water_log", { amount_ml: amount });
      return "";
    } catch {
      setWaterHistory(current => {
        const next = { ...current };
        if (previous) next[date] = previous; else delete next[date];
        return next;
      });
      return "Your water total could not be saved. Check your connection and try again.";
    }
  }

  async function addWater(amountMl: number) {
    const nextTotal = water + Math.round(amountMl);
    if (!Number.isFinite(amountMl) || amountMl <= 0) return "Enter an amount greater than 0 ml.";
    if (nextTotal > MAX_DAILY_WATER_ML) {
      return `That would exceed MealRoute’s ${MAX_DAILY_WATER_ML.toLocaleString()} ml daily entry limit.`;
    }
    return saveWaterTotal(nextTotal);
  }

  async function saveWaterGoal(goalMl: number) {
    if (!userId) return "Your account is still loading. Please try again.";
    const goal = Math.round(goalMl);
    if (!Number.isFinite(goal) || goal < MIN_WATER_GOAL_ML || goal > MAX_WATER_GOAL_ML) {
      return `Enter a daily goal between ${MIN_WATER_GOAL_ML.toLocaleString()} and ${MAX_WATER_GOAL_ML.toLocaleString()} ml.`;
    }

    const { data, error } = await createClient()
      .from("profiles")
      .update({ water_goal_ml: goal })
      .eq("user_id", userId)
      .select(profileSelect)
      .single();
    if (error || !data) return "Your water goal could not be saved. Check your connection and try again.";
    setProfile(data as MealRouteProfile);
    notify("Your daily water goal is updated");
    return "";
  }

  function openPhotoCapture() {
    markCaptureOpen();
  }

  async function usePhoto(file: File | undefined) {
    if (!file) {
      // The camera or picker closed without handing back a file. Say so
      // instead of leaving the tap with no visible effect.
      clearCaptureMarker();
      setAnalysis(null);
      setUploadedData(null);
      setUploadedPhoto(null);
      setAnalysisError("No photo came back from the camera. Take the photo again, or choose one from your library.");
      setModal("scan");
      return;
    }
    if (!isPro) { setUpgradeFeature("photoAnalysis"); return; }
    clearCaptureMarker();
    trackEvent("photo_scan_start");
    lastPhotoRef.current = file;
    setAnalysis(null);
    setAnalysisError("");
    setUploadedData(null);
    setUploadedPhoto(current => {
      if (current) URL.revokeObjectURL(current);
      return null;
    });
    setPreparingPhoto(true);
    setModal("scan");
    try {
      const prepared = await preparePhoto(file);
      setUploadedPhoto(current => {
        if (current) URL.revokeObjectURL(current);
        return prepared.previewUrl;
      });
      setUploadedData(prepared.dataUrl);
      setPreparingPhoto(false);
      void analyzePhoto([], undefined, prepared.dataUrl);
    } catch (error) {
      setPreparingPhoto(false);
      const code = error instanceof PhotoPrepError ? error.code : "unknown";
      setAnalysisError(error instanceof PhotoPrepError ? error.message : photoErrorMessage(code));
      trackEvent("photo_scan_prepare_failed", { code });
    }
  }

  function retryPhoto() {
    const file = lastPhotoRef.current;
    if (!file) { setModal("log"); return; }
    void usePhoto(file);
  }

  async function analyzePhoto(answers: string[] = [], review?: MealReview, imageData?: string) {
    const image = imageData ?? uploadedData;
    if ((!image && !review) || analyzing) return;
    setAnalyzing(true);
    setAnalysisError("");
    try {
      const response = await fetch("/api/analyze-food", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image, mode: review ? "review" : "analyze", answers, previousAnalysis: analysis, review }),
      });
      const responseText = await response.text();
      let payload: any;
      try {
        payload = JSON.parse(responseText);
      } catch {
        throw new Error(response.status === 413
          ? "This photo is still too large. Please move farther away and retake it."
          : `The analysis service returned an unexpected response (${response.status}). Please try again.`);
      }
      if (!response.ok) throw new Error(payload.error || "The photo could not be analyzed.");
      const nextAnalysis = normalizeAnalysis(payload.analysis, review);
      setAnalysis(nextAnalysis);
      setModal(!review && answers.length === 0 && nextAnalysis.clarifyingQuestions.length > 0 ? "clarify" : "result");
    } catch (error) {
      const fallback = review ? rescaleAnalysisToReview(analysis, review) : null;
      if (fallback) {
        // The verified-database recalculation failed (rate limit, no match, network) —
        // never leave the headline stale next to confirmed grams. Rebuild it from the
        // per-item values already rescaled to the user's gram edits.
        setAnalysis(fallback);
        setAnalysisError("The verified food database couldn't be reached — the values were rescaled from your confirmed gram amounts instead.");
      } else {
        setAnalysisError(error instanceof Error ? error.message : "The photo could not be analyzed.");
      }
      setModal(review ? "result" : answers.length > 0 ? "clarify" : "scan");
    } finally {
      setAnalyzing(false);
    }
  }

  function openManualFood(
    mode: "search" | "saved" | "custom" = "search",
    food: ManualFoodItem | null = null,
  ) {
    trackEvent("food_modal_open", { mode });
    setManualStartMode(mode);
    setManualInitialFood(food);
    setModal("manual");
  }

  async function addManualFood(
    food: ManualFoodItem,
    grams: number,
    destination: "today" | "plan",
    plannedDate?: string,
    mealSlot?: MealSlot,
  ) {
    trackEvent("food_add_manual", { destination, food_name: food.name, grams });
    if (!userId) {
      notify("Your account is still loading. Please try again.");
      return false;
    }

    const nutrition = calculateManualNutrition(food, grams);
    const nextMeal: Meal = {
      id: Date.now(),
      type: destination === "today" ? "Logged meal" : "Planned meal",
      name: `${food.name} · ${nutrition.grams}g`,
      calories: nutrition.calories,
      protein: nutrition.protein,
      carbs: nutrition.carbs,
      fat: nutrition.fat,
      fibre: nutrition.fibre,
      time: new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
      eaten: destination === "today",
      color: "wrap",
      ingredients: [{ name: food.name, amountGrams: nutrition.grams, calories: nutrition.calories, protein: nutrition.protein, carbs: nutrition.carbs, fat: nutrition.fat, fibre: nutrition.fibre }],
      plannedDate: destination === "plan" ? plannedDate : undefined,
      mealSlot: destination === "plan" ? mealSlot : undefined,
    };

    let mealSaved: boolean;
    if (destination === "today") {
      const date = selectedDate || localDateKey();
      const nextHistory = { ...mealHistory, [date]: [...(mealHistory[date] || []), nextMeal] };
      setMealHistory(nextHistory);
      setSelectedDate(date);
      const loggedForLabel = dateFromKey(date).toLocaleDateString([], { day: "numeric", month: "short" });
      mealSaved = await saveMealState(nextHistory, plannedMeals, date === localDateKey() ? `${food.name} logged with ${nutrition.grams}g` : `${food.name} logged with ${nutrition.grams}g for ${loggedForLabel}`);
    } else {
      if (plannedDate && mealSlot) {
        nextMeal.type = mealSlotLabels[mealSlot];
      }
      const nextPlan = [...plannedMeals, nextMeal];
      setPlannedMeals(nextPlan);
      mealSaved = await saveMealState(mealHistory, nextPlan, `${food.name} added to My Plan with ${nutrition.grams}g`);
      if (mealSaved) {
        await refreshGroceryForPlan(nextPlan);
        // Auto-navigate to the scheduled date in the plan view
        if (plannedDate) {
          setPlanSubView("week");
          setPlanWeekStart(weekStartKey(plannedDate));
          setFocusPlanDate(plannedDate);
        }
      }
    }

    if (mealSaved) {
      try {
        const previous = recentFoods.find(item => item.sourceKey === food.sourceKey);
        const saved = await saveRecentFood(createClient(), userId, food, previous?.timesUsed || 0, nutrition.grams);
        setRecentFoods(current => [
          saved,
          ...current.filter(item => item.sourceKey !== saved.sourceKey),
        ].slice(0, 30));
      } catch {
        notify("The meal was saved, but MealRoute could not update Recent foods.");
      }
    }

    setManualInitialFood(null);
    setModal(null);
    setTab(destination);
    return mealSaved;
  }

  async function addAnalyzedMeal(destination: "today" | "plan" = "today") {
    if (!analysis) return;
    const nextMeal = {
      id: Date.now(), type: destination === "today" ? "Logged meal" : "Planned meal", name: analysis.mealName,
      calories: analysis.calories.best, protein: analysis.protein, carbs: analysis.carbs, fat: analysis.fat, fibre: analysis.fibre,
      time: new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
      eaten: destination === "today", color: "salmon",
      ingredients: analysis.ingredients
        .filter(ingredient => ingredient.name.trim() && ingredient.amountGrams > 0)
        .map(ingredient => ({
          name: ingredient.name.trim(),
          amountGrams: ingredient.amountGrams,
          calories: ingredient.calories,
          protein: ingredient.protein,
          carbs: ingredient.carbs,
          fat: ingredient.fat,
          fibre: ingredient.fibre,
        })),
    };
    let savePromise: Promise<boolean>;
    let nextPlannedMeals: Meal[] | null = null;
    if (destination === "today") {
      const date = selectedDate || localDateKey();
      const nextHistory = { ...mealHistory, [date]: [...(mealHistory[date] || []), nextMeal] };
      setMealHistory(nextHistory);
      setSelectedDate(date);
      const loggedForLabel = dateFromKey(date).toLocaleDateString([], { day: "numeric", month: "short" });
      savePromise = saveMealState(nextHistory, plannedMeals, date === localDateKey() ? `${analysis.mealName} logged and saved to your account` : `${analysis.mealName} logged for ${loggedForLabel} and saved to your account`);
    } else {
      const nextPlan = [...plannedMeals, nextMeal];
      setPlannedMeals(nextPlan);
      nextPlannedMeals = nextPlan;
      savePromise = saveMealState(mealHistory, nextPlan, `${analysis.mealName} added to your plan and saved`);
    }
    setModal(null);
    setTab(destination);
    const mealSaved = await savePromise;
    if (mealSaved && nextPlannedMeals) await refreshGroceryForPlan(nextPlannedMeals);
  }

  const selectedDateLabel = selectedDate ? dateFromKey(selectedDate).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" }) : "";
  const backfillNotice = selectedDate && selectedDate !== localDateKey() ? {
    dateLabel: dateFromKey(selectedDate).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" }),
    onSwitchToToday: () => setSelectedDate(localDateKey()),
  } : null;
  const activeGroceryWeek = isDateKey(groceryWeekStart) ? weekStartKey(groceryWeekStart) : weekStartKey();
  const groceryWeekLabel = weekRangeLabel(activeGroceryWeek);
  const topbarContext = tab === "grocery"
    ? `GROCERIES FOR ${groceryWeekLabel.toUpperCase()}`
    : selectedDateLabel ? selectedDateLabel.toUpperCase() : "YOUR NUTRITION";
  const entitlement = computeEntitlement(profile);
  const isPro = entitlement.isPro;

  const title = tab === "today" ? !selectedDate || selectedDate === localDateKey() ? "Today" : selectedDateLabel : tab === "plan" ? "My Plan" : tab === "grocery" ? "Grocery List" : tab === "recipes" ? "Recipes" : "History";
  const legacyMealCount = legacyImport
    ? Object.values(legacyImport.days).reduce((count, dayMeals) => count + dayMeals.length, 0) + legacyImport.planned.length
    : 0;

  return (
    <main className="app-shell">
      <div className="desktop-rail">
        <Brand />
        <p className="rail-kicker">Your nutrition, made simpler.</p>
        <div className="rail-nav">
          {navItems.map(item => <button key={item.id} className={tab === item.id ? "active" : ""} onClick={() => setTab(item.id)}><span>{item.icon}</span>{item.label}</button>)}
        </div>
        <div className="rail-quote"><span>“</span><p>Small choices add up. Keep going{profile?.name ? `, ${profile.name}` : ""}.</p></div>
      </div>

      <section className="phone-app">
        <header className="topbar">
          <div className="mobile-brand"><Brand /></div>
          <div><p className="eyebrow">{topbarContext}</p><h1>{title}</h1></div>
          <button className="avatar" aria-label="Open profile" onClick={() => setModal("profile")}>{profileInitials(profile?.name)}</button>
        </header>

        <div className="content">
          {loadFailed
            ? <div className="history-empty"><strong>We couldn’t load your account</strong><span>Check your internet connection, then retry. If it keeps failing, your data is safe — this only affects loading, not what’s saved.</span><button className="primary" style={{ marginTop: "14px" }} onClick={() => window.location.replace(window.location.pathname + "?r=" + Date.now())}>Retry</button></div>
            : !dataReady
            ? <div className="history-empty"><strong>Loading your MealRoute account…</strong><span>Your meals, plan, History, and saved products are being restored securely.</span></div>
            : <>
              <PlanBanner
                state={entitlement.state}
                trialDaysLeft={entitlement.trialDaysLeft}
                trialEndsSoon={entitlement.trialEndsSoon}
                subscriptionStatus={profile?.subscription_status ?? null}
                onUpgrade={() => setUpgradeFeature("general")}
                onPricing={() => { window.location.href = "/pricing"; }}
                onManage={() => void openBillingPortal()}
              />

              <ProfileCompletionBanner
                hasCalorieGoal={!!(profile?.calorie_goal && Number(profile.calorie_goal) > 0)}
                hasMacroGoals={profile?.protein_goal_g !== null && profile?.carbs_goal_g !== null && profile?.fat_goal_g !== null}
                onOpenGoals={() => setModal("goals")}
              />

              {tab === "today" && <Today meals={meals} selectedDate={selectedDate} onSelectDate={setSelectedDate} consumed={consumed} protein={protein} carbs={carbs} fat={fat} target={target} macroTargets={macroTargets} pct={pct} water={water} waterGoal={waterGoal} onMeal={markMeal} onWater={() => setModal("water")} onLog={() => setModal("log")} onPhoto={usePhoto} onPhotoOpen={openPhotoCapture} onBarcode={() => setModal("barcode")} micros={micros} notificationPrefs={profile?.notification_prefs} onAddIngredient={openAddIngredient} onEditIngredient={(meal: Meal, index: number, grams: number) => updateMealIngredient(meal, selectedDate || localDateKey(), index, grams)} onRemoveIngredient={(meal: Meal, index: number) => removeMealIngredient(meal, selectedDate || localDateKey(), index)} onDeleteMeal={(meal: Meal) => deleteLoggedMeal(meal, selectedDate || localDateKey())} />}
              {tab === "plan" && (
                <>
                  <div className="plan-sub-nav" style={{ display: "flex", gap: "6px", marginBottom: "16px" }}>
                    <button className={planSubView === "week" ? "active" : ""} style={{
                      flex: 1, padding: "10px", borderRadius: "12px", fontSize: "11px", fontWeight: 700,
                      border: planSubView === "week" ? "1px solid var(--green)" : "1px solid #dfe6e0",
                      background: planSubView === "week" ? "rgba(74,143,58,0.1)" : "transparent",
                      color: planSubView === "week" ? "var(--green-text)" : "#6f7d74",
                    }} onClick={() => setPlanSubView("week")}>Weekly Plan</button>
                    <button className={planSubView === "palette" ? "active" : ""} style={{
                      flex: 1, padding: "10px", borderRadius: "12px", fontSize: "11px", fontWeight: 700,
                      border: planSubView === "palette" ? "1px solid var(--green)" : "1px solid #dfe6e0",
                      background: planSubView === "palette" ? "rgba(74,143,58,0.1)" : "transparent",
                      color: planSubView === "palette" ? "var(--green-text)" : "#6f7d74",
                    }} onClick={() => setPlanSubView("palette")}>My Foods ({foodPalette.length})</button>
                  </div>
                  {planSubView === "week" && (
                    <>
                      <div style={{
                        background: "linear-gradient(130deg,#ffffff,#f4f8f5)",
                        border: "1px solid #dfe6e0",
                        borderRadius: "22px",
                        padding: "20px",
                        marginBottom: "16px",
                      }}>
                        <p className="eyebrow" style={{ margin: "0 0 6px" }}>AI PLAN GENERATOR</p>
                        <h2 style={{ fontSize: "18px", margin: "0 0 8px", letterSpacing: "-.03em" }}>Let MealRoute plan your week</h2>
                        <p style={{ color: "#6f7d74", fontSize: "12px", margin: "0 0 14px", lineHeight: 1.5 }}>
                          {foodPalette.length < 3
                            ? "Add at least 3 foods to your palette, then generate a balanced meal plan in seconds."
                            : "Generate a balanced meal plan from your food palette, calibrated to your calorie and macro targets."}
                        </p>
                        <div style={{ display: "flex", gap: "8px" }}>
                          {[3, 5, 7].map(d => {
                            const locked = !isPro && d > entitlement.maxPlanDays;
                            return (
                              <button key={d} disabled={generatingPlan || foodPalette.length < 3} onClick={() => locked ? setUpgradeFeature("planLength") : void handleGeneratePlan(d)} style={{
                                flex: 1, padding: "12px", borderRadius: "14px", fontSize: "12px", fontWeight: 700,
                                border: locked ? "1px dashed #c9d4cc" : foodPalette.length < 3 ? "1px solid #dfe6e0" : "none",
                                background: locked ? "transparent" : foodPalette.length < 3 ? "transparent" : "var(--green)",
                                color: locked ? "#9aa49d" : foodPalette.length < 3 ? "#9aa49d" : "#1c2920",
                                opacity: generatingPlan ? 0.6 : 1,
                              }}>{generatingPlan && !locked ? "..." : `${d} days${locked ? " 🔒" : ""}`}</button>
                            );
                          })}
                        </div>
                        {planError && <p style={{ color: "#c75b39", fontSize: "11px", margin: "12px 0 0" }}>{planError}</p>}
                      </div>
                      <Plan meals={visiblePlannedMeals} weekStart={planWeekStart || weekStartKey()} onWeekChange={setPlanWeekStart} onSchedule={updatePlannedMealSchedule} onRemove={removePlannedMeal} onLog={logPlannedMeal} onReviewGrocery={openWeeklyGrocery} focusDate={focusPlanDate} />
                      <div style={{ marginTop: "16px", display: "flex", gap: "8px", flexWrap: "wrap" }}>
                        <button
                          className="primary"
                          onClick={sharePlan}
                          disabled={sharingPlan || !plannedMeals.length}
                          style={{ flex: "1", minWidth: "120px", fontSize: "11px", padding: "12px", borderRadius: "14px", opacity: sharingPlan || !plannedMeals.length ? 0.5 : 1 }}
                        >
                          {sharingPlan ? "Creating link…" : "🔗 Share Plan"}
                        </button>
                        <button
                          onClick={() => window.print()}
                          style={{ padding: "12px 16px", borderRadius: "14px", border: "1px solid #dfe6e0", background: "transparent", color: "#6f7d74", fontSize: "11px", fontWeight: 700 }}
                        >
                          📄 Print / PDF
                        </button>
                      </div>
                      {shareUrl && (
                        <div style={{ marginTop: "10px", padding: "12px", background: "rgba(74,143,58,0.08)", border: "1px solid #dfe6e0", borderRadius: "12px" }}>
                          <p style={{ fontSize: "10px", color: "var(--muted)", margin: "0 0 6px" }}>SHARE LINK</p>
                          <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                            <input
                              type="text"
                              readOnly
                              value={shareUrl}
                              onClick={(e) => (e.target as HTMLInputElement).select()}
                              style={{ flex: 1, padding: "8px", borderRadius: "8px", border: "1px solid var(--line)", background: "var(--panel)", color: "var(--green-text)", fontSize: "11px" }}
                            />
                            <button
                              onClick={() => { navigator.clipboard.writeText(shareUrl); notify("Link copied! 📋"); }}
                              style={{ padding: "8px 12px", borderRadius: "8px", border: "1px solid var(--green)", background: "transparent", color: "var(--green-text)", fontSize: "11px", fontWeight: 700 }}
                            >
                              Copy
                            </button>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                  {planSubView === "palette" && (
                    <FoodPalette
                      palette={foodPalette.map(f => ({
                        id: f.id,
                        foodName: f.foodName,
                        fdcId: f.fdcId,
                        caloriesPer100g: f.caloriesPer100g,
                        proteinPer100g: f.proteinPer100g,
                        carbsPer100g: f.carbsPer100g,
                        fatPer100g: f.fatPer100g,
                        fibrePer100g: f.fibrePer100g,
                        category: f.category,
                        preferredSlots: f.preferredSlots,
                      }))}
                      onAdd={handleAddPaletteFood}
                      onUpdateSlots={handleUpdatePaletteSlots}
                      onDelete={handleDeletePaletteFood}
                    />
                  )}
                  {planSubView === "review" && generatedPlan && (
                    <PlanReview
                      plan={generatedPlan}
                      calorieGoal={target}
                      proteinGoal={macroTargets.protein}
                      carbsGoal={macroTargets.carbs}
                      fatGoal={macroTargets.fat}
                      foodPalette={foodPalette.map(f => ({ food_name: f.foodName, calories_per_100g: f.caloriesPer100g, protein_per_100g: f.proteinPer100g, carbs_per_100g: f.carbsPer100g, fat_per_100g: f.fatPer100g, preferred_slots: f.preferredSlots }))}
                      onAccept={(meals) => handleAcceptPlan(meals)}
                      onReject={handleRejectPlan}
                      onRegenerateMeal={handleRegenerateMeal}
                    />
                  )}
                </>
              )}
              {tab === "grocery" && <Grocery items={groceryItems} ready={groceryReady} weekLabel={groceryWeekLabel} onToggle={toggleGroceryItem} onAddCustom={addCustomGroceryItem} onRemoveCustom={removeCustomGroceryItem} onOpenPlan={() => setTab("plan")} />}
              {tab === "recipes" && (isPro
                ? <RecipeCreator onLogRecipe={logRecipe} />
                : (
                  <div className="history-empty" style={{ textAlign: "center" }}>
                    <strong>🍳 Recipe Creator is a Pro feature</strong>
                    <span>Turn any recipe into per-serving macros and log it in one tap.</span>
                    <button className="primary" style={{ marginTop: "14px" }} onClick={() => setUpgradeFeature("recipeCreator")}>See Pro →</button>
                  </div>
                ))}
              {tab === "progress" && <>
                <Progress range={range} setRange={setRange} history={mealHistory} target={target} proteinTarget={macroTargets.protein} weightLogs={weightLogs} weightUnit={profile?.weight_unit || "kg"} onLogWeight={() => setModal("weight")} />
                <WeeklySummary profile={profile} />
              </>}
            </>}
        </div>

        <nav className="bottom-nav" aria-label="Main navigation">
          {navItems.map(item => <button key={item.id} className={tab === item.id ? "active" : ""} onClick={() => { setTab(item.id); if (item.id !== "plan") setPlanSubView("week"); }}><span>{item.icon}</span><small>{item.label}</small></button>)}
        </nav>
      </section>

      {upgradeFeature && <UpgradePrompt feature={upgradeFeature} onClose={() => setUpgradeFeature(null)} />}

      {toast && <div className="toast"><span>✓</span>{toast}</div>}
      {legacyImport && <div className="modal-backdrop"><section className="modal-sheet">
        <div className="modal-icon">↥</div>
        <p className="eyebrow">ONE-TIME IMPORT</p>
        <h2>Bring your earlier MealRoute data into this account?</h2>
        <p className="modal-sub">This browser contains {legacyMealCount} {legacyMealCount === 1 ? "meal or plan" : "meals or plans"} and {legacyImport.savedProducts.length} saved {legacyImport.savedProducts.length === 1 ? "product" : "products"}. Importing saves them under this signed-in account without duplicating existing records.</p>
        <div className="connection-notice"><b>Your account stays private</b><span>After import, this data is protected by your Supabase user ID and will not be shown to other MealRoute accounts.</span></div>
        <button className="primary full" disabled={importingLegacy} onClick={importLegacyData}>{importingLegacy ? "Importing securely…" : "Import to my account"}</button>
        <button className="text-button" disabled={importingLegacy} onClick={skipLegacyImport}>Keep this account separate</button>
      </section></div>}
      {modal && <Modal type={modal} close={() => setModal(null)} addWater={addWater} setWaterTotal={saveWaterTotal} saveWaterGoal={saveWaterGoal} water={water} waterGoal={waterGoal} waterDate={selectedDate || localDateKey()} next={setModal} notify={notify} onManualSearch={(mode: "search" | "saved" | "custom") => openManualFood(mode)} onPhoto={usePhoto} onPhotoOpen={openPhotoCapture} onRetryPhoto={retryPhoto} canRetryPhoto={Boolean(lastPhotoRef.current)} preparingPhoto={preparingPhoto} uploadedPhoto={uploadedPhoto} uploadedData={uploadedData} analysis={analysis} analyzing={analyzing} analysisError={analysisError} onAnalyze={analyzePhoto} onAddAnalysis={addAnalyzedMeal} profile={profile} target={target} macroTargets={macroTargets} onLogout={logout} loggingOut={loggingOut} savedProducts={savedProducts} onSaveProducts={(products: SavedPackagedProduct[]) => { setSavedProducts(products); void saveProductState(products); }} onSaveProfileGoals={saveProfileGoals} onSaveProfileMacros={saveProfileMacros} onSaveProfileDietary={saveProfileDietary} onSaveProfileNotifications={saveProfileNotifications} weightLogs={weightLogs} onSaveWeight={saveWeightEntry} onDeleteWeight={deleteWeightEntry} manualStartMode={manualStartMode} manualInitialFood={manualInitialFood} recentFoods={recentFoods} onAddManualFood={addManualFood} previousMeals={previousMeals} onLogPrevious={logPreviousMeal} editingMealName={editingMealContext?.meal.name} onAddIngredientToMeal={addIngredientToMeal} todaysMeals={meals} onAddToExistingMeal={addManualFoodToExistingMeal} backfillNotice={backfillNotice} />}
      <LegalFooter />
    </main>
  );
}

