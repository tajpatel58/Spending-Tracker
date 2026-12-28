/**
 * toast.js
 * ---------------------------------------------------------------------
 * Small confirmation toasts, e.g. "Moved Tesco to Groceries · Undo".
 * One shows at a time (a new one replaces the last). Each dismisses
 * itself after a few seconds — a thin line along the bottom shows the
 * time left, and hovering or touching pauses it so there's time to hit Undo.
 *
 * Desktop: bottom centre. Phones: a compact pill at the top, over the top
 * bar, so it never covers figures or rows; swipe it up to dismiss. A long
 * message is clamped to two lines there, and a tap on it shows the rest.
 *
 *   showToast({ message, action: { label: 'Undo', onClick }, tone: 'error' })
 * ---------------------------------------------------------------------
 */

const PHONE = matchMedia('(max-width: 560px)');
const SWIPE_DISTANCE = 28; // px past which a release dismisses
const FLICK_SPEED = 0.5;   // px/ms: a quick flick dismisses however short

/** How long a toast stays when the caller doesn't say: errors longest, an Undo long enough to reach. */
function defaultDuration({ tone, action }) {
  if (tone === 'error') return 8000;
  if (action) return 7000;
  return 4000;
}

const TOAST_ICONS = {
  success: '<path class="draw-tick" pathLength="1" d="M6.5 12.5l3.5 3.5 7.5-8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
  error: '<path d="M12 7.5v5.5M12 16.5h.01" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
  info: '<path d="M9 8.5L5.5 12 9 15.5M5.5 12H15a3.5 3.5 0 0 1 0 7h-1" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
};

function toastRegion() {
  let region = document.getElementById('toast-region');
  if (!region) {
    region = document.createElement('div');
    region.id = 'toast-region';
    region.className = 'toast-region';
    region.setAttribute('role', 'status');
    region.setAttribute('aria-live', 'polite');
    document.body.appendChild(region);
  }
  return region;
}

/** Slides a toast out and removes it. */
function dismissToast(toast) {
  if (!toast || toast.classList.contains('is-leaving')) return;
  clearTimeout(toast.timer);
  toast.style.animation = ''; // a drag set it aside; the leaving animation takes over
  toast.classList.add('is-leaving');
  const remove = () => toast.remove();
  toast.addEventListener('animationend', remove, { once: true });
  setTimeout(remove, 400); // in case animations are off (reduced motion)
}

/** Sends a swiped toast on its way, off the screen in the direction it was thrown. */
function flingToast(toast, direction) {
  if (toast.classList.contains('is-leaving')) return;
  clearTimeout(toast.timer);
  toast.classList.add('is-leaving', 'is-flung');
  toast.style.transition = 'transform 220ms var(--ease-out), opacity 220ms var(--ease-out)';
  toast.style.transform = `translateY(${direction * 80}px)`;
  toast.style.opacity = '0';
  setTimeout(() => toast.remove(), 240);
}

/**
 * Shows a toast. `tone` is 'success' (default), 'error' or 'info'.
 * `action` adds a button (e.g. Undo); clicking it runs `onClick` and closes the toast.
 */
export function showToast({ message, action, tone = 'success', duration = defaultDuration({ tone, action }) }) {
  const region = toastRegion();
  region.querySelectorAll('.toast').forEach(dismissToast);

  const toast = document.createElement('div');
  toast.className = `toast toast--${tone}`;
  toast.style.setProperty('--toast-duration', `${duration}ms`);
  toast.innerHTML = `
    <span class="toast__icon" aria-hidden="true">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none">${TOAST_ICONS[tone] || TOAST_ICONS.success}</svg>
    </span>
    <span class="toast__message"></span>
    ${action ? '<button type="button" class="toast__action"></button>' : ''}
    <button type="button" class="toast__close" aria-label="Dismiss">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>
    </button>
    <span class="toast__timer" aria-hidden="true"></span>`;
  const messageEl = toast.querySelector('.toast__message');
  messageEl.textContent = message;

  if (action) {
    const button = toast.querySelector('.toast__action');
    button.textContent = action.label;
    button.addEventListener('click', () => {
      dismissToast(toast);
      action.onClick();
    });
  }
  toast.querySelector('.toast__close').addEventListener('click', () => dismissToast(toast));

  // Auto-dismiss, pausing while hovered, focused or touched so there's time to act.
  let remaining = duration;
  let startedAt;
  let running = false;
  const start = () => {
    if (running || toast.classList.contains('is-expanded')) return;
    running = true;
    startedAt = Date.now();
    toast.classList.remove('is-paused');
    toast.timer = setTimeout(() => dismissToast(toast), remaining);
  };
  const pause = () => {
    if (!running) return;
    running = false;
    clearTimeout(toast.timer);
    remaining -= Date.now() - startedAt;
    toast.classList.add('is-paused');
  };
  toast.addEventListener('mouseenter', pause);
  toast.addEventListener('mouseleave', start);
  toast.addEventListener('focusin', pause);
  toast.addEventListener('focusout', (e) => { if (!toast.contains(e.relatedTarget)) start(); });

  // Touch: the pill follows the finger. Thrown the way it leaves (up on a phone, where it
  // sits at the top; down on a desktop) it goes; a short drag springs back. A tap on a
  // clamped message opens it to its full length and holds it until tapped again.
  let drag = null;
  toast.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' || event.target.closest('button')) return;
    drag = { id: event.pointerId, y: event.clientY, t: event.timeStamp, dy: 0, out: PHONE.matches ? -1 : 1 };
    toast.setPointerCapture(event.pointerId);
    toast.style.animation = 'none'; // if it's still dropping in, let the finger take it from here
    toast.style.transition = 'none';
    pause();
  });
  toast.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const raw = event.clientY - drag.y;
    // Free in the dismiss direction, resisted the other way.
    drag.dy = Math.sign(raw) === drag.out ? raw : raw / 4;
    toast.style.transform = `translateY(${drag.dy}px)`;
    toast.style.opacity = String(1 - Math.min(Math.abs(drag.dy) / 120, 0.6) * (Math.sign(drag.dy) === drag.out ? 1 : 0));
  });
  const release = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const { dy, out, t } = drag;
    drag = null;
    const thrown = dy * out > 0 && (Math.abs(dy) > SWIPE_DISTANCE || Math.abs(dy) / Math.max(event.timeStamp - t, 1) > FLICK_SPEED);
    if (event.type === 'pointerup' && thrown) { flingToast(toast, out); return; }
    toast.style.transition = 'transform 320ms var(--ease-spring), opacity 200ms var(--ease-out)';
    toast.style.transform = '';
    toast.style.opacity = '';
    const tapped = event.type === 'pointerup' && Math.abs(dy) < 6;
    if (tapped && (toast.classList.contains('is-expanded') || messageEl.scrollHeight > messageEl.clientHeight + 1)) {
      toast.classList.toggle('is-expanded');
    }
    start();
  };
  toast.addEventListener('pointerup', release);
  toast.addEventListener('pointercancel', release);

  region.appendChild(toast);
  start();
  return toast;
}
