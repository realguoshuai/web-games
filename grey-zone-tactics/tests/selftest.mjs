/**
 * 无头自测入口（Node 直接运行，零依赖）。
 *
 *   node tests/selftest.mjs
 *   npm test
 *
 * 为什么能这样测：game/ 与 core/ 不依赖 DOM（只有 ui/ 与 main.js 依赖），
 * 所以寻路、视线、掩体、战斗结算、AI 决策、存档都能在 Node 里跑。
 *
 * 用例按批次放在 tests/cases/ 下：
 *  - b1-core.mjs   核心基础设施
 *  - b2-world.mjs  地图生成 / 寻路 / 视线 / 掩体 / 视野
 * 新增批次时加一个文件并在这里 import 即可（import 的副作用就是注册用例）。
 */

import { run, caseCount } from './harness.mjs';

import './cases/b1-core.mjs';
import './cases/b2-world.mjs';
import './cases/b3-combat.mjs';
import './cases/b5-ai.mjs';
import './cases/b5-save.mjs';

console.log(`灰区战术 · 自测（${caseCount()} 条）`);
console.log('');

const { failures } = run();
if (failures.length > 0) process.exitCode = 1;
