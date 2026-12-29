import { outcome, runStandalone, movement, toggle } from '../core/task-kit.mjs';

async function collectVitalityRewards({ double, chests, sign }) {
  const requireModule = window.__require;
  if (typeof requireModule !== 'function') throw new Error('请先进入游戏主城');

  const account = requireModule('Account').default.get();
  const conn = requireModule('Connection').default.get();
  if (!/^\d+$/.test(String(account.serverId)) || Number(account.serverId) <= 0 || conn.readyState !== WebSocket.OPEN) {
    throw new Error('请先登录区服并确认游戏连接在线');
  }

  const ui = requireModule('UIManager').UIManager.instance;
  const { COMMON_VIEW, MAIN_CITY_VIEW } = requireModule('ViewEnum').ViewModule;
  const { MODULE_VITALITY } = requireModule('MoudleEnum').MOUDLE_TYPE;
  const protocol = requireModule('ProtocolBase').Protocol;
  const VitalityView = requireModule('VitalityView').default;
  const VitalityItem = requireModule('VitalityItem').default;
  const data = requireModule('StaticData').default.instance;

  async function waitForView() {
    const deadline = performance.now() + 15000;
    while (performance.now() < deadline) {
      const menu = ui.getView(COMMON_VIEW, MODULE_VITALITY);
      const node = menu?._menuViewMap.get(MODULE_VITALITY);
      const view = node?.getComponent(VitalityView);
      if (node?.activeInHierarchy && view?._info && view._contentList) return view;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    throw Object.assign(new Error('活跃界面加载超时'), { name: 'TaskUnavailableError' });
  }

  function exchange(response, send, matches = () => true, initialRead = false) {
    return new Promise((resolve, reject) => {
      const id = `wly-vitality-${crypto.randomUUID()}`;
      const cleanup = () => {
        clearTimeout(timer);
        conn.off(response, id);
      };
      const timer = setTimeout(() => {
        cleanup();
        const error = new Error(initialRead ? '活跃奖励状态加载超时' : '等待活跃状态更新超时，请查看游戏内领取状态');
        if (initialRead) error.name = 'TaskUnavailableError';
        reject(error);
      }, 5500);
      conn.on(response, reply => {
        if (!matches(reply)) return;
        cleanup();
        resolve(reply);
      }, id);
      try {
        send();
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  const readState = (matches, initialRead = false) => exchange(protocol.S_2_C_VITALITY_INFO,
    () => conn.send(protocol.C_2_S_VITALITY_LOAD, {}), matches, initialRead);
  const isTaken = (state, index) => Boolean(state.rewardTaken & (1 << index));

  return navigator.locks.request('wly-vitality-rewards', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('已有活跃奖励脚本在运行');
    if (!ui.getView(COMMON_VIEW, MODULE_VITALITY)?.node.activeInHierarchy) {
      if (!ui.getView(MAIN_CITY_VIEW)?.node.activeInHierarchy) throw new Error('请先返回游戏主城');
      const group = data.mainCityDialogConfig.getMenuGroup(MODULE_VITALITY);
      ui.show(COMMON_VIEW, null, null, MODULE_VITALITY, group.menusId);
    }
    const view = await waitForView();
    let state = await readState(undefined, true);

    if (double && state.selectDouble !== 1) {
      const reply = await exchange(protocol.S_2_C_TASK_SELECT_DOUBLE_REWARD, () => view.checkBoxClick());
      if (reply.select_double !== 1) throw new Error('游戏未启用双倍奖励');
      state = await readState(info => info.selectDouble === 1);
    }

    const finished = double ? view._getTaskItem(true) : [];
    const claimable = finished.filter(task => !VitalityItem.checkRewardLimit(task.rewards));
    const result = { tasks: 0, skipped: finished.length - claimable.length, chests: [], sign: sign ? '今日已领取' : '未选择', goldSpent: null };
    const errors = [];
    if (claimable.length) {
      const cost = 20 * finished.length;
      if (account.role.gold < cost) throw new Error(`双倍一键领取需要 ${cost} 金币`);
      if (!view._taskBox.childrenCount) throw new Error('活跃任务列表尚未加载');

      const goldBefore = account.role.gold;
      view.doubleRewardCheck();
      state = await readState();
      const done = new Set(state.VitalityItem.filter(item => item.num === 255 || item.num === -1).map(item => item.id));
      result.tasks = claimable.filter(task => done.has(task.ident)).length;
      if (result.tasks > 0 && goldBefore - account.role.gold === cost) result.goldSpent = cost;
      if (result.tasks !== claimable.length) errors.push(`只核实了 ${result.tasks}/${claimable.length} 项双倍任务奖励`);
    }

    const config = data.livenessJson.data;
    const thresholds = state.inNationalWar === 1 ? config.RLLivenessList[0].Liveness : config.LivenessList[0].Liveness;
    for (const [index, threshold] of (chests ? Object.values(thresholds) : []).entries()) {
      if (threshold.credit > state.credit || isTaken(state, index)) continue;
      conn.send(protocol.C_2_S_VITALITY_TAKE_REWARD, { credit: threshold.credit });
      try {
        state = await readState(info => isTaken(info, index));
        result.chests.push(threshold.credit);
      } catch (error) {
        errors.push(`${threshold.credit} 点宝箱未核实：${error.message}`);
        break;
      }
    }

    if (sign && state.needCheckin === 1) {
      conn.send(protocol.C_2_S_VITALITY_CHECKIN, {});
      try {
        state = await readState(info => info.needCheckin === 0);
        view._onSign();
        result.sign = '已领取';
      } catch (error) {
        result.sign = '领取结果未核实';
        errors.push(error.message);
      }
    }

    return { ...result, credit: state.credit, errors };
  });
}

export const task = {
  id: 'vitality-rewards', name: '领取活跃奖励', order: 170,
  maySpendGold: true,
  description: '始终排在本轮最后。',
  options: { double: toggle('领取双倍任务奖励'), chests: toggle('领取活跃度宝箱'), sign: toggle('领取每日一签') },
  async run(context, settings) {
    const { tasks, skipped, chests: claimedChests, sign: signResult, credit, errors, goldSpent } = await context.evaluate(collectVitalityRewards, [settings], 100000);
    const completed = tasks + claimedChests.length + Number(signResult === '已领取');
    return outcome(`双倍任务奖励 ${tasks} 项，活跃度 ${credit}，宝箱 ${claimedChests.length} 个，每日一签${signResult}。${skipped ? `${skipped} 项奖励受资源上限限制。` : ''}`, {
      status: !errors.length && !completed ? 'skipped' : undefined, completed, error: errors.join('。'),
      movements: [movement('gold', 'spent', goldSpent)],
      reconcileGold: !tasks || Number.isSafeInteger(goldSpent),
      unverified: tasks && goldSpent === null ? ['双倍奖励实际金币支出'] : [],
    });
  },
};

if (import.meta.main) await runStandalone(task);
