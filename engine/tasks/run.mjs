import { connectDispatch } from '../game/game-client.mjs';
import { runDispatch } from './dispatch.mjs';
import { GameStateError, choice, integer, movement, outcome, runStandalone } from '../core/task-kit.mjs';

const reasons = {
  done: '列表已处理完毕',
  'dispatch-limit': '已达到本轮派遣上限',
  'day-changed': '日期已变化',
  'claim-unverified': '一键领取后仍有原任务待领取',
  'dispatch-unverified': '派遣进度未能核实',
  'refresh-unavailable': '当前无法刷新',
  'gold-limit': '继续刷新会超过本次金币上限',
};

export const task = {
  id: 'dispatch', name: '军事派遣', order: 10, maySpendGold: true,
  description: '先领奖，再按所选颜色自动派遣。选择不限制颜色时，直接派遣现有任务。',
  options: {
    color: choice('任务颜色', 'purple', [
      { value: 'purple', label: '全紫色' },
      { value: 'purple-or-red', label: '紫色或红色' },
      { value: 'any', label: '不限制颜色' },
    ]),
    maxDispatches: integer('新派遣上限', 1, 10, 10),
    maxGold: integer('刷新预算（金币）', 0, 10000, 2000),
  },
  async run(context, settings, progress) {
    const client = connectDispatch(context);
    await client.openDispatch();
    let latest = { dispatched: 0, refreshed: 0, goldSpent: 0 };
    let claimed = 0;
    const rewards = [];
    let incomplete = false;
    let error;
    let fatal = false;
    try {
      latest = await runDispatch(client, {
        ...settings,
        onProgress(step) {
          latest = step;
          if (step.type === 'claim') {
            claimed += step.claimed;
            incomplete ||= step.incomplete || !step.rewards?.length;
            for (const item of step.rewards ?? []) rewards.push(movement(item.resource, 'earned', item.amount));
          }
          if (step.type === 'refresh') progress(`已刷新 ${step.refreshed} 次，累计消耗 ${step.goldSpent} 金币。`);
          if (step.type === 'dispatch') progress(`已派遣「${step.name}」。`);
        },
      });
    } catch (failure) {
      if (failure.name === 'TaskUnavailableError') throw failure;
      error = failure.message;
      fatal = failure instanceof GameStateError;
    }
    if (['claim-unverified', 'dispatch-unverified', 'day-changed'].includes(latest.reason)) error = reasons[latest.reason];
    const status = error ? (latest.dispatched || claimed || latest.refreshed ? 'partial' : 'failed')
      : latest.reason === 'dispatch-limit' ? 'completed'
      : latest.reason === 'done' && (latest.dispatched || claimed) ? 'completed'
      : latest.dispatched || claimed || latest.refreshed ? 'partial' : 'skipped';
    return { ...outcome(`${reasons[latest.reason] ?? '派遣未完成'}。新派遣 ${latest.dispatched} 个，领奖 ${claimed} 项，刷新 ${latest.refreshed} 次。`, {
      status, completed: latest.dispatched, requested: settings.maxDispatches, error,
      movements: [movement('gold', 'spent', latest.goldSpent), ...rewards],
      unverified: incomplete ? ['派遣材料明细不完整'] : [],
    }), fatal };
  },
};

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (!args.length) await runStandalone(task);
  else if (args.length === 1 && args[0] === '--once') await runStandalone(task, { maxDispatches: 1 });
  else if (args.length === 1 && args[0] === '--status') {
    await runStandalone(task, {}, async context => {
      const client = connectDispatch(context);
      const state = await client.read();
      const purple = state.tasks.filter(item => item.available && item.quality === 'purple');
      const lines = [`已派遣 ${state.dispatchedCount}/${state.tasks.length}，待领奖 ${state.tasks.filter(item => item.claimable).length}。`,
        `可派遣紫色任务：${purple.map(item => item.name).join('、') || '无'}。当前刷新价格 ${state.refreshCost} 金币。`];
      if (purple.length) {
        const preview = await client.preview(purple[0].id, state);
        if (preview) lines.push(preview.canDispatch ? `可安排 ${preview.generals} 名武将。` : '缺少满足兵种要求的空闲武将。');
      }
      return outcome(lines.join('\n'));
    });
  } else {
    console.error('用法：node run.mjs [--status | --once]');
    process.exitCode = 1;
  }
}
