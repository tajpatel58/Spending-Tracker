/**
 * trip-budgets.js
 * ---------------------------------------------------------------------
 * Trips as the Overview and Calendar see them: where, when, and each
 * one's budget as the Trips page shows it (budgetInForce) — the sum of
 * its part budgets (the Supabase `trips` table), with what's actually
 * been booked standing in for a booked flight or stay's estimate. Only
 * the Trips page edits them; here they're read. The rules for which
 * spending and events belong to a trip, and how its budget is reached,
 * live here so the Trips page (trips.js) and the rest can't drift apart.
 *
 * A month with a trip in it gets a "Holidays" budget group: the trip's
 * budget (shared by days when a trip runs across two months) against
 * the month's Holiday-category spending. It joins the month's own
 * budgets in Budget vs Actual, the Over budget tile and the Calendar's
 * Max spend per day.
 *
 * The trips are drawn from the copy the Trips page keeps on this device
 * straight away, then checked against Supabase in the background.
 * ---------------------------------------------------------------------
 */

import { localDataCleared } from './auth.js';
import { CALENDAR_EVENTS, TRANSACTIONS } from './data.js';
import { budgetGroupActuals, budgetsFor, getMonthTransactions, isExpense, state } from './state.js';
import { fetchTrips } from './trips-api.js';

// ---- What a trip is made of (shared with the Trips page) ----------------

/** Today, 'YYYY-MM-DD' (local time). */
export const TODAY = (() => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
})();

/** The category whose transactions and calendar events, dated within a trip, belong to it. */
export const TRIP_CATEGORY = 'holiday';

/** The sub-categories a Holiday transaction can be given, in the order they're offered. */
export const HOLIDAY_SUB_CATEGORIES = ['flights', 'stay', 'food', 'activities', 'transport', 'parking', 'shopping', 'other'];

/**
 * The parts of a trip: the Holiday sub-categories a transaction can be
 * given (manual_sub_category in transactions_metadata, stored by id, e.g.
 * 'flights'), plus 'unsorted' for Holiday spending not given one yet.
 * Each is drawn with a category's icon and colour (the Trips page, and the
 * transactions table's menu when a transaction is moved to Holiday). To change the
 * sub-categories, edit this list (and HOLIDAY_SUB_CATEGORIES above).
 */
export const HOLIDAY_PARTS = {
  flights:    { label: 'Flights',        icon: 'holiday',    color: 'var(--cat-holiday)' },
  stay:       { label: 'Stay',           icon: 'housing',    color: 'var(--cat-health)' }, // not --cat-housing: too close to Flights' purple
  food:       { label: 'Food & drink',   icon: 'dining',     color: 'var(--cat-dining)' },
  activities: { label: 'Activities',     icon: 'activities', color: 'var(--cat-activities)' },
  transport:  { label: 'Getting around', icon: 'transport',  color: 'var(--cat-transport)' },
  parking:    { label: 'Parking',        icon: 'parking',    color: 'var(--cat-groceries)' },
  shopping:   { label: 'Shopping',       icon: 'shopping',   color: 'var(--cat-shopping)' },
  other:      { label: 'Other',          icon: 'other',      color: 'var(--cat-birthday)' },
  unsorted:   { label: 'To sort',        icon: 'other',      color: 'var(--cat-other)' }, // no sub-category yet
};

/** The parts a trip's budget is set by: the sub-categories. */
export const BUDGET_PARTS = HOLIDAY_SUB_CATEGORIES;

/**
 * Parts booked ahead (no daily pace); the rest are spent day by day while
 * away. Their budget is only an estimate until they're booked: from the
 * first transaction on, what's booked is the budget (bookedBudget).
 */
export const BOOKED_PARTS = new Set(['flights', 'stay']);

/**
 * Parts listed under "Essentials" above the days, rather than on the day
 * they're dated, so each day lists what was done and eaten that day. Their
 * budgets are set aside in full until the trip's over: money for a flight
 * not booked yet isn't free to spend.
 */
