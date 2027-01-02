import { outcome, runStandalone, movement, integer, choice } from '../core/task-kit.mjs';

// 商品编号、类型和价格取自 111 区的积分商店。运行时以商店回执校验成交。
const products = [
  { id: 3, type: 14, name: '军令', price: 130, units: 8, resource: 'militaryOrder' },
  { id: 25, type: 12, name: '将魂', price: 400, units: 80000, resource: 'soul' },
  { id: 26, type: 37, name: '功绩', price: 55, units: 1400, resource: '功绩' },
  { id: 1, type: 60, name: '丹书铁券', price: 3000, units: 10 },
  { id: 12, type: 36, name: '犒赏令', price: 320, units: 40 },
  { id: 11, type: 32, name: '珍珠项链', price: 930, units: 1, named: true },
  { id: 2, type: 61, name: '万能·器胚', price: 100000, units: 1, named: true },
  { id: 30, type: 62, name: '淬炼石', price: 2000, units: 40, resource: 'refinementStone' },
  { id: 17, type: 7, name: '司马攸', price: 20000, units: 1 },
  { id: 18, type: 7, name: '司马懿', price: 100000, units: 1 },
  { id: 19, type: 7, name: '王元姬', price: 50000, units: 1 },
  { id: 20, type: 7, name: '张宁', price: 100000, units: 1 },
  { id: 29, type: 7, name: '华雄', price: 100000, units: 1 },
  { id: 31, type: 7, name: '左慈', price: 100000, units: 1 },
  { id: 32, type: 7, name: '伏寿', price: 150000, units: 1 },
];

