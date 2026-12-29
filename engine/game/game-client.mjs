import { matchesDispatchColor } from '../tasks/dispatch.mjs';

function selectGenerals(needs, generals) {
  const required = needs.filter(type => type > 0);
  if (required.length === 0 || required.length > 4) return null;

  function match(pending, picked) {
    if (pending.length === 0) return picked;
    const [first, ...rest] = pending;
    const candidates = generals.filter(general => !picked.includes(general.id) && general.types.includes(first));

    // A general can cover two distinct types, but cannot fill two slots of the same type.
    for (const [index, second] of rest.entries()) {
      if (second === first) continue;
      for (const general of candidates.filter(general => general.types.includes(second))) {
        const result = match(rest.toSpliced(index, 1), [...picked, general.id]);
        if (result) return result;
      }
    }
    for (const general of candidates) {
      const result = match(rest, [...picked, general.id]);
      if (result) return result;
    }
    return null;
  }

  return match(required, []);
}

// Runs inside the dedicated Chrome tab. Requests use the game's established socket.
async function gameRequest(action, input, chooseGenerals, matchesColor) {
  const requireModule = window.__require;
  if (typeof requireModule !== 'function') throw new Error('请先进入游戏主城');

  const account = requireModule('Account').default.get();
  const role = account.role;
  const conn = requireModule('Connection').default.get();
  const protocol = requireModule('ProtocolBase').Protocol;
  const { WILL, ING, GET } = requireModule('TypeEnum').DISPATCH_STATUS_TYPE;
  if (!/^\d+$/.test(String(account.serverId)) || Number(account.serverId) <= 0 || conn.readyState !== WebSocket.OPEN) {
    throw new Error('请先登录区服并确认游戏连接在线');
  }

  const command = role.command;
  const prefix = 'GENERAL_EXTRA_MILITARY_MASION_';
  const list = protocol[`C_2_S_${prefix}DISPATCH_LIST`];
  const listBegin = protocol[`S_2_C_${prefix}DISPATCH_LIST_BEGIN`];
  const listEnd = protocol[`S_2_C_${prefix}DISPATCH_LIST_END`];
  const done = protocol[`S_2_C_${prefix}DISPATCH`];
  const day = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format();

  function exchange(request, response, payload, accept = () => true) {
    return new Promise((resolve, reject) => {
      const key = `wly-dispatch-${crypto.randomUUID()}`;
      const isList = response === listEnd;
      let began = false;
      function cleanup() {
        clearTimeout(timer);
        if (isList) conn.off(listBegin, key);
        conn.off(response, key);
      }
      const timer = setTimeout(() => {
        cleanup();
        const error = new Error(action === 'read' ? '派遣任务列表加载超时' : '等待游戏返回超时，请先检查当前任务状态');
        if (action === 'read') error.name = 'TaskUnavailableError';
        reject(error);
      }, 6500);
      if (isList) conn.on(listBegin, () => { began = true; }, key);
      conn.on(response, value => {
        if ((isList && !began) || !accept(value)) return;
        cleanup();
        resolve(value);
      }, key);
      try {
        conn.send(request, payload);
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  function qualityOf(ident) {
    // Corresponds to the client's purple and red military task frames.
    if (ident === 4) return 'purple';
    if (ident === 3) return 'red';
    return ident;
  }

  function snapshot() {
    const tasks = command.tasksList.map(task => ({
      id: task.id,
      name: task.name,
      quality: qualityOf(task.ident),
      available: task.status === WILL,
      claimable: task.status === GET,
      status: task.status,
    }));
    if (tasks.some(task => ![WILL, ING, GET].includes(task.status)) ||
        new Set(tasks.map(task => task.id)).size !== tasks.length) {
      throw new Error('无法核实服务端的派遣任务列表');
    }
    const available = tasks.filter(task => task.available).length;
    const refreshCost = 5 * available;
    return {
      day: day(),
      tasks,
      dispatchedCount: tasks.length - available,
      canRefresh: available > 0 && role.gold >= refreshCost,
      refreshCost,
    };
  }

  return navigator.locks.request('wly-dispatch-request', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('已有派遣请求在执行');
    if (action === 'open') {
      const ui = requireModule('UIManager').UIManager.instance;
      const { COMMON_VIEW } = requireModule('ViewEnum').ViewModule;
      const { MOUDLE_COMMAND, DISPATCH } = requireModule('MoudleEnum').MOUDLE_TYPE;
      const DispatchUI = requireModule('CommandDispatchUI').default;
      const currentView = () => ui.getView(COMMON_VIEW, DISPATCH);
      const dispatchReady = () => {
        const node = currentView()?._menuViewMap.get(DISPATCH);
        return node?.activeInHierarchy && node.getComponent(DispatchUI)?._dispatchDataReady;
      };

      if (dispatchReady()) return;
      const view = currentView();
      if (view?.node.activeInHierarchy) view._onBtnClick(DISPATCH);
      else ui.show(COMMON_VIEW, null, null, DISPATCH, `${MOUDLE_COMMAND},${DISPATCH}`);

      const deadline = performance.now() + 12000;
      while (!dispatchReady()) {
        if (performance.now() >= deadline) throw Object.assign(new Error('军事府派遣界面加载超时'), { name: 'TaskUnavailableError' });
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return;
    }
    // The client clears its cache while processing a list. Check only after a full reply.
    await exchange(list, listEnd, {});
    const before = snapshot();
    if (action === 'read') return before;
    const replan = { state: before, applied: false };
    if (before.day !== input.day) return input.preview ? null : replan;

    const claimable = before.tasks.filter(task => task.claimable);
    if (action === 'claim') {
      if (!claimable.length) return replan;
      const receipt = await exchange(protocol[`C_2_S_${prefix}DISPATCH_REWARD`],
        protocol[`S_2_C_${prefix}REWARD_DISPATCH_LIST`], { rate: 1 });
      await exchange(list, listEnd, {});
      const rewards = [];
      const items = receipt?.items;
      if (Array.isArray(items) && Number.isSafeInteger(receipt.rate) && receipt.rate > 0) {
        for (const item of items) {
          if (!item || !Number.isSafeInteger(item.id)) continue;
          const amount = item.num * receipt.rate;
          if (!Number.isSafeInteger(item.num) || !Number.isSafeInteger(amount) || amount <= 0) continue;
          let name;
          try { name = requireModule('StaticData').default.instance.material.getMaterialNameById(item.id); }
          catch { /* Keep the material ID if the client cannot resolve its name. */ }
          rewards.push({ resource: name || '派遣材料 #' + item.id, amount });
        }
      }
      return { state: snapshot(), applied: true, claimedIds: claimable.map(task => task.id),
        rewards, incomplete: !rewards.length || rewards.length !== items.length };
    }
    if (action === 'refresh') {
      if (claimable.length || !before.canRefresh || before.refreshCost > input.remaining ||
          before.refreshCost !== input.cost || before.tasks.some(task => task.available && matchesColor(task.quality, input.color))) {
        return replan;
      }
      await exchange(protocol[`C_2_S_${prefix}FLUSH_TASK`], listEnd, {});
      return { state: snapshot(), applied: true };
    }
    if (action !== 'dispatch') throw new Error('未知派遣操作');

    const task = command.tasksList.find(task => task.id === input.taskId);
    if (!task || task.status !== WILL || !matchesColor(qualityOf(task.ident), input.color)) return input.preview ? null : replan;
    if (!input.preview && claimable.length) return replan;

    const soldier = requireModule('StaticData').default.instance.soldier;
    const generals = role.general.allGenerals.filter(general => !command.disptachingGenerals.has(general.id))
      .map(general => ({
        id: general.id,
        types: [general.soldier_id_1, general.soldier_id_2].map(id => soldier.getItemById(id)?.type),
      }));
    const needs = task.generals.map(general => general.needType);
    const ids = chooseGenerals(needs, generals);
    if (input.preview) return { task: task.name, generals: ids?.length ?? 0, canDispatch: Boolean(ids) };
    if (!ids) throw new Error(`「${task.name}」缺少符合全部兵种要求的空闲武将`);

    const [first = 0, second = 0, third = 0, fourth = 0] = ids;
    const payload = { id: task.id, general_id1: first, general_id2: second, general_id3: third, general_id4: fourth };
    await exchange(protocol[`C_2_S_${prefix}DISPATCH`], done, payload, reply => reply.id === task.id);
    await exchange(list, listEnd, {});
    return { state: snapshot(), applied: true };
  });
}

export function connectDispatch(context) {
  const run = (action, input = {}) => context.evaluateExpression(
    `(${gameRequest})(${JSON.stringify(action)},${JSON.stringify(input)},(${selectGenerals}),(${matchesDispatchColor}))`, 23000,
  );

  return {
    openDispatch: () => run('open'),
    read: () => run('read'),
    claim: ({ day }) => run('claim', { day }),
    preview: (taskId, { day }) => run('dispatch', { taskId, day, color: 'purple', preview: true }),
    dispatch: (taskId, { day }, color = 'purple') => run('dispatch', { taskId, day, color }),
    refresh: ({ day, refreshCost }, remaining, color = 'purple') => run('refresh', { day, cost: refreshCost, remaining, color }),
  };
}