export const ESSENTIAL_PARTS = new Set(['flights', 'stay', 'parking']);

const partOf = (item) => (HOLIDAY_SUB_CATEGORIES.includes(item.subCategory) ? item.subCategory : 'unsorted');

/** A trip's part budgets from a row's part_budgets, as numbers in BUDGET_PARTS order (jsonb doesn't keep the order). */
export const partBudgets = (stored) => Object.fromEntries(BUDGET_PARTS
  .filter((part) => Number(stored?.[part]) > 0)
  .map((part) => [part, Number(stored[part])]));

/** Where a trip is: 'saving' (still to come), 'away', or 'done'. */
export const tripStatus = (trip) => (TODAY < trip.start ? 'saving' : TODAY > trip.end ? 'done' : 'away');

/**
 * A trip's spending and plan: each Holiday transaction, not hidden, dated
 * from its first day to its last, earliest first, counted under its
 * sub-category (or 'unsorted' until it has one); and each Holiday calendar
 * event in the same dates, in time order, an all-day event first on its
 * day. `holidayTxs` and `holidayEvents` can be given, already narrowed to
 * Holiday ones, when tagging many trips at once.
 *   { txs: [{ id, date, part, merchant, who, amount }], events: [{ id, date, time, title, budget, part }] }
 */
export function tripSpending(trip, holidayTxs = null, holidayEvents = null) {
  const txs = holidayTxs || Object.values(TRANSACTIONS).flat().filter((t) => !t.hidden && t.category === TRIP_CATEGORY);
  const events = holidayEvents || CALENDAR_EVENTS.filter((e) => e.category === TRIP_CATEGORY);
  return {
    txs: txs
      .filter((t) => t.date >= trip.start && t.date <= trip.end)
      .sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0))
      .map((t) => ({
        id: t.id,
        date: t.date,
        part: partOf(t),
        merchant: t.merchant,
        who: t.user || 'Unknown', // the account's owner (or the joint account)
        amount: Math.abs(t.amount),
      })),
    events: events
      .filter((e) => e.date >= trip.start && e.date <= trip.end)
      .sort((x, y) => `${x.date} ${x.startTime || ''}`.localeCompare(`${y.date} ${y.startTime || ''}`))
      .map((e) => ({ id: e.id, date: e.date, time: e.startTime, title: e.title, budget: e.budget, part: partOf(e) })),
  };
}

/**
 * A trip's events with what's been spent against each: `paid`, from the
 * spending in its part (on its day, unless it's an essential, often paid
 * for on another day), the last event of those taking whatever's over; and
 * `left`, what's still held for it, so spending and plan aren't counted
 * twice. A finished event with spending against it holds nothing; one with
 * none holds its budget (the payment may not have come through) until the
 * trip's over. A flight or stay with spending against it is settled however
 * far off it is: it's booked, so nothing more is coming. A transaction or
 * event yet to be sorted is never paired up.
 */
export function settleEvents(trip, status) {
  const pairing = (item) => (ESSENTIAL_PARTS.has(item.part) ? item.part : `${item.part} ${item.date}`);
  const unspent = {};
  const lastEvent = {};
  trip.txs.filter((t) => t.part !== 'unsorted').forEach((t) => { unspent[pairing(t)] = (unspent[pairing(t)] || 0) + t.amount; });
  trip.events.forEach((e) => { lastEvent[pairing(e)] = e; });
  return trip.events.map((e) => {
    const key = pairing(e);
    const available = e.part === 'unsorted' ? 0 : unspent[key] || 0;
    const paid = lastEvent[key] === e ? available : Math.min(e.budget, available);
    if (e.part !== 'unsorted') unspent[key] = available - paid;
    const finished = status === 'done' || ((e.date < TODAY || BOOKED_PARTS.has(e.part)) && paid > 0);
    return { ...e, paid, left: finished ? 0 : Math.max(0, e.budget - paid) };
  });
}

