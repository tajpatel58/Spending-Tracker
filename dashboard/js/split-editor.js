/**
 * split-editor.js
 * ---------------------------------------------------------------------
 * Splitting a transaction between people: e.g. a meal paid on Taj's Amex
 * that Radhika pays half of back. A glass window in the middle of the
 * screen over a dimmed page (a bottom sheet on phones, sheet.js) with a card per person, each showing their part as a
 * serif £ figure and a %, either of which can be typed in; beneath them
 * runs a bar in each person's colour with a knob to drag. Whatever is
 * set for one person, the other has the rest. Under them, "Paid back"
 * marks the split settled once the other person has paid the card's
 * owner back: until then, the By User doughnut shows their share as owed
 * (hatched). Used by table.js, which saves the result.
 *
 *   openSplitEditor({
 *     transactions,    // one or more: [{ merchant, date, amount, user, split, splitSettled }]
 *     everyone,        // the people it can be split between (state.js people())
 *     onSave(split, settled), // split: { Taj: 0.4, Radhika: 0.6 } (keys A–Z), or null for "not split";
 *                             // settled: whether it's been paid back (always false with no split)
 *   });
 *
 * Several at once (desktop's "Split selected"): the figures are their
 * combined total, and what's picked is saved as the same fractions on
 * each one, so every person's £ parts add up to what was shown. On mixed
 * cards, "Paid back" lists who owes whom on each side.
 *
 * A split is stored as fractions (transactions_metadata.manual_split),
 * so it still adds up if the amount is corrected later. A £ figure is
 * turned into a fraction on saving; rounded to pennies, it gives the same
 * figure back.
 * ---------------------------------------------------------------------
 */

import { isDiscreet, MASKED } from './discreet.js';
import { currency, escapeAttr, formatDate, moneyMarkup } from './format.js';
import { asSheet, isPhone } from './sheet.js';
import { spendOwnerColor } from './state.js';

const EDGE = 16; // px kept clear of the screen's edges, should the window ever be that short

const round = (n, places) => Math.round(n * 10 ** places) / 10 ** places;

/**
 * Quick picks: `me`'s share as a fraction of the whole. "Taj 100%" is
 * the same as not split; "Radhika 100%" makes it all hers (so, on Taj's
 * card, she owes him all of it).
 */
const PRESETS = [
  { label: () => '50/50', share: 0.5 },
  { label: ({ me }) => `${me} 100%`, share: 1 },
  { label: ({ other }) => `${other} 100%`, share: 0 },
];

const CLOSE_ICON = '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="M2 2l6 6M8 2L2 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

let element = null;
let scrim = null; // the dimmed page behind it (phones use the sheet's own, sheet.js)
let current = null; // the open editor: { options, txs, me, others, other, total, share, settled, canSettle, listeners }

/**
 * Whose share the knob sets, and who has the rest: the card's owner (of
 * several, whoever's card most of them are on; for the joint account, the
 * first person) and everyone else.
 */
function sides(txs, everyone) {
  const cards = {};
  txs.forEach((t) => { if (everyone.includes(t.user)) cards[t.user] = (cards[t.user] || 0) + 1; });
  const me = Object.entries(cards).sort(([, a], [, b]) => b - a)[0]?.[0] || everyone[0];
  return { me, others: everyone.filter((person) => person !== me) };
}

/** The split all of them have in common, or null if they differ (or none is split). */
function sharedSplit(txs) {
  const first = JSON.stringify(txs[0].split ?? null);
  return txs.every((t) => JSON.stringify(t.split ?? null) === first) ? txs[0].split ?? null : null;
}

/**
 * Who'd owe whom with the current share, across every transaction on
 * someone's own card: [{ debtor, payer, amount }], biggest first. Each
 * transaction's parts are to the penny, `me`'s rounded and the other's
 * the rest, as the cards show them.
 */
function owedPairs() {
  const { txs, me, other, share, options } = current;
  const owed = {};
  txs.forEach((t) => {
    if (!options.everyone.includes(t.user)) return; // the joint account's money is already shared
    const amount = Math.abs(t.amount);
    const mine = round(amount * share, 2);
    const parts = { [me]: mine, [other]: round(amount - mine, 2) };
    Object.entries(parts).forEach(([person, part]) => {
      if (person === t.user || part <= 0) return;
      const key = `${person}\u2192${t.user}`;
      owed[key] = { debtor: person, payer: t.user, amount: round((owed[key]?.amount || 0) + part, 2) };
    });
  });
  return Object.values(owed).sort((a, b) => b.amount - a.amount);
}

