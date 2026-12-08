import { integer, movement, outcome } from '../core/task-kit.mjs';

const maxPopularity = 100;

export const continuousBudget = integer('本轮金币预算', 1, 1000000, 50);

async function levyAction(action, expected, popularityLimit) {
  const req = window.__require;
  const ui = req('UIManager').UIManager.instance;
  const { ViewModule: views } = req('ViewEnum');
  const { StateEnum } = req('GameEnum');
  const conn = req('Connection').default.get();
  const { Protocol } = req('ProtocolBase');
  const role = req('Account').default.get().role;
  const visible = kind => {
    const panel = ui.getView(kind);
    return panel?.node.activeInHierarchy ? panel : undefined;
  };
  const enabled = node => node?.activeInHierarchy && node.getComponent(cc.Button)?.interactable;
  const levyEntry = building => building?._mainCityDialogCfg?.Item?.findIndex(item => /^征\s*收$/.test(item?.label));
  const idle = () => ui._state === StateEnum.NORMAL && ui._loadingInfoAry.length === 0;
  const view = () => {
    const window = visible(views.COMMON_VIEW);
    const tab = window?._menuViewMap?.get(window._defaultId);
    const panel = tab?.getComponents(cc.Component).find(component => typeof component._onForeCollect === 'function');
    if (idle() && !window?._pendingMenuLoads?.size && enabled(window?._closeBtn) && panel?._dataReady &&
        panel.node.activeInHierarchy && enabled(panel.node.getChildByName('btn_force_collect'))) return panel;
  };
  const amount = value => Number.isSafeInteger(value) && value >= 0;
  const timing = { waits: [] };
  const withTiming = value => ({ ...value, timing: { waits: [...timing.waits] } });
  const readState = () => {
    const panel = view();
    const info = panel?._collectionInfo;
    if (!info) return;
    const { forceCollectionNeedCoin: price, popularity, eventNum: eventCount, eventId } = info;
    if (!amount(price) || price === 0 || !amount(role.gold) || !amount(popularity) ||
        !amount(eventCount) || !Array.isArray(eventId) || eventId.length !== eventCount ||
        !eventId.every(id => Number.isSafeInteger(id) && id > 0)) return;
    return { price, gold: role.gold, popularity, eventCount, firstEvent: eventId[0] ?? null };
  };
  async function waitFor(probe, message, timeout) {
    const started = performance.now();
    const deadline = started + timeout;
    let polls = 0;
    while (performance.now() < deadline) {
      polls++;
      if (conn.readyState !== WebSocket.OPEN) throw new Error('强征期间游戏连接已断开');
      const value = probe();
      if (value) {
        timing.waits.push({ label: message, elapsedMs: Math.round(performance.now() - started), polls });
        return value;
      }
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    timing.waits.push({ label: message, elapsedMs: Math.round(performance.now() - started), polls });
    const error = new Error(message);
    if (action === 'open') error.name = 'TaskUnavailableError';
    throw error;
  }
  if (action === 'open') {
    const { BuildEnum } = req('BuildEnum');
    const item = await waitFor(() => visible(views.MAIN_CITY_VIEW)?._buildItemAry?.find(building =>
      building.node.activeInHierarchy && building._castleMapCfg?.type === BuildEnum.MAIN_CITY), '主城建筑加载超时', 25000);
    if (!visible(views.BUILD_LEVEL_UP_VIEW)) item._onTouchEnd({});
    const entry = await waitFor(() => {
      const building = visible(views.BUILD_LEVEL_UP_VIEW);
      const index = levyEntry(building);
      if (building?._castleMapCfg?.type !== BuildEnum.MAIN_CITY || !(index >= 0) || !idle()) return;
      const button = building._funcNode?.getChildByName(`func_btn_${index + 1}`);
      if (enabled(button) && /^征\s*收$/.test(button.getComponentInChildren(cc.Label)?.string ?? '')) return button;
    }, '主城征收入口加载超时', 25000);
    entry.emit('click', entry.getComponent(cc.Button));
    return waitFor(readState, '征收界面或关闭按钮加载超时', 25000);
  }
  if (action === 'close') {
    const window = visible(views.COMMON_VIEW);
    if (window) {
      const close = await waitFor(() => enabled(window._closeBtn) && window._closeBtn, '征收关闭按钮加载超时', 25000);
      close.emit('click', close.getComponent(cc.Button));
      await waitFor(() => !visible(views.COMMON_VIEW) && idle(), '征收界面关闭超时', 25000);
    }
    const building = visible(views.BUILD_LEVEL_UP_VIEW);
    if (building) {
      building.disposeSelf();
      await waitFor(() => !visible(views.BUILD_LEVEL_UP_VIEW) && idle(), '主城建筑界面关闭超时', 25000);
    }
    return;
  }

  const panel = view();
  const before = readState();
  const shouldHandleEvent = state => state.popularity < popularityLimit && state.eventCount > 0;
  if (action === 'event') {
    if (!before || !shouldHandleEvent(before) || before.firstEvent !== expected.firstEvent ||
        before.eventCount !== expected.eventCount || before.popularity !== expected.popularity) {
      throw new Error('征收事件或民心已变化，请核对游戏进度');
    }
    const option = panel.node.getChildByName('event_box')?.getChildByName('select_a');
    if (!enabled(option) || panel._eventId !== before.firstEvent || panel._selectIndex !== 0) {
      throw new Error('无法确认列表首个征收事件的第一项按钮');
    }
    const remaining = panel._collectionInfo.eventId.slice(1);
    const rewards = panel._eventRewards?.[0];
    const goldType = req('TypeEnum').REWARD_GOODS_TYPE.GOLD;
    if (!Array.isArray(rewards) || !rewards.every(reward => amount(reward?.value))) {
      throw new Error('无法核实征收事件第一项的奖励');
    }
    const expectedGold = rewards.filter(reward => reward.costType === goldType).reduce((sum, reward) => sum + reward.value, 0);
    const silver = role.money;
    const listener = 'wly-levy-event-' + crypto.randomUUID();
    let receipt;
    let refreshed;
    conn.on(Protocol.S_2_C_EVENT_SELECT, reply => { receipt ??= reply; }, listener);
    conn.on(Protocol.S_2_C_LOAD_COLLECTION_INFO, reply => { if (receipt) refreshed = reply; }, listener);
    try {
      option.emit('click', option.getComponent(cc.Button));
      await waitFor(() => receipt, '征收事件回执超时，请核对游戏进度', 15000);
      if (receipt.ret !== 0) throw new Error('游戏未接受征收事件选项（结果 ' + receipt.ret + '）');
      const next = await waitFor(() => {
        if (!refreshed || view() !== panel || panel._collectionInfo !== refreshed) return;
        const current = readState();
        if (!current || current.price !== before.price || current.eventCount !== remaining.length ||
            !remaining.every((id, index) => refreshed.eventId[index] === id)) return;
        if (role.gold - before.gold !== expectedGold) return;
        return current;
      }, '征收事件后的民心、事件列表或金币刷新超时，请核对游戏进度', 15000);
      const silverEarned = role.money - silver;
      return withTiming({ next, goldEarned: expectedGold, silver: amount(silverEarned) ? silverEarned : null });
    } finally {
      conn.off(Protocol.S_2_C_EVENT_SELECT, listener);
      conn.off(Protocol.S_2_C_LOAD_COLLECTION_INFO, listener);
    }
  }

  const button = panel?.node.getChildByName('btn_force_collect');
  if (before?.price !== expected || !button?.activeInHierarchy || !button.getComponent(cc.Button)?.interactable) {
    throw new Error('强征价格或按钮状态与预期不符');
  }
  if (before.gold < expected) return { reason: '金币余额不足' };
  await waitFor(() => panel._canTouch !== false, '强征按钮恢复超时', 2000);
  const current = readState();
  if (view() !== panel || current?.price !== expected) throw new Error('强征价格或界面状态与预期不符');
  if (shouldHandleEvent(current)) return { pendingEvent: current };
  const gold = role.gold;
  const silver = role.money;
  if (gold < expected) return { reason: '金币余额不足' };
  const listener = `wly-levy-${crypto.randomUUID()}`;
  let receipt;
  let updated;
  conn.on(Protocol.S_2_C_FORCE_COLLECTION, reply => { receipt ??= reply; }, listener);
  conn.on(Protocol.S_2_C_LOAD_COLLECTION_INFO, reply => { if (receipt) updated = reply; }, listener);
  try {
    button.emit('click', button.getComponent(cc.Button));
    await waitFor(() => receipt, '强征回执超时，请核对游戏进度', 15000);
    if (receipt.forceCost !== expected) throw new Error('强征回执的金币价格与预期不符');
    const result = { spent: receipt.forceCost };
    try {
      result.next = await waitFor(() => view() === panel && updated && panel._collectionInfo === updated &&
        updated.forceCollectionNeedCoin === receipt.nextForceCost && readState(),
      '强征后的价格和事件刷新超时，请核对游戏进度', 12000);
    } catch (error) { result.error = error.message; }
    const silverChange = role.money - silver;
    const goldEarned = role.gold - gold + receipt.forceCost;
    if (amount(silverChange) && (silverChange > 0 || receipt.money === 0)) result.silver = silverChange;
    if (amount(goldEarned) && (goldEarned > 0 || role.gold < gold)) result.goldEarned = goldEarned;
    return withTiming(result);
  } finally {
    conn.off(Protocol.S_2_C_FORCE_COLLECTION, listener);
    conn.off(Protocol.S_2_C_LOAD_COLLECTION_INFO, listener);
  }
}

export async function playForceLevy({ stopPrice, budget }, game, { progress = () => {}, signal } = {}) {
  let completed = 0;
  let spent = 0;
  let silver = 0;
  let goldEarned = 0;
  let events = 0;
  let startPopularity;
  let endPopularity;
  let error;
  const unverified = new Set();
  const amount = value => Number.isSafeInteger(value) && value >= 0;
  let reason;
  try {
    let state = await game.open();
    startPopularity = state?.popularity;
    for (;;) {
      if (amount(state?.popularity)) endPopularity = state.popularity;
      if (signal?.aborted) { reason = '已停止'; break; }
      const { price, gold, popularity, eventCount } = state ?? {};
      if (!Number.isSafeInteger(price) || price < 1 || !amount(gold) || !amount(popularity) || !amount(eventCount)) {
        throw new Error('强征价格、金币、民心或事件状态与预期不符');
      }
      if (popularity < maxPopularity && eventCount > 0) {
        progress('强征 · 民心 ' + popularity + '/' + maxPopularity + '，优先处理征收事件（剩余 ' + eventCount + ' 个）');
        const eventStarted = performance.now();
        const event = await game.selectEvent(state);
        const waitMs = event.timing?.waits?.reduce((sum, item) => sum + item.elapsedMs, 0) ?? 0;
        const polls = event.timing?.waits?.reduce((sum, item) => sum + item.polls, 0) ?? 0;
        progress(`强征 · 事件操作往返 ${Math.round(performance.now() - eventStarted)} ms · 回执/状态刷新等待 ${waitMs} ms · 本地轮询 ${polls} 次（30 ms间隔）`);
        if (event.next?.eventCount !== eventCount - 1 || !amount(event.next?.popularity)) {
          throw new Error('征收事件处理后的次数或民心与预期不符');
        }
        events++;
        if (amount(event.goldEarned)) goldEarned += event.goldEarned;
        else unverified.add('部分征收事件金币收入');
        if (amount(event.silver)) silver += event.silver;
        else unverified.add('部分征收事件银币收入');
        state = event.next;
        continue;
      }
      if (spent === budget) { reason = '已用完本轮 ' + budget + ' 金币预算'; break; }
      if (budget === undefined && price >= stopPrice) { reason = `下一次 ${price} 金币，已达单次停止价 ${stopPrice} 金币`; break; }
      if (budget !== undefined && price > budget - spent) { reason = `下一次 ${price} 金币，预算剩余 ${budget - spent} 金币`; break; }
      if (price > gold) { reason = '金币余额不足'; break; }
      progress(`强征 · 已完成 ${completed} 次，已花费 ${spent} 金币，下一次 ${price} 金币`);
      const collectStarted = performance.now();
      const reply = await game.collect(price);
      const waitMs = reply.timing?.waits?.reduce((sum, item) => sum + item.elapsedMs, 0) ?? 0;
      const polls = reply.timing?.waits?.reduce((sum, item) => sum + item.polls, 0) ?? 0;
      progress(`强征 · 单次操作往返 ${Math.round(performance.now() - collectStarted)} ms · 回执/状态刷新等待 ${waitMs} ms · 本地轮询 ${polls} 次（30 ms间隔）`);
      if (reply.pendingEvent) { state = reply.pendingEvent; continue; }
      if (reply.reason) { reason = reply.reason; break; }
      if (reply.spent !== price) throw new Error('强征回执的金币价格与预期不符');
      spent += reply.spent;
      completed++;
      if (amount(reply.silver)) silver += reply.silver;
      else unverified.add('部分强征银币收入');
      if (amount(reply.goldEarned)) goldEarned += reply.goldEarned;
      else unverified.add('部分强征金币收入');
      if (reply.error) throw new Error(reply.error);
      state = reply.next;
    }
  } catch (failure) {
    if (failure.name === 'TaskUnavailableError') reason = failure.message;
    else error = failure.message;
  }
  const details = [];
  if (amount(startPopularity) && amount(endPopularity)) {
    details.push('处理征收事件 ' + events + ' 个 · 民心 ' + startPopularity + ' → ' + endPopularity + '/' + maxPopularity);
  }
  if (reason) details.push(reason);
  return {
    ...outcome(!error && !completed && !events && reason ? `强征已跳过：${reason}。` : `强征 ${completed} 次，已确认花费 ${spent} 金币。`, {
      status: error ? (completed || events ? 'partial' : 'failed') : (completed || events ? 'completed' : 'skipped'),
      completed, error, details, unverified: [...unverified],
      movements: [movement('gold', 'spent', spent), movement('silver', 'earned', silver), movement('gold', 'earned', goldEarned)],
    }),
    fatal: Boolean(error),
  };
}

export const task = {
  id: 'force-levy', name: '强征', order: 75, defaultChecked: true, maySpendGold: true, stopAfterAction: '当前强征结算后停止。',
  description: '民心未满时优先处理征收事件，每次选择第一项。下一次强征价格达到设定值就结束日常强征。',
  options: { stopPrice: integer('单次停止价格（金币）', 2, 50, 20) },
  continuousBudget,
  async run(context, settings, progress, signal) {
    const result = await playForceLevy(settings, {
      open: () => context.evaluate(levyAction, ['open', null, maxPopularity], 82000),
      selectEvent: state => context.evaluate(levyAction, ['event', state, maxPopularity], 34000),
      collect: price => context.evaluate(levyAction, ['collect', price, maxPopularity], 34000),
    }, { progress, signal });
    if (!result.fatal) {
      try { await context.evaluate(levyAction, ['close'], 82000); }
      catch (error) {
        result.status = result.completed ? 'partial' : 'failed';
        result.error = `强征后返回主城失败：${error.message}`;
        result.goldAccountingComplete = true;
        result.fatal = true;
      }
    }
    return result;
  },
};
