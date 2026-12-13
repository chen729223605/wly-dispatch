import { outcome, runStandalone, movement, withCityRecovery } from '../core/task-kit.mjs';

async function claimLargess() {
  const requireModule = window.__require;
  if (typeof requireModule !== 'function') throw new Error('请先进入游戏主城');

  const account = requireModule('Account').default.get();
  const conn = requireModule('Connection').default.get();
  if (!/^\d+$/.test(String(account.serverId)) || Number(account.serverId) <= 0 || conn.readyState !== WebSocket.OPEN) {
    throw new Error('请先登录区服并确认游戏连接在线');
  }

  const ui = requireModule('UIManager').UIManager.instance;
  const { MAIN_CITY_VIEW, MENU_VIEW } = requireModule('ViewEnum').ViewModule;
  const protocol = requireModule('ProtocolBase').Protocol;
  const nation = account.role.nation;

  return navigator.locks.request('wly-largess', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('已有封赏领取脚本在运行');
    const button = ui.getView(MENU_VIEW)?.node.getChildByName('right_top_bar_ui')
      ?.getChildByName('topMenuMask')?.getChildByName('gridLayout')?.getChildByName('btnLargress');
    if (!ui.getView(MAIN_CITY_VIEW)?.node.activeInHierarchy || !button) return { needsMainCity: true };
    if (!nation.isShowLagress || !button.activeInHierarchy) return null;

    const response = protocol.S_2_C_LARGESS_BENIFIT;
    const reward = await new Promise((resolve, reject) => {
      const listener = `wly-largess-${crypto.randomUUID()}`;
      const cleanup = () => {
        clearTimeout(timeout);
        conn.off(response, listener);
      };
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error('等待封赏回执超时，请查看右上角封赏是否消失'));
      }, 5500);
      conn.on(response, receipt => {
        cleanup();
        resolve(receipt);
      }, listener);
      try {
        conn.send(protocol.C_2_S_DRAW_LARGESS_REWARD, {});
      } catch (error) {
        cleanup();
        reject(error);
      }
    });

    if (nation.isShowLagress || button.activeInHierarchy) throw new Error('收到封赏回执，但封赏入口仍显示');
    const { money, gold, food, soul } = reward;
    return { money, gold, food, soul };
  });
}

export const task = {
  id: 'largess', name: '领取封赏', order: 50,
  async run(context) {
    const result = await withCityRecovery(context, () => context.evaluate(claimLargess, [], 18000));
    if (!result) return outcome('暂无可领取的封赏。', { status: 'skipped' });
    return outcome('已领取封赏。', { completed: 1, requested: 1,
      movements: [['silver', result.money], ['gold', result.gold], ['food', result.food], ['soul', result.soul]].map(([resource, amount]) => movement(resource, 'earned', amount)),
      unverified: Number.isSafeInteger(result.gold) ? [] : ['金币收入'],
    });
  },
};

if (import.meta.main) await runStandalone(task);