/** The dates they span, e.g. "14 Dec" or "3 Dec – 28 Dec". */
function dateSpan(txs) {
  const dates = txs.map((t) => t.date).filter(Boolean).sort();
  if (!dates.length) return '';
  const [first, last] = [dates[0], dates[dates.length - 1]];
  const day = (iso) => formatDate(iso).replace(/^0/, '');
  return first === last ? day(first) : `${day(first)} – ${day(last)}`;
}

/** The split as saved: null when it's all `me`'s, otherwise fractions keyed A–Z that add up to 1. */
function splitFor(me, other, share) {
  const mine = round(share, 8); // fine enough that a £ figure comes back to the penny on any amount
  if (mine >= 1) return null;
  return Object.fromEntries([[me, mine], [other, round(1 - mine, 8)]].sort(([a], [b]) => a.localeCompare(b)));
}

/** A person's part, to the penny: `me`'s rounded, the other's the rest, so the two always add up. */
function pounds(side) {
  const mine = round(current.total * current.share, 2);
  return side === 'me' ? mine : round(current.total - mine, 2);
}

/** A share as a percentage for a field, e.g. 0.4 -> "40", 1/3 -> "33.3". */
const percentText = (share) => String(round(share * 100, 1));

/** One person's card: their colour, name, £ figure and %. */
function personCard(side, person) {
  const discreet = isDiscreet();
  return `
    <div class="split-person" data-side="${side}" style="--person-color:${spendOwnerColor(person)}">
      <span class="split-person__name"><i class="split-person__dot" aria-hidden="true"></i>${escapeAttr(person)}</span>
      <label class="split-person__amount">
        <span class="split-person__sym" aria-hidden="true">£</span>
        <input type="text" class="split-person__input split-person__input--gbp" data-side="${side}" data-unit="gbp"
          inputmode="decimal" autocomplete="off" spellcheck="false" aria-label="${escapeAttr(person)}'s share in pounds"
          ${discreet ? `value="${MASKED.slice(1)}" readonly tabindex="-1"` : ''}>
      </label>
      <label class="split-person__pct">
        <input type="text" class="split-person__input split-person__input--pct" data-side="${side}" data-unit="pct"
          inputmode="decimal" autocomplete="off" spellcheck="false" aria-label="${escapeAttr(person)}'s share in percent">
        <span aria-hidden="true">%</span>
      </label>
    </div>`;
}

function render() {
  const { txs, me, others, other, total } = current;
  const many = txs.length > 1;
  const mixedCards = new Set(txs.map((t) => t.user)).size > 1;
  const title = many ? `${txs.length} transactions` : txs[0].merchant;
  const when = [dateSpan(txs), many && mixedCards ? 'mixed cards' : ''].filter(Boolean).join(' · ');
  element.innerHTML = `
    <div class="split-editor__header">
      <span class="split-editor__eyebrow">Split</span>
      <button type="button" class="split-editor__close" aria-label="Close">${CLOSE_ICON}</button>
    </div>
    <div class="split-editor__subject">
      <div class="split-editor__what">
        <span class="split-editor__merchant">${escapeAttr(title)}</span>
        ${when ? `<span class="split-editor__date">${escapeAttr(when)}</span>` : ''}
      </div>
      <span class="split-editor__total">${moneyMarkup(currency(total))}</span>
    </div>
    ${others.length > 1 ? `
    <div class="split-editor__with" role="radiogroup" aria-label="Split with">
      ${others.map((person) => `<label class="split-editor__chip"><input type="radio" name="split-other" value="${escapeAttr(person)}"${person === other ? ' checked' : ''}>${escapeAttr(person)}</label>`).join('')}
    </div>` : ''}
    <div class="split-editor__people">
      ${personCard('me', me)}
      ${personCard('other', other)}
    </div>
    <div class="split-editor__gauge" style="--me-color:${spendOwnerColor(me)}; --other-color:${spendOwnerColor(other)}">
      <input type="range" class="split-editor__slider" min="0" max="1000" step="1" aria-label="${escapeAttr(me)}'s share">
    </div>
    <div class="split-editor__presets" role="group" aria-label="Quick splits">
      ${PRESETS.map((p, i) => `<button type="button" class="split-editor__chip" data-preset="${i}" aria-pressed="false">${escapeAttr(p.label(current))}</button>`).join('')}
    </div>
    ${current.canSettle ? `
    <div class="split-editor__settle">
      <i class="split-editor__owed" aria-hidden="true"></i>
      <span class="split-editor__settle-text">
        <span class="split-editor__settle-title">Paid back</span>
        <span class="split-editor__settle-note" aria-live="polite"></span>
      </span>
      <button type="button" class="switch split-editor__settled" role="switch" aria-checked="false" aria-label="Paid back">
        <span class="switch__track" aria-hidden="true"><span class="switch__thumb"></span></span>
      </button>
    </div>` : ''}
    <div class="split-editor__actions">
      ${txs.some((t) => t.split) ? `<button type="button" class="split-editor__remove">${many ? 'Remove splits' : 'Remove split'}</button>` : '<span></span>'}
      <button type="button" class="split-editor__save">${many ? `Split all ${txs.length}` : 'Save split'}</button>
    </div>
  `;
  sync();
}

