/**
 * state.js
 * ---------------------------------------------------------------------
 * The dashboard's current view state (selected month, active filters,
 * search text, sort order) plus helpers that derive filtered/aggregated
 * data from TRANSACTIONS for that state. Every render function reads
 * from `state`.
 * ---------------------------------------------------------------------
 */

import { CATEGORIES, EVENT_ONLY_CATEGORIES, TRANSACTIONS } from './data.js';
import { motion } from './motion.js';

/**
 * The month a page opens on: one handed over by the Summary page's month
 * links (used once, then cleared), otherwise the month we're in today.
 */
function openingMonth() {
  let handedOver = null;
  try {
    handedOver = sessionStorage.getItem('ledger-month');
    sessionStorage.removeItem('ledger-month');
  } catch { /* storage unavailable */ }
  const today = new Date();
  return handedOver || `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
}

/** A merchant handed over by quick find on another page (palette.js): searched for on arrival, once. */
export const openingSearch = (() => {
  try {
    const handedOver = sessionStorage.getItem('ledger-search') || '';
    sessionStorage.removeItem('ledger-search');
    return handedOver;
  } catch { return ''; }
})();

export const state = {
  month: openingMonth(), // Overview falls back to the most recent month if this one has no transactions
  categories: new Set(), // table category filter; empty = every category
  users: new Set(),      // table user filter (see spendOwner); empty = everyone
  splits: new Set(),     // table split filter: 'owed' and/or 'settled' (splitStatus); empty = every transaction
  activeAccounts: new Set(), // populated after accounts.csv loads
  selectedTransactionIds: new Set(),
  search: openingSearch.trim().toLowerCase(),
  sort: { key: 'date', dir: 'desc' },
  // The Total spend tile's pace chart without fixed expenses (remembered on this device).
  paceWithoutFixed: (() => { try { return localStorage.getItem('ledger-pace-without-fixed') === '1'; } catch { return false; } })(),
  // ...and with holiday spending (off by default; offered only in a month with holidays). On, the chart
  // drops last month's line and the target, since a month with a trip can't fairly be set against one without.
  paceWithHolidays: (() => { try { return localStorage.getItem('ledger-pace-with-holidays') === '1'; } catch { return false; } })(),
  // The By User doughnut: 'spending' or 'savings' (remembered on this device).
  userMode: (() => { try { return localStorage.getItem('ledger-user-mode') === 'savings' ? 'savings' : 'spending'; } catch { return 'spending'; } })(),
};

// Lookup tables used throughout the rendering code.
export const accountById = {}; // filled in once accounts.csv has loaded
// Event-only categories are included so a calendar event's category can be looked up too.
export const catById = Object.fromEntries([...CATEGORIES, ...EVENT_ONLY_CATEGORIES].map((c) => [c.id, c]));

// Fixed expenses are grouped as their own "user" in the Spending by user
// chart and the table's user filter, rather than counting towards a person.
export const FIXED_EXPENSES_LABEL = 'Fixed Expenses';

/** Who a transaction's spend belongs to: 'Fixed Expenses', or its user. */
export function spendOwner(t) {
  return t.category === 'fixed_expense' ? FIXED_EXPENSES_LABEL : (t.user || 'Unknown');
}

/** Every spend owner across all loaded transactions: Fixed Expenses, then users A–Z. */
export function spendOwners() {
  const users = new Set(Object.values(TRANSACTIONS).flat().map((t) => t.user || 'Unknown'));
  return [FIXED_EXPENSES_LABEL, ...[...users].sort()];
}

/** True for the shared (joint) account, as opposed to one person's. */
const isJointOwner = (owner) => /^joint$/i.test(owner || '');

/** The people the household's money belongs to: every account owner except the joint account (e.g. Radhika, Taj). */
export function people() {
  return spendOwners().filter((owner) => owner !== FIXED_EXPENSES_LABEL && owner !== 'Unknown' && !isJointOwner(owner));
}

/** True when a transaction's spend has been split between people (see split-editor.js). */
export const isSplit = (t) => Boolean(t.split && Object.keys(t.split).length > 1);

/**
 * Who a transaction's money belongs to, and how much of it each:
 * [{ person, weight }], the weights adding up to 1. A split transaction
 * goes by its split; otherwise it's its account's owner, or, for the
 * joint account, every person, shared evenly. (Fixed expenses count to
 * whoever's account paid them, like everything else.)
 */
export function sharesOf(t, everyone = people()) {
  if (isSplit(t)) {
    const shares = Object.entries(t.split)
      .filter(([person, weight]) => weight > 0 && everyone.includes(person))
      .map(([person, weight]) => ({ person, weight }));
    if (shares.length) return shares;
  }
  const owner = t.user || 'Unknown';
  if (isJointOwner(owner)) return everyone.map((person) => ({ person, weight: 1 / everyone.length }));
  return everyone.includes(owner) ? [{ person: owner, weight: 1 }] : [];
}

/**
 * Where a transaction stands for the table's Split filter: 'owed' while
 * someone still owes the card's owner for it, 'settled' once paid back
 * (or when nothing was owed, e.g. the joint account paid), null if it
 * isn't split.
 */
export function splitStatus(t) {
  if (!isSplit(t)) return null;
  return spendShares(t).some(({ owes }) => owes) ? 'owed' : 'settled';
}

/**
 * Whose spend a transaction counts as in the Spending by user chart and
 * the table's user filter, and how much of it each: [{ owner, weight, owes }].
 * Fixed expenses stay together as their own owner; a split transaction
 * goes by its split; anything else is its account's owner.
 *
 * `owes` names who a share is still owed to: the person whose card paid,
 * until the split is marked settled. It's null for the payer's own share,
 * once settled, and when the joint account paid (that money is already shared).
 */
export function spendShares(t) {
  if (t.category !== 'fixed_expense' && isSplit(t)) {
    const payer = t.user || 'Unknown';
    const owing = !t.splitSettled && !isJointOwner(payer);
    const shares = Object.entries(t.split)
      .filter(([, weight]) => weight > 0)
      .map(([owner, weight]) => ({ owner, weight, owes: owing && owner !== payer ? payer : null }));
    if (shares.length) return shares;
  }
  return [{ owner: spendOwner(t), weight: 1, owes: null }];
}

/** A spend owner's colour as a CSS var() — fixed by name, so it never changes month to month. */
export function spendOwnerColor(owner) {
  if (owner === FIXED_EXPENSES_LABEL) return 'var(--cat-fixed-expense)';
  const index = spendOwners().indexOf(owner) - 1; // -1 skips Fixed Expenses
  return `var(--user-${(Math.max(index, 0) % 3) + 1})`;
}

/** Clears the loading placeholders once the page has rendered real data. */
export function finishLoading() {
  document.body.classList.remove('is-loading');
  document.body.removeAttribute('aria-busy');
  const reveal = () => motion.reveal();
  const root = document.documentElement;
  if (!root.classList.contains('is-launching')) { reveal(); return; }
  // Launch mark showing (first page of a visit): let it finish drawing, then
  // lift it as the cards rise in beneath it.
  setTimeout(() => {
    root.classList.add('is-launched');
    reveal();
    setTimeout(() => root.classList.remove('is-launching', 'is-launched'), 700);
  }, Math.max(0, LAUNCH_MS - performance.now()));
}

/** How long (from page start) the launch mark stays up at least: long enough to finish drawing. */
const LAUNCH_MS = 1500;
/** Roughly how long the cards, counting figures and charts take to draw in once revealed. */
const ENTRANCE_MS = 2600;

/**
 * Runs `task` once the page's entrance has played (the launch mark, then
 * the cards rising and charts drawing in) and the browser is idle, so
 * work it doesn't need straight away doesn't cost the entrance frames.
 * Call after finishLoading.
 */
export function afterEntrance(task) {
  const launching = document.documentElement.classList.contains('is-launching');
  const delay = motion.reduced() ? 0 : Math.max(0, launching ? LAUNCH_MS - performance.now() : 0) + ENTRANCE_MS;
  setTimeout(() => {
    if ('requestIdleCallback' in window) requestIdleCallback(task, { timeout: 1000 });
    else task();
  }, delay);
}

/** Swaps the loading placeholders for a short message with a Retry button. */
export function showLoadError(error) {
  console.error('[Ledger] Failed to load the dashboard:', error);
  finishLoading();
  // Blank the figures so the page doesn't show placeholder "£0"s as if they were real.
  document.querySelectorAll('.stat-tile__value').forEach((el) => { el.textContent = '—'; });
  document.querySelectorAll('.stat-tile__delta').forEach((el) => { el.textContent = ''; });
  const banner = document.createElement('div');
  banner.className = 'load-error';
  banner.setAttribute('role', 'alert');
  banner.innerHTML = `
    <span>Couldn't load your spending data.</span>
    <button type="button" class="load-error__retry">Retry</button>`;
  banner.querySelector('button').addEventListener('click', () => window.location.reload());
  document.querySelector('main').prepend(banner);
}

/** True for anything that counts as spending rather than income. */
export function isExpense(t) {
  return !['salary', 'interest', 'refund'].includes(t.category);
}

/** Expenses minus fixed costs (rent, bills) — used for the category/user donuts. */
export function isVariableExpense(t) {
  return isExpense(t) && t.category !== 'fixed_expense';
}

/**
 * Everyday spending: expenses minus fixed costs and holidays. Trips are
 * one-offs budgeted on the Trips page, so they'd inflate a "typical day" —
 * used for daily averages and the forecast's spend so far.
 */
export function isEverydayExpense(t) {
  return isVariableExpense(t) && t.category !== 'holiday';
}

/**
 * The average everyday spend (isEverydayExpense: no fixed costs or
 * holidays) per day that had any: days with nothing spent don't pull it
 * down, so it reads as what a typical spending day costs.
 *   { avg, days } — days is how many days had everyday spending
 */
export function everydayDailyAverage(txs) {
  const everyday = txs.filter(isEverydayExpense);
  const days = new Set(everyday.map((t) => t.date)).size;
  const total = everyday.reduce((s, t) => s + Math.abs(t.amount), 0);
  return { avg: days ? total / days : 0, days };
}

/** What the Total spend tile counts, as its "Fixed" and "Holidays" switches are set. */
export function isHeroExpense(t) {
  if (!isExpense(t)) return false;
  if (state.paceWithoutFixed && t.category === 'fixed_expense') return false;
  return state.paceWithHolidays || t.category !== 'holiday';
}

// The default monthly budget for each group, and the order the groups are
// shown in. A month's own budgets, edited on the Overview, are saved to the
// Supabase `monthly_budgets` table (MONTHLY_BUDGETS, read through budgetsFor).
export const BUDGETS = {
  'Fixed Expenses': 800,
  'Dining Out': 250,
  Groceries: 250,
  Shopping: 150,
  Transport: 150,
  Extras: 400,
};

/** Each month's saved budgets, from `monthly_budgets`: { '2026-10': { Groceries: 300, ... } }. */
export const MONTHLY_BUDGETS = {};

/** A month's budget for each group: its saved amounts, and the default for any group it hasn't saved. */
export function budgetsFor(month) {
  const saved = MONTHLY_BUDGETS[month] || {};
  return Object.fromEntries(Object.entries(BUDGETS).map(([group, amount]) => [
    group,
    saved[group] != null && Number.isFinite(Number(saved[group])) ? Number(saved[group]) : amount,
  ]));
}

// Maps raw category IDs into the budget groups shown on the dashboard.
// null keeps a category out of every group: Holiday spending is budgeted
// trip by trip (Trips page) instead.
export const BUDGET_GROUPS = {
  dining: 'Dining Out',
  groceries: 'Groceries',
  housing: 'Fixed Expenses',
  shopping: 'Shopping',
  transport: 'Transport',
  health: 'Extras',
  holiday: null,
  subscriptions: 'Extras',
  fixed_expense: 'Fixed Expenses',
  'birthday/gifts': 'Extras',
  activities: 'Extras',
  other: 'Extras',
};

/** The budget group a category's spending counts towards: 'Extras' when it isn't mapped, null when it's kept out. */
export const budgetGroupOf = (category) => (category in BUDGET_GROUPS ? BUDGET_GROUPS[category] : 'Extras');

/** Each budget group's colour, shared by the budget bars and the Over budget tile's strip. */
export const BUDGET_GROUP_COLORS = {
  'Fixed Expenses': 'var(--cat-fixed-expense)',
  'Dining Out': 'var(--cat-dining)',
  Groceries: 'var(--cat-groceries)',
  Shopping: 'var(--cat-shopping)',
  Transport: 'var(--cat-transport)',
  Extras: 'var(--budget-extras)',
  Holidays: 'var(--cat-holiday)', // a month's trips, budgeted on the Trips page (trip-budgets.js)
};

/** Sums the (absolute) amount of a list of transactions, grouped by category. */
export function categoryTotals(txs) {
  const totals = {};
  txs.forEach((t) => { totals[t.category] = (totals[t.category] || 0) + Math.abs(t.amount); });
  return totals;
}

/**
 * Expense totals for a month, grouped into the budget groups above, e.g. { Groceries: 212.40, ... }.
 * With `upTo`, only the month's first `upTo` days count.
 */
export function budgetGroupActuals(month, upTo = null) {
  const actual = {};
  const txs = getMonthTransactions(month).filter((t) => isExpense(t) && (upTo === null || Number(t.date.slice(8, 10)) <= upTo));
  Object.entries(categoryTotals(txs)).forEach(([categoryId, amount]) => {
    const group = budgetGroupOf(categoryId);
    if (group) actual[group] = (actual[group] || 0) + amount;
  });
  return actual;
}

/**
 * Transactions for a given month, with hidden transactions and
 * unselected accounts already filtered out.
 * API: replace with `fetch(`/api/transactions?month=${month}&accounts=${[...state.activeAccounts]}`)`
 */
export function getMonthTransactions(month) {
  const all = TRANSACTIONS[month] || [];
  return all.filter((t) => {
    if (t.hidden === true) return false;
    return state.activeAccounts.has(t.account);
  });
}

/** Total spend (expenses only) for a given month. */
export function monthTotal(month) {
  return getMonthTransactions(month)
    .filter(isExpense)
    .reduce((sum, t) => sum + Math.abs(t.amount), 0);
}

/** Transactions for the current month, after category filters and search are applied. */
export function getFilteredTransactions() {
  return getMonthTransactions(state.month)
    .filter((t) => !state.categories.size || state.categories.has(t.category))
    .filter((t) => !state.users.size || spendShares(t).some(({ owner }) => state.users.has(owner)))
    .filter((t) => !state.splits.size || state.splits.has(splitStatus(t)))
    .filter((t) => !state.search || t.merchant.toLowerCase().includes(state.search));
}
