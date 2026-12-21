/**
 * charts.js
 * ---------------------------------------------------------------------
 * Renders the charts: the month's running total in the Total spend
 * tile, spending by category, spending by user, the 6-month spending
 * trend, and budget vs actual. Uses Chart.js, loaded via CDN in
 * index.html.
 * ---------------------------------------------------------------------
 */

import { barEntrance, donutEntrance, drawChart, drawInLine, fade, htmlTooltip, playDrawIn, stripePattern } from './chart-kit.js';
import { CATEGORIES, MONTH_LABEL, MONTHS, TRANSACTIONS } from './data.js';
import { setMonth, syncTableFilters } from './filters.js';
import {
  daysIn,
  daysLoaded,
  forecastSpend,
  savingsByPerson,
  shiftMonth,
  spendingAllowance,
  sumAbs,
  todayIso,
} from './forecast.js';
import { closeBudgetEditor } from './budget-editor.js';
import { cssVar, currency, currencyShort, escapeAttr, formatDate, moneyMarkup, signedFixed } from './format.js';
import { motion } from './motion.js';
import {
  BUDGET_GROUP_COLORS,
  budgetGroupOf,
  catById,
  categoryTotals,
  getMonthTransactions,
  isExpense,
  isHeroExpense,
  isVariableExpense,
  spendOwnerColor,
  spendShares,
  state,
} from './state.js';
import { renderTable, settleAllOwed } from './table.js';
import { hasHolidays, heroWithHolidays, HOLIDAYS_GROUP, monthActuals, monthBudgets, tripsIn } from './trip-budgets.js';

let categoryChart, trendChart, userChart, paceChart;

const LEGEND_LIMIT = 6;               // legend rows shown before "+N more"
const TREND_MONTHS = 6;               // months on the Spending trend chart
const expandedLegends = new Set();    // legends the viewer has expanded (kept across re-renders)
const drawnCharts = new Set();        // charts that have played their first, slower draw-in

/**
 * True the first time a chart is drawn on this page load (and motion is
 * allowed): that render sweeps/grows in slowly; later re-renders (month
 * changes, refreshes) stay quick.
 */
function isFirstDraw(id) {
  if (drawnCharts.has(id)) return false;
  drawnCharts.add(id);
  return !motion.reduced();
}

const shareOf = (part, whole) => {
  const pct = whole ? (part / whole) * 100 : 0;
  return pct > 0 && pct < 1 ? '<1%' : `${Math.round(pct)}%`;
};

