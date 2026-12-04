// Swipe a row left to delete it. A short swipe uncovers a Delete button; a long swipe deletes
// straight away. Rows are links inside `.swipe` wrappers; onDelete(id) does the deleting (with Undo).
import { reduced } from './motion.js';

export function swipeRow(id, inner) {
  return `<div class="swipe" data-swipe-id="${id}"><button class="swipe-del" tabindex="-1" aria-hidden="true">Delete</button>${inner}</div>`;
}

export function swipeToDelete(container, onDelete) {
  if (!container || container.dataset.swipeWired) return;
  container.dataset.swipeWired = '1';
  const OPEN = 92;
  let s = null, open = null;

  const rowOf = el => el.closest('.swipe');
  const setX = (row, x, animate) => {
    const a = row.querySelector('.swipe > a, .swipe > .li');
    a.style.transition = animate ? 'transform .28s cubic-bezier(.2,.8,.2,1)' : 'none';
    a.style.transform = x ? `translateX(${x}px)` : '';
    row.classList.toggle('swiping', x < 0);
  };
  const close = row => { if (row) setX(row, 0, true); if (open === row) open = null; };
  const remove = row => {
    const id = row.dataset.swipeId;
    const h = row.offsetHeight;
    if (reduced()) return onDelete(id);
    setX(row, -row.offsetWidth, true);
    row.animate([{ height: h + 'px', opacity: 1 }, { height: '0px', opacity: 0 }], { duration: 260, delay: 160, easing: 'ease-in', fill: 'forwards' })
      .onfinish = () => onDelete(id);
    navigator.vibrate?.(12);
  };

  container.addEventListener('pointerdown', e => {
    const row = rowOf(e.target);
    if (open && open !== row) close(open);
    if (!row || e.target.closest('.swipe-del') || e.button > 0) return;
    s = { row, x: e.clientX, y: e.clientY, base: open === row ? -OPEN : 0, dx: 0, dir: null, id: e.pointerId };
  });
  container.addEventListener('pointermove', e => {
    if (!s || e.pointerId !== s.id) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y;
    if (!s.dir) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      s.dir = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
      if (s.dir === 'x') s.row.setPointerCapture?.(e.pointerId);
    }
    if (s.dir !== 'x') return;
    s.dx = dx;
    const x = Math.min(0, s.base + dx);
    setX(s.row, x < -OPEN ? -OPEN + (x + OPEN) * 0.85 : x, false);
  });
  const end = () => {
    if (!s) return;
    const { row, base, dx, dir } = s;
    s = null;
    if (dir !== 'x') return;
    row.dataset.swiped = '1';
    setTimeout(() => delete row.dataset.swiped, 50);
    const x = base + dx;
    if (x < -row.offsetWidth * 0.55) return remove(row);
    if (x < -OPEN / 2) { setX(row, -OPEN, true); open = row; } else close(row);
  };
  container.addEventListener('pointerup', end);
  container.addEventListener('pointercancel', end);
  // A swipe is not a tap: don't open the deck after one, and close an open row instead.
  container.addEventListener('click', e => {
    const row = rowOf(e.target);
    if (e.target.closest('.swipe-del')) { e.preventDefault(); return remove(row); }
    if (row?.dataset.swiped || (open && row === open)) { e.preventDefault(); e.stopPropagation(); close(open); }
  }, true);
}
