import { outcome, runStandalone, movement } from '../core/task-kit.mjs';

// Each decoder emits ASSISTANT_FINISH synchronously while handling its raw reply.
export function trackAssistantReceipts(expected, goldRewardType) {
  const requests = [];
  const pending = new Map();
  return {
    requests,
    get pendingCount() { return requests.filter(item => item.status === 'pending').length; },
    sent(response, ident, label, type) {
      const key = `${response}:${ident}`;
      const record = { label, type, status: 'pending', gold: null, goldEarned: 0, goldEarnedUnknown: true };
      const queue = pending.get(key) ?? [];
      queue.push(record);
      pending.set(key, queue);
      requests.push(record);
    },
    receive(response, reply, decode, rewardsVerified = true) {
      const key = `${response}:${reply.ident}`;
      const queue = pending.get(key);
      const record = queue?.shift();
      if (!record) return decode(() => {});
      if (!queue.length) pending.delete(key);
      record.status = expected(response, reply) ? 'received' : 'rejected';
      if (record.status === 'rejected') record.errorCode = reply.errCode;
      try {
        return decode(event => {
          if (event.type !== record.type || record.status !== 'received') return;
          if (Number.isSafeInteger(event.errorCode) && event.errorCode > 0) {
            record.status = 'rejected';
            record.errorCode = event.errorCode;
            return;
          }
          record.status = 'completed';
          if (Number.isSafeInteger(event.cost_gold) && event.cost_gold >= 0) record.gold = event.cost_gold;
          if (!Array.isArray(event.rewards)) return;
          record.goldEarnedUnknown = false;
          for (const reward of event.rewards) {
            if (!Number.isSafeInteger(reward?.type)) {
              record.goldEarnedUnknown = true;
              continue;
            }
            if (reward.type !== goldRewardType) continue;
            // Patrol uses num for the quantity; older reward records use value.
            const amount = reward.num ?? reward.value;
            if (!rewardsVerified || !Number.isSafeInteger(amount) || amount < 0 ||
                !Number.isSafeInteger(record.goldEarned + amount)) {
              record.goldEarnedUnknown = true;
              continue;
            }
            record.goldEarned += amount;
          }
        });
      } catch (error) {
        record.decodeError = true;
        throw error;
      }
    },
  };
}

