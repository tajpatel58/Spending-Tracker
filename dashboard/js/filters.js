/**
 * filters.js
 * ---------------------------------------------------------------------
 * Wires up every control that changes what's shown: the ‹ Month ›
 * stepper, the account filter, the table's category and user filters
 * and search (each with a quick way to clear it), and table column sorting.
 * ---------------------------------------------------------------------
 */

import { ACCOUNT_GROUPS, ACCOUNTS, CATEGORIES, MONTH_LABEL, MONTHS } from './data.js';
import { escapeAttr } from './format.js';
import { motion } from './motion.js';
import { asSheet } from './sheet.js';
import { openingSearch, spendOwnerColor, spendOwners, state } from './state.js';

/**
 * What the page redraws when a filter changes. The same filters drive the
 * Overview and the Calendar, so each page's entry script (main.js,
 * calendar.js) plugs its own render functions in here.
 */
export const pageHooks = {
  renderAll() {},   // the whole page (month or account change)
  renderTable() {}, // just the transactions table (its filters, search and sort)
};

/**
 * Updates the ‹ Month › stepper's label and arrows, and the month picker
 * if it's open. Re-run if MONTHS changes.
 */
export function renderMonthOptions() {
  const index = MONTHS.findIndex((m) => m.key === state.month);
  document.getElementById('month-label').textContent = MONTH_LABEL(state.month);
  document.getElementById('month-prev').disabled = index <= 0;
  document.getElementById('month-next').disabled = index === -1 || index >= MONTHS.length - 1;
  if (!document.getElementById('month-panel').hidden) renderMonthPicker();
}

let pickerYear = null; // 'YYYY' the month picker is showing; browsing years doesn't change the month

/**
 * Draws the month picker: the years with data (newest first) beside that
 * year's twelve months, where months with no data can't be picked.
 */
function renderMonthPicker() {
  const panel = document.getElementById('month-panel');
  const available = new Set(MONTHS.map((m) => m.key));
  const years = [...new Set(MONTHS.map((m) => m.key.slice(0, 4)))].reverse();
  if (!years.includes(pickerYear)) pickerYear = state.month.slice(0, 4);
  const months = Array.from({ length: 12 }, (_, i) => `${pickerYear}-${String(i + 1).padStart(2, '0')}`);

  panel.innerHTML = `
    <div class="month-picker__part">
      <span class="month-picker__heading">Year</span>
      <div class="month-picker__years">
        ${years.map((year) => `
          <button type="button" class="month-picker__year${year === pickerYear ? ' is-selected' : ''}" data-year="${year}" aria-pressed="${year === pickerYear}">${year}</button>`).join('')}
      </div>
    </div>
    <div class="month-picker__part month-picker__part--months">
      <span class="month-picker__heading">Month</span>
      <div class="month-picker__months">
        ${months.map((key) => `
          <button type="button" class="month-picker__month${key === state.month ? ' is-selected' : ''}" data-month="${key}" aria-label="${MONTH_LABEL(key)}" aria-pressed="${key === state.month}"${available.has(key) ? '' : ' disabled'}>${MONTH_LABEL(key).slice(0, 3)}</button>`).join('')}
      </div>
    </div>`;
  panel.querySelector('.month-picker__year.is-selected').scrollIntoView({ block: 'nearest' });
}

function closeMonthPicker() {
  document.getElementById('month-panel').hidden = true;
  document.getElementById('month-button').setAttribute('aria-expanded', 'false');
}

/**
 * Switches the dashboard to a month ('YYYY-MM'). The page slides the way you moved (motion.js).
 */
export function setMonth(key) {
  closeMonthPicker();
  if (!key || key === state.month) return;
  const direction = key > state.month ? 1 : -1;
  const update = () => {
    state.month = key;
    renderMonthOptions();
    pageHooks.renderAll();
  };
  motion.monthTransition(direction, update);
}

/**
 * Wires up the ‹ Month › stepper: arrows step one month, clicking the
 * month name opens the year + month picker, and ←/→ step months when
 * you're not typing.
 */