async function exchangePoints({ quantity, product }, planExchange) {
  const requireModule = window.__require;
  if (typeof requireModule !== 'function') throw new Error('请先进入游戏主城');
  const account = requireModule('Account').default.get();
  const conn = requireModule('Connection').default.get();
  if (!account.role || !/^\d+$/.test(String(account.serverId)) || Number(account.serverId) <= 0 ||
      conn.readyState !== WebSocket.OPEN) {
    throw new Error('请先登录区服并确认游戏连接在线');
  }

  const ui = requireModule('UIManager').UIManager.instance;
  const { ViewModule: views, ViewShowType } = requireModule('ViewEnum');
  const { MARKET } = requireModule('BuildEnum').BuildEnum;
  const { MOUDLE_MARKET, MODULE_EXCHANGE_CREDIT } = requireModule('MoudleEnum').MOUDLE_TYPE;
  const protocol = requireModule('ProtocolBase').Protocol;
  const ExchangeShop = requireModule('ArenaExchangeShopView').default;
  const GoodsItem = requireModule('ArenaShopGoodsItemView').default;
  const visible = (type, id) => {
    const view = ui.getView(type, id);
    return view?.node.activeInHierarchy ? view : undefined;
  };

  async function waitFor(check, label, canSkip = false) {
    const deadline = performance.now() + 9000;
    while (performance.now() < deadline) {
      if (conn.readyState !== WebSocket.OPEN) throw new Error('游戏连接已断开');
      const result = check();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    const error = new Error(`${label}界面加载超时`);
    if (canSkip) error.name = 'TaskUnavailableError';
    throw error;
  }

  async function returnToCity() {
    const currentMenu = visible(views.COMMON_VIEW, MODULE_EXCHANGE_CREDIT);
    currentMenu?.disposeSelf();
    const market = visible(views.BUILD_LEVEL_UP_VIEW, MARKET);
    if (market) ui.hide(views.BUILD_LEVEL_UP_VIEW, MARKET);
    if (!visible(views.MAIN_CITY_VIEW)) {
      ui.show(views.MAIN_CITY_VIEW, ViewShowType.REPLACE_ALL);
      await waitFor(() => visible(views.MAIN_CITY_VIEW), '返回主城');
    }
    const { MenuStateEnum } = requireModule('GameEnum');
    if (visible(views.MENU_VIEW)?._state !== MenuStateEnum.MAIN_CITY) {
      ui.show(views.MENU_VIEW, null, null, MenuStateEnum.MAIN_CITY);
    }
    await waitFor(() => {
      const city = visible(views.MAIN_CITY_VIEW);
      const menu = visible(views.MENU_VIEW);
      return city && menu?._state === MenuStateEnum.MAIN_CITY && menu._btnFightNode?.activeInHierarchy &&
        ui._curUIAry.every(node => !node.activeInHierarchy || node === city.node || node === menu.node);
    }, '主城菜单');
  }

  return navigator.locks.request('wly-refinement-stone-exchange', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('已有积分兑换脚本在运行');
    let completed = 0;
    let spent = 0;
    let reason;
    let awarded = 0;
    let operationError;
    let enteredMarket = false;
    try {
      let menu = visible(views.COMMON_VIEW, MODULE_EXCHANGE_CREDIT);
      if (!menu) {
        if (!visible(views.MAIN_CITY_VIEW)) throw new Error('请先返回游戏主城');
        enteredMarket = true;
        if (!visible(views.BUILD_LEVEL_UP_VIEW, MARKET)) account.role.mainCity.showBuildLevelView(MARKET);
        const market = await waitFor(() => visible(views.BUILD_LEVEL_UP_VIEW, MARKET), '市场', true);
        const option = market._mainCityDialogCfg?.Item.find(item => item.default === MOUDLE_MARKET);
        if (!option || account.role.level < option.lvlLimit) throw new Error('市场入口不可用');
        market._onClick(option);
      }

      enteredMarket = true;
      menu = await waitFor(() => {
        const view = visible(views.COMMON_VIEW, MODULE_EXCHANGE_CREDIT);
        return view?._menuBtnMap?.has(MODULE_EXCHANGE_CREDIT) ? view : undefined;
      }, '市场', true);
      if (menu._requestedMenuId !== MODULE_EXCHANGE_CREDIT) menu._onBtnClick(MODULE_EXCHANGE_CREDIT);
      const shop = await waitFor(() => {
        const node = menu._menuViewMap.get(MODULE_EXCHANGE_CREDIT);
        const view = node?.getComponent(ExchangeShop);
        return node?.activeInHierarchy && view?._integralReady && view._exchangedGeneralReady ? view : undefined;
      }, '积分兑换', true);

      const { id, type, price, name, units, named } = product;
      const oneTime = type === 7;
      const item = shop.node.getComponentsInChildren(GoodsItem).find(goods => goods.resourceId === id);
      if (!item?.node.activeInHierarchy) throw new Error(`积分商店当前未上架「${name}」`);
      const matches = () => item.node.activeInHierarchy && item.resourceId === id && item.resourceType === type &&
        (oneTime || named ? item.resource?.name : item.goods?.resourceName) === name &&
        item.goods?.num === units && item.goods?.multiplyLv === 0 && item.goods?.isRepeat === (oneTime ? 0 : 1) &&
        Number.isSafeInteger(item.resourceCost) && item.resourceCost > 0 && item.resourceCost <= price;
      if (!matches()) throw new Error(`「${name}」商品信息或价格有变化，请检查游戏内的积分商店`);
      await waitFor(() => shop._canUseIntegralShop(), '积分商店数据', true);
      let planned;
      if (shop._mainCityLevel < item.openLevel) {
        planned = { count: 0, reason: `主城需达到 ${item.openLevel} 级` };
      } else if (oneTime && shop._exchangedGeneral.includes(item.resource.ident)) {
        planned = { count: 0, reason: '已兑换过该武将' };
      } else {
        planned = planExchange(quantity, shop._currentExchangeTimes, shop._maxExchangeTimes, shop._currentIntegral, item.resourceCost);
      }
      reason = planned.reason;

      for (let round = 0; round < planned.count; round++) {
        // A confirmed exchange can trigger another read of the shop before the next selection.
        if (round && !shop._canUseIntegralShop()) {
          try { await waitFor(() => shop._canUseIntegralShop(), '积分商店刷新', true); }
          catch (error) {
            if (error.name !== 'TaskUnavailableError') throw error;
            reason = '积分商店尚未刷新，已停止后续兑换';
            break;
          }
        }
        const beforeIntegral = shop._currentIntegral;
        const beforeTimes = shop._currentExchangeTimes;
        if (!matches()) throw new Error(`「${name}」商品状态已变化`);
        const cost = item.resourceCost;
        if (cost >= beforeIntegral || beforeTimes >= shop._maxExchangeTimes) {
          throw new Error(`第 ${round + 1} 次兑换前，积分或每日次数不足`);
        }
        if (shop._currentItem !== item) item.onGoodsItemClick();
        if (shop._currentItem !== item || !shop._canExchange()) throw new Error(`「${name}」当前不可兑换`);

        const receipt = await new Promise((resolve, reject) => {
          const response = protocol.S_2_C_ATHLETICS_EXCHANGE_ITEM;
          const listener = `wly-points-exchange-${crypto.randomUUID()}`;
          const cleanup = () => {
            clearTimeout(timeout);
            conn.off(response, listener);
          };
          const timeout = setTimeout(() => {
            cleanup();
            reject(new Error(`等待第 ${round + 1} 次积分兑换回执超时，请核对积分余额`));
          }, 7000);
          conn.on(response, reply => {
            if (reply.shop_type !== 1) return;
            cleanup();
            resolve(reply);
          }, listener);
          try {
            if (!oneTime) shop._doIntegralExchange();
            else {
              // 选定武将已由 App 设置授权。只执行本次原生兑换方法生成的确认回调。
              const { default: MessageBox, MessageBoxOption } = requireModule('MessageBox');
              const show = MessageBox.Show;
              let confirm;
              MessageBox.Show = option => {
                if (!(option instanceof MessageBoxOption) || typeof option.success !== 'function' ||
                    shop._currentItem !== item || item.resourceCost !== cost || !matches() || confirm) {
                  throw new Error('武将兑换确认信息与选定商品不符');
                }
                confirm = option;
              };
              try { shop._doIntegralExchange(); }
              finally { MessageBox.Show = show; }
              if (!confirm) throw new Error('游戏未生成武将兑换确认');
              confirm.success();
            }
          } catch (error) {
            cleanup();
            reject(error);
          }
        });

        if (!Number.isSafeInteger(receipt.integral) || receipt.integral !== beforeIntegral - cost) {
          throw new Error(`第 ${round + 1} 次积分兑换回执与预期不符`);
        }
        await waitFor(() => shop._currentExchangeTimes === beforeTimes + 1 &&
          shop._currentIntegral === receipt.integral, '兑换结果更新');
        completed++;
        spent += beforeIntegral - receipt.integral;
        awarded += units;
      }
    } catch (error) {
      if (error.name === 'TaskUnavailableError') reason = error.message;
      else operationError = error.message;
    } finally {
      try {
        if (enteredMarket) await returnToCity();
      } catch (error) {
        const returnError = `返回主城失败：${error.message}`;
        operationError = operationError ? `${operationError}；${returnError}` : returnError;
      }
    }

    return { completed, quantity, spent, awarded, reason, error: operationError };
  });
}