async function runGameAssistant(trackReceipts) {
  const requireModule = window.__require;
  if (typeof requireModule !== 'function') throw new Error('请先进入游戏主城');
  const account = requireModule('Account').default.get();
  const conn = requireModule('Connection').default.get();
  if (!/^\d+$/.test(String(account.serverId)) || Number(account.serverId) <= 0 || conn.readyState !== WebSocket.OPEN) {
    throw new Error('请先登录区服并确认游戏连接在线');
  }

  const ui = requireModule('UIManager').UIManager.instance;
  const { ASSISTANT_VIEW, ASSISTANT_FINISH_VIEW } = requireModule('ViewEnum').ViewModule;
  const protocol = requireModule('ProtocolBase').Protocol;
  const events = requireModule('EventCenter').EventCenter.instance;
  const { ASSISTANT_FINISH } = requireModule('EventEnum').EventEnum;
  const LeftItem = requireModule('AssistantLeftItem').default;
  const role = account.role;
  const assistant = role.assistant;

  async function waitFor(probe, timeout) {
    const deadline = performance.now() + timeout;
    while (performance.now() < deadline) {
      const value = probe();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    return undefined;
  }

  function readAvailability(items) {
    const response = protocol.S_2_C_ASSISTANT_EXECUTABLE_INFO;
    return new Promise((resolve, reject) => {
      const listener = `wly-assistant-status-${crypto.randomUUID()}`;
      const timer = setTimeout(() => {
        conn.off(response, listener);
        reject(Object.assign(new Error('等待小秘书任务状态超时'), { name: 'TaskUnavailableError' }));
      }, 5500);
      conn.on(response, reply => {
        clearTimeout(timer);
        conn.off(response, listener);
        if (reply.err !== 0 || reply.num !== items.length || reply.errCodes.length !== items.length) {
          reject(new Error('游戏未返回完整的小秘书任务状态'));
          return;
        }
        resolve(new Map(items.map(({ ident }, index) => [ident, reply.errCodes[index]])));
      }, listener);
      assistant.c2sAssistantExeInfo(items);
    });
  }

  return navigator.locks.request('wly-game-assistant', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('已有小秘书脚本在运行');
    if (ui.getView(ASSISTANT_FINISH_VIEW)?.node.activeInHierarchy) throw new Error('请先关闭上一次执行结果');
    if (!ui.getView(ASSISTANT_VIEW)?.node.activeInHierarchy) ui.show(ASSISTANT_VIEW);
    const view = await waitFor(() => {
      const panel = ui.getView(ASSISTANT_VIEW);
      return panel?.node.activeInHierarchy && panel._limitInfoMap && assistant.checkIsLoadFinish() && panel;
    }, 7000);
    if (!view) throw Object.assign(new Error('小秘书界面加载超时'), { name: 'TaskUnavailableError' });

    const items = view._showDataArr;
    const uniqueRows = () => {
      const rows = view._leftScrollView.content.children.map(node => node.getComponent(LeftItem));
      const ids = new Set(rows.map(row => row?.ident));
      return rows.length === items.length && ids.size === items.length && items.every(item => ids.has(item.ident)) ? rows : undefined;
    };
    if (!await waitFor(uniqueRows, 5000)) throw Object.assign(new Error('小秘书任务列表加载不完整'), { name: 'TaskUnavailableError' });
    const statusBefore = await readAvailability(items);
    const rows = await waitFor(uniqueRows, 5000);
    if (!rows) throw Object.assign(new Error('小秘书任务列表加载不完整'), { name: 'TaskUnavailableError' });
    const runnable = rows.some(row => row.ident !== 40 && row.isOpen &&
      row.itemData.level <= role.level && statusBefore.get(row.ident) === 0);
    if (!runnable) return { clicked: false };

    const { ASSISTANT_TYPE, REWARD_GOODS_TYPE } = requireModule('TypeEnum');
    const elite = ASSISTANT_TYPE.ELITE_CAMP;
    if (!Number.isSafeInteger(REWARD_GOODS_TYPE?.GOLD)) throw new Error('无法识别小秘书回执的金币类型');
    const names = new Map(rows.map(row => [row.ident, row.itemData.name]));
    const normalResponse = protocol.S_2_C_ASSISTANT_FINISH;
    const eliteResponse = protocol.S_2_C_ELITE_INSTANCE_AUTO_ATTACK;
    const responses = new Map([
      [protocol.C_2_S_ASSISTANT_FINISH, { response: normalResponse, decoder: 'f_s2cAssistantFinish' }],
      [protocol.C_2_S_ELITE_INSTANCE_AUTO_ATTACK, { response: eliteResponse, decoder: 'f_onEliteInstanceAutoAtk' }],
    ]);
    const tracker = trackReceipts((response, reply) => response === eliteResponse || reply.errCode === 0,
      REWARD_GOODS_TYPE.GOLD);
    const hooks = [...responses.values()].map(({ response, decoder }) => {
      const handlers = conn._protocolCBs?.get(response);
      const entry = handlers?.get(decoder) ?? handlers?.get('E_' + decoder.slice(2));
      if (typeof entry?.cb !== 'function') throw new Error('无法识别小秘书回执处理器');
      return { entry, response, original: entry.cb };
    });
    let operationError;
    let capture;
    const onFinish = event => capture?.(event);
    events.on(ASSISTANT_FINISH, onFinish, view);
    try {
      for (const hook of hooks) {
        hook.wrapped = function (reply) {
          return tracker.receive(hook.response, reply, consume => {
            capture = consume;
            try { return hook.original.call(this, reply); }
            finally { capture = undefined; }
          }, hook.response !== eliteResponse);
        };
        hook.entry.cb = hook.wrapped;
      }
      const socketSend = conn.socketSend;
      const hadOwnSocketSend = Object.hasOwn(conn, 'socketSend');
      conn.socketSend = function (request, descriptor, payload, observation) {
        const result = socketSend.call(this, request, descriptor, payload, observation);
        const tracked = responses.get(request);
        if (tracked) {
          const isElite = tracked.response === eliteResponse;
          const type = isElite ? elite : payload.ident;
          const name = names.get(type) || (isElite ? '精英副本' : `项目 ${type}`);
          tracker.sent(tracked.response, payload.ident, isElite ? `${name}（副本 ${payload.ident}）` : name, type);
        }
        return result;
      };
      try { view._onClickAutoFinish(); }
      catch (error) { operationError = error.message; }
      finally {
        if (hadOwnSocketSend) conn.socketSend = socketSend;
        else delete conn.socketSend;
      }
      const finished = await waitFor(() => tracker.pendingCount === 0 || conn.readyState !== WebSocket.OPEN, 30000);
      if (conn.readyState !== WebSocket.OPEN) operationError = '小秘书执行期间游戏连接已断开';
      else if (!finished) operationError = '等待小秘书回执超时';
    } finally {
      for (const { entry, original, wrapped } of hooks) {
        if (wrapped && entry.cb === wrapped) entry.cb = original;
      }
      events.off(ASSISTANT_FINISH, onFinish, view);
    }
    return { clicked: true, projects: tracker.requests, error: operationError };
  });
}