export function initMonthSelect() {
  const button = document.getElementById('month-button');
  const panel = document.getElementById('month-panel');
  const step = (delta) => {
    const index = MONTHS.findIndex((m) => m.key === state.month);
    setMonth(MONTHS[index + delta]?.key);
  };
  asSheet(panel, closeMonthPicker);
  renderMonthOptions();
  button.addEventListener('click', () => {
    if (!panel.hidden) { closeMonthPicker(); return; }
    pickerYear = state.month.slice(0, 4);
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    renderMonthPicker();
    panel.querySelector('.month-picker__month.is-selected')?.focus({ preventScroll: true });
  });
  panel.addEventListener('click', (event) => {
    const year = event.target.closest('[data-year]');
    const month = event.target.closest('[data-month]');
    if (year) {
      pickerYear = year.dataset.year;
      renderMonthPicker();
      panel.querySelector('.month-picker__year.is-selected').focus({ preventScroll: true });
    } else if (month) {
      button.focus({ preventScroll: true });
      setMonth(month.dataset.month);
    }
  });
  // In the capture phase: the other menus' buttons stop their clicks reaching the document.
  document.addEventListener('click', (event) => {
    if (!panel.contains(event.target) && !button.contains(event.target)) closeMonthPicker();
  }, true);
  document.getElementById('month-prev').addEventListener('click', () => step(-1));
  document.getElementById('month-next').addEventListener('click', () => step(1));
  document.addEventListener('keydown', (event) => {
    if (!panel.hidden) {
      if (event.key === 'Escape') { closeMonthPicker(); button.focus({ preventScroll: true }); }
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.target.closest('input, select, textarea, [contenteditable="true"], .category-select')) return;
    if (event.key === 'ArrowLeft') step(-1);
    if (event.key === 'ArrowRight') step(1);
  });
  initSwipeStep(step, (delta) => Boolean(MONTHS[MONTHS.findIndex((m) => m.key === state.month) + delta]));
}

/**
 * Touch screens: swiping sideways across the page steps — left for the
 * next (a later month, a longer period on Summary), right for the
 * previous. The page follows the finger a little, then slides on, or
 * springs back if the swipe was short or there's nothing that way
 * (`canStep(delta)` says). Swipes starting on the charts, fields or
 * sideways-scrolling rows, or at the screen's edges (the browser's own
 * back/forward gesture), are left alone.
 */
export function initSwipeStep(step, canStep) {
  const main = document.querySelector('main');
  if (!main) return;
  let start = null;
  let horizontal = null;
  let dx = 0;
  const neighbour = canStep;
  // Charts you drag along to read (the running total, the trend) keep the gesture for themselves.
  const ignore = (el) => el.closest('.hero-tile__chart, .wallet, .chart-tile__canvas-wrap--line, .people-chart__canvas, input, select, textarea, .chip-row, .table-scroll, .multiselect__panel');
  // While the page is pulled sideways, clip what pokes out of the screen so the
  // browser doesn't treat it as a wider page (and zoom out to fit it).
  const swiping = (on) => document.documentElement.classList.toggle('is-swiping', on);
  const springBack = () => {
    main.style.transition = 'transform 320ms cubic-bezier(0.2, 0.7, 0.2, 1)';
    main.style.transform = '';
    setTimeout(() => { main.style.transition = ''; swiping(false); }, 340);
  };

  main.addEventListener('touchstart', (event) => {
    const touch = event.touches[0];
    start = null;
    if (event.touches.length !== 1 || ignore(event.target)) return;
    if (touch.clientX < 24 || touch.clientX > window.innerWidth - 24) return;
    start = { x: touch.clientX, y: touch.clientY, time: event.timeStamp };
    horizontal = null;
    dx = 0;
  }, { passive: true });

  main.addEventListener('touchmove', (event) => {
    if (!start) return;
    const touch = event.touches[0];
    dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    // Decide once, after a little movement, whether this is a sideways swipe or a scroll.
    if (horizontal === null && Math.hypot(dx, dy) > 10) horizontal = Math.abs(dx) > Math.abs(dy) * 1.4;
    if (!horizontal) return;
    event.preventDefault();
    swiping(true);
    const resist = neighbour(dx < 0 ? 1 : -1) ? 0.35 : 0.12; // stiffer at the first/last month
    main.style.transition = 'none';
    main.style.transform = `translateX(${dx * resist}px)`;
  }, { passive: false });

  const end = (event) => {
    if (!start || !horizontal) { start = null; return; }
    const fast = Math.abs(dx) / Math.max(1, event.timeStamp - start.time) > 0.5;
    start = null;
    const delta = dx < 0 ? 1 : -1;
    if ((Math.abs(dx) > 70 || (fast && Math.abs(dx) > 30)) && neighbour(delta)) {
      step(delta); // the slide takes it from here
      setTimeout(() => swiping(false), 600);
    } else springBack();
  };
  main.addEventListener('touchend', end);
  main.addEventListener('touchcancel', () => { if (start && horizontal) springBack(); start = null; });
}

