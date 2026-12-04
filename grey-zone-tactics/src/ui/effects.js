/**
 * 动画队列：把逻辑层产出的 GameEvent[] 按顺序"演"出来。
 *
 * 关键原则：**逻辑已经瞬时结算完毕**，这里只负责表现。
 *  - 动画期间单位位置/血量用"覆盖值"（overrides）画，演完清空；
 *  - 动画速度只影响时长，不影响结果 —— 4 倍速、跳过动画都得到同样的状态；
 *  - 播放期间 UI 层应保持输入锁（transient.animLock），播完再解锁。
 *
 * 覆盖值有三类：
 *   pos   —— 单位位置（移动补间）
 *   hp    —— 血条显示值（命中/治疗/持续伤害的瞬间才更新）
 *   alpha —— 透明度（阵亡淡出）
 *
 * 音效通过 onSound 回调外发（B5 接入 Web Audio 合成）。
 */

import { CFG } from '../config.js';

export function createEffects({ renderer, store, onSound = null }) {
  /** 覆盖值：renderer 每帧读取 */
  const overrides = { pos: new Map(), hp: new Map(), alpha: new Map() };
  /** 当前存活的精灵（弹道 / 爆炸圈 / 飘字） */
  let sprites = [];
  /** 等待播放的批次 */
  const queue = [];
  let playing = false;
  let rafId = 0;
  let current = null;
  let lastTs = 0;
  let skipRequested = false;
  let skipAll = false;

  function speed() {
    const s = store.get().settings.animSpeed;
    return CFG.ANIM.SPEEDS.includes(s) ? s : 1;
  }

  function ms(base) {
    return base / speed();
  }

  function pushSprites(list) {
    for (const s of list) sprites.push(s);
    renderer.setSprites(sprites);
  }

  function syncOverrides() {
    renderer.setOverrides(overrides);
  }

  /* ---------------- 事件 → 步骤 ---------------- */

  /**
   * 把一批事件展开成"步骤"序列。
   * 每个步骤：{ dur, start(), update(t), end() }
   */
  function buildSteps(events) {
    const steps = [];
    const A = CFG.ANIM;

    for (const e of events) {
      switch (e.t) {
        case 'move':
        case 'undo':
        case 'aiMove': {
          const path = e.path ?? [e.from, e.to];
          const cells = path.length >= 2 ? path : [e.from, e.to];
          const total = ms(A.MOVE_MS) * (cells.length - 1);
          steps.push({
            dur: Math.max(16, total),
            start() {
              overrides.pos.set(e.unitId, { x: cells[0].x, y: cells[0].y });
              syncOverrides();
              onSound?.('step');
            },
            update(t) {
              const f = t * (cells.length - 1);
              const i = Math.min(cells.length - 2, Math.floor(f));
              const k = f - i;
              const a = cells[i];
              const b = cells[i + 1];
              overrides.pos.set(e.unitId, { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
              syncOverrides();
            },
            end() {
              const last = cells[cells.length - 1];
              overrides.pos.set(e.unitId, { x: last.x, y: last.y });
              syncOverrides();
            },
          });
          break;
        }

        case 'attack': {
          steps.push({
            dur: ms(A.SHOT_MS),
            hitApplied: false,
            start() {
              pushSprites([
                { kind: 'line', from: attackerCell(e), to: targetCell(e), life: ms(A.SHOT_MS), alpha: 1, color: '#ffe08a', width: 2 },
              ]);
              onSound?.('shot');
            },
            update(t) {
              // 命中判定在动画中点"落地"
              if (!this.hitApplied && t >= 0.5) {
                this.hitApplied = true;
                overrides.hp.set(e.targetId, e.hpAfter);
                const cell = targetCell(e);
                if (e.hit) {
                  pushSprites([
                    { kind: 'text', cell, text: `-${e.dmg}`, color: e.crit ? '#ffd166' : '#ff8a7a', life: ms(A.FLOAT_MS), alpha: 1, dy: -8, rise: true },
                  ]);
                  onSound?.(e.crit ? 'crit' : 'hit');
                } else {
                  pushSprites([{ kind: 'text', cell, text: '未命中', color: '#c9d2de', life: ms(A.FLOAT_MS), alpha: 1, dy: -8, rise: true }]);
                  onSound?.('miss');
                }
                syncOverrides();
              }
            },
            end() {
              overrides.hp.set(e.targetId, e.hpAfter);
              syncOverrides();
            },
          });
          break;
        }

        case 'explosion': {
          steps.push({
            dur: ms(A.EXPLODE_MS),
            start() {
              pushSprites([
                { kind: 'ring', cell: e.cell, radius: 0.3, grow: e.radius + 0.4, life: ms(A.EXPLODE_MS), alpha: 1, color: '#ffb347' },
              ]);
              onSound?.('boom');
            },
            update(t) {
              const ring = sprites[sprites.length - 1];
              if (ring && ring.kind === 'ring') {
                ring.radius = 0.3 + (e.radius + 0.4) * t;
                ring.alpha = 1 - t * 0.7;
                renderer.setSprites(sprites);
              }
            },
            end() {},
          });
          break;
        }

        case 'heal': {
          steps.push({
            dur: ms(A.STEP_GAP_MS * 2),
            start() {
              overrides.hp.set(e.unitId, e.hpAfter);
              if (e.amount > 0) {
                pushSprites([
                  { kind: 'text', cell: unitCell(e.unitId), text: `+${e.amount}`, color: '#7fe0a0', life: ms(A.FLOAT_MS), alpha: 1, dy: -8, rise: true },
                ]);
                onSound?.('heal');
              }
              syncOverrides();
            },
            update() {},
            end() {},
          });
          break;
        }

        case 'dot': {
          steps.push({
            dur: ms(A.STEP_GAP_MS * 2),
            start() {
              overrides.hp.set(e.unitId, e.hpAfter);
              pushSprites([
                { kind: 'text', cell: unitCell(e.unitId), text: `-${e.dmg}`, color: '#ff8a7a', life: ms(A.FLOAT_MS), alpha: 1, dy: -8, rise: true },
              ]);
              syncOverrides();
            },
            update() {},
            end() {},
          });
          break;
        }

        case 'status': {
          steps.push({
            dur: ms(A.STEP_GAP_MS),
            start() {
              pushSprites([
                {
                  kind: 'text',
                  cell: unitCell(e.unitId),
                  text: `${e.applied ? '+' : '−'}${statusName(e.statusId)}`,
                  color: e.applied ? '#e2a33f' : '#9aa4b1',
                  life: ms(A.FLOAT_MS),
                  alpha: 1,
                  dy: -22,
                },
              ]);
            },
            update() {},
            end() {},
          });
          break;
        }

        case 'death': {
          steps.push({
            dur: ms(320),
            start() {
              overrides.alpha.set(e.unitId, 1);
              syncOverrides();
              onSound?.('death');
            },
            update(t) {
              overrides.alpha.set(e.unitId, 1 - t);
              syncOverrides();
            },
            end() {
              overrides.alpha.delete(e.unitId);
              overrides.pos.delete(e.unitId);
              overrides.hp.delete(e.unitId);
              syncOverrides();
            },
          });
          break;
        }

        case 'skill': {
          steps.push({
            dur: ms(A.STEP_GAP_MS),
            start() {
              pushSprites([
                { kind: 'text', cell: unitCell(e.unitId), text: e.name, color: '#9ec5ff', life: ms(A.FLOAT_MS), alpha: 1, dy: -26 },
              ]);
              onSound?.('skill');
            },
            update() {},
            end() {},
          });
          break;
        }

        case 'supply': {
          steps.push({
            dur: ms(A.STEP_GAP_MS),
            start() {
              pushSprites([
                { kind: 'text', cell: { x: e.x, y: e.y }, text: e.kind === 'medkit' ? '急救包' : '弹药箱', color: '#e2a33f', life: ms(A.FLOAT_MS), alpha: 1, dy: -26 },
              ]);
              onSound?.('pickup');
            },
            update() {},
            end() {},
          });
          break;
        }

        case 'terrain': {
          steps.push({
            dur: ms(A.STEP_GAP_MS),
            start() {
              renderer.invalidateTerrain();
            },
            update() {},
            end() {},
          });
          break;
        }

        case 'smoke':
        case 'smokeEnd': {
          steps.push({
            dur: ms(A.STEP_GAP_MS),
            start() {
              renderer.tick();
            },
            update() {},
            end() {},
          });
          break;
        }

        case 'turnStart': {
          steps.push({
            dur: ms(A.STEP_GAP_MS * 2),
            start() {
              onSound?.(e.team === 'player' ? 'turnPlayer' : 'turnEnemy');
            },
            update() {},
            end() {},
          });
          break;
        }

        default:
          // ap / select / turnEnd / outcome / extraction 等不需要动画
          break;
      }
    }

    return steps;
  }

  /* ---------------- 辅助：事件里的格子 ---------------- */

  function unitCell(unitId) {
    const b = store.get().battle;
    const u = b?.units.find((x) => x.id === unitId);
    if (!u) return { x: 0, y: 0 };
    return overrides.pos.get(unitId) ?? { x: u.x, y: u.y };
  }

  function attackerCell(e) {
    return unitCell(e.attackerId);
  }

  function targetCell(e) {
    return unitCell(e.targetId);
  }

  function statusName(id) {
    return id === 'suppressed' ? '压制' : id === 'marked' ? '标记' : id === 'bleed' ? '流血' : id;
  }

  /* ---------------- 播放控制 ---------------- */

  /** 预置覆盖值，避免动画开始前画面"瞬移"到结算后的位置 */
  function preapply(events) {
    for (const e of events) {
      if (e.t === 'move' || e.t === 'undo' || e.t === 'aiMove') {
        const from = e.from ?? e.path?.[0];
        if (from) overrides.pos.set(e.unitId, { x: from.x, y: from.y });
      } else if (e.t === 'attack') {
        overrides.hp.set(e.targetId, e.hpBefore);
      } else if (e.t === 'heal' || e.t === 'dot') {
        overrides.hp.set(e.unitId, e.hpBefore);
      } else if (e.t === 'death') {
        overrides.alpha.set(e.unitId, 1);
      }
    }
    syncOverrides();
  }

  function clearAll() {
    overrides.pos.clear();
    overrides.hp.clear();
    overrides.alpha.clear();
    sprites = [];
    renderer.setOverrides(overrides);
    renderer.setSprites(sprites);
  }

  function finishBatch() {
    clearAll();
    const job = queue.shift();
    if (queue.length === 0) {
      playing = false;
      current = null;
    }
    job?.onDone?.();
    if (!playing && queue.length > 0) {
      startJob(queue[0]);
    } else if (playing && queue.length > 0 && current === job) {
      startJob(queue[0]);
    }
  }

  function startJob(job) {
    playing = true;
    // skipAll 期间后续批次也要立刻播完（"跳过动画"应跳到队列末尾）
    skipRequested = skipAll;
    preapply(job.events);
    job.steps = buildSteps(job.events);
    job.index = 0;
    job.stepStart = 0;
    current = job;
    lastTs = 0;
    if (job.steps.length === 0) {
      finishBatch();
      return;
    }
    job.steps[0].start?.();
    rafId = requestAnimationFrame(frame);
  }

  function frame(ts) {
    rafId = 0;
    if (!current) return;

    const job = current;
    const step = job.steps[job.index];
    if (!step) {
      finishBatch();
      return;
    }

    if (!lastTs) lastTs = ts;
    if (!job.stepStart) job.stepStart = ts;
    const t = step.dur <= 0 ? 1 : Math.min(1, (ts - job.stepStart) / step.dur);

    step.update?.(t);
    stepSprites(ts);
    renderer.tick();

    if (skipRequested || t >= 1) {
      step.end?.();
      job.index++;
      job.stepStart = 0;
      const next = job.steps[job.index];
      if (!next) {
        finishBatch();
        return;
      }
      next.start?.();
    }

    rafId = requestAnimationFrame(frame);
  }

  /** 精灵寿命与上浮 */
  function stepSprites(ts) {
    if (sprites.length === 0) return;
    const dt = lastTs ? ts - lastTs : 16;
    let changed = false;
    for (const s of sprites) {
      s.life -= dt;
      if (s.rise) s.dy = (s.dy ?? 0) - dt * 0.02;
      if (s.life < 200) s.alpha = Math.max(0, s.life / 200);
      changed = true;
    }
    const before = sprites.length;
    sprites = sprites.filter((s) => s.life > 0);
    if (changed || sprites.length !== before) renderer.setSprites(sprites);
  }

  /**
   * 播放一批事件。
   * @param {Array<object>} events
   * @param {{onDone?:Function}} [opts]
   */
  function play(events, { onDone } = {}) {
    if (!events || events.length === 0) {
      onDone?.();
      return;
    }
    queue.push({ events, onDone });
    if (!playing) startJob(queue[0]);
  }

  /** 立即播完所有队列（跳过动画） */
  function skip() {
    if (!playing) return;
    skipAll = true;
    skipRequested = true;
    // 立刻把所有批次推到终点
    let guard = 0;
    while (current && guard++ < 100) {
      const job = current;
      for (let i = job.index; i < job.steps.length; i++) {
        const step = job.steps[i];
        if (i > job.index) step.start?.();
        step.update?.(1);
        step.end?.();
      }
      job.index = job.steps.length;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      finishBatch();
    }
    skipAll = false;
  }

  function isBusy() {
    return playing || queue.length > 0;
  }

  /** 立即清空（放弃当前动画，用于重开一局 / 读档） */
  function reset() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    queue.length = 0;
    current = null;
    playing = false;
    clearAll();
  }

  return { play, skip, isBusy, reset, overrides };
}
