import { createServer } from 'node:net';
import { once } from 'node:events';
import { DebugSession, findGameTarget } from '../game/capture-client.mjs';
import { needsWarehouse, readInventory, refreshWarehouse } from './inventory.mjs';
import { settleTask } from './ledger.mjs';
import { resourceNames, resourceTotals } from './resource-names.mjs';

export const runPipe = String.raw`\\.\pipe\wly-daily-runner`;

export async function withRunLock(fn, address = runPipe) {
  const lock = createServer(socket => socket.destroy());
  try {
    lock.listen(address);
    await once(lock, 'listening');
  } catch (error) {
    if (error.code === 'EADDRINUSE') throw new Error('已有日常任务正在运行，请等待它结束');
    throw error;
  }
  try {
    return await fn();
  } finally {
    await new Promise(resolve => lock.close(resolve));
  }
}

export class GameStateError extends Error {}

// Only an explicit pre-action check can request recovery. Never replay a failed operation.
export async function withCityRecovery(context, run) {
  let result = await run();
  if (result?.needsMainCity && context.prepare) {
    try {
      await context.prepare();
    } catch (error) {
      throw new GameStateError(`返回主城失败。${error.message}`, { cause: error });
    }
    result = await run();
  }
  if (result?.needsMainCity) {
    throw Object.assign(new Error('主城任务入口尚未就绪'), { name: 'TaskUnavailableError' });
  }
  return result;
}

export function stateUncertain(message = '') {
  return /超时|未核实|未能核实|未确认|只核实了|回执.{0,25}(不符|不一致|仍|缺少)|状态.{0,12}(不符|不一致)|次数.{0,12}(与预期不符|已变化)|返回主城失败|服务器记录不符|断开|离开|角色已变|区服已变|进度已变|请核对游戏进度|请核对剩余次数/.test(message);
}

export function integer(label, min, max, initial, unlimited = false) {
  return { kind: 'integer', label, min, max, default: initial, unlimited };
}
export function toggle(label, initial = true) {
  return { kind: 'boolean', label, default: initial };
}
export function choice(label, initial, values) {
  return { kind: 'choice', label, default: initial, values };
}

export function multiChoice(label, values, initial = []) {
  return { kind: 'multi-choice', label, default: initial, values };
}

export function defaults(task) {
  return Object.fromEntries(Object.entries(task.options ?? {}).map(([id, rule]) => [id, Array.isArray(rule.default) ? [...rule.default] : rule.default]));
}

export function validateOptions(task, options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new Error('任务设置格式无效');
  const rules = task.options ?? {};
  const result = defaults(task);
  for (const [id, value] of Object.entries(options)) {
    const rule = Object.hasOwn(rules, id) && rules[id];
    if (!rule) throw new Error(`「${task.name}」包含未知选项`);
    const valid = rule.kind === 'boolean' ? typeof value === 'boolean'
      : rule.kind === 'choice' ? rule.values.some(option => option.value === value)
      : rule.kind === 'multi-choice' ? Array.isArray(value) && new Set(value).size === value.length &&
        value.every(selected => rule.values.some(option => option.value === selected))
      : (rule.unlimited && value === null) || (Number.isSafeInteger(value) && value >= rule.min && value <= rule.max);
    if (!valid) throw new Error(`「${task.name}」的${rule.label}设置无效`);
    result[id] = rule.kind === 'multi-choice'
      ? rule.values.filter(option => value.includes(option.value)).map(option => option.value) : value;
  }
  return result;
}

export function movement(resource, direction, amount) {
  return { resource, direction, amount };
}

export function outcome(message, { status, completed, requested, movements = [], unverified = [], details, error, reconcileGold = false } = {}) {
  return {
    status: status ?? (error ? (completed > 0 ? 'partial' : 'failed') : 'completed'),
    message, completed, requested,
    movements: movements.filter(item => Number.isSafeInteger(item.amount) && item.amount > 0),
    unverified,
    ...(reconcileGold ? { reconcileGold } : {}),
    details,
    error: error || undefined,
  };
}

function readIdentity(expected, inventoryReader) {
  const realm = location.pathname.match(/^\/g\/(\d+)\/?$/)?.[1];
  const h5 = /^\/private-h5\/(mobile|pc)\/index\.html$/.test(location.pathname);
  if (location.origin !== 'https://www.87wly.com' || (!realm && !h5)) throw new Error('当前标签页已离开游戏');
  const account = window.__require?.('Account')?.default?.get();
  const connection = window.__require?.('Connection')?.default?.get();
  const role = account?.role;
  if (!role || !/^\d+$/.test(String(account.serverId)) || Number(account.serverId) <= 0 ||
      connection?.readyState !== WebSocket.OPEN || typeof role.accName !== 'string' || !role.accName) {
    throw new Error('无法确认角色或游戏连接已断开');
  }
  const identity = { timeOrigin: performance.timeOrigin, internalServer: String(account.serverId), role: role.accName, realm };
  if (expected && (expected.timeOrigin !== identity.timeOrigin || expected.internalServer !== identity.internalServer ||
      expected.role !== identity.role || (realm && expected.realm !== undefined && expected.realm !== realm))) {
    throw new Error('游戏页面、区服或角色已变化');
  }
  let extra;
  if (inventoryReader) {
    try { extra = inventoryReader(); }
    catch { extra = null; }
  }
  return {
    identity, inventory: extra?.inventory,
    balances: {
      ...extra?.balances,
      gold: role.gold, silver: role.money, food: role.food, soul: role.weaponSoul ?? role.soul,
      merit: role.geste, orangeJade: role.orangeJade, militaryOrder: role.militaryOrder,
    },
  };
}