/**
 * The account picker in the header: a plain list. "All accounts" comes
 * first (tap it to include or leave out everything), then each person's
 * name as a quiet label (tap it for all of theirs) above their accounts,
 * each with a gold tick when it's included.
 * Keeps `state.activeAccounts` in sync and redraws the page on each change.
 */
export function initAccountFilter() {
  const wrap = document.getElementById('account-filter');
  const button = document.getElementById('account-filter-button');
  const label = document.getElementById('account-filter-label');
  const panel = document.getElementById('account-filter-panel');
  panel.classList.add('account-picker');
  panel.setAttribute('role', 'dialog');

  const CHECK = '<svg class="account-picker__check" width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor"/></svg>';
  const isOn = (id) => state.activeAccounts.has(id);
  const allOn = () => state.activeAccounts.size === ACCOUNTS.length;

  const updateLabel = () => {
    const count = state.activeAccounts.size;
    if (count === ACCOUNTS.length) label.textContent = 'All accounts';
    else if (count === 1) label.textContent = ACCOUNTS.find((a) => isOn(a.id))?.bank || '1 account';
    else label.textContent = `${count} of ${ACCOUNTS.length} accounts`;
  };

  const render = () => {
    panel.innerHTML = `
      <button type="button" class="account-picker__row account-picker__all${allOn() ? ' is-on' : ''}" data-all aria-pressed="${allOn()}">
        <span class="account-picker__bank">All accounts</span>${CHECK}
      </button>
      ${ACCOUNT_GROUPS.map((group) => {
        const on = group.accounts.filter((a) => isOn(a.id)).length;
        return `
        <section class="account-picker__group">
          <button type="button" class="account-picker__person" data-group="${escapeAttr(group.id)}" title="Include or leave out all of ${escapeAttr(group.label)}’s accounts"
            aria-pressed="${on === group.accounts.length ? 'true' : on ? 'mixed' : 'false'}">${escapeAttr(group.label)}</button>
          ${group.accounts.map((account) => `
            <button type="button" class="account-picker__row${isOn(account.id) ? ' is-on' : ''}" data-account="${escapeAttr(account.id)}" aria-pressed="${isOn(account.id)}">
              <span class="account-picker__bank">${escapeAttr(account.bank)}</span>
              <span class="account-picker__number">${escapeAttr(account.label)}</span>
              ${CHECK}
            </button>`).join('')}
        </section>`;
      }).join('')}`;
  };

  const apply = () => { render(); updateLabel(); pageHooks.renderAll(); };
  const close = () => { panel.hidden = true; wrap.classList.remove('is-open'); button.setAttribute('aria-expanded', 'false'); };
  asSheet(panel, close);

  button.addEventListener('click', (event) => {
    event.stopPropagation();
    if (panel.hidden) render();
    panel.hidden = !panel.hidden;
    wrap.classList.toggle('is-open', !panel.hidden);
    button.setAttribute('aria-expanded', String(!panel.hidden));
  });
  panel.addEventListener('click', (event) => {
    event.stopPropagation();
    const target = event.target.closest('button');
    if (!target) return;
    if (target.hasAttribute('data-all')) {
      state.activeAccounts = new Set(allOn() ? [] : ACCOUNTS.map((a) => a.id));
    } else if (target.dataset.account) {
      const id = target.dataset.account;
      isOn(id) ? state.activeAccounts.delete(id) : state.activeAccounts.add(id);
    } else if (target.dataset.group) {
      const group = ACCOUNT_GROUPS.find((g) => g.id === target.dataset.group);
      const all = group.accounts.every((a) => isOn(a.id));
      group.accounts.forEach((a) => (all ? state.activeAccounts.delete(a.id) : state.activeAccounts.add(a.id)));
    } else return;
    apply();
    // Keep keyboard focus on the same control after the redraw.
    const key = target.dataset.account ? `[data-account="${CSS.escape(target.dataset.account)}"]`
      : target.dataset.group ? `[data-group="${CSS.escape(target.dataset.group)}"]`
      : '[data-all]';
    panel.querySelector(key)?.focus();
  });

  document.addEventListener('click', (event) => { if (!wrap.contains(event.target)) close(); });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') close(); });
  updateLabel();
}

