import { outcome, runStandalone, integer } from '../core/task-kit.mjs';

async function runDelegation({ maxRounds }) {
  const requireModule = window.__require;
  if (typeof requireModule !== 'function') throw new Error('请先进入游戏主城');
  const account = requireModule('Account').default.get();
  const conn = requireModule('Connection').default.get();
  if (!/^\d+$/.test(String(account.serverId)) || Number(account.serverId) <= 0 || conn.readyState !== WebSocket.OPEN) {
    throw new Error('请先登录区服并确认游戏连接在线');
  }

  const ui = requireModule('UIManager').UIManager.instance;
  const { COMMON_VIEW, MAIN_CITY_VIEW } = requireModule('ViewEnum').ViewModule;
  const { MOUDLE_EQUIP_WAREHOUSE: warehouse, MOUDLE_EQUIP_DELEGATED: delegation } = requireModule('MoudleEnum').MOUDLE_TYPE;
  const { BT_SILVER } = requireModule('Appoint').AppointType;
  const AppointSilver = requireModule('AppointSilver').default;
  const protocol = requireModule('ProtocolBase').Protocol;
  const role = account.role;
  const appoint = role.appoint;

  async function waitFor(find, label) {
    const deadline = performance.now() + 8500;
    while (performance.now() < deadline) {
      const result = find();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    throw Object.assign(new Error(`${label}加载超时`), { name: 'TaskUnavailableError' });
  }

  function exchange(response, send, initialRead = false) {
    return new Promise((resolve, reject) => {
      const listener = `wly-delegation-${crypto.randomUUID()}`;
      const cleanup = () => {
        clearTimeout(timeout);
        conn.off(response, listener);
      };
      const timeout = setTimeout(() => {
        cleanup();
        const error = new Error(initialRead ? '普通委派次数加载超时' : '等待委派回执超时，请先核对今日次数');
        if (initialRead) error.name = 'TaskUnavailableError';
        reject(error);
      }, 5500);
      conn.on(response, receipt => {
        cleanup();
        resolve(receipt);
      }, listener);
      try {
        send();
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  return navigator.locks.request('wly-equipment-delegation', { ifAvailable: true }, async lock => {
    if (!lock || appoint._preAppointReq) throw new Error('已有委派请求在处理');
    const currentMenu = () => ui.getView(COMMON_VIEW, delegation);
    if (!currentMenu()?.node.activeInHierarchy) {
      if (!ui.getView(MAIN_CITY_VIEW)?.node.activeInHierarchy) throw new Error('请先返回游戏主城');
      const config = requireModule('StaticData').default.instance.mainCityDialogConfig;
      ui.show(COMMON_VIEW, null, null, warehouse, config.getMenuGroup(warehouse).menusId);
    }
    const menu = await waitFor(() => {
      const view = currentMenu();
      return view?.node.activeInHierarchy && view._menuBtnMap?.has(delegation) && view;
    }, '装备菜单');
    if (menu._requestedMenuId !== delegation) menu._onBtnClick(delegation);

    const silverPanel = await waitFor(() => {
      const node = menu._menuViewMap.get(delegation);
      const panel = node?.getComponentInChildren(AppointSilver);
      return panel?.node.activeInHierarchy && panel._type === BT_SILVER && panel;
    }, '普通委派');
    const readState = (initialRead = false) => exchange(protocol.S_2_C_LOAD_APPOINT_INFO,
      () => conn.send(protocol.C_2_S_LOAD_APPOINT_INFO, {}), initialRead);
    const before = await readState(true);
    if (!Number.isSafeInteger(before.buy_num) || before.buy_num < 0) throw new Error('无法读取今日普通委派次数');

    if (appoint.buyNum !== before.buy_num) throw new Error('今日普通委派次数与服务器记录不符');
    const freeLeft = appoint.leftFreeNum(BT_SILVER);
    if (!Number.isSafeInteger(freeLeft)) throw new Error('无法读取普通委派剩余免费次数');
    const rounds = Math.min(maxRounds, Math.max(0, freeLeft));
    if (rounds === 0) return { skipped: true, before: before.buy_num };

    let completed = 0;
    let rewardEntries = 0;
    let error;
    try {
      for (let step = 0; step < rounds; step++) {
        const previous = before.buy_num + completed;
        if (appoint.buyNum !== previous || appoint._preAppointReq || !silverPanel.node.activeInHierarchy) {
          throw new Error('委派界面或今日次数已变化');
        }
        const remaining = appoint.leftFreeNum(BT_SILVER);
        if (!Number.isSafeInteger(remaining) || remaining <= 0) {
          throw new Error('剩余免费次数已变化，已停止委派');
        }

        const receipt = await exchange(protocol.S_2_C_APPOINT_ITEM, () => appoint.appointItemReq(BT_SILVER, 0));
        if (receipt.buy_num !== previous + 1 || !receipt.items?.length) throw new Error('普通委派回执与预期不符');
        completed++;
        rewardEntries += receipt.items.length;
      }
    } catch (failure) {
      error = failure.message;
    }

    let afterCount;
    try {
      const after = await readState();
      afterCount = after.buy_num;
      if (afterCount !== before.buy_num + completed) throw new Error(`本轮回执与服务器记录不符（今日次数 ${before.buy_num} → ${afterCount}）`);
    } catch (failure) {
      error = error ? `${error}；${failure.message}` : failure.message;
    }
    return { before: before.buy_num, after: afterCount, completed, rounds, rewardEntries, error };
  });
}

export const task = {
  id: 'equipment-delegation', name: '普通委派', order: 120,
  description: '只使用当日剩余免费次数。',
  options: { maxRounds: integer('免费委派上限', 1, 6, 6) },
  async run(context, settings) {
    const result = await context.evaluate(runDelegation, [settings], 105000);
    if (result.skipped) return outcome(`免费次数已用完，今日已委派 ${result.before} 次。`, { status: 'skipped', completed: 0, requested: settings.maxRounds });
    return outcome(`免费委派 ${result.completed}/${settings.maxRounds} 次，今日 ${result.before} → ${result.after ?? '未核实'}。${result.rewardEntries ? `收到 ${result.rewardEntries} 条奖励道具记录。` : ''}`, {
      status: !result.error && result.completed < settings.maxRounds ? 'partial' : undefined,
      completed: result.completed, requested: settings.maxRounds, error: result.error,
      unverified: result.completed ? ['委派获得的道具数量'] : [],
    });
  },
};

if (import.meta.main) await runStandalone(task);