function serialize(value) {
  return JSON.stringify(value) ?? 'undefined';
}

export async function evaluate(session, expression, timeout) {
  let response;
  try {
    response = await session.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeout);
  } catch (error) {
    throw new GameStateError(error.message, { cause: error });
  }
  if (response.exceptionDetails) {
    const detail = response.exceptionDetails;
    const description = detail.exception?.description?.split('\n')[0];
    const message = description?.replace(/^\w*Error: /, '') || detail.text || '游戏脚本无法执行';
    const error = new Error(message);
    if (description?.startsWith('TaskUnavailableError: ')) error.name = 'TaskUnavailableError';
    throw error;
  }
  return response.result.value;
}

export async function openTaskContext(target, expected = {}) {
  const session = await DebugSession.connect(target.webSocketDebuggerUrl);
  try {
    await session.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    const current = await evaluate(session, `(${readIdentity})()`, 5000);
    const identity = current.identity;
    if ((expected.timeOrigin !== undefined && identity.timeOrigin !== expected.timeOrigin) ||
        (identity.realm && expected.serverId !== undefined && Number(identity.realm) !== expected.serverId)) {
      throw new GameStateError('游戏页面或区服已变化');
    }
    identity.realm ??= expected.serverId === undefined ? undefined : String(expected.serverId);
    return {
      session,
      identity,
      async snapshot({ taskId, settle = false } = {}) {
        // Reward pushes can follow the operation acknowledgement. Read all balances after the same grace period.
        if (settle) await new Promise(resolve => setTimeout(resolve, 650));
        try {
          const fresh = !needsWarehouse(taskId) || await this.evaluate(refreshWarehouse, [], 4500).catch(() => false);
          const reader = taskId && fresh ? readInventory.toString() : 'undefined';
          const data = await evaluate(session, `(${readIdentity})(${serialize(identity)}, ${reader})`, 5000);
          const balances = Object.fromEntries(Object.entries(data.balances)
            .filter(([, value]) => Number.isSafeInteger(value) && value >= 0));
          if (taskId) balances.inventory = data.inventory ?? null;
          return balances;
        } catch (error) {
          throw new GameStateError(error.message, { cause: error });
        }
      },
      evaluate(fn, args = [], timeout = 25000) {
        return this.evaluateExpression(`(${fn})(${args.map(serialize).join(',')})`, timeout);
      },
      evaluateExpression(expression, timeout) {
        return evaluate(session, `(() => { (${readIdentity})(${serialize(identity)}); return (${expression}); })()`, timeout);
      },
      close() { session.socket.close(); },
    };
  } catch (error) {
    session.socket.close();
    throw error;
  }
}

export function printOutcome(result) {
  console.log(result.message);
  for (const line of result.details ?? []) console.log(`  ${line}`);
  const totals = resourceTotals([result]);
  for (const { resource, spent, earned } of totals) {
    console.log(`${resourceNames[resource] ?? resource} 支出 ${spent}，获得 ${earned}，净额 ${earned - spent}`);
  }
  for (const [resource, amount] of Object.entries(result.changes ?? {})) {
    const row = totals.find(item => item.resource === resource);
    if (row && row.earned - row.spent === amount) continue;
    console.log(`${resourceNames[resource] ?? resource}余额 ${amount > 0 ? '+' : ''}${amount}`);
  }
  if (result.unverified.length) console.log(`未核实：${result.unverified.join('、')}`);
}

export async function runStandalone(task, options = {}, special) {
  try {
    const settings = validateOptions(task, options);
    await withRunLock(async () => {
      const context = await openTaskContext(await findGameTarget());
      try {
        const before = await context.snapshot({ taskId: task.id });
        const result = special ? await special(context, settings) : await task.run(context, settings, console.log);
        printOutcome(settleTask(task.id, result, before, await context.snapshot({ taskId: task.id, settle: true })));
        if (result.error) throw new Error(result.error);
      } finally { context.close(); }
    });
  } catch (error) {
    if (error.name === 'TaskUnavailableError') {
      printOutcome(outcome(error.message, { status: 'skipped' }));
      return;
    }
    console.error(`已停止。${error.message}`);
    process.exitCode = 1;
  }
}
