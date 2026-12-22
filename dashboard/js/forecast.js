/**
 * forecast.js
 * ---------------------------------------------------------------------
 * Month maths shared by the Overview and Calendar pages: date helpers,
 * calendar events by date, and the month-end spending forecast. The
 * Calendar shows the forecast's workings; the Overview's spending-trend
 * chart shows it as the faint "still to come" part of this month's bar.
 * ---------------------------------------------------------------------
 */

import { CALENDAR_EVENTS, MONTH_LABEL, TRANSACTIONS } from './data.js';
import {
  getMonthTransactions,
  isEverydayExpense,
  isExpense,
  people,
  sharesOf,
} from './state.js';
import { budgetTotal, everydayBudget, inTrip, isHolidaySpend, tripsIn } from './trip-budgets.js';

/** Zero-pads a day/month number, e.g. 7 -> '07'. */
export const pad2 = (n) => String(n).padStart(2, '0');

/** Number of days in a month key, e.g. '2026-02' -> 28. */
export function daysIn(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}

/** Shifts a month key by n months, e.g. ('2026-01', -1) -> '2025-12'. */
export function shiftMonth(month, n) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

export const sumAbs = (txs) => txs.reduce((s, t) => s + Math.abs(t.amount), 0);

/**
 * Latest transaction date loaded so far, across every account. Statements
 * arrive in batches (usually Sundays), so only days up to this date have
 * real data — later days are still forecast even if they're in the past.
 * Uses the bank's date, so a transaction moved to a later date by hand
 * (e.g. onto next month's event) doesn't mark the month as loaded.
 */
export function lastLoadedDate() {
  return Object.values(TRANSACTIONS).flat().reduce((max, t) => {
    const date = t.originalDate ?? t.date;
    return date > max ? date : max;
  }, '');
}

/**
 * Where the forecast's "spent so far" stops: the latest transaction up to
 * and including today, by the bank's date (not a date changed by hand).
 * Every day after this one is
 * forecast (the daily average plus its event budgets), and spending moved
 * by hand onto one of those days is left out of "spent so far" — so a
 * ticket paid early and moved onto its event's day is counted once, as the
 * event's budget, not twice.
 */
export function spendCutoffDate() {
  const today = todayIso();
  return Object.values(TRANSACTIONS).flat().reduce((max, t) => {
    const date = t.originalDate ?? t.date;
    return date <= today && date > max ? date : max;
  }, '');
}

/**
 * How many days of a month have data loaded: up to the latest loaded
 * transaction in the month it falls in, every day of months before it.
 * Statements arrive in batches, so this can trail today.
 */
export function daysLoaded(month) {
  const loadedTo = lastLoadedDate();
  if (!loadedTo || loadedTo.slice(0, 7) < month) return 0;
  if (loadedTo.slice(0, 7) > month) return daysIn(month);
  return Number(loadedTo.slice(8, 10));
}

/**
 * How far a month's data runs, for the subtitle under the Overview and
 * Calendar greetings (after the page's name), since statements arrive in
 * batches and can trail today — "Up to 25 Oct", "Full month", or "No
 * data yet". (The month itself is in the stepper above.)
 */
export function coverageLine(month) {
  const loaded = daysLoaded(month);
  if (loaded >= daysIn(month)) return 'Full month';
  if (!loaded) return 'No data yet';
  return `Up to ${loaded} ${MONTH_LABEL(month).slice(0, 3)}`;
}

/**
 * Forecasts a month's total spend:
 *     3-month average of monthly fixed expenses
 *   + everyday spend (excl. fixed and holidays) up to the cutoff (spendCutoffDate)
 *   + 3-month daily average (excl. fixed and holidays) × days after the cutoff
 *   + holidays: each trip in the month at its budget (Trips page) until
 *     its last day has loaded, then at what it actually cost; plus any
 *     Holiday spending outside a trip
 *   + event budgets on days after the cutoff (a Holiday event during a trip
 *     is already in the trip's budget, so it isn't counted twice).
 * Both averages cover the previous three months that have data.
 */
