import { movement, outcome } from '../core/task-kit.mjs';

async function shakeFreeDraws() {
  const req = window.__require;
  const ui = req('UIManager').UIManager.instance;
  const views = req('ViewEnum').ViewModule;
  const type = req('TypeEnum').REWARD_GOODS_TYPE;
  const conn = req('Connection').default.get();
  const { Protocol } = req('ProtocolBase');
  const role = req('Account').default.get().role;
  const name = `wly-shake-${crypto.randomUUID()}`;
  const watched = [];
  const listen = (id, fn) => { conn.on(id, fn, name); watched.push(id); };
  const visible = id => {
    const view = ui.getView(id);
    return view?.node.activeInHierarchy ? view : undefined;
  };
  async function waitFor(probe, label, canSkip = false) {
    const deadline = performance.now() + 25000;
    while (performance.now() < deadline) {
      if (conn.readyState !== WebSocket.OPEN) throw new Error('摇摇乐期间游戏连接已断开');
      const value = probe();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    const error = new Error(`${label}超时`);
    if (canSkip) error.name = 'TaskUnavailableError';
    throw error;
  }
  const entrance = visible(views.MENU_VIEW)?.node.getChildByName('right_top_bar_ui');
  const grid = entrance?.getChildByName('topMenuMask')?.getChildByName('gridLayout');
  const button = grid?.getChildByName('btnYaoyaole');
  if (!button?.activeInHierarchy) {
    const cached = role.yaoyaoleInfo;
    if (Number.isSafeInteger(cached?.free_times) && cached.free_times > 0 &&
        Number.isSafeInteger(cached.times) && cached.times >= cached.free_times) return { requested: 0 };
    return { requested: 0, reason: '未找到摇摇乐入口，已跳过。' };
  }
  const handler = entrance.getComponents(cc.Component).find(component => component._gridLayout === grid && typeof component._onGridBtnClick === 'function');
  if (!handler) throw new Error('摇摇乐入口状态与预期不符');
  const resources = new Map([
    [type.COIN, 'silver'], [type.GOLD, 'gold'], [type.FOOD, 'food'], [type.SOULWILL, 'soul'],
    [type.MILITARY, 'merit'], [type.ORDERS, 'militaryOrder'], [type.ORANGE_JADE, 'orangeJade'],
    [type.PURPLE_JADE, '紫色龙玉'], [type.ARMYSOUL, '功绩'], [type.EXPLOIT, '军勋'],
    [type.EW_STONE, 'refinementStone'], [type.ARENA_INTEGRAL, 'arenaPoints'],
  ].filter(([id]) => Number.isSafeInteger(id)));
  let info;
  let rejected = 0;
  let started = false;
  let requested = 0;
  const receipts = [];
  try {
    listen(Protocol.S_2_C_LOAD_ACTIVITY_SHAKE_INFO, value => { info = value; });
    handler._onGridBtnClick({ node: button });
    const pane = await waitFor(() => {
      const view = visible(views.ACTIVITY_YAOYOALE);
      return info && view?._yaoyaoleInfo === info && view._btnOneKeyYao && view;
    }, '摇摇乐界面加载', true);
    const { free_times: limit, times } = info;
    if (!Number.isSafeInteger(limit) || limit < 0 || limit > 3 || !Number.isSafeInteger(times) || times < 0) {
      throw new Error('摇摇乐免费次数与预期不符');
    }
    requested = Math.max(0, limit - times);
    if (!requested) return { requested };
    pane._btnOneKeyYao.emit('click', pane._btnOneKeyYao.getComponent(cc.Button));
    if (!pane._oneKeyNode?.activeInHierarchy || !pane._btnSure?.activeInHierarchy ||
        Number(pane._ebNum?.string) !== requested || pane._getTotalCost(requested) !== 0) {
      throw new Error('一键摇奖确认次数或价格与预期不符');
    }
    const gold = role.gold;
    listen(Protocol.S_2_C_ACTIVITY_SHAKE, reply => {
      const rewards = [];
      let unknown = false;
      for (const [kind, quantity] of [[reply.cost_type1, reply.value1], [reply.cost_type2, reply.value2]]) {
        if (kind === type.EMPTY) continue;
        let resource = resources.get(kind);
        let units = quantity;
        if (!resource) {
          try {
            const info = req('StaticDataUtil').default.getCostInfo(kind, quantity);
            resource = info.name;
            units = Number.isSafeInteger(info.num) ? info.num : null;
          } catch { unknown = true; }
        }
        const amount = units * reply.rate;
        if (resource && Number.isSafeInteger(units) && Number.isSafeInteger(amount) && amount >= 0 && Number.isSafeInteger(reply.rate) && reply.rate > 0) rewards.push({ resource, amount });
        else unknown = true;
      }
      receipts.push({ rewards, unknown });
    });
    listen(Protocol.S_2_C_SHAKE_FAILED, () => { rejected++; });
    started = true;
    pane._btnSure.emit('click', pane._btnSure.getComponent(cc.Button));
    await waitFor(() => receipts.length + rejected >= requested, '摇摇乐回执');
    const earned = receipts.flatMap(item => item.rewards).filter(item => item.resource === 'gold').reduce((sum, item) => sum + item.amount, 0);
    if (receipts.length + rejected !== requested || (visible(views.ACTIVITY_YAOYOALE) === pane && info.times !== times + receipts.length) || role.gold !== gold + earned) {
      throw new Error('摇摇乐回执或金币与预期不符');
    }
    return { requested, receipts, rejected };
  } catch (error) {
    if (!started) throw error;
    return { requested, receipts, error: error.message };
  } finally {
    for (const id of watched) conn.off(id, name);
    const panel = visible(views.ACTIVITY_YAOYOALE);
    if (panel) ui.hide(views.ACTIVITY_YAOYOALE);
  }
}

export function shakeOutcome({ requested, receipts = [], rejected = 0, reason, error }) {
  if (!requested && !error) return outcome(reason ?? '摇摇乐免费次数已用完。', { status: 'skipped', completed: 0, requested });
  const completed = Math.min(requested, receipts.length);
  const rewards = new Map();
  for (const { rewards: items } of receipts.slice(0, completed)) {
    for (const { resource, amount } of items) rewards.set(resource, (rewards.get(resource) ?? 0) + amount);
  }
  return {
    ...outcome(`摇摇乐完成 ${completed}/${requested} 次。`, {
      completed, requested, error,
      status: error || rejected ? (completed ? 'partial' : 'failed') : 'completed',
      details: rejected ? [`游戏拒绝 ${rejected} 次摇奖。`] : undefined,
      movements: [...rewards].map(([resource, amount]) => movement(resource, 'earned', amount)),
      unverified: receipts.some(item => item.unknown) ? ['部分摇奖道具的数量'] : [],
    }),
    fatal: Boolean(error),
  };
}

export const task = {
  id: 'shake-lottery', name: '摇摇乐', order: 167, defaultChecked: true,
  async run(context) { return shakeOutcome(await context.evaluate(shakeFreeDraws, [], 55500)); },
};