/**
 * Shows the current share everywhere: each card's £ and %, the bar and
 * knob, and which quick pick (if any) it matches. `typing` is the field
 * being typed in, which is left as it is.
 */
function sync(typing = null) {
  const { share, me, other } = current;
  const discreet = isDiscreet();
  element.querySelectorAll('.split-person__input').forEach((input) => {
    if (input === typing) return;
    const { side, unit } = input.dataset;
    if (unit === 'gbp') { if (!discreet) input.value = pounds(side).toFixed(2); }
    else input.value = percentText(side === 'me' ? share : 1 - share);
  });
  const gauge = element.querySelector('.split-editor__gauge');
  gauge.style.setProperty('--share', `${share * 100}%`);
  const slider = gauge.querySelector('.split-editor__slider');
  slider.value = String(Math.round(share * 1000));
  slider.setAttribute('aria-valuetext', `${me} ${percentText(share)}%, ${other} ${percentText(1 - share)}%`);
  element.querySelectorAll('[data-preset]').forEach((chip) => {
    chip.setAttribute('aria-pressed', String(Math.abs(PRESETS[Number(chip.dataset.preset)].share - share) < 0.0005));
  });
  // "Radhika owes Taj £51.84" until it's marked paid back (on mixed cards, each way:
  // "Radhika owes Taj £40.00 · Taj owes Radhika £12.50"); with nothing owed, the row steps aside.
  const settle = element.querySelector('.split-editor__settle');
  if (settle) {
    const pairs = owedPairs();
    settle.hidden = !pairs.length;
    if (!pairs.length) return;
    settle.style.setProperty('--owed-color', spendOwnerColor(pairs[0].debtor));
    settle.classList.toggle('is-settled', current.settled);
    const lines = current.settled
      ? pairs.map(({ debtor, payer }) => `${debtor} has paid ${payer} back`)
      : pairs.map(({ debtor, payer, amount }) => `${debtor} owes ${payer} ${currency(amount)}`);
    const note = lines.join(' · ');
    settle.querySelector('.split-editor__settle-note').innerHTML = lines.map((line) => `<span>${escapeAttr(line)}</span>`).join(''); // a line each way
    const toggle = settle.querySelector('.split-editor__settled');
    toggle.setAttribute('aria-checked', String(current.settled));
    toggle.setAttribute('aria-label', `Paid back: ${note}`);
  }
}

/** Sets `me`'s share (a fraction, kept to 0–1). */
function setShare(share, typing = null) {
  current.share = Math.min(1, Math.max(0, share));
  sync(typing);
}

/**
 * Centres the editor on screen, on whole pixels so its type stays crisp.
 * Phones show it as a sheet along the bottom instead (sheet.js).
 */
function position() {
  if (isPhone()) { element.style.top = ''; element.style.left = ''; return; }
  const box = element.getBoundingClientRect();
  element.style.left = `${Math.round(Math.max(EDGE, (window.innerWidth - box.width) / 2))}px`;
  element.style.top = `${Math.round(Math.max(EDGE, (window.innerHeight - box.height) / 2))}px`;
}

/** Closes the editor without saving. */
export function closeSplitEditor() {
  if (!current) return;
  current.listeners.abort();
  current = null;
  element.hidden = true;
  scrim.classList.remove('is-visible');
}

/** Saves what's set (or `split` null: no split), if it's changed. */
function save(split) {
  const { options, txs } = current;
  const settled = Boolean(split) && current.canSettle && current.settled;
  const after = JSON.stringify([split, settled]);
  // Only if it changes at least one of them (table.js saves just those).
  const changes = txs.some((t) => JSON.stringify([t.split ?? null, Boolean(t.split) && t.splitSettled === true]) !== after);
  closeSplitEditor();
  if (changes) options.onSave(split, settled);
}

