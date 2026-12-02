/**
 * budgets-api.js
 * ---------------------------------------------------------------------
 * Reads and saves the household's monthly budgets in the Supabase
 * `monthly_budgets` table (one row per month: month 'YYYY-MM', unique,
 * and budgets — each budget group's amount in pounds, e.g.
 * { Groceries: 300, 'Dining Out': 250 }). A month without a row uses
 * the defaults in state.js BUDGETS. Each function throws on failure, so
 * the Overview can say what went wrong.
 * ---------------------------------------------------------------------
 */

import { supabaseClient } from './auth.js';
import { MONTHLY_BUDGETS } from './state.js';

/** Every saved month's budgets: { '2026-10': { Groceries: 300, ... }, ... }. */
export async function fetchMonthlyBudgets() {
  const { data, error } = await supabaseClient
    .from('monthly_budgets')
    .select('month, budgets');

  if (error) throw error;
  return Object.fromEntries((data || []).map((row) => [row.month, row.budgets || {}]));
}

/**
 * Saves a month's budgets (adding its row, or replacing the one it has)
 * and returns them as stored. Row-level security that stops the save
 * changes nothing quietly, so a missing row back is a NO_ROWS error.
 */
export async function saveMonthlyBudgets(month, budgets) {
  const { data, error } = await supabaseClient
    .from('monthly_budgets')
    .upsert({ month, budgets }, { onConflict: 'month' })
    .select('month, budgets');

  if (error) throw error;
  if (!data?.length) throw Object.assign(new Error(`No budgets were saved (${month})`), { code: 'NO_ROWS' });
  return data[0].budgets;
}

// ---- This device's copy, shared by the Overview and Calendar ----------

const BUDGETS_CACHE_KEY = 'ledger-monthly-budgets'; // also cleared on sign-out (auth.js clearLocalData)

/** Replaces MONTHLY_BUDGETS with `budgets` ({ '2026-10': {...} }) and keeps a copy on this device. */
export function storeMonthlyBudgets(budgets) {
  Object.keys(MONTHLY_BUDGETS).forEach((month) => delete MONTHLY_BUDGETS[month]);
  Object.assign(MONTHLY_BUDGETS, budgets);
  try { localStorage.setItem(BUDGETS_CACHE_KEY, JSON.stringify(MONTHLY_BUDGETS)); } catch { /* storage unavailable */ }
}

/**
 * Fills MONTHLY_BUDGETS from this device's copy straight away (call before
 * the first render), then fetches the saved budgets from Supabase and calls
 * `onChange` if they differ, or `onError(error)` if the fetch fails (the
 * defaults, or the copy, stay in place).
 */
export function loadMonthlyBudgets({ onChange = () => {}, onError = () => {} } = {}) {
  try {
    const cached = JSON.parse(localStorage.getItem(BUDGETS_CACHE_KEY));
    if (cached && typeof cached === 'object') Object.assign(MONTHLY_BUDGETS, cached);
  } catch { /* storage unavailable, or nothing kept yet */ }

  fetchMonthlyBudgets()
    .then((budgets) => {
      const changed = JSON.stringify(budgets) !== JSON.stringify(MONTHLY_BUDGETS);
      storeMonthlyBudgets(budgets);
      if (changed) onChange();
    })
    .catch(onError);
}