/**
 * The budget of a flight or stay that's been booked: what's booked, plus any
 * event in the part still to be paid for (a second hotel, say). Null while
 * it isn't booked, when its saved budget stands. `spending` is anything with
 * byPart and heldBy, like a trip's model.
 */
export const bookedBudget = ({ byPart, heldBy }, part) => (BOOKED_PARTS.has(part) && byPart[part] > 0
  ? byPart[part] + (heldBy[part] || 0)
  : null);

/**
 * A trip's budget in force, as its page shows it: each part's saved budget,
 * with what's booked standing in for a booked part's estimate, summed. A
 * trip with no parts has only its total (or no budget: 0). `trip` has
 * budget (its parts), total, txs and events (tripSpending).
 *   { budget, parts: { flights: 412, food: 300, ... }, byPart, heldBy }
 */
export function budgetInForce(trip) {
  const byPart = Object.fromEntries(Object.keys(trip.budget).map((part) => [part, 0]));
  trip.txs.forEach((t) => { byPart[t.part] = (byPart[t.part] || 0) + t.amount; });
  const heldBy = {};
  settleEvents(trip, tripStatus(trip)).forEach((e) => { heldBy[e.part] = (heldBy[e.part] || 0) + e.left; });
  const hasParts = Object.keys(trip.budget).length > 0;
  const parts = hasParts ? Object.fromEntries(BUDGET_PARTS
    .map((part) => [part, bookedBudget({ byPart, heldBy }, part) ?? (trip.budget[part] || 0)])
    .filter(([, amount]) => amount > 0)) : {};
  const budget = hasParts ? sum(Object.values(parts)) : trip.total ?? 0;
  return { budget, parts, byPart, heldBy };
}

// ---- The trips, as the Overview and Calendar read them ------------------

/** The budget group a month's trips are shown as. */
export const HOLIDAYS_GROUP = 'Holidays';

const TRIPS_CACHE_KEY = 'ledger-trips'; // shared with the Trips page (trips.js); cleared on sign-out
const TRIPS = []; // [{ id, name, start, end, budget: { flights: 420, ... }, total }], earliest first

const sum = (values) => values.reduce((s, v) => s + v, 0);
const sumAbs = (txs) => txs.reduce((s, t) => s + Math.abs(t.amount), 0);

function applyRows(rows) {
  TRIPS.splice(0, TRIPS.length, ...rows
    .filter((row) => row.start_date && row.end_date)
    .map((row) => {
      const budget = partBudgets(row.part_budgets);
      return {
        id: row.id,
        name: row.location || 'Trip',
        start: row.start_date,
        end: row.end_date,
        budget, // per-part budgets, as saved
        total: Object.keys(budget).length ? sum(Object.values(budget)) : row.budget != null && row.budget !== '' ? Number(row.budget) : null,
      };
    })
    .sort((a, b) => a.start.localeCompare(b.start)));
}

/**
 * Fills the trips from this device's copy straight away (call before the
 * first render), then fetches them from Supabase and calls `onChange`
 * if anything that matters here — dates, names, budgets — has changed.
 * A failed fetch keeps what's there and only logs it: the budgets work
 * as before without trips.
 */
export function loadTripBudgets(onChange) {
  try {
    const rows = JSON.parse(localStorage.getItem(TRIPS_CACHE_KEY));
    if (Array.isArray(rows)) applyRows(rows);
  } catch { /* storage unavailable, or nothing kept yet */ }

  fetchTrips()
    .then((rows) => {
      const before = JSON.stringify(TRIPS);
      applyRows(rows);
      if (!localDataCleared) {
        try { localStorage.setItem(TRIPS_CACHE_KEY, JSON.stringify(rows)); } catch { /* storage unavailable */ }
      }
      if (JSON.stringify(TRIPS) !== before) onChange();
    })
    .catch((error) => console.error('[Ledger] Could not load the trips for the budgets:', error));
}

// Whole days between two 'YYYY-MM-DD' dates, free of daylight-saving shifts.
const dayNumber = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 864e5;
const lastDayOf = (month) => `${month}-${String(new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate()).padStart(2, '0')}`;

