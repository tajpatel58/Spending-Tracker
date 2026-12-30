/**
 * quick-actions.js
 * ---------------------------------------------------------------------
 * The Overview's headline controls: the eye beside the Total spend
 * figure (discreet mode, as in the account menu) and the row of round
 * quick actions under the cards. Each action hands over to a control
 * that already exists elsewhere on the page, so it works just as that
 * control does:
 *   Find    — quick find (⌘K, palette.js)
 *   Budgets — Budget vs Actual's pencil (budget-editor.js), scrolled into view
 *   Transactions — scrolls down to the transactions list, its heading
 *                  just clear of the sticky top bar
 *   Ask     — a plain link to the Assistant
 * ---------------------------------------------------------------------
 */

import { isDiscreet, toggleDiscreet } from './discreet.js';
import { motion } from './motion.js';
import { openPalette } from './palette.js';

const ACTIONS = {
  find: () => openPalette(),
  budgets: () => {
    const tile = document.querySelector('.chart-tile--budget');
    if (!tile) return;
    tile.scrollIntoView({ block: 'center', behavior: motion.reduced() ? 'auto' : 'smooth' });
    tile.querySelector('[data-edit-budget]')?.click();
  },
  transactions: () => {
    const tile = document.querySelector('.table-tile');
    if (!tile) return;
    const heading = tile.previousElementSibling?.matches('.section-eyebrow') ? tile.previousElementSibling : tile;
    const barBottom = document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0;
    // Measured from the layout, not the screen: below the fold the heading
    // still carries its entrance offset (motion.js), which would overshoot.
    let top = 0;
    for (let el = heading; el; el = el.offsetParent) top += el.offsetTop;
    window.scrollTo({
      top: top - Math.max(barBottom, 0) - 16,
      behavior: motion.reduced() ? 'auto' : 'smooth',
    });
  },
};

/** Keeps the eye's label in step with discreet mode, however it was switched. */
function syncEye(eye) {
  const on = isDiscreet();
  eye.setAttribute('aria-pressed', String(on));
  eye.setAttribute('aria-label', on ? 'Show figures' : 'Hide figures');
}

export function initQuickActions() {
  const eye = document.getElementById('balance-eye');
  if (eye) {
    syncEye(eye);
    eye.addEventListener('click', toggleDiscreet);
    document.addEventListener('ledger:discreet-changed', () => syncEye(eye));
  }
  document.querySelectorAll('[data-quick]').forEach((button) => {
    button.addEventListener('click', () => ACTIONS[button.dataset.quick]?.());
  });
}