/** Blends two '#RRGGBB' colours: t = 0 gives `a`, 1 gives `b`. */
function mixHex(a, b, t) {
  const rgb = (hex) => hex.replace('#', '').match(/../g).map((h) => parseInt(h, 16));
  const [x, y] = [rgb(a), rgb(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Draws a doughnut with a label in its centre and a legend beside it.
 * The centre shows the total; hovering (or tapping) a slice or its legend
 * row lifts that slice, dims the rest and swaps the centre to its name,
 * amount and share. Legends longer than LEGEND_LIMIT get a "+N more" toggle.
 *
 * With `onSelect`, choosing the highlighted slice (a click on desktop,
 * where hovering highlights it; a second tap on touch screens) or a
 * legend row (click, tap or Enter) calls onSelect(entry). `sweep` redraws
 * the ring sweeping round, as when the doughnut switches to new contents.
 *
 *   entries: [{ id, label, total, color: 'var(--token)' or '#RRGGBB' }]
 *   noun: ['category', 'categories'] — for the centre's "10 categories"
 *   count: the number the centre counts, when it isn't entries.length
 *   centerMeta(entry): the centre's small line for a highlighted entry
 *     (default "42% of total")
 *
 * An entry can be negative (e.g. a person who spent more than they
 * earned): it gets no slice, and its legend amount is shown in rose.
 * An entry's `badge` ({ text, title, spoken }) adds a small tag after its
 * legend name, e.g. "Est." on a person whose salary is assumed.
 */
function renderDonut({ chart, canvasId, legendId, entries, totalLabel, noun, emptyText, onSelect, sweep = false, count = entries.length, centerMeta }) {
  const canvas = document.getElementById(canvasId);
  const wrap = canvas.parentElement;
  const legend = document.getElementById(legendId);
  const colors = entries.map((e) => (e.color.startsWith('var(') ? cssVar(e.color.slice(4, -1)) : e.color));
  // A hatched entry (money still owed, in the By User doughnut) is drawn in stripes of its colour.
  const hatches = entries.map((e, i) => (e.hatched ? {
    lit: stripePattern(colors[i], { fill: 0.24, line: 0.85 }),
    dim: stripePattern(colors[i], { fill: 0.07, line: 0.24 }),
  } : null));
  const total = entries.reduce((s, e) => s + e.total, 0);
  const drawn = entries.some((e) => e.total > 0); // anything to draw a slice for
  let active = null;
  let activatedAt = 0;
  let pointer = 'mouse'; // how the last press came in: a touch tap highlights, a second one selects

  // ---- Centre label ----
  let center = wrap.querySelector('.donut-center');
  if (!center) {
    center = document.createElement('div');
    center.className = 'donut-center';
    center.setAttribute('aria-hidden', 'true');
    center.innerHTML = '<span class="donut-center__label"></span><span class="donut-center__value"></span><span class="donut-center__meta"></span>';
    wrap.appendChild(center);
  }
  const [labelEl, valueEl, metaEl] = center.children;
  const showCenter = (index) => {
    const e = entries[index];
    center.classList.toggle('is-focused', Boolean(e));
    labelEl.textContent = e ? e.label : totalLabel;
    valueEl.textContent = currencyShort(e ? e.total : total);
    metaEl.textContent = e
      ? (centerMeta ? centerMeta(e) : `${shareOf(e.total, total)} of total`)
      : `${count} ${noun[count === 1 ? 0 : 1]}`;
    if (e) center.style.setProperty('--focus-color', colors[index]);
  };

  // ---- Chart ----
  const firstDraw = isFirstDraw(canvasId);
  const instance = drawChart(chart, canvas, {
    type: 'doughnut',
    data: {
      labels: entries.map((e) => e.label),
      datasets: [{
        data: drawn ? entries.map((e) => Math.max(0, e.total)) : [1],
        backgroundColor: drawn
          ? (c) => {
            const lit = active === null || c.dataIndex === active;
            const hatch = hatches[c.dataIndex];
            if (hatch) return lit ? hatch.lit : hatch.dim;
            return lit ? colors[c.dataIndex] : fade(colors[c.dataIndex], 0.28);
          }
          : [cssVar('--border')],
        // A slim ring of rounded slices with real gaps between them.
        borderWidth: 0,
        spacing: entries.length > 1 ? 3 : 0,
        borderRadius: 3, // softened ends; fully round turns small slices into beads
        hoverOffset: 6,
      }],
    },
    options: {
      cutout: '84%',
      layout: { padding: 8 }, // room for the lifted slice
      plugins: { legend: { display: false }, tooltip: { enabled: false } },
      // First load: the ring opens out as it sweeps round. Switching contents: just the sweep. Other changes are quick.
      animation: firstDraw ? donutEntrance() : sweep ? { duration: 750, easing: 'easeOutQuart' } : { duration: 350 },
      onHover: (_event, elements) => setActive(drawn && elements.length ? elements[0].index : null),
      // Touch screens: a tap highlights a slice; tapping it again selects it (or,
      // without onSelect, clears it), as does tapping the middle.
      onClick: (_event, elements) => {
        const index = drawn && elements.length ? elements[0].index : null; // the grey placeholder ring isn't an entry
        // A tap fires touchstart (which already highlighted it) then click — don't let the click act on it too.
        if (pointer !== 'mouse' && index === active && Date.now() - activatedAt < 500) return;
        if (index !== null && index === active && onSelect) {
          // Selecting usually redraws this chart, so let Chart.js finish handling the click first.
          setTimeout(() => onSelect(entries[index]), 0);
          return;
        }
        setActive(index === active ? null : index);
      },
    },
  });

  function setActive(index) {
    if (!entries.length || index === active) return;
    active = index;
    activatedAt = Date.now();
    instance.setActiveElements(index === null ? [] : [{ datasetIndex: 0, index }]);
    instance.update('none');
    showCenter(index);
    legend.querySelectorAll('[data-index]').forEach((li) => {
      li.classList.toggle('is-active', Number(li.dataset.index) === index);
    });
    legend.classList.toggle('has-active', index !== null);
  }
  canvas.onmouseleave = () => setActive(null);
  canvas.onpointerdown = (event) => { pointer = event.pointerType; };
  canvas.style.cursor = onSelect && entries.length ? 'pointer' : '';

  // ---- Legend ----
  const expanded = expandedLegends.has(legendId);
  const extra = Math.max(0, entries.length - LEGEND_LIMIT);
  legend.classList.toggle('is-expanded', expanded);
  legend.classList.toggle('is-selectable', Boolean(onSelect));
  legend.classList.remove('has-active'); // a fresh chart starts with nothing highlighted
  legend.innerHTML = entries.map((e, i) => `
    <li data-index="${i}" data-id="${escapeAttr(e.id)}" tabindex="0" style="--i:${Math.min(i, LEGEND_LIMIT)}"${i >= LEGEND_LIMIT ? ' class="legend__extra"' : ''}>
      <span class="legend__swatch${e.hatched ? ' legend__swatch--hatched' : ''}" style="${e.hatched ? `--swatch:${e.color}` : `background:${e.color}`}"></span>
      <span class="legend__name">${escapeAttr(e.label)}</span>
      ${e.badge ? `<span class="est-badge" title="${escapeAttr(e.badge.title)}"><span aria-hidden="true">${escapeAttr(e.badge.text)}</span><span class="visually-hidden">${escapeAttr(e.badge.spoken)}</span></span>` : ''}
      <span class="legend__amount${e.total < 0 ? ' is-negative' : ''}">${currencyShort(e.total)}</span>
    </li>
  `).join('')
    + (extra ? `<li class="legend__toggle"><button type="button">${expanded ? 'Show less' : `+${extra} more`}</button></li>` : '')
    || `<li class="legend__name">${emptyText}</li>`;

  const rowIndex = (event) => {
    const li = event.target.closest('[data-index]');
    return li ? Number(li.dataset.index) : null;
  };
  legend.onmouseover = (event) => { const i = rowIndex(event); if (i !== null) setActive(i); };
  legend.onmouseleave = () => setActive(null);
  legend.onfocusin = (event) => { const i = rowIndex(event); if (i !== null) setActive(i); };
  legend.onfocusout = (event) => { if (!legend.contains(event.relatedTarget)) setActive(null); };
  legend.onclick = (event) => {
    if (event.target.closest('.legend__toggle')) {
      expanded ? expandedLegends.delete(legendId) : expandedLegends.add(legendId);
      renderDonut.rerender[legendId]?.();
      return;
    }
    const i = rowIndex(event);
    if (i === null) return;
    if (onSelect) { onSelect(entries[i]); return; }
    setActive(i === active ? null : i); // tap on touch screens
  };
  legend.onkeydown = (event) => {
    const i = rowIndex(event);
    if (i === null || !onSelect || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    onSelect(entries[i], { keyboard: true });
  };

  canvas.setAttribute('aria-label', entries.length
    ? `${totalLabel} ${currency(total)}: ${entries.map((e) => `${e.label} ${currency(e.total)} (${shareOf(e.total, total)})`).join(', ')}`
    : emptyText);
  showCenter(null);
  return instance;
}
renderDonut.rerender = {};

let categoryDrill = null; // the category the doughnut is opened into, if any

/**
 * Renders the "spending by category" doughnut (excl. fixed expenses).
 * Choosing a category opens it: the ring sweeps round into that
 * category's merchants, shaded from its colour, with a back arrow (or
 * Escape) to return and "Show transactions" to filter the table to it.
 * It stays open across month changes while the category has spending.
 * `sweep` plays the sweep (when opening or closing).
 */
export function renderCategoryChart({ sweep = false } = {}) {
  const variable = getMonthTransactions(state.month).filter(isVariableExpense);
  const totals = categoryTotals(variable);
  if (categoryDrill && !totals[categoryDrill]) categoryDrill = null;
  const category = categoryDrill && catById[categoryDrill];

  let entries;
  if (category) {
    // One slice per merchant, in shades of the category's colour.
    entries = shadeEntries(merchantEntries(variable.filter((t) => t.category === category.id)), category.color);
  } else {
    entries = CATEGORIES
      .filter((c) => isVariableExpense({ category: c.id }))
      .map((c) => ({ id: c.id, label: c.label, color: c.color, total: totals[c.id] || 0 }))
      .filter((c) => c.total > 0)
      .sort((a, b) => b.total - a.total);
  }

  categoryChart = renderDonut({
    chart: categoryChart,
    canvasId: 'category-chart',
    legendId: 'category-legend',
    entries,
    totalLabel: category ? category.label : 'Excl. fixed',
    noun: category ? ['merchant', 'merchants'] : ['category', 'categories'],
    emptyText: 'No spending this month',
    onSelect: category ? null : (entry, how) => openCategory(entry.id, how),
    sweep,
  });

  document.getElementById('category-chart-meta').textContent = `${entries.length} categories`;
  setDrillHeader('category', category ? category.label : null, 'Spending by category', sweep);
}

/**
 * Updates a doughnut tile's header for being opened (`drilledLabel`) or
 * not: the title, back arrow, "Show transactions" and meta. Elements are
 * found by prefix, e.g. 'category' -> #category-chart-title. `sweep`
 * lets the title and legend settle in with the new ring.
 */
function setDrillHeader(prefix, drilledLabel, title, sweep) {
  const drilled = drilledLabel !== null;
  const tile = document.getElementById(`${prefix}-chart`).closest('.chart-tile');
  tile.classList.toggle('is-drilled', drilled);
  document.getElementById(`${prefix}-chart-title`).textContent = drilled ? drilledLabel : title;
  document.getElementById(`${prefix}-back`).hidden = !drilled;
  document.getElementById(`${prefix}-show-table`).hidden = !drilled;
  // The header's right-hand side (its meta, or the By User Spending/Savings switch) makes way for "Show transactions".
  const meta = document.getElementById(`${prefix}-chart-meta`);
  if (meta) meta.hidden = drilled;
  const mode = document.getElementById(`${prefix}-mode`);
  if (mode) mode.hidden = drilled;
  if (sweep && !motion.reduced()) {
    tile.classList.remove('is-switching');
    void tile.offsetWidth;
    tile.classList.add('is-switching');
    clearTimeout(tile.switchTimer);
    tile.switchTimer = setTimeout(() => tile.classList.remove('is-switching'), 700);
  }
}
renderDonut.rerender['category-legend'] = () => renderCategoryChart();

/**
 * Opens the doughnut into a category's merchants (or, with null, back
 * to all categories). From the keyboard, focus moves to the back arrow.
 */
function openCategory(categoryId, { keyboard = false } = {}) {
  categoryDrill = categoryId;
  expandedLegends.delete('category-legend'); // each view starts with its legend folded
  renderCategoryChart({ sweep: true });
  if (categoryId && keyboard) document.getElementById('category-back').focus({ preventScroll: true });
}

/** Wires up the category doughnut's back arrow, Escape and "Show transactions". */
export function initCategoryDrill() {
  initDrill({
    prefix: 'category',
    current: () => categoryDrill,
    open: openCategory,
    showTable: () => setCategoryFilter(categoryDrill),
  });
}

/**
 * Wires up an openable doughnut's back arrow, Escape (while the pointer
 * is over the tile or focus is in it) and "Show transactions", which
 * filters the table and scrolls to it.
 */
function initDrill({ prefix, current, open, showTable }) {
  const tile = document.getElementById(`${prefix}-chart`).closest('.chart-tile');
  const back = document.getElementById(`${prefix}-back`);
  back.addEventListener('click', (event) => {
    const from = current();
    open(null);
    // From the keyboard (Enter, or Escape below), focus returns to the opened row.
    if (event.detail === 0) document.querySelector(`#${prefix}-legend [data-id="${CSS.escape(from)}"]`)?.focus({ preventScroll: true });
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !current()) return;
    if (tile.matches(':hover') || tile.contains(document.activeElement)) back.click();
  });
  document.getElementById(`${prefix}-show-table`).addEventListener('click', () => {
    showTable();
    document.querySelector('.table-tile').scrollIntoView({ block: 'start', behavior: motion.reduced() ? 'auto' : 'smooth' });
  });
}

/** Filters the transactions table down to a single category. */
export function setCategoryFilter(categoryId) {
  state.categories = new Set([categoryId]);
  syncTableFilters();
  renderTable();
}

let userDrill = null;        // the user the doughnut is opened into, if any
const USER_DRILL_LIMIT = 10; // transactions given their own slice when opened into a user

/** One doughnut entry per merchant (names matched regardless of case/spacing), biggest first. */
function merchantEntries(transactions) {
  const byMerchant = new Map();
  transactions.forEach((t) => {
    const key = t.merchant.trim().toLowerCase();
    const entry = byMerchant.get(key) || { id: key, label: t.merchant.trim(), total: 0 };
    entry.total += Math.abs(t.amount);
    byMerchant.set(key, entry);
  });
  return [...byMerchant.values()].sort((a, b) => b.total - a.total);
}

/** Colours entries in shades of `color`, fading towards the card for smaller ones. */
function shadeEntries(entries, color) {
  const base = color.startsWith('var(') ? cssVar(color.slice(4, -1)) : color;
  const surface = cssVar('--surface');
  entries.forEach((e, i) => { e.color = mixHex(base, surface, entries.length > 1 ? (i / (entries.length - 1)) * 0.62 : 0); });
  return entries;
}

/**
 * Renders the "By User" doughnut, in one of two modes (the Spending /
 * Savings switch in its header, state.userMode):
 *
 * Spending — fixed expenses get their own slice rather than counting
 * towards a user, so spend splits into Fixed Expenses plus each account
 * owner (e.g. Joint, Taj). Choosing one opens it, as the category doughnut
 * does: into its biggest transactions (the rest share one "Other" slice),
 * with a back arrow (or Escape) and "Show transactions" to filter the table.
 *
 * Savings — what each person saved: their income less their spending,
 * with the joint account split evenly between them (savingsByPerson).
 *
 * Colours follow the user (see spendOwnerColor), not their rank, so they
 * don't swap month to month.
 */
export function renderUserChart({ sweep = false } = {}) {
  if (state.userMode === 'savings') {
    renderUserSavings(sweep);
    return;
  }
  const expenses = (TRANSACTIONS[state.month] || []).filter((transaction) => !transaction.hidden && isExpense(transaction));
  const totals = {};
  // What each person still owes for split transactions someone else paid: { Radhika: { Taj: 51.84 } }.
  const owed = {};
  // A split transaction counts to each person by their share of it (spendShares);
  // a share still owed to whoever paid is kept apart, to draw hatched beside them.
  expenses.forEach((transaction) => {
    spendShares(transaction).forEach(({ owner, weight, owes }) => {
      const amount = Math.abs(transaction.amount) * weight;
      totals[owner] = (totals[owner] || 0) + amount;
      if (owes) (owed[owner] ||= {})[owes] = (owed[owner][owes] || 0) + amount;
    });
  });
  if (userDrill && !totals[userDrill]) userDrill = null;

  let entries;
  let count;
  if (userDrill) {
    // The user's biggest transactions, in shades of their colour; the rest share a grey "Other" slice.
    // Each with the user's share of it: all of it, or their part of a split one.
    // A share still owed to whoever paid says so ("· owes Taj").
    const own = expenses
      .map((t) => ({ t, part: spendShares(t).find(({ owner }) => owner === userDrill) }))
      .filter(({ part }) => part?.weight > 0)
      .map(({ t, part }) => ({ t, share: part.weight, owes: part.owes, total: Math.abs(t.amount) * part.weight }))
      .sort((a, b) => b.total - a.total);
    count = own.length;
    entries = shadeEntries(own.slice(0, USER_DRILL_LIMIT).map(({ t, share, owes, total }, i) => ({
      id: String(t.id ?? i),
      label: `${t.merchant.trim()} · ${formatDate(t.date).replace(/^0/, '')}${owes ? ` · owes ${owes}` : share < 1 ? ' · split' : ''}`,
      total,
    })), spendOwnerColor(userDrill));
    const rest = own.slice(USER_DRILL_LIMIT);
    if (rest.length) {
      entries.push({
        id: 'other',
        label: `Other (${rest.length})`,
        total: rest.reduce((sum, { total }) => sum + total, 0),
        color: cssVar('--border'),
      });
    }
  } else {
    // Each person's slice (biggest first), then, right after it and hatched in their
    // colour, what they still owe for split transactions someone else's card paid,
    // netted both ways: if Taj owes Radhika £11.75 and she owes him £163.30, only her
    // £151.55 is hatched (netTransfers, as "Settle up" shows), and the rest is solid.
    const netOwed = {};
    netTransfers(owedPairs(owed)).forEach(({ from, to, amount }) => { (netOwed[from] ||= {})[to] = amount; });
    entries = Object.entries(totals)
      .filter(([, total]) => total > 0)
      .sort(([, a], [, b]) => b - a)
      .flatMap(([user, total]) => {
        const owing = Object.entries(netOwed[user] || {});
        const stillOwed = owing.reduce((sum, [, amount]) => sum + amount, 0);
        return [
          { id: user, label: user, total: total - stillOwed, color: spendOwnerColor(user) },
          ...owing.map(([payer, amount]) => ({
            id: `${user}\u2192${payer}`, // a separate slice, opening into the same person
            person: user,
            owes: payer,
            label: `${user} owes ${payer}`,
            total: amount,
            color: spendOwnerColor(user),
            hatched: true,
          })),
        ];
      })
      .filter((entry) => entry.total >= 0.005);
  }
  const spendTotal = entries.reduce((sum, e) => sum + e.total, 0);
  renderOwedStrip(userDrill ? null : { owed, owing: expenses.filter((t) => spendShares(t).some(({ owes }) => owes)) });

  userChart = renderDonut({
    chart: userChart,
    canvasId: 'user-chart',
    legendId: 'user-legend',
    entries,
    totalLabel: userDrill || 'Total spend',
    noun: userDrill ? ['transaction', 'transactions'] : ['group', 'groups'],
    count,
    emptyText: 'No spending this month',
    onSelect: userDrill ? null : (entry, how) => openUser(entry.person || entry.id, how),
    // A hatched slice: what's still owed, e.g. "Not yet paid back · 12%".
    centerMeta: userDrill ? null : (e) => (e.owes ? `Not yet paid back · ${shareOf(e.total, spendTotal)}` : `${shareOf(e.total, spendTotal)} of total`),
    sweep,
  });
  setDrillHeader('user', userDrill, 'By User', sweep);
}
renderDonut.rerender['user-legend'] = () => renderUserChart();

/** The split transactions "Settle up" would mark paid back, and the transfers that square them. */
let owedToSettle = { owing: [], transfers: [] };

/** What's owed, { Radhika: { Taj: 163.3 } }, as a list: [{ debtor, payer, amount }] (pennies and up). */
function owedPairs(owed) {
  return Object.entries(owed).flatMap(([debtor, to]) => Object.entries(to)
    .filter(([, amount]) => amount >= 0.005)
    .map(([payer, amount]) => ({ debtor, payer, amount })));
}

/**
 * Nets what people owe each other into the transfers that settle it: for
 * each two people, whoever owes more pays the difference, e.g. Radhika
 * owes Taj £163.30 and Taj owes Radhika £11.75 -> Radhika pays Taj
 * £151.55. [{ from, to, amount }], biggest first; none when they're even.
 */
function netTransfers(pairs) {
  const net = {};
  pairs.forEach(({ debtor, payer, amount }) => {
    const [a, b] = [debtor, payer].sort();
    const key = `${a}\u2194${b}`;
    net[key] ||= { a, b, amount: 0 }; // > 0: a pays b
    net[key].amount += debtor === a ? amount : -amount;
  });
  return Object.values(net)
    .map(({ a, b, amount }) => (amount >= 0 ? { from: a, to: b, amount } : { from: b, to: a, amount: -amount }))
    .map((t) => ({ ...t, amount: Math.round(t.amount * 100) / 100 }))
    .filter(({ amount }) => amount >= 0.01)
    .sort((x, y) => y.amount - x.amount);
}

/**
 * "Settle up" in the By User header: the transfer that squares this
 * month's split transactions, netted both ways (netTransfers), and a click
 * marks every one of them paid back. Its swatch is hatched in the payer's
 * colour, as their owed slice. Hidden when nothing's owed, in Savings
 * mode, and when the doughnut is opened into a user. It sits in the header
 * so it never changes the tile's height.
 */
function renderOwedStrip(view) {
  const button = document.getElementById('user-owed');
  if (!button) return;
  const pairs = view ? owedPairs(view.owed) : [];
  const transfers = netTransfers(pairs);
  owedToSettle = { owing: view?.owing || [], transfers };
  button.hidden = !pairs.length;
  if (!pairs.length) return;
  pairs.sort((x, y) => y.amount - x.amount);
  const n = owedToSettle.owing.length;
  const total = transfers.reduce((sum, { amount }) => sum + amount, 0);
  // The working, e.g. "Radhika owes Taj £163.30 · Taj owes Radhika £11.75 → Radhika transfers Taj £151.55".
  const owes = pairs.map(({ debtor, payer, amount }) => `${debtor} owes ${payer} ${currency(amount)}`).join(' · ');
  const result = transfers.length
    ? transfers.map(({ from, to, amount }) => `${from} transfers ${to} ${currency(amount)}`).join(' · ')
    : 'all even';
  const working = pairs.length > 1 ? `${owes} → ${result}` : owes;
  const what = `${n} split ${n === 1 ? 'transaction' : 'transactions'}`;
  button.style.setProperty('--owed-color', spendOwnerColor(transfers[0]?.from || pairs[0].debtor));
  const amount = transfers.length ? moneyMarkup(currency(total)) : 'Even';
  document.getElementById('user-owed-amount').innerHTML = amount;
  document.getElementById('user-owed-short').innerHTML = transfers.length ? moneyMarkup(currencyShort(total)) : 'Even'; // phones: whole pounds
  button.title = `${working} · settle up: mark ${what} as paid back. To see them, filter the table by Splits → Still owed`;
  button.setAttribute('aria-label', `${working}. Settle up: mark ${what} as paid back`);
}

/** The By User doughnut's Savings mode: each person's savings this month (see renderUserChart). */
function renderUserSavings(sweep) {
  userDrill = null; // opening a user is a Spending view
  renderOwedStrip(null);
  const people = savingsByPerson(state.month);
  const byPerson = Object.fromEntries(people.map((p) => [p.person, p]));
  const entries = people
    .filter((p) => p.income || p.spent)
    .map((p) => ({
      id: p.person,
      label: p.person,
      total: p.saved,
      color: spendOwnerColor(p.person),
      // Salary not in yet, so last month's is assumed (salaries in forecast.js); the tag goes once it's paid.
      badge: p.expected > 0 ? {
        text: 'Est.',
        title: `Salary not paid in yet — assumed to be last month's ${currency(p.expected)}`,
        spoken: ', includes an assumed salary',
      } : null,
    }));

  userChart = renderDonut({
    chart: userChart,
    canvasId: 'user-chart',
    legendId: 'user-legend',
    entries,
    totalLabel: 'Total saved',
    noun: ['person', 'people'],
    emptyText: 'No income or spending this month',
    // A highlighted person: the share of their income they kept, e.g. "44% of income".
    centerMeta: (e) => {
      const { income } = byPerson[e.id];
      return income > 0 ? `${signedFixed((e.total / income) * 100, 0)}% of income` : 'No income';
    },
    sweep,
  });
  setDrillHeader('user', null, 'By User', sweep);
}

/**
 * Wires up the By User Spending / Savings switch: clicking the pill flips
 * it, clicking a word picks that side. It remembers the choice on this
 * device and sweeps the doughnut round into the other view.
 */
export function initUserMode() {
  document.getElementById('user-owed')?.addEventListener('click', () => settleAllOwed(owedToSettle.owing, owedToSettle.transfers));
  const toggle = document.getElementById('user-mode');
  const sync = () => toggle.setAttribute('aria-checked', String(state.userMode === 'savings'));
  sync();
  toggle.addEventListener('click', (event) => {
    const picked = event.target.closest('[data-mode]')?.dataset.mode;
    const next = picked || (state.userMode === 'savings' ? 'spending' : 'savings');
    if (next === state.userMode) return;
    state.userMode = next;
    try { localStorage.setItem('ledger-user-mode', state.userMode); } catch { /* storage unavailable */ }
    sync();
    expandedLegends.delete('user-legend');
    renderUserChart({ sweep: true });
  });
}

/**
 * Opens the user doughnut into a user's spending (or, with null, back to
 * everyone). From the keyboard, focus moves to the back arrow.
 */
function openUser(user, { keyboard = false } = {}) {
  userDrill = user;
  expandedLegends.delete('user-legend'); // each view starts with its legend folded
  renderUserChart({ sweep: true });
  if (user && keyboard) document.getElementById('user-back').focus({ preventScroll: true });
}

/** Wires up the user doughnut's back arrow, Escape and "Show transactions". */
export function initUserDrill() {
  initDrill({
    prefix: 'user',
    current: () => userDrill,
    open: openUser,
    showTable: () => {
      state.users = new Set([userDrill]);
      syncTableFilters();
      renderTable();
    },
  });
}

/** The date each budget group's running total first went over its budget, e.g. { Groceries: '2026-10-14' }. */
function budgetCrossings(month) {
  const budgets = monthBudgets(month);
  const running = {};
  const crossed = {};
  getMonthTransactions(month)
    .filter(isExpense)
    .sort((a, b) => a.date.localeCompare(b.date))
    .forEach((t) => {
      // Holiday spending counts towards Holidays when the month has a trip, and to no budget otherwise.
      const group = t.category === 'holiday' ? (HOLIDAYS_GROUP in budgets ? HOLIDAYS_GROUP : null) : budgetGroupOf(t.category);
      if (!group) return;
      running[group] = (running[group] || 0) + Math.abs(t.amount);
      if (!crossed[group] && budgets[group] && running[group] > budgets[group]) crossed[group] = t.date;
    });
  return crossed;
}

/**
 * Renders the budget-vs-actual bars. Each bar carries a fine gold tick
 * at where spending would be by now if spread evenly over the month (it
 * and the note turn amber when a group is ahead of it). A group over
 * budget is drawn to the scale of what was spent: its colour fills to
 * the budget line, and the overspend runs on past it as rose stripes.
 * Under each bar, a quiet note says what's left per day, how far ahead
 * of pace it is, or when it went over. Fixed Expenses skips the pace and
 * per-day figures, as bills land on set dates rather than evenly, and so
 * does Holidays. The budgets are the month's own (budgetsFor), set from
 * the tile's pencil (budget-editor.js), then — when the month has a trip
 * — Holidays, its trips' budgets from the Trips page, which only that
 * page changes. Redrawing closes the editor, so it can't be left open on
 * a different month.
 */
export function renderBudgetChart() {
  closeBudgetEditor();
  const actualByGroup = monthActuals(state.month);
  const budgets = monthBudgets(state.month);
  const groupNames = Object.keys(budgets); // BUDGETS order (state.js), then Holidays
  const trips = tripsIn(state.month);

  const entries = groupNames.map((name) => ({
    label: name,
    actual: actualByGroup[name] || 0,
    budget: budgets[name] || 0,
    color: BUDGET_GROUP_COLORS[name],
  }));
  // How far through the month the data runs (statements arrive in batches).
  const days = daysIn(state.month);
  const loaded = daysLoaded(state.month);
  const complete = loaded >= days;
  const daysLeft = days - loaded;
  const crossings = budgetCrossings(state.month);
  const tripNames = escapeAttr(trips.map(({ trip }) => trip.name).join(', '));

  const list = document.getElementById('budget-list');
  list.classList.toggle('is-entering', isFirstDraw('budget-list')); // bars grow in on first load
  list.innerHTML = entries.map((entry, i) => {
    const { actual, budget } = entry;
    const percentage = budget ? Math.round((actual / budget) * 100) : 0;
    const over = budget > 0 && actual > budget;
    const isTrips = entry.label === HOLIDAYS_GROUP;
    const steady = entry.label !== 'Fixed Expenses' && !isTrips; // spent through the month, so pace applies
    const paceAmount = budget * (loaded / days);
    const showPace = steady && budget > 0 && !complete && loaded > 0 && !over;
    const ahead = showPace && actual > paceAmount;

    // The bar's scale: the budget, or what was spent once that's more.
    const scale = Math.max(budget, actual) || 1;
    const fillWidth = (Math.min(actual, budget) / scale) * 100;
    const limitAt = (budget / scale) * 100;
    const pacePosition = (paceAmount / scale) * 100;

    // Under budget: "78%". Over: "£20 over", in rose.
    const status = over ? `${currencyShort(actual - budget)} over` : `${percentage}%`;
    let note = '';
    let tone = '';
    if (over) {
      const date = crossings[entry.label];
      note = date ? `Went over on ${formatDate(date).replace(/^0/, '')}` : 'Over budget';
      tone = 'is-negative';
    } else if (budget > 0 && complete) {
      note = `${currencyShort(budget - actual)} unspent`;
      tone = 'is-positive';
    } else if (budget > 0 && !steady) {
      note = `${currencyShort(budget - actual)} left`;
    } else if (isTrips) {
      note = 'No budget set yet';
    } else if (budget > 0) {
      const perDay = daysLeft > 0 ? `${currencyShort((budget - actual) / daysLeft)}/day left` : `${currencyShort(budget - actual)} left`;
      note = ahead ? `${currencyShort(actual - paceAmount)} ahead of pace · ${perDay}` : perDay;
      tone = ahead ? 'is-ahead' : '';
    }

    // Holidays names its trips, and links to where their budgets are set.
    if (isTrips) note = `<a class="budget-item__trips" href="trips.html" title="Budgets are set on the Trips page">${tripNames}</a>${note ? ` · ${note}` : ''}`;

    const label = `${entry.label}: ${currencyShort(actual)} of ${currencyShort(budget)} budget (${percentage}%)`
      + (showPace ? `, pace for today ${currencyShort(paceAmount)}` : '');
    return `
      <li class="budget-item${over ? ' is-over' : ''}${ahead ? ' is-ahead' : ''}${isTrips ? ' budget-item--trips' : ''}" style="--i:${i}">
        <div class="budget-item__header">
          <span class="budget-item__category">${entry.label}</span>
          <span class="budget-item__summary">
            <span class="budget-item__amounts">${currencyShort(actual)} of ${currencyShort(budget)}</span>
            <span class="budget-item__status">${status}</span>
          </span>
        </div>
        <div class="budget-item__bar" role="progressbar" aria-valuenow="${percentage}" aria-valuemin="0" aria-valuemax="${Math.max(100, percentage)}" aria-label="${label}">
          <span class="budget-item__track">
            <span class="budget-item__fill" style="width:${fillWidth}%; background:${entry.color}"></span>
            ${over ? `<span class="budget-item__overflow" style="left:${limitAt}%; width:${100 - limitAt}%"></span>` : ''}
          </span>
          ${over ? `<span class="budget-item__limit" style="left:${limitAt}%" title="Budget ${currencyShort(budget)}"></span>` : ''}
          ${showPace ? `<span class="budget-item__pace" style="left:${pacePosition}%" title="Pace for day ${loaded}: ${currencyShort(paceAmount)}"></span>` : ''}
        </div>
        ${note ? `<p class="budget-item__note ${tone}">${note}</p>` : ''}
      </li>
    `;
  }).join('') || '<li class="legend__name">No spending this month</li>';
  document.getElementById('budget-chart-meta').textContent = complete || !loaded
    ? `${entries.length} groups`
    : `Day ${loaded} of ${days}`;
}

/** A month's spending (the transactions `keep` accepts) as a running total, one value per day. */
function runningTotals(month, keep = isExpense) {
  const byDay = new Array(daysIn(month)).fill(0);
  getMonthTransactions(month).filter(keep).forEach((t) => {
    byDay[Number(t.date.slice(8, 10)) - 1] += Math.abs(t.amount);
  });
  let sum = 0;
  return byDay.map((value) => (sum += value));
}

/**
 * The Total spend tile's chart: this month's running total day by day,
 * shaded beneath and ending in a dot on the last day with data; last
 * month's running total (dashed) for comparison; and a straight gold
 * line climbing to the month's target (the sum of its budgets). `pace` comes from
 * monthPace (stats.js) and is null when there's no target. With the
 * tile's "Fixed costs" switch off, all three leave out fixed expenses.
 *
 * Moving along the chart scrubs the tile back to that day: `onScrub` is
 * called with { day, spent, last, target } (last month's and the target's
 * running totals by that day, null where there is none) as the hovered day
 * changes, and with null once the pointer leaves or a day with nothing
 * loaded yet is reached (stats.js scrubHero).
 */
export function renderPaceChart(pace, { onScrub } = {}) {
  const month = state.month;
  const days = daysIn(month);
  const labels = Array.from({ length: days }, (_, i) => i + 1);
  const loaded = daysLoaded(month);
  // The tile's "Fixed" and "Holidays" switches decide what every line here counts.
  const keep = isHeroExpense;
  // (The tooltip says which target; the legend keeps one wording so the switch beside it never shifts.)
  const targetLabel = state.paceWithoutFixed ? 'Everyday target' : 'Target pace';
  const running = runningTotals(month, keep);
  // The line stops at the last loaded day, but ends on everything spent this month:
  // a payment re-dated past that day (manual_date) is still in the tile's headline figure.
  const thisMonth = running.map((value, i) => (i < loaded - 1 ? value : i === loaded - 1 ? running[days - 1] : null));
  const prevKey = shiftMonth(month, -1);
  // With holidays counted, last month is left off: a month with a trip can't fairly be set against one without.
  const prev = heroWithHolidays() || !TRANSACTIONS[prevKey]?.length ? null : runningTotals(prevKey, keep);
  // Day 31 against a 30-day month compares with its last day.
  const lastMonth = prev ? labels.map((d) => prev[Math.min(d, prev.length) - 1]) : [];
  const target = pace ? labels.map((d) => pace.target * (d / days)) : [];

  const accent = cssVar('--accent');
  const gold = cssVar('--gold');
  const muted = cssVar('--text-faint');
  const surface = cssVar('--surface');
  const monthName = MONTH_LABEL(month).split(' ')[0];
  const peak = Math.max(0, ...thisMonth.filter((v) => v !== null), ...lastMonth, ...target);

  // A hairline down from the hovered day, and word of which day that is (onScrub).
  // The chart is reused between draws with the plugin it was made with, so the
  // day's figures and the callback are read off the chart, never from this closure.
  const hoverLine = {
    id: 'hoverLine',
    afterDatasetsDraw(chart) {
      const active = chart.tooltip?.getActiveElements();
      const index = active?.length ? active[0].index : null;
      if (index !== chart.$scrubIndex) {
        chart.$scrubIndex = index;
        const [spent, last, onTarget] = chart.data.datasets.map((dataset) => dataset.data[index] ?? null);
        chart.$onScrub?.(index === null || spent === null ? null : { day: index + 1, spent, last, target: onTarget });
      }
      if (!active?.length) return;
      const { ctx, chartArea } = chart;
      ctx.save();
      ctx.strokeStyle = cssVar('--border-strong');
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(active[0].element.x, chartArea.top);
      ctx.lineTo(active[0].element.x, chartArea.bottom);
      ctx.stroke();
      ctx.restore();
    },
  };

  const canvas = document.getElementById('pace-chart');
  canvas.parentElement.querySelector('.chart-tooltip')?.classList.remove('is-visible');
  if (paceChart) paceChart.$scrubIndex = null; // a redraw starts unscrubbed; the tile has just been drawn afresh
  paceChart = drawChart(paceChart, canvas, {
    type: 'line',
    plugins: [hoverLine, drawInLine],
    data: {
      labels,
      datasets: [
        {
          label: monthName,
          data: thisMonth,
          borderColor: accent,
          borderWidth: 2,
          cubicInterpolationMode: 'monotone',
          fill: 'origin',
          // Soft wash of the accent fading to nothing at the baseline.
          backgroundColor: ({ chart }) => {
            const { ctx, chartArea } = chart;
            if (!chartArea) return 'transparent';
            const wash = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
            wash.addColorStop(0, fade(accent, 0.2));
            wash.addColorStop(1, fade(accent, 0));
            return wash;
          },
          pointRadius: (c) => (c.dataIndex === loaded - 1 ? 4 : 0), // the latest day with data
          pointHoverRadius: 4,
          pointBackgroundColor: surface,
          pointBorderColor: accent,
          pointBorderWidth: 2,
          order: 1,
        },
        {
          label: MONTH_LABEL(prevKey).split(' ')[0],
          data: lastMonth,
          borderColor: muted,
          borderWidth: 1.25,
          borderDash: [3, 3],
          cubicInterpolationMode: 'monotone',
          pointRadius: 0,
          pointHoverRadius: 3,
          pointBackgroundColor: muted,
          order: 2,
        },
        {
          label: targetLabel,
          data: target,
          borderColor: gold,
          borderWidth: 1.25,
          borderDash: [1, 3],
          pointRadius: 0,
          pointHoverRadius: 3,
          pointBackgroundColor: gold,
          order: 2,
        },
      ],
    },
    options: {
      maintainAspectRatio: false,
      layout: { padding: { top: 6, left: 2, right: 6 } },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          enabled: false,
          filter: (item) => item.raw !== null && item.raw !== undefined,
          itemSort: (a, b) => a.datasetIndex - b.datasetIndex,
          external: htmlTooltip((points) => ({
            title: `${points[0].label} ${monthName}`,
            rows: points.map((p) => ({
              label: p.dataset.label,
              value: currency(p.raw),
              swatch: [accent, 'line', gold][p.datasetIndex],
            })),
          })),
        },
      },
      scales: {
        x: {
          grid: { display: false },
          border: { display: false },
          ticks: {
            autoSkip: false,
            maxRotation: 0,
            padding: 4,
            color: muted,
            font: { family: 'Geist', size: 11 },
            callback: (_value, i) => ([0, 7, 14, 21, days - 1].includes(i) ? `${labels[i]} ${monthName.slice(0, 3)}` : ''),
          },
        },
        y: { display: false, beginAtZero: true, suggestedMax: peak * 1.08 },
      },
      // The entrance is drawInLine's; before it plays and for later changes (month, edits), quick.
      animation: { duration: 400 },
    },
  });
  paceChart.$replay = () => playDrawIn(paceChart);
  paceChart.$scrubIndex = null;
  paceChart.$onScrub = onScrub;
  document.getElementById('pace-legend-this').textContent = monthName;
  document.getElementById('pace-legend-last').textContent = MONTH_LABEL(prevKey).split(' ')[0];
  document.getElementById('pace-legend-last-item').hidden = !prev;
  document.getElementById('pace-legend-target-item').hidden = !pace;
  const leftOut = [state.paceWithoutFixed && 'fixed expenses', hasHolidays(month) && !state.paceWithHolidays && 'holidays'].filter(Boolean).join(' and ');
  canvas.setAttribute('aria-label', `Running total${leftOut ? ` of spending excluding ${leftOut}` : ''} for ${MONTH_LABEL(month)}: ${currency(thisMonth[loaded - 1] || 0)} by day ${loaded}`
    + (prev ? `, against ${currency(lastMonth[Math.max(loaded, 1) - 1])} by the same day last month` : '')
    + (pace ? `, and a ${currency(pace.target)} target` : ''));
}

/**
 * The three figures along the foot of the Spending trend tile: the
 * average of the full months shown, the highest of them, and this
 * month's forecast against its target (or, when this month isn't
 * shown, the selected month against the average).
 */
function renderTrendSummary({ months, fixed, everyday, toCome, target, currentMonth, latest }) {
  const spent = months.map((_, i) => fixed[i] + everyday[i]);
  const full = months.map((key, i) => ({ key, total: spent[i] })).filter((m) => m.key !== currentMonth && m.total > 0);
  const average = full.length ? full.reduce((s, m) => s + m.total, 0) / full.length : null;
  const highest = full.reduce((best, m) => (!best || m.total > best.total ? m : best), null);
  const monthName = (key) => MONTH_LABEL(key).split(' ')[0];
  const versus = (value, base, noun) => {
    const gap = value - base;
    return { text: `${currencyShort(Math.abs(gap))} ${gap > 0 ? 'over' : 'under'} ${noun}`, tone: gap > 0 ? 'is-negative' : 'is-positive' };
  };

  const items = [];
  if (average !== null) {
    const count = `${full.length} full month${full.length === 1 ? '' : 's'}`;
    items.push({ label: 'Monthly average', value: currencyShort(average), note: { text: latest ? `Last ${count}` : `${count} shown` } });
  }
  if (highest) {
    items.push({ label: 'Highest', value: currencyShort(highest.total), note: { text: MONTH_LABEL(highest.key) } });
  }
  const i = months.indexOf(currentMonth);
  if (i >= 0) {
    const forecast = spent[i] + toCome[i];
    items.push({
      label: `${monthName(currentMonth)} forecast`,
      value: currencyShort(forecast),
      note: target[i] !== null ? versus(forecast, target[i], 'target') : average !== null ? versus(forecast, average, 'average') : { text: '' },
    });
  } else {
    const selected = months.indexOf(state.month);
    const shown = selected >= 0 ? selected : months.length - 1;
    items.push({
      label: monthName(months[shown]),
      value: currencyShort(spent[shown]),
      note: average !== null ? versus(spent[shown], average, 'average') : { text: '' },
    });
  }

  document.getElementById('trend-summary').innerHTML = items.map((item) => `
    <div class="trend-summary__item">
      <dt>${item.label}</dt>
      <dd class="trend-summary__value">${item.value}</dd>
      <dd class="trend-summary__note ${item.note.tone || ''}">${item.note.text}</dd>
    </div>`).join('');
}

/**
 * The six months the trend chart shows (of those with data loaded): the latest six while the selected
 * month is one of them; for an earlier month, the six ending at it (or,
 * near the start of the data, the first six), so the month being looked
 * at is always on the chart. `latest` says which.
 */
function trendWindow() {
  // Only months the loaded data reaches: one that holds just a transaction
  // moved forward by hand (e.g. onto next month's event) isn't charted yet.
  const charted = MONTHS.map((m) => m.key).filter((key) => daysLoaded(key) > 0);
  const idx = charted.indexOf(state.month);
  const latest = idx < 0 || idx >= charted.length - TREND_MONTHS;
  const start = latest ? charted.length - TREND_MONTHS : idx - TREND_MONTHS + 1;
  return { months: charted.slice(Math.max(0, start)).slice(0, TREND_MONTHS), latest };
}

/**
 * Renders the spending trend for six months (trendWindow): each month's bar
 * splits into fixed costs and everyday spending, the current month adds
 * a striped "still to come" segment up to its forecast (forecast.js), and
 * a dashed line marks each month's spending target (the sum of its
 * budgets in Budget vs Actual). The selected month is drawn in full colour;
 * clicking a bar jumps to that month.
 */
export function renderTrendChart() {
  const { months, latest } = trendWindow();
  const shortLabel = (key) => { const [name, year] = MONTH_LABEL(key).split(' '); return `${name.slice(0, 3)} ${year}`; };
  document.getElementById('trend-chart-meta').textContent = latest
    ? `Last ${TREND_MONTHS} months`
    : `${shortLabel(months[0])} – ${shortLabel(months[months.length - 1])}`;
  const currentMonth = todayIso().slice(0, 7);
  const sumOf = (key, keep) => sumAbs(getMonthTransactions(key).filter(keep));
  const fixed = months.map((key) => sumOf(key, (t) => t.category === 'fixed_expense'));
  const everyday = months.map((key) => sumOf(key, isVariableExpense));
  const toCome = months.map((key, i) => (key === currentMonth
    ? Math.max(0, forecastSpend(key).total - fixed[i] - everyday[i])
    : 0));
  const target = months.map((key) => spendingAllowance(key));

  const colors = { fixed: cssVar('--forecast-fixed'), everyday: cssVar('--forecast-spent'), toCome: cssVar('--forecast-projected') };
  const dimUnlessSelected = (color) => (c) => (months[c.dataIndex] === state.month ? color : fade(color, 0.45));
  const segment = { borderColor: 'transparent', borderWidth: 2, borderSkipped: false, borderRadius: 6, maxBarThickness: 36, stack: 'spend' };
  const swatches = { Fixed: colors.fixed, Everyday: colors.everyday, 'Still to come': colors.toCome };
  const text = cssVar('--text');
  const faint = cssVar('--text-faint');

  renderTrendSummary({ months, fixed, everyday, toCome, target, currentMonth, latest });

  const ctx = document.getElementById('trend-chart');
  ctx.parentElement.querySelector('.chart-tooltip')?.classList.remove('is-visible'); // e.g. after clicking a bar
  const firstDraw = isFirstDraw('trend-chart');
  trendChart = drawChart(trendChart, ctx, {
    data: {
      labels: months.map((key) => MONTH_LABEL(key).split(' ')[0].slice(0, 3)),
      datasets: [
        { type: 'bar', label: 'Fixed', data: fixed, backgroundColor: dimUnlessSelected(colors.fixed), ...segment, order: 2 },
        { type: 'bar', label: 'Everyday', data: everyday, backgroundColor: dimUnlessSelected(colors.everyday), ...segment, order: 2 },
        { type: 'bar', label: 'Still to come', data: toCome, backgroundColor: stripePattern(colors.toCome), ...segment, order: 2 },
        {
          type: 'line',
          label: 'Spending target',
          data: target,
          borderColor: cssVar('--text-muted'),
          borderWidth: 1.25,
          borderDash: [4, 4],
          pointRadius: 2.5,
          pointHoverRadius: 4,
          pointBackgroundColor: cssVar('--surface'),
          pointBorderColor: cssVar('--text-muted'),
          pointBorderWidth: 1.25,
          tension: 0,
          spanGaps: true,
          order: 1,
        },
      ],
    },
    options: {
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      onClick: (_event, elements) => {
        if (!elements.length) return;
        // Switching month redraws this chart, so let Chart.js finish handling the click first.
        const month = months[elements[0].index];
        setTimeout(() => setMonth(month), 0);
      },
      onHover: (event, elements) => { event.native.target.style.cursor = elements.length ? 'pointer' : 'default'; },
      plugins: {
        legend: { display: false },
        tooltip: {
          enabled: false,
          filter: (item) => item.raw !== null && item.raw !== 0,
          itemSort: (a, b) => a.datasetIndex - b.datasetIndex, // bar parts bottom-up, then the target
          external: htmlTooltip((points) => {
            const i = points[0].dataIndex;
            const spent = fixed[i] + everyday[i];
            return {
              title: MONTH_LABEL(months[i]),
              rows: points.map((p) => ({
                label: p.dataset.label,
                value: currency(p.raw),
                swatch: p.dataset.type === 'line' ? 'line' : swatches[p.dataset.label],
              })),
              footer: toCome[i] ? ['Forecast', currency(spent + toCome[i])] : ['Total', currency(spent)],
            };
          }),
        },
      },
      scales: {
        x: {
          stacked: true,
          grid: { display: false },
          border: { display: false },
          ticks: {
            padding: 6,
            font: (c) => ({ family: 'Geist', size: 11.5, weight: months[c.index] === state.month ? '600' : '400' }),
            color: (c) => (months[c.index] === state.month ? text : faint),
          },
        },
        y: {
          stacked: true,
          beginAtZero: true,
          // Hairline dashed gridlines (border.dash styles the grid lines in Chart.js 4).
          border: { display: false, dash: [2, 4] },
          grid: { color: cssVar('--border-strong'), lineWidth: 1, drawTicks: false },
          ticks: { color: faint, padding: 10, maxTicksLimit: 5, font: { family: 'Geist', size: 11 }, callback: (v) => currencyShort(v) },
        },
      },
      // First load: bars spring up one month after another; afterwards changes are quick.
      animation: firstDraw ? barEntrance() : { duration: 450 },
    },
  });
}
