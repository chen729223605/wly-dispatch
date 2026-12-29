import { resourceNames } from '../core/resource-names.mjs';
import { chooseServer } from '../game/server-entry.mjs';
import { taskById, tasks } from '../tasks/task-registry.mjs';
import { runDaily } from '../core/daily-engine.mjs';
import { printOutcome } from '../core/task-kit.mjs';

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--list') {
  tasks.forEach((task, index) => console.log(`${index + 1}. ${task.name}`));
} else if (args.length) {
  console.error('用法：node engine/cli/run-all.mjs [--list]');
  process.exitCode = 1;
} else {
  try {
    const serverId = await chooseServer();
    if (serverId !== null) {
      const language = { completed: '完成', skipped: '跳过', partial: '部分完成', failed: '异常' };
      // The CLI has no book picker. Keep the skill dungeon skipped in the all-tasks script.
      const selection = tasks.map(({ id }) => id === 'skill-dungeon' ? { id, options: { books: [] } } : { id });
      const final = await runDaily({ serverId, selection }, {
        emit(event) {
          if (event.type === 'phase' || event.type === 'task-progress') console.log(event.message);
          if (event.type === 'task-start') console.log(`\n[${tasks.findIndex(task => task.id === event.id) + 1}/${tasks.length}] ${taskById.get(event.id).name}`);
          if (event.type === 'task-result') {
            const { result } = event;
            printOutcome(result);
            if (result.error && result.error !== result.message) console.error(result.error);
          }
        },
      });
      if (final.reason) console.error(final.reason);
      console.log('\n本轮运行记录');
      for (const task of tasks) {
        const result = final.results.find(item => item.id === task.id);
        console.log(`${result ? language[result.status] : '未运行'}  ${task.name}`);
      }
      const { spent, earned, change, incomplete } = final.summary;
      console.log(`金币支出 ${spent}，收入 ${earned}，余额变化 ${change ?? '未核实'}${incomplete ? '（收支仅统计已确认部分）' : ''}。`);
      for (const { resource, spent, earned } of final.resources ?? []) {
        if (resource !== 'gold') console.log((resourceNames[resource] ?? resource) + ' 支出 ' + spent + '，获得 ' + earned + '，净额 ' + (earned - spent));
      }
      if (final.status === 'failed' || final.status === 'partial') process.exitCode = 1;
    }
  } catch (error) {
    console.error(`已停止。${error.message}`);
    process.exitCode = 1;
  }
}