export function assistantOutcome({ clicked, projects = [], error }) {
  if (!clicked || (!projects.length && !error)) return outcome('暂无可执行的小秘书项目。', { status: 'skipped' });
  // Game assistant project type 16 is legion donation. Ignore only explicit rejections.
  const ignoredDonation = project => project.type === 16 && project.status === 'rejected' && !project.decodeError;
  const requested = projects.filter(project => !ignoredDonation(project)).length;
  const completed = projects.filter(project => project.status === 'completed').length;
  const movements = projects.flatMap(project => [
    movement('gold', 'spent', project.gold), movement('gold', 'earned', project.goldEarned),
  ]);
  const spent = projects.reduce((sum, project) => sum + (project.gold ?? 0), 0);
  const earned = projects.reduce((sum, project) => sum + (project.goldEarned ?? 0), 0);
  const spendingUnknown = projects.some(project => project.gold == null && project.status !== 'rejected');
  const incomeUnknown = projects.some(project => project.goldEarnedUnknown && project.status !== 'rejected');
  const unverified = [
    ...(spendingUnknown ? ['部分小秘书项目的金币消耗'] : []),
    ...(incomeUnknown ? ['部分小秘书项目的金币收入'] : []),
    ...(completed ? ['小秘书其他资源的奖励'] : []),
  ];
  const details = projects.map(project => {
    const { label, status, gold, goldEarned, goldEarnedUnknown, errorCode } = project;
    if (status === 'rejected') {
      const code = Number.isSafeInteger(errorCode) && errorCode > 0 ? `（错误码 ${errorCode}）` : '';
      return ignoredDonation(project) ? `${label} · 已跳过${code}` : `${label} · 游戏未执行${code}`;
    }
    if (status === 'pending') return `${label} · 未收到回执`;
    const parts = [label, gold == null ? '金币消耗未核实' : `${gold.toLocaleString('zh-CN')} 金币`];
    if (goldEarned > 0) parts.push(`获得 ${goldEarned.toLocaleString('zh-CN')} 金币`);
    if (goldEarnedUnknown && status === 'completed') parts.push('部分金币收入未核实');
    return parts.join(' · ');
  });
  const unresolved = projects.some(project => project.status === 'received' || project.status === 'pending' || project.decodeError);
  const goldAccountingComplete = !error && !unresolved && !spendingUnknown && !incomeUnknown;
  if (unresolved) error ??= '小秘书回执缺少项目结果';
  else if (completed < requested) error ??= '部分小秘书项目未完成';
  const message = `完成 ${completed}/${requested} 项，已确认花费 ${spent.toLocaleString('zh-CN')} 金币，获得 ${earned.toLocaleString('zh-CN')} 金币。`;
  return { ...outcome(message, { completed, requested, status: !requested && !error ? 'skipped' : undefined, movements, unverified, details, error }), goldAccountingComplete };
}

export const task = {
  id: 'assistant', name: '小秘书', order: 70,
  maySpendGold: true,
  description: '沿用游戏内的小秘书勾选。',
  async run(context) {
    const result = await context.evaluateExpression(`(${runGameAssistant})(${trackAssistantReceipts})`, 57000);
    return assistantOutcome(result);
  },
};

if (import.meta.main) await runStandalone(task);