export function forecastSpend(month) {
  const txs = getMonthTransactions(month);
  const loadedTo = spendCutoffDate();
  // Spending dated after the cutoff (moved there by hand) is left to that day's event budget.
  const spent = sumAbs(txs.filter((t) => isEverydayExpense(t) && t.date <= loadedTo));

  const history = [1, 2, 3].map((n) => shiftMonth(month, -n)).filter((key) => TRANSACTIONS[key]?.length);
  const historyFixed = history.reduce((s, key) => s + sumAbs(getMonthTransactions(key).filter((t) => t.category === 'fixed_expense')), 0);
  const fixed = history.length ? historyFixed / history.length : 0;
  const historyDays = history.reduce((s, key) => s + daysIn(key), 0);
  // Holidays are one-offs, so they'd inflate a "typical day" — leave them out of the average.
  const historySpend = history.reduce((s, key) => s + sumAbs(getMonthTransactions(key).filter(isEverydayExpense)), 0);
  const dailyAvg = historyDays ? historySpend / historyDays : 0;

  // Holidays: a trip counts at its budget (or what's spent, once that's more)
  // until every day of it has loaded; from then on, at what it cost.
  const holidayTxs = txs.filter(isHolidaySpend);
  const trips = tripsIn(month).map(({ trip, budget }) => {
    const actual = sumAbs(holidayTxs.filter((t) => inTrip(trip, t.date)));
    const done = trip.end <= loadedTo;
    return { name: trip.name, budget, actual, done, amount: done ? actual : Math.max(actual, budget) };
  });
  const holidayOutside = sumAbs(holidayTxs.filter((t) => !tripsIn(month).some(({ trip }) => inTrip(trip, t.date))));
  const holidays = holidayOutside + trips.reduce((s, t) => s + t.amount, 0);
  const coveredByTrip = (e) => e.category === 'holiday' && tripsIn(month).some(({ trip }) => inTrip(trip, e.date));

  let daysLeft = 0;
  let eventBudget = 0;
  let eventCount = 0;
  for (let d = 1; d <= daysIn(month); d += 1) {
    const iso = `${month}-${pad2(d)}`;
    if (iso <= loadedTo) continue;
    daysLeft += 1;
    const events = (EVENTS_BY_DATE[iso] || []).filter((e) => !coveredByTrip(e));
    eventBudget += events.reduce((s, e) => s + e.budget, 0);
    eventCount += events.length;
  }

  const projected = dailyAvg * daysLeft;
  return {
    total: fixed + spent + projected + holidays + eventBudget,
    fixed, spent, projected, dailyAvg, daysLeft, eventBudget, eventCount, loadedTo,
    holidays, holidayOutside, trips,
  };
}

/** Today's date as 'YYYY-MM-DD' in local time. */
export function todayIso() {
  const today = new Date();
  return `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}`;
}

/** Calendar events grouped by date: { '2026-09-14': [ {id,title,budget,category}, ... ] }. */
export const EVENTS_BY_DATE = {};

/** Groups the loaded calendar events (CALENDAR_EVENTS, from data.js) by date into EVENTS_BY_DATE. */
export function indexEvents() {
  Object.keys(EVENTS_BY_DATE).forEach((date) => delete EVENTS_BY_DATE[date]);
  CALENDAR_EVENTS.forEach((e) => (EVENTS_BY_DATE[e.date] || (EVENTS_BY_DATE[e.date] = [])).push(e));
}

/**
 * What a month can be spent: the sum of its budgets in Budget vs Actual
 * (budgetTotal — its own budgets, and its trips' when it has any).
 */
export const spendingAllowance = (month) => budgetTotal(month);

// ---- The month's mood: how the light behind the page reads it ----

const MOOD_MARGIN = 0.05;  // within 5% of where the target says spending should be counts as on pace
const MOOD_MIN_DAYS = 5;   // too early in a month, one shop swings the pace

/**
 * 'under' or 'over' when a month's everyday spending is clearly behind or
 * ahead of its everyday budget (everydayBudget) for the days loaded,
 * otherwise null (on pace, too early to say, or no budget). Everyday
 * spending, since rent landing on the 1st or a trip says nothing about
 * how the month is going.
 */