/** The Holiday transactions, not hidden, in the months a trip runs over (all a trip can be tagged from). */
function holidayTxsFor(trip) {
  const txs = [];
  for (let month = trip.start.slice(0, 7); month <= trip.end.slice(0, 7);) {
    (TRANSACTIONS[month] || []).forEach((t) => { if (!t.hidden && t.category === TRIP_CATEGORY) txs.push(t); });
    const [y, m] = month.split('-').map(Number);
    month = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  }
  return txs;
}

/**
 * The trips with at least a day in `month`, each with its share of its
 * budget in force (budgetInForce, as the Trips page shows it): all of it
 * when the whole trip is in the month, otherwise by days (to the pound),
 * so a trip over a month's end is budgeted in both.
 *   [{ trip, days, budget }]
 */
export function tripsIn(month) {
  const first = `${month}-01`;
  const last = lastDayOf(month);
  return TRIPS.filter((trip) => trip.start <= last && trip.end >= first).map((trip) => {
    const { budget: whole } = budgetInForce({ ...trip, ...tripSpending(trip, holidayTxsFor(trip)) });
    const length = dayNumber(trip.end) - dayNumber(trip.start) + 1;
    const days = dayNumber(trip.end < last ? trip.end : last) - dayNumber(trip.start > first ? trip.start : first) + 1;
    return { trip, days, budget: days >= length ? whole : Math.round((whole * days) / length) };
  });
}

/** True when a month has a trip or any Holiday spending: when the Total spend tile offers its Holidays toggle. */
export function hasHolidays(month) {
  const first = `${month}-01`;
  const last = lastDayOf(month);
  return TRIPS.some((trip) => trip.start <= last && trip.end >= first) || getMonthTransactions(month).some(isHolidaySpend);
}

/**
 * Whether the Total spend tile is counting holidays: its toggle is on and
 * the month has holidays to count (otherwise the toggle isn't offered, and
 * the chart keeps last month's line and the target).
 */
export const heroWithHolidays = () => state.paceWithHolidays && hasHolidays(state.month);

/** The sum of a month's budgets in Budget vs Actual (its trips' included): what it can spend. */
export const budgetTotal = (month) => sum(Object.values(monthBudgets(month)));

/**
 * A month's everyday budget: its budgets less Fixed Expenses and Holidays,
 * which land on set dates rather than through the month — what everyday
 * spending (isEverydayExpense) is set against.
 */
export function everydayBudget(month) {
  const budgets = monthBudgets(month);
  return budgetTotal(month) - (budgets['Fixed Expenses'] || 0) - (budgets[HOLIDAYS_GROUP] || 0);
}

/** The month's share of its trips' budgets (0 without a trip). */
export const holidayBudget = (month) => sum(tripsIn(month).map((t) => t.budget));

/** Holiday-category spending. */
export const isHolidaySpend = (t) => isExpense(t) && t.category === 'holiday';

/** True when a date falls within a trip. */
export const inTrip = (trip, date) => date >= trip.start && date <= trip.end;

/**
 * A month's budgets as Budget vs Actual shows them: its own (budgetsFor),
 * then Holidays when the month has a trip.
 */
export function monthBudgets(month) {
  const budgets = budgetsFor(month);
  const trips = tripsIn(month);
  return trips.length ? { ...budgets, [HOLIDAYS_GROUP]: sum(trips.map((t) => t.budget)) } : budgets;
}

/**
 * What's been spent in each of monthBudgets' groups (budgetGroupActuals,
 * plus Holidays: all the month's Holiday spending, when it has a trip).
 * With `upTo`, only the month's first `upTo` days count.
 */
export function monthActuals(month, upTo = null) {
  const actual = budgetGroupActuals(month, upTo);
  if (tripsIn(month).length) {
    actual[HOLIDAYS_GROUP] = sumAbs(getMonthTransactions(month)
      .filter((t) => isHolidaySpend(t) && (upTo === null || Number(t.date.slice(8, 10)) <= upTo)));
  }
  return actual;
}