/**
 * The transactions table's dropdown filters. In each, nothing ticked means
 * "show all"; ticked items also appear as removable chips under the header,
 * next to a "Clear all" link that resets every filter and the search.
 */
const TABLE_FILTERS = [
  {
    key: 'categories', id: 'category-filter', all: 'All categories', noun: 'categories',
    items: () => CATEGORIES.map((c) => ({ id: c.id, label: c.label, color: c.color })),
  },
  {
    // Same grouping and colours as the Spending by user chart.
    key: 'users', id: 'user-filter', all: 'All users', noun: 'users',
    items: () => spendOwners().map((owner) => ({ id: owner, label: owner, color: spendOwnerColor(owner) })),
  },
  {
    // Split transactions (state.js splitStatus): still owed (hatched, as the By User
    // doughnut draws what's owed) or paid back (green). Both ticked: every split.
    key: 'splits', id: 'split-filter', all: 'Splits', noun: 'splits', every: 'All splits',
    items: () => [
      { id: 'owed', label: 'Still owed', color: 'repeating-linear-gradient(-45deg, var(--rose) 0 1.5px, color-mix(in srgb, var(--rose) 22%, transparent) 1.5px 3px)' },
      { id: 'settled', label: 'Paid back', color: 'var(--accent)' },
    ],
  },
];

export function initTableFilters() {
  TABLE_FILTERS.forEach(initTableFilter);

  document.addEventListener('click', () => closeTableFilters());
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeTableFilters(); });

  // The table's empty state offers the same reset as "Clear all".
  document.getElementById('empty-clear-filters').addEventListener('click', () => {
    TABLE_FILTERS.forEach((filter) => state[filter.key].clear());
    clearSearch();
    syncTableFilters();
    pageHooks.renderTable();
  });

  // Active-filter chips: × removes one item, "Clear all" resets every filter and the search.
  document.getElementById('active-filters').addEventListener('click', (event) => {
    const chip = event.target.closest('[data-remove-key]');
    if (chip) state[chip.dataset.removeKey].delete(chip.dataset.removeId);
    else if (event.target.closest('#clear-all-filters')) {
      TABLE_FILTERS.forEach((filter) => state[filter.key].clear());
      clearSearch();
    } else return;
    syncTableFilters();
    pageHooks.renderTable();
  });

  syncTableFilters();
}

/** Builds one dropdown: "Clear selection" first (no scrolling to reach it), then the options. */
function initTableFilter(filter) {
  const wrap = document.getElementById(filter.id);
  const button = wrap.querySelector('.multiselect__button');
  const panel = wrap.querySelector('.multiselect__panel');
  filter.panel = panel; // kept here: on phones it moves out of `wrap` while it's open (sheet.js)

  panel.innerHTML = `
    <button type="button" class="multiselect__clear" data-clear>Clear selection</button>
    <div class="multiselect__divider"></div>
    <div class="table-filter__options">
      ${filter.items().map((item) => `
        <label class="multiselect__option">
          <input type="checkbox" value="${escapeAttr(item.id)}">
          <span class="chip__dot" style="background:${item.color}" aria-hidden="true"></span>
          <span>${escapeAttr(item.label)}</span>
        </label>
      `).join('')}
    </div>
  `;

  asSheet(panel, closeTableFilters);

  button.addEventListener('click', (event) => {
    event.stopPropagation();
    const opening = panel.hidden;
    closeTableFilters();
    if (opening) {
      panel.hidden = false;
      wrap.classList.add('is-open');
      button.setAttribute('aria-expanded', 'true');
    }
  });
  panel.addEventListener('click', (event) => event.stopPropagation());
  panel.addEventListener('change', (event) => {
    const { value, checked } = event.target;
    checked ? state[filter.key].add(value) : state[filter.key].delete(value);
    syncTableFilters();
    pageHooks.renderTable();
  });
  panel.querySelector('[data-clear]').addEventListener('click', () => {
    state[filter.key].clear();
    syncTableFilters();
    pageHooks.renderTable();
  });
}

