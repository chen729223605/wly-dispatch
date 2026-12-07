import { createInterface } from 'node:readline';
import { runDaily } from '../../engine/core/daily-engine.mjs';
import { taskCatalog } from '../../engine/tasks/task-registry.mjs';

function send(event) {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

if (process.argv.includes('--catalog')) {
  console.log(JSON.stringify(taskCatalog));
} else if (import.meta.main) {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let controller;
  let receivedStart = false;
  send({ type: 'ready' });
  input.on('line', async line => {
    try {
      const message = JSON.parse(line);
      if (message.type === 'stop') { controller?.abort(); return; }
      if (message.type !== 'start' || receivedStart) throw new Error('后台收到无效的执行指令');
      receivedStart = true;
      controller = new AbortController();
      const result = await runDaily(message.request ?? {}, { emit: send, signal: controller.signal });
      send({ type: 'finished', ...result });
      input.close();
      process.stdin.destroy();
    } catch (error) {
      send({ type: 'finished', status: 'failed', reason: error.message });
      input.close();
      process.stdin.destroy();
      process.exitCode = 1;
    }
  });
  input.once('close', () => controller?.abort());
}