export function monthMood(month) {
  const days = daysIn(month);
  const loaded = daysLoaded(month);
  if (loaded < Math.min(MOOD_MIN_DAYS, days)) return null;
  const target = everydayBudget(month);
  if (target <= 0) return null;
  const expected = target * (loaded / days);
  const spent = sumAbs(getMonthTransactions(month).filter(isEverydayExpense));
  const lead = (expected - spent) / expected;
  return lead > MOOD_MARGIN ? 'under' : lead < -MOOD_MARGIN ? 'over' : null;
}

/**
 * Tints the light behind the glass to the month's mood (the "Ambience"
 * section of styles.css): greener when it's under pace, warmer when it's
 * over, as it always was otherwise. A change of mood fades in; the first
 * one arrives with the page.
 */
export function applyMood(month) {
  const root = document.documentElement;
  const mood = monthMood(month);
  if ((root.dataset.mood || null) === mood) return;
  if (mood) root.dataset.mood = mood;
  else delete root.dataset.mood;
  if (document.body.classList.contains('is-loading')) return;
  root.classList.remove('mood-shift');
  void root.offsetWidth; // restart the fade
  root.classList.add('mood-shift');
}

// ---- Salaries and savings per person ----

/** Each person's salary paid in a month (the joint account's split evenly): { Taj: 5200, Radhika: 0 }. */
function salaryPaid(month, everyone) {
  const paid = Object.fromEntries(everyone.map((person) => [person, 0]));
  getMonthTransactions(month).filter((t) => t.category === 'salary').forEach((t) => {
    sharesOf(t, everyone).forEach(({ person, weight }) => { paid[person] += t.amount * weight; });
  });
  return paid;
}

/**
 * The salary each person can count on in a month. Everyone is paid once
 * a month, so while a month's statements are still coming in, someone
 * whose salary hasn't landed yet is taken to be paid what they were last
 * month (`expected`). A complete month shows only what was actually paid.
 *   { Taj: { paid: 0, expected: 5200 }, Radhika: { paid: 3900, expected: 0 } }
 */
export function salaries(month) {
  const everyone = people();
  const paid = salaryPaid(month, everyone);
  const stillComingIn = lastLoadedDate().slice(0, 7) <= month;
  const lastMonth = stillComingIn ? salaryPaid(shiftMonth(month, -1), everyone) : {};
  return Object.fromEntries(everyone.map((person) => [person, {
    paid: paid[person],
    expected: stillComingIn && paid[person] <= 0 && lastMonth[person] > 0 ? lastMonth[person] : 0,
  }]));
}

/** Salaries a month is still expecting (see salaries): [{ person: 'Taj', amount: 5200 }]. */
export function expectedSalaries(month) {
  return Object.entries(salaries(month))
    .filter(([, pay]) => pay.expected > 0)
    .map(([person, pay]) => ({ person, amount: pay.expected }));
}

/**
 * Each person's income, spending and savings for a month (biggest saver
 * first). A transaction on someone's own account counts to them, fixed
 * expenses included; anything on the joint account is split evenly
 * between them, and a split transaction as it was split (sharesOf). Income and spending are as the Total saved
 * tile counts them (salary + interest in, including a salary still
 * expected; every expense out), so the savings add up to that tile.
 *   [{ person: 'Taj', income: 5200, expected: 5200, spent: 2900, saved: 2300 }, ...]
 */
export function savingsByPerson(month) {
  const everyone = people();
  const pay = salaries(month);
  const totals = Object.fromEntries(everyone.map((person) => [person, { income: pay[person].expected, expected: pay[person].expected, spent: 0 }]));
  getMonthTransactions(month).forEach((t) => {
    const income = t.category === 'salary' || t.category === 'interest';
    if (!income && !isExpense(t)) return;
    const amount = income ? t.amount : Math.abs(t.amount);
    sharesOf(t, everyone).forEach(({ person, weight }) => { totals[person][income ? 'income' : 'spent'] += amount * weight; });
  });
  return everyone
    .map((person) => ({ person, ...totals[person], saved: totals[person].income - totals[person].spent }))
    .sort((a, b) => b.saved - a.saved);
}
