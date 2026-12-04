/**
 * 调试面板：FPS、缓存命中、当前输入状态、格子信息。
 *
 * 只在 settings.showDebug 打开时显示；内容每 500ms 刷新一次（不每帧写 DOM）。
 */

export function createDebug({ store, engine, renderer }) {
  const el = document.getElementById('debug');
  let timer = 0;

  function unitAt(cell) {
    const b = store.get().battle;
    if (!b || !cell) return null;
    return b.units.find((u) => u.alive && u.x === cell.x && u.y === cell.y) ?? null;
  }

  function update() {
    const s = store.get().settings;
    if (!s.showDebug) {
      el.hidden = true;
      return;
    }
    const b = store.get().battle;
    if (!b) {
      el.hidden = true;
      return;
    }
    el.hidden = false;

    const t = store.getTransient();
    const nav = engine.nav.stats;
    const los = engine.los.stats;
    const geo = renderer.geometry;
    const overlay = renderer.overlayInfo?.() ?? {};

    const lines = [
      `FPS ${renderer.fps} · 帧 ${renderer.frames}`,
      `格子 ${geo.cell}px · DPR ${geo.dpr} · 画布 ${geo.cssW}x${geo.cssH}`,
      `寻路缓存 命中 ${nav.hits} / 未命中 ${nav.misses} · 条目 ${nav.entries}`,
      `视线缓存 命中 ${los.hits} / 未命中 ${los.misses} · 条目 ${los.entries}`,
      `阶段 ${t.battlePhase} · 模式 ${t.inputMode}${t.pendingSkillId ? `(${t.pendingSkillId})` : ''}`,
      `输入锁 ${t.inputLocked} · 动画锁 ${t.animLock} · seq ${t.lastSeq}`,
      `版本 地形 ${t.tilesVersion} / 占位 ${t.occupancyVersion} / 视线 ${t.losVersion}`,
      `回合 ${b.turn} · 单位 ${b.units.length} · 烟雾 ${b.smoke?.length ?? 0}`,
      `可达 ${overlay.reachSize ?? '-'} · 目标 ${overlay.targetCount ?? '-'} · 危险区 ${overlay.threatSize ?? '-'}`,
    ];

    const hover = overlay.hover;
    if (hover) {
      const u = unitAt(hover);
      lines.push(
        `悬停 (${hover.x},${hover.y}) ${u ? `${u.name} HP ${u.hp}/${u.maxHp} AP ${u.ap}` : '空'} · 可见 ${renderer.isVisible(hover.x, hover.y)}`,
      );
    }

    if (t.lastAiDecision) {
      lines.push(`AI ${t.lastAiDecision}`);
    }

    el.textContent = lines.join('\n');
  }

  function start() {
    if (timer) return;
    timer = setInterval(update, 500);
    update();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = 0;
    }
    el.hidden = true;
  }

  // 设置切换时立即生效
  store.on('state:changed', ({ reason }) => {
    if (reason === 'settings') update();
  });

  return { start, stop, update };
}
