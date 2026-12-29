import { outcome, runStandalone, integer, movement, withCityRecovery } from '../core/task-kit.mjs';

export function planAncientRounds({ free, left, purchased, buyLeft }, { maxRounds, buyRounds }) {
  const freeRounds = Math.min(free, maxRounds ?? free);
  if (!buyRounds || !Number.isSafeInteger(purchased) || purchased < 0 || !Number.isSafeInteger(buyLeft)) return { buy: 0, rounds: freeRounds };
  const buy = Math.min(buyLeft, Math.max(0, buyRounds - purchased));
  const paidLeft = Math.min(left - free, buyRounds - buy);
  return { buy, rounds: freeRounds + paidLeft + buy };
}

export function readAncientAttempts(enterData, remaining, buyLeft, vip) {
  const isCount = value => Number.isSafeInteger(value) && value >= 0;
  const used = enterData?.used_times;
  const purchased = enterData?.extra_times;
  if (!isCount(used) || !isCount(vip)) throw new Error('无法核实古城的免费次数');
  const freeLimit = vip >= 14 ? 6 : vip >= 12 ? 5 : vip >= 5 ? 4 : 3;
  const freeLeft = Math.max(0, freeLimit - used);
  if (!isCount(purchased)) {
    const free = isCount(remaining) ? Math.min(remaining, freeLeft) : freeLeft;
    return { used, purchased: undefined, left: free, free, buyLeft: 0 };
  }
  if (!isCount(remaining)) throw new Error('无法核实古城的剩余次数');
  return { used, purchased, left: remaining, free: Math.min(remaining, freeLeft), buyLeft };
}