/** Closes every open table filter dropdown. */
function closeTableFilters() {
  TABLE_FILTERS.forEach((filter) => {
    const wrap = document.getElementById(filter.id);
    filter.panel.hidden = true;
    wrap.classList.remove('is-open');
    wrap.querySelector('.multiselect__button').setAttribute('aria-expanded', 'false');
  });
}

/** Wires up the merchant search box (debounced), its × button and Escape to clear. */
export function initSearch() {
  const input = document.getElementById('search-input');
  if (openingSearch) { // handed over by quick find on another page (state.js)
    input.value = openingSearch;
    document.getElementById('search-clear').hidden = false;
    syncTableFilters();
  }
  let t;
  input.addEventListener('input', () => {
    document.getElementById('search-clear').hidden = !input.value;
    clearTimeout(t);
    t = setTimeout(() => {
      state.search = input.value.trim().toLowerCase();
      syncTableFilters();
      pageHooks.renderTable();
    }, 150);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !input.value) return;
    event.stopPropagation();
    clearSearch();
    syncTableFilters();
    pageHooks.renderTable();
  });
  document.getElementById('search-clear').addEventListener('click', (event) => {
    event.preventDefault(); // it sits inside the search <label>
    clearSearch();
    syncTableFilters();
    pageHooks.renderTable();
    input.focus();
  });
}

/** Searches the transactions for `text`, as if it had been typed into the search box. */
export function setSearch(text) {
  document.getElementById('search-input').value = text;
  document.getElementById('search-clear').hidden = !text;
  state.search = text.trim().toLowerCase();
  syncTableFilters();
  pageHooks.renderTable();
}

/** Empties the search box and its filter (callers re-render). */
function clearSearch() {
  const input = document.getElementById('search-input');
  input.value = '';
  state.search = '';
  document.getElementById('search-clear').hidden = true;
}

/** Updates each filter dropdown (ticks, label, count) and the active-filter chips to match `state`. */
export function syncTableFilters() {
  const chips = [];
  TABLE_FILTERS.forEach((filter) => {
    const wrap = document.getElementById(filter.id);
    const selected = filter.items().filter((item) => state[filter.key].has(item.id));
    filter.panel.querySelectorAll('input[type="checkbox"]').forEach((box) => { box.checked = state[filter.key].has(box.value); });
    wrap.querySelector('.table-filter__label').textContent =
      !selected.length ? filter.all : selected.length === 1 ? selected[0].label
        : filter.every && selected.length === filter.items().length ? filter.every : `${selected.length} ${filter.noun}`;
    const count = wrap.querySelector('.table-filter__count');
    count.textContent = selected.length;
    count.hidden = !selected.length;
    wrap.classList.toggle('is-filtered', selected.length > 0);

    selected.forEach((item) => chips.push(`
      <button type="button" class="chip chip--removable" data-remove-key="${filter.key}" data-remove-id="${escapeAttr(item.id)}" aria-label="Remove ${escapeAttr(item.label)} filter">
        <span class="chip__dot" style="background:${item.color}" aria-hidden="true"></span>${escapeAttr(item.label)}
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>
        </svg>
      </button>
    `));
  });

  const row = document.getElementById('active-filters');
  row.hidden = !chips.length && !state.search;
  row.innerHTML = chips.join('')
    + (state.search ? `<span class="active-filters__search">“${escapeAttr(state.search)}”</span>` : '')
    + '<button type="button" class="active-filters__clear" id="clear-all-filters">Clear all</button>';
}

/** Wires up clicking a table column header to sort by that column. */
export function initSorting() {
  document.querySelectorAll('.tx-table thead th[data-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (state.sort.key === key) {
        state.sort.dir = state.sort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        state.sort = { key, dir: key === 'date' ? 'desc' : 'asc' };
      }
      document.querySelectorAll('.tx-table thead th').forEach((h) => h.classList.remove('is-sorted', 'is-sorted--asc'));
      th.classList.add('is-sorted');
      if (state.sort.dir === 'asc') th.classList.add('is-sorted--asc');
      pageHooks.renderTable();
    });
  });
}
