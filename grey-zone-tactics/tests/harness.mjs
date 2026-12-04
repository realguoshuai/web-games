/**
 * 极简测试框架（零依赖）。
 *
 * 用例按批次拆分到 tests/cases/*.mjs，每个文件只 import 自己需要的模块，
 * 由 tests/selftest.mjs 统一汇总运行。
 *
 * 约定：
 *  - 用例必须是同步函数（不引入异步，避免顺序不确定性）；
 *  - 断言用 node:assert/strict；
 *  - 失败时打印用例 id、名称与断言信息，方便定位。
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

/** 项目根目录（grey-zone-tactics/） */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export { assert };

const cases = [];

/** 注册一条用例 */
export function test(id, name, fn) {
  if (typeof fn !== 'function') throw new TypeError(`test(${id}): fn 必须是函数`);
  cases.push({ id, name, fn });
}

export function caseCount() {
  return cases.length;
}

/** 运行全部已注册用例，返回 { passed, total, failures } */
export function run() {
  let passed = 0;
  const failures = [];

  for (const c of cases) {
    try {
      const out = c.fn();
      if (out && typeof out.then === 'function') {
        throw new Error('用例必须是同步函数（自测不使用异步）');
      }
      passed++;
      console.log(`  ✓ ${c.id} ${c.name}`);
    } catch (error) {
      failures.push({ ...c, error });
      console.log(`  ✗ ${c.id} ${c.name}`);
      const detail = String(error?.stack ?? error?.message ?? error);
      console.log(`      ${detail.split('\n').slice(0, 6).join('\n      ')}`);
    }
  }

  console.log('');
  console.log(`结果：${passed}/${cases.length} 通过`);
  if (failures.length > 0) {
    console.log(`失败 ${failures.length} 条：${failures.map((f) => f.id).join(', ')}`);
  }
  return { passed, total: cases.length, failures };
}
