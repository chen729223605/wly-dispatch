import { outcome, runStandalone, movement } from '../core/task-kit.mjs';

async function refreshShopOnce() {
  const requireModule = window.__require;
  if (typeof requireModule !== 'function') throw new Error('请先进入游戏主城');

  const account = requireModule('Account').default.get();
  const conn = requireModule('Connection').default.get();
  if (!/^\d+$/.test(String(account.serverId)) || Number(account.serverId) <= 0 || conn.readyState !== WebSocket.OPEN) {
    throw new Error('请先登录区服并确认游戏连接在线');
  }

  const ui = requireModule('UIManager').UIManager.instance;
  const views = requireModule('ViewEnum').ViewModule;
  const protocol = requireModule('ProtocolBase').Protocol;
  const { MARKET } = requireModule('BuildEnum').BuildEnum;
  const { MOUDLE_EQUIP_SHOPPING_MALL: refreshTab } = requireModule('MoudleEnum').MOUDLE_TYPE;
  const ShopView = requireModule('ShopView').default;

  const visible = (kind, id) => {
    const view = ui.getView(kind, id);
    return view?.node.activeInHierarchy ? view : undefined;
  };

  async function waitFor(find, label) {
    const deadline = performance.now() + 7000;
    while (performance.now() < deadline) {
      const result = find();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    throw Object.assign(new Error(`${label}界面加载超时`), { name: 'TaskUnavailableError' });
  }

  function requestShopInfo(request, matches = () => true) {
    const response = protocol.S_2_C_SHOP_ITEM_INFO;
    return new Promise((resolve, reject) => {
      const listener = `wly-shop-${crypto.randomUUID()}`;
      const cleanup = () => {
        clearTimeout(timeout);
        conn.off(response, listener);
      };
      const timeout = setTimeout(() => {
        cleanup();
        const initialRead = request === protocol.C_2_S_SHOP_ITEM_INFO;
        const error = new Error(initialRead ? '商城刷新次数加载超时' : '等待商城回执超时，请先检查刷新次数');
        if (initialRead) error.name = 'TaskUnavailableError';
        reject(error);
      }, 5500);
      conn.on(response, info => {
        if (!matches(info)) return;
        cleanup();
        resolve(info);
      }, listener);
      try {
        conn.send(request, {});
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  return navigator.locks.request('wly-shop-refresh', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('已有商城刷新脚本在运行');

    const currentMenu = () => visible(views.COMMON_VIEW, refreshTab);
    if (!currentMenu()) {
      if (!visible(views.BUILD_LEVEL_UP_VIEW, MARKET)) account.role.mainCity.showBuildLevelView(MARKET);
      const market = await waitFor(() => visible(views.BUILD_LEVEL_UP_VIEW, MARKET), '市场');
      const shopOption = market._mainCityDialogCfg?.Item.find(item =>
        item.menusId?.split(',').some(id => Number(id) === refreshTab));
      if (!shopOption || account.role.level < shopOption.lvlLimit) throw Object.assign(new Error('商铺入口不可用'), { name: 'TaskUnavailableError' });
      market._onClick(shopOption);
    }

    const menu = await waitFor(() => {
      const view = currentMenu();
      return view?._menuBtnMap.has(refreshTab) ? view : undefined;
    }, '商铺');
    if (menu._requestedMenuId !== refreshTab) menu._onBtnClick(refreshTab);

    const shop = await waitFor(() => {
      const node = menu._menuViewMap.get(refreshTab);
      const view = node?.getComponent(ShopView);
      return node?.activeInHierarchy && view?._refreshCost > 0 ? view : undefined;
    }, '刷新商城');

    const before = await requestShopInfo(protocol.C_2_S_SHOP_ITEM_INFO);
    if (!Number.isSafeInteger(before.buy_times) || before.buy_times < 0) throw new Error('无法读取今日刷新次数');
    const price = shop._refreshCost;
    if (!Number.isSafeInteger(price) || price <= 0) throw new Error('无法读取刷新价格');
    const goldBefore = account.role.gold;
    if (goldBefore < price) throw new Error('金币不足');

    const expectedCount = before.buy_times + 1;
    const receipt = await requestShopInfo(protocol.C_2_S_SHOP_ITEM_REFRESH, info => info.buy_times !== before.buy_times);
    if (receipt.buy_times !== expectedCount) throw new Error('商城刷新次数变动与预期不符');
    return { before: before.buy_times, after: receipt.buy_times, price, goldChange: goldBefore - account.role.gold };
  });
}

export const task = {
  id: 'shop-refresh', name: '商城刷新', order: 30,
  maySpendGold: true,
  async run(context) {
    const { before, after, price, goldChange } = await context.evaluate(refreshShopOnce, [], 37000);
    return outcome(`商城刷新 1 次，今日 ${before} → ${after}。`, { completed: 1, requested: 1,
      movements: goldChange === price ? [movement('gold', 'spent', price)] : [],
      unverified: goldChange === price ? [] : ['金币支出'],
    });
  },
};

if (import.meta.main) await runStandalone(task);
