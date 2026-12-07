import { outcome, runStandalone, movement } from '../core/task-kit.mjs';

async function buyMilitaryOrder() {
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
  const logic = requireModule('CommonLogic').CommonLogic.instance;
  const { Formula } = requireModule('Formula');
  const role = account.role;

  return navigator.locks.request('wly-military-order', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('已有军令购买脚本在运行');
    const button = ui.getView(MENU_VIEW)?.node.getChildByName('rightTopBar')?.getChildByName('military_node');
    if (!ui.getView(MAIN_CITY_VIEW)?.node.activeInHierarchy || !button?.activeInHierarchy) {
      throw new Error('请先返回主城并确认顶部军令入口可用');
    }
    const purchasesBefore = role.charInfo.buy_military_times;
    const ordersBefore = role.militaryOrder;
    const cost = Math.floor(Formula.getBuyOrderCost(purchasesBefore) * role.getDiscountById(0));
    if (!Number.isSafeInteger(purchasesBefore) || purchasesBefore < 0 || !Number.isSafeInteger(cost) || cost < 0) {
      throw new Error('无法核实军令购买次数或价格');
    }
    if (!logic.checkOrder()) throw new Error('游戏当前不允许购买军令，请查看顶部的游戏提示');

    const response = protocol.S_2_C_BUY_MILITYORDER_RES;
    const receipt = await new Promise((resolve, reject) => {
      const listener = `wly-buy-order-${crypto.randomUUID()}`;
      const cleanup = () => {
        clearTimeout(timeout);
        conn.off(response, listener);
      };
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error('等待购买军令回执超时，请先核对军令余额和购买次数'));
      }, 5500);
      conn.on(response, reply => {
        cleanup();
        resolve(reply);
      }, listener);
      try {
        // Confirm the same purchase as the main-city button, with no follow-up action.
        logic._buyorderCallBck = undefined;
        logic._buyOrder();
      } catch (error) {
        cleanup();
        reject(error);
      }
    });

    if (receipt.result !== 0) throw new Error(`游戏拒绝购买军令，回执代码 ${receipt.result}`);
    const deadline = performance.now() + 2500;
    while ((role.militaryOrder <= ordersBefore || role.charInfo.buy_military_times <= purchasesBefore) &&
        performance.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    return { ordersBefore, ordersAfter: role.militaryOrder, purchasesBefore, purchasesAfter: role.charInfo.buy_military_times, cost };
  });
}

export const task = {
  id: 'military-order', name: '购买军令', order: 80,
  maySpendGold: true,
  async run(context) {
    const { ordersBefore, ordersAfter, purchasesBefore, purchasesAfter, cost } = await context.evaluate(buyMilitaryOrder, [], 25000);
    return outcome(`购买军令 ${purchasesAfter - purchasesBefore} 次，军令 ${ordersBefore} → ${ordersAfter}。`, { completed: 1, requested: 1,
      movements: [movement('gold', 'spent', cost), movement('militaryOrder', 'earned', ordersAfter - ordersBefore)],
    });
  },
};

if (import.meta.main) await runStandalone(task);
