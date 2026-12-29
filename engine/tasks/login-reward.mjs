import { outcome, runStandalone, movement, choice } from '../core/task-kit.mjs';

const dataTimeout = 2000;
const viewTimeout = 2000;
const receiptTimeout = 2000;
const updateTimeout = 2000;

async function claimLoginReward({ rate: preferredRate }, { dataTimeout, viewTimeout, receiptTimeout, updateTimeout }) {
  const requireModule = window.__require;
  if (typeof requireModule !== 'function') throw new Error('请先进入游戏主城');

  const account = requireModule('Account').default.get();
  const conn = requireModule('Connection').default.get();
  if (!/^\d+$/.test(String(account.serverId)) || Number(account.serverId) <= 0 || conn.readyState !== WebSocket.OPEN) {
    throw new Error('请先登录区服并确认游戏连接在线');
  }

  const ui = requireModule('UIManager').UIManager.instance;
  const { MAIN_CITY_VIEW, MENU_VIEW, LOGIN_REWARD_VIEW } = requireModule('ViewEnum').ViewModule;
  const protocol = requireModule('ProtocolBase').Protocol;
  const { LOGIN } = requireModule('TypeEnum').ACTIVITY_TYPE;
  const role = account.role;
  const activity = role.activity;
  const loginButton = () => ui.getView(MENU_VIEW)?.node.getChildByName('right_top_bar_ui')
    ?.getChildByName('topMenuMask')?.getChildByName('gridLayout')?.getChildByName('btnLogin');

  async function waitFor(check, timeout) {
    const deadline = performance.now() + timeout;
    while (performance.now() < deadline) {
      if (conn.readyState !== WebSocket.OPEN) throw new Error('核对登录礼时游戏连接已断开');
      const result = check();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
  }

  return navigator.locks.request('wly-login-reward', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('已有登录礼脚本在运行');
    if (!ui.getView(MAIN_CITY_VIEW)?.node.activeInHierarchy) return { skipped: '主城未就绪，无法核对登录礼入口。' };

    // The city can be visible before the server's activity data and the menu button arrive.
    const availability = await waitFor(() => {
      if (activity.checkShowLoginReward()) return loginButton()?.activeInHierarchy ? { ready: true } : undefined;
      if (activity.getActivityDayInfo(LOGIN)?.value < 0) return { skipped: '服务器显示当前登录礼不可领取。' };
      if (activity.getActivityDetailData(LOGIN).reward) return { skipped: '当前角色未达到登录礼领取条件。' };
    }, dataTimeout);
    if (!availability) return { skipped: activity.checkShowLoginReward()
      ? '主城未找到登录礼入口，已跳过领取。'
      : '未收到可领取的登录礼活动数据，无法确认领取状态。' };
    if (availability.skipped) return availability;

    if (!ui.getView(LOGIN_REWARD_VIEW)?.node.activeInHierarchy) ui.show(LOGIN_REWARD_VIEW);
    const view = await waitFor(() => {
      const current = ui.getView(LOGIN_REWARD_VIEW);
      return current?.node.activeInHierarchy && current._limitDataArr?.length && current;
    }, viewTimeout);
    if (!view) return { skipped: '登录礼界面加载超时，未发起领取。' };

    const options = [view._rewardNode1, view._rewardNode2, view._rewardNode3].flatMap(node => {
      const data = node?.activeInHierarchy && view.getLimitData(node.name);
      const button = node?.getChildByName('btnGet');
      return data && button?.activeInHierarchy ? [{ data, button }] : [];
    });
    const selected = options.find(({ data }) => preferredRate === 'free' ? data.vipCost === 0 && role.vipLevel >= data.vipLv : data.rate === preferredRate);
    if (!selected) return { skipped: preferredRate === 'free' ? '当前登录礼没有可用的免费档。' : '当前登录礼没有可用的 3 倍档。' };
    const { rate, vipLv, vipCost } = selected.data;
    const claimButton = selected.button;
    if (!Number.isSafeInteger(rate) || !Number.isSafeInteger(vipCost) || vipCost < 0) throw new Error('无法核实登录礼档位或金币价格');
    if (role.vipLevel < vipLv) return { skipped: `${rate} 倍登录礼需要 VIP ${vipLv}。` };
    if (role.gold < vipCost) return { skipped: `${rate} 倍登录礼需要 ${vipCost} 金币。` };
    if (!activity.checkShowLoginReward() || !loginButton()?.activeInHierarchy || !claimButton.activeInHierarchy) {
      return { skipped: '登录礼入口或领取档位已变化，未发起领取。' };
    }

    const response = protocol.S_2_C_ACTIVITY_DAILY_REWARD_DRAW;
    await new Promise((resolve, reject) => {
      const listener = `wly-login-reward-${crypto.randomUUID()}`;
      const cleanup = () => {
        clearTimeout(timeout);
        conn.off(response, listener);
      };
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error('等待登录礼回执超时，请先检查领取状态'));
      }, receiptTimeout);
      conn.on(response, receipt => {
        cleanup();
        if (receipt.rate === rate) resolve();
        else reject(new Error(`服务器确认的登录礼倍率为 ${receipt.rate}`));
      }, listener);
      try {
        view._onClickBtnGet({ target: claimButton });
      } catch (error) {
        cleanup();
        reject(error);
      }
    });

    if (!await waitFor(() => !activity.checkShowLoginReward() && !loginButton()?.activeInHierarchy, updateTimeout)) {
      throw new Error('已收到领取回执，但登录礼入口仍显示');
    }
    return { rate, cost: vipCost };
  });
}

export const task = {
  id: 'login-reward', name: '领取登录礼', order: 60,
  maySpendGold: true,
  options: { rate: choice('领取档位', 3, [{ value: 3, label: '3 倍' }, { value: 'free', label: '免费档' }]) },
  async run(context, settings, progress = () => {}) {
    progress('领取登录礼 · 正在核对活动状态和领取档位…');
    const timeouts = { dataTimeout, viewTimeout, receiptTimeout, updateTimeout };
    const result = await context.evaluate(claimLoginReward, [settings, timeouts],
      dataTimeout + viewTimeout + receiptTimeout + updateTimeout + 10000);
    if (result.skipped) return outcome(result.skipped, { status: 'skipped' });
    return outcome(`已领取 ${result.rate} 倍登录礼。`, { completed: 1, requested: 1,
      movements: [movement('gold', 'spent', result.cost)], reconcileGold: Number.isSafeInteger(result.cost),
      unverified: Number.isSafeInteger(result.cost) ? [] : ['登录礼金币支出'],
    });
  },
};

if (import.meta.main) await runStandalone(task);