async function sweepAncientCity(settings, plan, readCounts) {
  const requireModule = window.__require;
  if (typeof requireModule !== 'function') throw new Error('请先进入游戏主城');
  const account = requireModule('Account').default.get();
  const conn = requireModule('Connection').default.get();
  if (!account.role || !/^\d+$/.test(String(account.serverId)) || Number(account.serverId) <= 0 ||
      conn.readyState !== WebSocket.OPEN) {
    throw new Error('请先登录区服并确认游戏连接在线');
  }

  const ui = requireModule('UIManager').UIManager.instance;
  const { ViewModule: views } = requireModule('ViewEnum');
  const ancient = requireModule('AncientCity').AncientCity.instance;
  const { Protocol } = requireModule('ProtocolBase');
  const role = account.role;
  const visible = type => {
    const view = ui.getView(type);
    return view?.node.activeInHierarchy ? view : undefined;
  };

  async function waitFor(check, label, canSkip = false) {
    const deadline = performance.now() + 15000;
    while (performance.now() < deadline) {
      if (conn.readyState !== WebSocket.OPEN) throw new Error('游戏连接已断开');
      const result = check();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const error = new Error(`${label}超时`);
    if (canSkip) error.name = 'TaskUnavailableError';
    throw error;
  }

  function readAttempts() {
    return readCounts(ancient.enterData, ancient.leftTimes, ancient.leftBuyTimes, role.charInfo.vip_level);
  }

  async function buyAttempt(before, record) {
    const { default: MessageBox, MessageBoxOption } = requireModule('MessageBox');
    const { ConsumeTipEnum } = requireModule('ConsumeTipEnum');
    const tip = ConsumeTipEnum.ANCIENT_CITY_1;
    const cost = ancient.buyTimesCost;
    const gold = role.gold;
    if (!Number.isSafeInteger(cost) || cost <= 0 || !Number.isSafeInteger(gold) || before.buyLeft < 1 || visible(views.MESSAGE_BOX_VIEW)) {
      throw new Error('古城购买价格或状态与预期不符');
    }
    if (gold < cost) return false;
    const autoConfirm = role.tipSetting.getResult(tip) === true;
    const listener = 'wly-ancient-buy-' + crypto.randomUUID();
    let receipt;
    conn.on(Protocol.S_2_C_ANCIENT_CITY_BUY_TIMES, reply => { receipt = reply; }, listener);
    try {
      const show = MessageBox.Show;
      let checked = false;
      MessageBox.Show = function (option, ...args) {
        if (!(option instanceof MessageBoxOption) || option.consumeTip !== tip || option.cost !== cost) {
          throw new Error('古城购买确认的价格与预期不符');
        }
        checked = true;
        return show.call(this, option, ...args);
      };
      try { ancient.buyExploreTime(); }
      finally { MessageBox.Show = show; }
      if (!checked) throw new Error('无法核实古城购买的确认框');
      if (!autoConfirm) {
        const dialog = await waitFor(() => {
          const box = visible(views.MESSAGE_BOX_VIEW);
          return box?._consumeTipValue === tip && box;
        }, '古城购买确认框');
        if (readAttempts().purchased !== before.purchased || role.gold !== gold) throw new Error('古城购买前次数或金币状态与预期不符');
        dialog._onBtnConfirmClick();
      }
      await waitFor(() => receipt, '古城购买回执');
      if (receipt.extra_times !== before.purchased + 1) throw new Error('古城已购次数与预期不符');
      await waitFor(() => role.gold === gold - cost, '古城购买金币扣款');
      record(cost);
      await waitFor(() => {
        const current = readAttempts();
        return current.purchased === receipt.extra_times && current.left === before.left + 1 && current.used === before.used && !visible(views.MESSAGE_BOX_VIEW);
      }, '古城购买后的剩余次数刷新');
      return true;
    } finally { conn.off(Protocol.S_2_C_ANCIENT_CITY_BUY_TIMES, listener); }
  }

  return navigator.locks.request('wly-ancient-city', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('已有古城探秘脚本在运行');
    if ([views.ANCIENT_CITY_ONEKEY_REWARD, views.ANCIENT_CITY_ONEKEY,
      views.ANCIENT_CITY_SWEEP, views.ANCIENT_CITY_EXPLORE].some(visible)) {
      throw new Error('古城已有扫荡或探索界面，请先处理当前进度');
    }

    let fresh;
    let cityView;
    const entryListener = 'wly-ancient-enter-' + crypto.randomUUID();
    conn.on(Protocol.S_2_C_ANCIENT_CITY_ENTER, reply => { fresh = reply; }, entryListener);
    try {
      if (!visible(views.ANCIENT_CITY)) {
        const dailyView = views.DAILY_ACTIVITY_VIEW;
        if (!visible(dailyView)) {
          const menu = visible(views.MENU_VIEW)?.node;
          const top = menu?.getChildByName('right_top_bar_ui');
          const grid = top?.getChildByName('topMenuMask')?.getChildByName('gridLayout');
          const button = grid?.getChildByName('btnDaily');
          if (!visible(views.MAIN_CITY_VIEW) || !button?.activeInHierarchy) return { needsMainCity: true };
          const handler = top.getComponents(cc.Component).find(component =>
            component._gridLayout === grid && typeof component._onGridBtnClick === 'function');
          if (!handler) throw new Error('无法找到日常按钮的点击处理');
          handler._onGridBtnClick({ node: button });
        }
        const DailyItem = requireModule('DailyActivityItemView').default;
        const item = await waitFor(() => visible(dailyView)?.node.getComponentsInChildren(DailyItem)
          .find(candidate => candidate.node.activeInHierarchy && candidate._config?.prefab === views.ANCIENT_CITY),
        '查找日常里的古城探秘', true);
        if (account.role.level < item._config.openLevel) throw Object.assign(new Error('当前角色尚未解锁古城探秘'), { name: 'TaskUnavailableError' });
        item._goPage();
      } else ancient.msg.enterReq();

      cityView = await waitFor(() => {
        const view = visible(views.ANCIENT_CITY);
        return view?._isFirst && view._passItems?.length && fresh && ancient.enterData === fresh && view;
      }, '加载古城和服务器次数', true);
    } finally { conn.off(Protocol.S_2_C_ANCIENT_CITY_ENTER, entryListener); }

    async function leaveAncientCity() {
      cityView._head.onCloseClick();
      const daily = await waitFor(() => !visible(views.ANCIENT_CITY) && visible(views.DAILY_ACTIVITY_VIEW),
        '退出古城');
      daily._close();
      await waitFor(() => !visible(views.DAILY_ACTIVITY_VIEW) && visible(views.MAIN_CITY_VIEW), '返回主城');
    }

    const initial = readAttempts();
    const target = plan(initial, settings);
    const purchase = { purchased: initial.purchased, buyLeft: initial.buyLeft };
    const unverifiedPurchase = settings.buyRounds && !Number.isSafeInteger(initial.purchased);
    if (!target.rounds) {
      await leaveAncientCity();
      const reason = unverifiedPurchase ? '无法核实当天已购次数，且没有剩余免费次数。'
        : settings.buyRounds ? '没有符合本轮设置的剩余扫荡次数。' : '暂无剩余免费次数。';
      return { completed: 0, planned: 0, reason, purchase };
    }
    if (account.role.level < 200 && account.role.vipLevel < 6) {
      throw Object.assign(new Error('连续扫荡需要角色 200 级或 VIP 6'), { name: 'TaskUnavailableError' });
    }

    const PassItem = requireModule('AncientCityPassItem').default;
    const cityData = requireModule('StaticData').default.instance.ancientCity;
    const candidates = cityView._passItems.flatMap(node => {
      const item = node.getComponentInChildren(PassItem);
      if (!item?.canClick() || !(ancient.getCityInfo(item.ident)?.layer >= 6)) return [];
      const config = cityData.getItemById(item.ident);
      const level = Number(config?.level);
      if (!config?.name || !Number.isSafeInteger(level) || level <= 0) throw new Error('无法核实可扫荡古城的等级');
      return [{ item, node, name: config.name, level }];
    });
    candidates.sort((a, b) => b.level - a.level || b.item.ident - a.item.ident);
    const selected = candidates[0];
    if (!selected) throw Object.assign(new Error('当前没有可连续扫荡的古城'), { name: 'TaskUnavailableError' });

    const { item, node, name, level } = selected;
    const page = cityView._pageView.getPages().indexOf(node.parent);
    if (page >= 0) cityView._toPage(page, 0);
    cityView.onPassCityClick(item.ident);
    if (ancient.curCityId !== item.ident || !item.isExploreShow()) throw new Error(`无法选中「${name}」`);
    item.onOneKeyExploreClick();
    const setup = await waitFor(() => visible(views.ANCIENT_CITY_ONEKEY), '加载连续扫荡', true);
    const current = readAttempts();
    if (current.used !== initial.used || current.purchased !== initial.purchased || current.left !== initial.left) {
      throw new Error('古城次数已变化，请重新运行');
    }

    let completed = 0;
    let bought = 0;
    let spent = 0;
    let planned = target.rounds;
    let reason = unverifiedPurchase ? '无法核实当天已购次数，本轮只使用免费次数。' : undefined;
    try {
      for (let i = 0; i < target.buy; i++) {
        const accepted = await buyAttempt(readAttempts(), cost => {
          bought++;
          spent += cost;
          purchase.purchased++;
          purchase.buyLeft--;
        });
        if (!accepted) { reason = '金币不足，按现有次数扫荡。'; break; }
      }
      const before = readAttempts();
      planned = Math.min(target.rounds - target.buy + bought, before.left);
      if (!planned) {
        setup.disposeSelf();
        await waitFor(() => !visible(views.ANCIENT_CITY_ONEKEY), '关闭扫荡设置');
        await leaveAncientCity();
        return { completed, name, level, planned, bought, spent, reason, purchase };
      }
      const { default: SweepConfig, SilkStrategy } = requireModule('AncientCityOneKeyConfig');
      const config = new SweepConfig();
      config.times = planned;
      if (config.buy.size !== 0 || config.silk !== SilkStrategy.NEVER) throw new Error('无法核实扫荡的消费设置');
      ui.show(views.ANCIENT_CITY_ONEKEY_REWARD, null, null, config);
      setup.disposeSelf();
      const reward = await waitFor(() => visible(views.ANCIENT_CITY_ONEKEY_REWARD), '启动连续扫荡');

      let deadline = performance.now() + 120000;
      for (;;) {
        if (conn.readyState !== WebSocket.OPEN) throw new Error('扫荡期间游戏连接已断开，请核对剩余次数');
        if (visible(views.ANCIENT_CITY_ONEKEY_REWARD) !== reward) throw new Error('扫荡结果界面已关闭，请核对剩余次数');
        if (reward._doneTimes > completed) {
          completed = reward._doneTimes;
          deadline = performance.now() + 120000;
        }
        if (reward._takeReward?.node.activeInHierarchy && reward._stopSweep?.node.active === false) break;
        if (performance.now() >= deadline) throw new Error(`扫荡进度超时，已确认 ${completed}/${planned} 次，请核对游戏进度`);
        await new Promise(resolve => setTimeout(resolve, 250));
      }

      const after = readAttempts();
      if (completed !== planned || after.used - before.used !== completed ||
          after.purchased !== before.purchased || after.left !== before.left - completed) {
        throw new Error(`扫荡已停在 ${completed}/${planned} 次，剩余 ${after.left} 次，请核对游戏进度`);
      }
      // The client merges equal drops in the reward panel before applying the city multiplier.
      const rewards = [];
      let incomplete = false;
      try {
        const RewardItem = requireModule('Rewarditem').default;
        const data = requireModule('StaticDataUtil').default;
        const rate = ancient.rate || 1;
        for (const node of reward._rewardLayout.node.children) {
          const item = node.getComponent(RewardItem);
          const resource = data.getCostInfo(item.data.cost_type, item.data.id)?.name;
          const amount = item.showNum * rate;
          if (resource && Number.isSafeInteger(amount) && amount > 0) rewards.push({ resource, amount });
          else incomplete = true;
        }
      } catch {
        // A changed reward layout must not prevent closing a completed sweep.
        incomplete = true;
      }
      reward.onTakeRewardClick();
      await waitFor(() => !visible(views.ANCIENT_CITY_ONEKEY_REWARD), '关闭扫荡结果');
      await leaveAncientCity();
      return { completed, name, level, planned, bought, spent, reason, purchase, rewards, incomplete };
    } catch (error) {
      return { completed, name, level, planned, bought, spent, reason, purchase, error: error.message };
    }
  });
}

