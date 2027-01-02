import { settleTask } from './ledger.mjs';
import { resourceTotals } from './resource-names.mjs';
export { balanceChanges } from './ledger.mjs';
import { connectGame } from '../game/game-runner.mjs';
import { tasks, taskById } from '../tasks/task-registry.mjs';
import { GameStateError, outcome, stateUncertain, validateOptions, withRunLock } from './task-kit.mjs';
import { manualSilverDelegationTask } from '../tasks/silver-delegation.mjs';

export function validateRequest({ serverId, selection, continuousLevy, silverDelegation }) {
  if (!Number.isInteger(serverId) || serverId < 1 || serverId > 99999) throw new Error('请输入有效的区号（1–99999）');
  if (continuousLevy !== undefined || silverDelegation !== undefined) {
    if (selection !== undefined || (continuousLevy !== undefined && silverDelegation !== undefined)) {
      throw new Error('手动任务必须单独运行');
    }
    if (silverDelegation !== undefined) {
      const count = silverDelegation?.count;
      if (count !== null && (!Number.isSafeInteger(count) || count < 1 || count > 1000000)) throw new Error('银币 100 连委派次数必须是 1–1,000,000 的整数，或留空表示持续委派');
      return [{ task: manualSilverDelegationTask, settings: { count } }];
    }
    const task = taskById.get('force-levy');
    const budget = continuousLevy?.budget;
    const rule = task.continuousBudget;
    if (!Number.isSafeInteger(budget) || budget < rule.min || budget > rule.max) throw new Error(`请输入 ${rule.min}–${rule.max} 金币的预算`);
    return [{ task, settings: { budget } }];
  }
  if (!Array.isArray(selection) || selection.length === 0) throw new Error('请至少勾选一项日常');
  const selected = new Map();
  for (const item of selection) {
    if (typeof item?.id !== 'string' || !taskById.has(item.id) || selected.has(item.id)) throw new Error('任务编号无效或重复');
    selected.set(item.id, validateOptions(taskById.get(item.id), item.options));
  }
  return tasks.filter(task => selected.has(task.id)).map(task => ({ task, settings: selected.get(task.id) }));
}

export function summarize(results, before, after) {
  const { spent = 0, earned = 0 } = resourceTotals(results).find(row => row.resource === 'gold') ?? {};
  const incomplete = results.some(result => result.unverified.some(item => item.includes('金币')) ||
    (result.error && result.possibleGold && !result.goldAccountingComplete));
  const change = Number.isSafeInteger(before?.gold) && Number.isSafeInteger(after?.gold) ? after.gold - before.gold : null;
  return { spent, earned, change, incomplete: incomplete || (change !== null && change !== earned - spent) };
}

export async function runDaily(request, { emit = () => {}, signal, lock = withRunLock, connect = connectGame } = {}) {
  const queue = validateRequest(request);
  return lock(async () => {
    let game;
    let opening;
    let closing;
    let reliable = true;
    let reason;
    const results = [];
    try {
      if (signal?.aborted) return { status: 'stopped', reason: '已停止', results, summary: summarize(results) };
      emit({ type: 'phase', phase: 'connecting', message: `正在进入 ${request.serverId} 区…` });
      game = await connect(request.serverId, (phase, message) => emit({ type: 'phase', phase, message }), signal);
      opening = await game.snapshot();
      closing = opening;
      emit({ type: 'phase', phase: 'running', message: `已连接 ${request.serverId} 区` });
      for (const { task, settings } of queue) {
        if (signal?.aborted) break;
        try {
          await game.prepare();
        } catch (error) {
          reason = `「${task.name}」开始前无法恢复主城。${error.message}`;
          reliable = false;
          break;
        }
        if (signal?.aborted) break;
        const before = await game.snapshot({ taskId: task.id });
        if (signal?.aborted) break;
        emit({ type: 'task-start', id: task.id });
        let result;
        try {
          result = await task.run(game, settings, message => emit({ type: 'task-progress', id: task.id, message }), signal);
        } catch (error) {
          if (error.name === 'TaskUnavailableError') {
            result = outcome(error.message, { status: 'skipped' });
          } else {
            const fatal = error instanceof GameStateError || stateUncertain(error.message);
            result = { ...outcome(error.message, { error: error.message }), fatal };
          }
        }
        if (result.error && (result.fatal || stateUncertain(result.error))) {
          reason = `「${task.name}」的操作状态需要核对。${result.error}`;
          reliable = false;
        }
        let after;
        try { after = await game.snapshot(result.status === 'skipped' ? {} : { taskId: task.id, settle: true }); }
        catch (error) { reason = error.message; reliable = false; }
        if (after) closing = after;
        const entry = settleTask(task.id, result, before, after);
        entry.possibleGold = task.maySpendGold || !after;
        results.push(entry);
        emit({ type: 'task-result', result: entry, summary: summarize(results, opening, reliable ? closing : undefined) });
        if (!reliable) break;
      }
      if (reliable) {
        try { closing = await game.snapshot(); } catch (error) { reason = error.message; reliable = false; }
      }
    } catch (error) {
      if (!signal?.aborted) { reason = error.message; reliable = false; }
    } finally {
      game?.close();
    }
    const status = !reliable ? 'failed' : signal?.aborted ? 'stopped' : results.some(result => result.error) ? 'partial' : 'completed';
    const summary = summarize(results, opening, reliable ? closing : undefined);
    if (results.length && (!reliable || summary.change === null)) summary.incomplete = true;
    return { status, reason, results, summary, resources: resourceTotals(results) };
  });
}
