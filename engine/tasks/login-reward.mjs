import { outcome, runStandalone, movement, choice } from '../core/task-kit.mjs';

async function claimLoginReward({ rate: preferredRate }) {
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
  const role = account.role;

  return navigator.locks.request('wly-login-reward', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('已有登录礼脚本在运行');
    if (!role.activity.checkShowLoginReward()) return null;

    const button = ui.getView(MENU_VIEW)?.node.getChildByName('right_top_bar_ui')
      ?.getChildByName('topMenuMask')?.getChildByName('gridLayout')?.getChildByName('btnLogin');
    if (!ui.getView(MAIN_CITY_VIEW)?.node.activeInHierarchy || !button?.activeInHierarchy) {
      throw Object.assign(new Error('请先返回主城并确认右上角有登录礼入口'), { name: 'TaskUnavailableError' });
    }

    if (!ui.getView(LOGIN_REWARD_VIEW)?.node.activeInHierarchy) ui.show(LOGIN_REWARD_VIEW);
    const deadline = performance.now() + 7000;
    let view;
    for (;;) {
      view = ui.getView(LOGIN_REWARD_VIEW);
      if (view?.node.activeInHierarchy && view._limitDataArr.length) break;
      if (performance.now() >= deadline) throw Object.assign(new Error('登录礼界面加载超时'), { name: 'TaskUnavailableError' });
      await new Promise(resolve => setTimeout(resolve, 80));
    }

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
    if (!role.activity.checkShowLoginReward()) return null;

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
      }, 5500);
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

    if (role.activity.checkShowLoginReward() || button.activeInHierarchy) {
      throw new Error('已收到领取回执，但登录礼入口仍显示');
    }
    return { rate, cost: vipCost };
  });
}

export const task = {
  id: 'login-reward', name: '领取登录礼', order: 60,
  maySpendGold: true,
  options: { rate: choice('领取档位', 3, [{ value: 3, label: '3 倍' }, { value: 'free', label: '免费档' }]) },
  async run(context, settings) {
    const result = await context.evaluate(claimLoginReward, [settings], 19000);
    if (!result || result.skipped) return outcome(result?.skipped ?? '暂无可领取的登录礼。', { status: 'skipped' });
    return outcome(`已领取 ${result.rate} 倍登录礼。`, { completed: 1, requested: 1,
      movements: [movement('gold', 'spent', result.cost)], unverified: ['登录礼内容和金币收入'],
    });
  },
};

if (import.meta.main) await runStandalone(task);