/** What a typed figure makes `me`'s share, or null while it isn't a number yet. */
function shareFromInput(input) {
  const n = parseFloat(input.value.replace(/[£,%\s]/g, ''));
  if (!Number.isFinite(n)) return null;
  const { side, unit } = input.dataset;
  // An amount is taken to the penny; either way it's kept between nothing and all of it (setShare).
  const part = unit === 'pct' ? n / 100 : (current.total ? round(n, 2) / current.total : 0);
  return side === 'me' ? part : 1 - part;
}

function ensureElement() {
  if (element) return element;
  element = document.createElement('div');
  element.className = 'split-editor';
  element.setAttribute('role', 'dialog');
  element.hidden = true;
  document.body.append(element);
  asSheet(element, closeSplitEditor);
  scrim = document.createElement('div');
  scrim.className = 'split-scrim';
  element.before(scrim);

  element.addEventListener('click', (e) => {
    if (!current) return;
    if (e.target.closest('.split-editor__close')) { closeSplitEditor(); return; }
    if (e.target.closest('.split-editor__settled')) { current.settled = !current.settled; sync(); return; }
    const preset = e.target.closest('[data-preset]');
    if (preset) { setShare(PRESETS[Number(preset.dataset.preset)].share); return; }
    if (e.target.closest('.split-editor__remove')) { save(null); return; }
    if (e.target.closest('.split-editor__save')) save(splitFor(current.me, current.other, current.share));
  });

  element.addEventListener('input', (e) => {
    if (!current) return;
    if (e.target.matches('.split-editor__slider')) { setShare(Number(e.target.value) / 1000); return; }
    if (!e.target.matches('.split-person__input')) return;
    const share = shareFromInput(e.target);
    if (share !== null) setShare(share, e.target);
  });

  // Leaving a figure tidies it (e.g. "120" -> "100", "12.5" -> "12.50").
  element.addEventListener('focusout', (e) => { if (current && e.target.matches('.split-person__input')) sync(); });
  // The whole figure is selected on focus, so typing replaces it.
  element.addEventListener('focusin', (e) => { if (e.target.matches('.split-person__input:not([readonly])')) e.target.select(); });

  element.addEventListener('change', (e) => {
    if (!current || e.target.name !== 'split-other') return;
    current.other = e.target.value;
    render();
  });

  element.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !current || !e.target.matches('.split-person__input')) return;
    e.preventDefault();
    const share = shareFromInput(e.target);
    if (share !== null) setShare(share);
    save(splitFor(current.me, current.other, current.share));
  });
  return element;
}

/** Opens the editor for one or more transactions (see the top of this file). Returns false when there's no one to split with. */
export function openSplitEditor(options) {
  ensureElement();
  closeSplitEditor();
  const { transactions: txs, everyone } = options;
  if (!txs?.length) return false;
  const { me, others } = sides(txs, everyone);
  if (!others.length) return false;
  // Opens on the split they share, or (none yet, or they differ) an even split.
  const common = sharedSplit(txs);
  const split = common || {};
  const other = others.find((person) => split[person] > 0) || others[0];
  const share = common ? Number(split[me] ?? 0) : 0.5;
  const listeners = new AbortController();
  current = {
    options, txs, me, others, other, share, listeners,
    total: round(txs.reduce((sum, t) => sum + Math.abs(t.amount), 0), 2),
    settled: Boolean(common) && txs.every((t) => t.splitSettled === true),
    // Only someone's own card can be owed: the joint account's money is already shared.
    canSettle: txs.some((t) => everyone.includes(t.user)),
  };

  element.setAttribute('aria-label', txs.length > 1 ? `Split ${txs.length} transactions` : `Split ${txs[0].merchant}`);
  render();
  element.hidden = false;
  position();
  if (!isPhone()) {
    void scrim.offsetWidth; // so the fade runs from its starting point
    scrim.classList.add('is-visible');
  }
  // Not on phones, where the keyboard would cover the sheet before it's been read.
  if (!isPhone()) element.querySelector(`.split-person__input--${isDiscreet() ? 'pct' : 'gbp'}[data-side="me"]`).focus({ preventScroll: true });

  // Set up after the click that opened it has finished, so that click doesn't close it straight away.
  setTimeout(() => {
    if (current?.listeners !== listeners) return;
    const { signal } = listeners;
    document.addEventListener('pointerdown', (e) => {
      if (!element.contains(e.target) && !isPhone()) closeSplitEditor(); // a click on the dimmed page; on phones, the sheet's own scrim does this
    }, { signal });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSplitEditor(); }, { signal });
    // Stays centred as the window changes size; narrowed to a phone's width, it closes (as sheets do then).
    window.addEventListener('resize', () => { if (isPhone()) { if (!element.classList.contains('is-sheet')) closeSplitEditor(); } else position(); }, { signal });
  });
  return true;
}
