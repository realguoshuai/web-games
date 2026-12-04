/**
 * 统一键鼠 + 手机左半屏浮动摇杆输入层。
 */

export function createInput({ canvas, joyEl, joyKnob, btnDash, hooks = {} }) {
  const keys = { up: false, down: false, left: false, right: false, attack: false };
  let dashQueued = false;

  const joy = { active: false, id: null, ox: 0, oy: 0, dx: 0, dy: 0, maxR: 48 };

  function onKey(e, down) {
    if (e.target instanceof HTMLInputElement) return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (k === 'w' || k === 'ArrowUp') keys.up = down;
    else if (k === 's' || k === 'ArrowDown') keys.down = down;
    else if (k === 'a' || k === 'ArrowLeft') keys.left = down;
    else if (k === 'd' || k === 'ArrowRight') keys.right = down;
    else if (k === 'j' || k === ' ') {
      if (down && k === ' ') e.preventDefault();
      keys.attack = down;
    } else if (down && k === 'Shift') {
      dashQueued = true;
    } else if (down && k === 'Escape') {
      hooks.onEscape?.();
    } else if (down && (k === '1' || k === '2' || k === '3')) {
      hooks.onPickCard?.(Number(k) - 1);
    }
  }

  window.addEventListener('keydown', (e) => onKey(e, true));
  window.addEventListener('keyup', (e) => onKey(e, false));
  window.addEventListener('blur', () => {
    keys.up = keys.down = keys.left = keys.right = keys.attack = false;
    joy.active = false;
    joy.dx = joy.dy = 0;
    if (joyEl) joyEl.hidden = true;
  });

  // 触屏左半屏浮动摇杆
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    if (e.clientX <= window.innerWidth * 0.58 && !joy.active) {
      joy.active = true;
      joy.id = e.pointerId;
      joy.ox = e.clientX;
      joy.oy = e.clientY;
      joy.dx = 0;
      joy.dy = 0;
      canvas.setPointerCapture?.(e.pointerId);
      if (joyEl) {
        joyEl.style.left = `${joy.ox}px`;
        joyEl.style.top = `${joy.oy}px`;
        joyEl.hidden = false;
      }
      if (joyKnob) joyKnob.style.transform = 'translate(-50%, -50%)';
    } else {
      keys.attack = true;
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!joy.active || e.pointerId !== joy.id) return;
    const rx = e.clientX - joy.ox;
    const ry = e.clientY - joy.oy;
    const dist = Math.hypot(rx, ry);
    const clamped = Math.min(joy.maxR, dist);
    const ang = Math.atan2(ry, rx);
    const nx = dist > 6 ? (Math.cos(ang) * clamped) / joy.maxR : 0;
    const ny = dist > 6 ? (Math.sin(ang) * clamped) / joy.maxR : 0;
    joy.dx = nx;
    joy.dy = ny;
    if (joyKnob) {
      joyKnob.style.transform = `translate(calc(-50% + ${Math.cos(ang) * clamped}px), calc(-50% + ${Math.sin(ang) * clamped}px))`;
    }
  });

  function endTouch(e) {
    if (joy.active && e.pointerId === joy.id) {
      joy.active = false;
      joy.id = null;
      joy.dx = 0;
      joy.dy = 0;
      if (joyEl) joyEl.hidden = true;
    } else {
      keys.attack = false;
    }
  }

  canvas.addEventListener('pointerup', endTouch);
  canvas.addEventListener('pointercancel', endTouch);

  btnDash?.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dashQueued = true;
  });

  function sample() {
    let moveX = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
    let moveY = (keys.down ? 1 : 0) - (keys.up ? 1 : 0);
    if (joy.active && (Math.abs(joy.dx) > 0.05 || Math.abs(joy.dy) > 0.05)) {
      moveX = joy.dx;
      moveY = joy.dy;
    }
    const dash = dashQueued;
    dashQueued = false;
    return { moveX, moveY, attack: keys.attack, dash };
  }

  return { sample };
}