export const task = {
  id: 'ancient-city', name: '古城探秘', order: 140,
  maySpendGold: true,
  description: '自动选择等级最高的可连续扫荡古城，并记录名称和等级。购买次数留空只扫免费次数。设置后按当天已购次数补差，重新登录也会核对。已购次数无法核实时只扫免费次数。',
  options: {
    maxRounds: integer('免费扫荡上限', 1, 99, null, true),
    buyRounds: { ...integer('每日购买次数', 1, 99, null, true), placeholder: '不购买', emptyHint: '留空时只扫免费次数' },
  },
  async run(context, settings, progress = () => {}) {
    const expression = '(' + sweepAncientCity + ')(' + JSON.stringify(settings) + ', ' + planAncientRounds + ', ' + readAncientAttempts + ')';
    const result = await withCityRecovery(context, () => context.evaluateExpression(expression, 1200000));
    const { completed, name, level, planned, bought = 0, spent = 0, reason, purchase, error } = result;
    const city = name ? '「' + name + '」（' + level + ' 级）' : undefined;
    if (city) progress('古城探秘 · 已选择' + city);
    let purchaseLog;
    if (settings.buyRounds && Number.isSafeInteger(purchase?.purchased)) {
      const stops = [purchase.purchased >= settings.buyRounds && '已达到目标', purchase.buyLeft === 0 && '已达购买上限'];
      purchaseLog = ['每日购买设置 ' + settings.buyRounds + ' 次', '今日已购 ' + purchase.purchased + ' 次', ...stops]
        .filter(Boolean).join(' · ');
      progress('古城探秘 · ' + purchaseLog);
    }
    return {
      ...outcome(city ? city + '确认扫荡 ' + completed + '/' + planned + ' 次。' : reason ?? '暂无剩余免费次数。', {
        status: error ? (completed || bought ? 'partial' : 'failed') : completed ? 'completed' : 'skipped',
        completed, requested: planned, error,
        details: [city && '选择古城 · ' + city, bought > 0 && '购买 ' + bought + ' 次 · 花费 ' + spent + ' 金币', purchaseLog, reason].filter(Boolean),
        unverified: completed && (result.incomplete || !result.rewards?.length) ? ['扫荡奖励明细不完整'] : [],
        movements: [movement('gold', 'spent', spent),
          ...(result.rewards ?? []).map(item => movement(item.resource, 'earned', item.amount))],
      }),
      fatal: Boolean(error),
    };
  },
};

if (import.meta.main) await runStandalone(task);
