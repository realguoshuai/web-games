/**
 * 行动日志：把 GameEvent[] 翻译成可读文本。
 *
 * 只读状态、只写 DOM；保留最近 CFG.LOG.KEEP 条，避免无限增长。
 */

import { CFG, TEAM } from '../config.js';
import { getSkill } from '../game/skills.js';

export function createLog({ store }) {
  const el = document.getElementById('log');
  /** 日志文本（便于存档/调试） */
  const lines = [];

  function unitName(id) {
    const b = store.get().battle;
    const u = b?.units.find((x) => x.id === id);
    return u ? u.name : `#${id}`;
  }

  function add(text, cls = '') {
    lines.push({ text, cls });
    if (lines.length > CFG.LOG.KEEP) lines.shift();

    const div = document.createElement('div');
    div.className = `log__line${cls ? ` log__line--${cls}` : ''}`;
    div.textContent = text;
    el.append(div);
    while (el.childElementCount > CFG.LOG.KEEP) {
      el.removeChild(el.firstElementChild);
    }
    el.scrollTop = el.scrollHeight;
  }

  /** 事件 → 文本行 */
  function describe(e) {
    switch (e.t) {
      case 'battleStart':
        return [`—— 第 ${e.floor} 层：${e.objective === 'extract' ? '撤离' : '歼灭'} ——`, 'sys'];
      case 'turnStart':
        return [`—— ${e.team === TEAM.PLAYER ? '我方' : '敌方'}回合 ——`, 'sys'];
      case 'move':
        return [`${unitName(e.unitId)} 移动到 (${e.to.x},${e.to.y})，消耗 ${e.cost / 2} AP`];
      case 'undo':
        return [`${unitName(e.unitId)} 撤销移动`];
      case 'attack': {
        const a = unitName(e.attackerId);
        const t = unitName(e.targetId);
        if (!e.hit) return [`${a} → ${t}：未命中（${e.hitChance}%）`, 'miss'];
        const extra = `${e.crit ? '暴击 ' : ''}${e.cover !== 'none' ? `· ${e.cover === 'full' ? '全掩体' : '半掩体'}` : ''}${e.flanked ? ' · 侧袭' : ''}`;
        return [`${a} → ${t}：${e.label} 命中 ${e.hitChance}%，−${e.dmg}${extra ? `（${extra}）` : ''}`, e.crit ? 'crit' : 'hit'];
      }
      case 'death':
        return [`${unitName(e.unitId)} 阵亡`, 'kill'];
      case 'skill':
        return [`${unitName(e.unitId)} 使用「${e.name}」`, 'sys'];
      case 'heal':
        return e.amount > 0 ? [`${unitName(e.unitId)} 回复 ${e.amount} 点生命`] : [`${unitName(e.unitId)} 生命已满`];
      case 'dot':
        return [`${unitName(e.unitId)} 流血 −${e.dmg}`, 'hurt'];
      case 'status':
        return [`${unitName(e.unitId)} ${e.applied ? '获得' : '解除'}「${statusName(e.statusId)}」`];
      case 'supply':
        return [`${unitName(e.unitId)} 拾取${e.kind === 'medkit' ? '急救包' : '弹药箱'}`];
      case 'terrain':
        return [`${e.changes.length} 处掩体被摧毁`];
      case 'smoke':
        return ['烟雾弥漫'];
      case 'smokeEnd':
        return ['烟雾散去'];
      case 'explosion':
        return [`爆炸波及 ${e.affected.length} 个目标`];
      case 'extraction':
        return [`${unitName(e.unitId)} 进入撤离区`, 'sys'];
      case 'alarm':
        return [`${unitName(e.unitId)} 发现我方踪迹，敌方拉响警戒`, 'hurt'];
      case 'outcome':
        return [`战斗结束：${e.result === 'win' ? '胜利' : '失败'}（${e.reason}）`, e.result === 'win' ? 'kill' : 'hurt'];
      default:
        return null;
    }
  }

  function statusName(id) {
    return id === 'suppressed' ? '压制' : id === 'marked' ? '标记' : id === 'bleed' ? '流血' : id;
  }

  /** 追加一批事件 */
  function push(events) {
    for (const e of events ?? []) {
      const d = describe(e);
      if (!d) continue;
      add(d[0], d[1]);
    }
  }

  function clear() {
    lines.length = 0;
    el.textContent = '';
  }

  function getLines() {
    return lines.slice();
  }

  return { push, add, clear, getLines };
}
