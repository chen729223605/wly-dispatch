import { outcome, runStandalone } from '../core/task-kit.mjs';

async function claimSupremeGift() {
  const requireModule = window.__require;
  if (typeof requireModule !== 'function') throw new Error('请先进入游戏主城');

  const account = requireModule('Account').default.get();
  const conn = requireModule('Connection').default.get();
  if (!account.role || !/^\d+$/.test(String(account.serverId)) || Number(account.serverId) <= 0 ||
      conn.readyState !== WebSocket.OPEN) {
    throw new Error('请先登录区服并确认游戏连接在线');
  }

  const ui = requireModule('UIManager').UIManager.instance;
  const { MAIN_CITY_VIEW, MENU_VIEW } = requireModule('ViewEnum').ViewModule;
  return navigator.locks.request('wly-supreme-gift', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('已有至尊礼领取脚本在运行');
    const menu = ui.getView(MENU_VIEW)?.node;
    if (!ui.getView(MAIN_CITY_VIEW)?.node.activeInHierarchy || !menu?.activeInHierarchy) {
      throw new Error('请先返回游戏主城');
    }

    const topBar = menu.getChildByName('right_top_bar_ui');
    const grid = topBar?.getChildByName('topMenuMask')?.getChildByName('gridLayout');
    const button = grid?.getChildByName('btnVipReward');
    if (!button?.activeInHierarchy) return null;

    const role = account.role;
    const vipLevel = role.vipLevel;
    if (!Number.isSafeInteger(vipLevel) || vipLevel <= 0) throw new Error('无法核实至尊礼对应的 VIP 等级');
    const handler = topBar.getComponents(cc.Component).find(component =>
      component._gridLayout === grid && typeof component._onGridBtnClick === 'function');
    if (!handler) throw new Error('无法找到至尊礼按钮的点击处理');
    const response = requireModule('ProtocolBase').Protocol.S_2_C_DRAW_VIP_REWARD;
    if (!Number.isSafeInteger(response)) throw new Error('无法识别至尊礼领取回执');

    const rewardLevel = await new Promise((resolve, reject) => {
      const listener = `wly-supreme-gift-${crypto.randomUUID()}`;
      const cleanup = () => {
        clearTimeout(timeout);
        conn.off(response, listener);
      };
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error('等待至尊礼回执超时，请先核对领取状态'));
      }, 5500);
      conn.on(response, receipt => {
        cleanup();
        resolve(receipt?.vip_lv);
      }, listener);
      try {
        handler._onGridBtnClick({ node: button });
      } catch (error) {
        cleanup();
        reject(error);
      }
    });

    const claimedLevel = role.charInfo.vip_reward_level;
    if (!Number.isSafeInteger(rewardLevel) || rewardLevel < vipLevel ||
        !Number.isSafeInteger(claimedLevel) || claimedLevel < rewardLevel || button.active) {
      throw new Error('收到至尊礼回执，但无法确认领取状态，请先在游戏中核对');
    }
    return { rewardLevel };
  });
}

export const task = {
  id: 'supreme-gift', name: '领取至尊礼', order: 130,
  async run(context) {
    const result = await context.evaluate(claimSupremeGift, [], 20000);
    return result ? outcome(`已领取 VIP ${result.rewardLevel} 至尊礼。`, { completed: 1, requested: 1, unverified: ['至尊礼内容和金币收入'] })
      : outcome('暂无可领取的至尊礼。', { status: 'skipped' });
  },
};

if (import.meta.main) await runStandalone(task);