export function planRefinementExchange(quantity, used, limit, points, price) {
  if (![quantity, used, limit, points, price].every(Number.isSafeInteger) || quantity < 1 ||
      used < 0 || limit < used || points < 0 || price < 1) {
    throw new Error('无法核实剩余兑换次数或积分');
  }
  const available = limit - used;
  const affordable = Math.max(0, Math.floor((points - 1) / price));
  const count = Math.min(quantity, available, affordable);
  const reason = count === quantity ? undefined : affordable < Math.min(quantity, available)
    ? '积分不足' : `今日剩余 ${available} 次`;
  return { count, reason };
}

export const task = {
  id: 'refinement-stone-exchange', name: '积分兑换', order: 150,
  description: '每轮兑换一种商品，按剩余次数和积分执行。武将可兑换一次，已兑换时自动跳过。',
  options: {
    product: choice('兑换商品', 30, products.map(product => ({
      value: product.id,
      label: `${product.name}${product.type === 7 ? '（武将）' : ` ×${product.units.toLocaleString('zh-CN')}`} · ${product.price.toLocaleString('zh-CN')} 积分`,
      ...(product.type === 7 && { fixedOptions: { quantity: 1 } }),
    }))),
    quantity: integer('兑换次数', 1, 303, 6),
  },
  async run(context, settings) {
    const product = products.find(({ id }) => id === (settings.product ?? 30));
    if (!product) throw new Error('积分兑换商品无效');
    const request = { quantity: product.type === 7 ? 1 : settings.quantity, product };
    const { completed, quantity, spent, awarded, error, reason } = await context.evaluateExpression(
      `(${exchangePoints})(${JSON.stringify(request)}, (${planRefinementExchange}))`, 110000);
    const description = reason ? `（${reason}）` : '';
    return outcome(`${product.name}兑换 ${completed}/${quantity} 次，消耗 ${spent} 积分${description}。`, {
      status: error ? undefined : completed === 0 ? 'skipped' : completed < quantity ? 'partial' : 'completed',
      completed, requested: quantity, error,
      movements: [movement('arenaPoints', 'spent', spent), movement(product.resource ?? product.name, 'earned', awarded)],
      unverified: completed > 0 && !Number.isSafeInteger(awarded) ? [`${product.name}数量`] : [],
    });
  },
};

if (import.meta.main) await runStandalone(task);
