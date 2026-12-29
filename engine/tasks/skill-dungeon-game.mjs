// This function runs in the existing game tab through the shared task context.
async function skillAction({ action, catalog, target, expected, expectedState, price }) {
  const requireModule = window.__require;
  const { ViewModule: views } = requireModule('ViewEnum');
  const ui = requireModule('UIManager').UIManager.instance;
  const conn = requireModule('Connection').default.get();
  const role = requireModule('Account').default.get().role;
  const { Protocol } = requireModule('ProtocolBase');
  const { CampaignTypeEnum } = requireModule('CampaignEnum');
  const { REWARD_GOODS_TYPE } = requireModule('TypeEnum');
  const visible = type => {
    const view = ui.getView(type);
    return view?.node.activeInHierarchy ? view : undefined;
  };
  const nap = () => new Promise(resolve => setTimeout(resolve, 30));
  const waitMetrics = { waits: [] };
  const withMetrics = result => ({ ...result, timing: { waits: [...waitMetrics.waits] } });
  async function waitFor(check, label, timeout = 9000) {
    const started = performance.now();
    const deadline = started + timeout;
    let polls = 0;
    while (performance.now() < deadline) {
      polls++;
      if (conn.readyState !== WebSocket.OPEN) throw new Error('技能本执行期间游戏连接已断开');
      const result = check();
      if (result) {
        waitMetrics.waits.push({ label, elapsedMs: Math.round(performance.now() - started), polls });
        return result;
      }
      await nap();
    }
    waitMetrics.waits.push({ label, elapsedMs: Math.round(performance.now() - started), polls });
    if (label) throw new Error(`${label}超时`);
  }
  const bookId = npc => npc?.Reward?.find(reward => reward.costType === REWARD_GOODS_TYPE.SKILL_CARD)?.value;
  const currentMap = () => visible(views.CAMPAIGN_VIEW);
  if (action === 'open') {
    const entrance = role.level >= 170 && await waitFor(() => {
      const menu = visible(views.MENU_VIEW)?.node;
      const top = menu?.getChildByName('right_top_bar_ui');
      const grid = top?.getChildByName('topMenuMask')?.getChildByName('gridLayout');
      const button = grid?.getChildByName('btnSkillCopy');
      if (!button?.activeInHierarchy) return;
      const handler = top.getComponents(cc.Component).find(component =>
        component._gridLayout === grid && typeof component._onGridBtnClick === 'function');
      if (Number.isSafeInteger(handler?._skillCopyId)) return { button, handler };
    }, undefined, 12000);
    if (!entrance) return { reason: '当前角色未解锁技能本或活动未开放。' };
    const { button, handler } = entrance;
    const instanceId = handler._skillCopyId;
    const entryListener = 'wly-skill-entry-' + crypto.randomUUID();
    let entryReceipt;
    conn.on(Protocol.S_2_C_ACTIVITY_INSTANCE_INFO, reply => {
      if (reply.instance_id === instanceId) entryReceipt = reply;
    }, entryListener);
    let map;
    try {
      handler._onGridBtnClick({ node: button });
      map = await waitFor(() => {
        const view = currentMap();
        return entryReceipt && role.campaign.curPassNpcAry === entryReceipt.npc_id_ary &&
          view?._curId === instanceId && view._template?.campaign_data?.Object && view._npcNodeMap?.size && view;
      });
    } finally { conn.off(Protocol.S_2_C_ACTIVITY_INSTANCE_INFO, entryListener); }
    if (!map) return { reason: '技能本地图加载超时，已跳过。' };
    if (map._template.type !== CampaignTypeEnum.SKILL_ACTIVITY) throw new Error('打开的地图与技能本不符');
    const npcs = Object.values(map._template.campaign_data.Object);
    const ordered = [];
    const visited = new Set([0]);
    while (ordered.length < npcs.length) {
      const npc = npcs.find(candidate => !visited.has(candidate.ident) && visited.has(candidate.premiseObjectId));
      if (!npc || !Number.isSafeInteger(npc.ident)) throw new Error('无法核实技能本地图顺序');
      visited.add(npc.ident);
      ordered.push(npc);
    }
    const books = ordered.flatMap(npc => {
      const id = bookId(npc);
      return catalog.includes(id) && npc.qtyLimit === 3 ? [{ id, npcId: npc.ident, instanceId }] : [];
    });
    if (new Set(books.map(book => book.id)).size !== books.length) throw new Error('技能本的书籍与 NPC 对应关系不唯一');
    return { books };
  }

  if (action === 'buyOrder') {
    const { Formula } = requireModule('Formula');
    const logic = requireModule('CommonLogic').CommonLogic.instance;
    const purchasesBefore = role.charInfo.buy_military_times;
    const ordersBefore = role.militaryOrder;
    const goldBefore = role.gold;
    if (ordersBefore !== expectedState.orders || goldBefore !== expectedState.gold) {
      throw new Error('军令或金币余额已变化，请核对游戏进度');
    }
    const cost = Math.floor(Formula.getBuyOrderCost(purchasesBefore) * role.getDiscountById(0));
    if (![purchasesBefore, ordersBefore, goldBefore, cost].every(Number.isSafeInteger) ||
        purchasesBefore < 0 || ordersBefore < 0 || goldBefore < cost || cost < 0) {
      return { reason: goldBefore < cost ? '金币不足，无法购买军令' : '无法核实军令购买次数或金币' };
    }
    if (!logic.checkOrder()) return { reason: '军令购买次数已达上限或游戏当前不允许购买' };
    const response = Protocol.S_2_C_BUY_MILITYORDER_RES;
    const listener = 'wly-skill-buy-order-' + crypto.randomUUID();
    let receipt;
    let timeoutId;
    const received = new Promise(resolve => conn.on(response, reply => { receipt = reply; resolve(reply); }, listener));
    const timeout = new Promise((_, reject) => { timeoutId = setTimeout(() => reject(new Error('等待购买军令回执超时')), 5500); });
    const purchaseStarted = performance.now();
    try {
      logic._buyorderCallBck = undefined;
      logic._buyOrder();
      await Promise.race([received, timeout]);
    } finally { clearTimeout(timeoutId); conn.off(response, listener); }
    if (receipt?.result !== 0) throw new Error('游戏拒绝购买军令，回执状态无效');
    await waitFor(() => role.charInfo.buy_military_times === purchasesBefore + 1 &&
      role.militaryOrder > ordersBefore && role.gold === goldBefore - cost, '军令购买次数、数量与金币扣款');
    const state = { ...expectedState, orders: role.militaryOrder, gold: role.gold };
    return withMetrics({ state, spent: goldBefore - role.gold, gained: role.militaryOrder - ordersBefore,
      clientMs: performance.now() - purchaseStarted });
  }
  const { id, npcId, instanceId } = target;
  const map = currentMap();
  const npc = map?._template?.campaign_data?.Object?.[npcId];
  if (map?._curId !== instanceId || map._template.type !== CampaignTypeEnum.SKILL_ACTIVITY ||
      npc?.qtyLimit !== 3 || bookId(npc) !== id) throw new Error('技能本地图或 NPC 状态与预期不符');
  const pane = () => visible(views.PRE_FIGHT_VIEW);
  const matches = reply => reply?.instance_id === instanceId && reply?.npc_id === npcId;
  function state(reply) {
    const left = reply.counts;
    const resets = reply.force_couts;
    const vip = role.charInfo.vip_level;
    if (!Number.isSafeInteger(left) || left < 0 || left > 3 ||
        ![resets, vip, role.gold, role.militaryOrder].every(value => Number.isSafeInteger(value) && value >= 0)) {
      throw new Error('无法核实技能本剩余次数、金币或军令');
    }
    return { left, resets, maxReset: vip + 1, gold: role.gold, orders: role.militaryOrder };
  }
  if (action === 'select') {
    const previous = pane();
    if (previous) {
      // The views share the same protocol-listener key. Closing is deferred until the next frame.
      const listenerKey = previous.name + previous._onInstanceNpcInfo.name;
      ui.hide(views.PRE_FIGHT_VIEW);
      await waitFor(() => !pane() && !conn._protocolCBs.get(Protocol.S_2_C_INSTANCE_NPCINFO)?.has(listenerKey),
        '关闭上一个技能本详情');
    }
    // The local campaign pass list may be stale; trust the NPC detail response below.
    const node = await waitFor(() => {
      if (currentMap() !== map) throw new Error('技能本地图状态与预期不符');
      const candidate = map._npcNodeMap.get(npcId);
      return candidate?.activeInHierarchy && candidate;
    });
    if (!node) return { reason: '技能本 NPC 未解锁或未显示' };
    const troop = node.getComponents(cc.Component).find(component => component.template?.ident === npcId);
    if (!troop) throw new Error('无法核实技能本 NPC');
    ui.show(views.PRE_FIGHT_VIEW, null, null, instanceId, troop.template, troop.troopInfo, troop.state);
    const view = await waitFor(() => pane()?._npcInfo?.ident === npcId && matches(pane()._data) && pane());
    if (!view) return { reason: '技能本 NPC 次数加载超时' };
    if (!view._data.is_pass) return { reason: '尚未通关' };
    const current = state(view._data);
    if (current.left > 0 && !view._mopUpBtn?.activeInHierarchy) return { reason: '当前没有扫荡入口' };
    if (current.left === 0 && current.resets < current.maxReset && !view._resetBtn?.activeInHierarchy) {
      return { reason: '当前没有重置入口' };
    }
    return current;
  }

  const view = pane();
  if (view?._npcInfo?.ident !== npcId || !matches(view._data)) throw new Error('技能本 NPC 与预期不符');
  const before = state(view._data);
  if (before.left !== expected.left || before.resets !== expected.resets) throw new Error('技能本次数已变化，请核对游戏进度');
  const name = `wly-skill-${crypto.randomUUID()}`;
  const watched = [];
  const listen = (response, fn) => { conn.on(response, fn, name); watched.push(response); };
  let info;
  listen(Protocol.S_2_C_INSTANCE_NPCINFO, reply => { if (matches(reply)) info = reply; });
  try {
    if (action === 'reset') {
      const actionStarted = performance.now();
      if (before.resets >= before.maxReset) return { reason: '达到 VIP 次数上限' };
      if (before.gold < price) return { reason: '金币不足' };
      if (before.orders < 9) return { reason: '军令不足（需要 9）' };
      if (before.left !== 0 || !view._resetBtn?.activeInHierarchy || visible(views.MESSAGE_BOX_VIEW)) {
        throw new Error('技能本重置状态与预期不符');
      }
      const { default: MessageBox, MessageBoxOption } = requireModule('MessageBox');
      const { ConsumeTipEnum } = requireModule('ConsumeTipEnum');
      const tip = ConsumeTipEnum.HARD_INSTANCE_RESET;
      const expectedText = `数量不足，金币重置需要花费${price}金币`;
      const alreadyConfirmed = role.tipSetting.getResult(tip) === true;
      const show = MessageBox.Show;
      let sawOption = false;
      MessageBox.Show = function(option, ...args) {
        if (!(option instanceof MessageBoxOption) || option.consumeTip !== tip ||
            option.content !== expectedText || typeof option.success !== 'function') {
          throw new Error('技能本重置确认或金币价格与预期不符');
        }
        sawOption = true;
        return show.call(this, option, ...args);
      };
      try { view._onResetBtn(); } finally { MessageBox.Show = show; }
      if (!sawOption) throw new Error('未确认技能本重置价格');
      if (!alreadyConfirmed) {
        const dialog = await waitFor(() => {
          const box = visible(views.MESSAGE_BOX_VIEW);
          return box?._consumeTipValue === tip && box.node.getComponentsInChildren(cc.Label)
            .some(label => label.node.activeInHierarchy && label.string === expectedText) && box;
        }, '技能本金币确认框');
        const toggle = dialog._tipToggleNode?.getChildByName('toggle')?.getComponent(cc.Toggle);
        if (!toggle || !toggle.node.activeInHierarchy || pane() !== view || !matches(view._data)) {
          throw new Error('技能本金币确认框状态与预期不符');
        }
        toggle.isChecked = true;
        dialog._onBtnConfirmClick();
      }
      await waitFor(() => info?.counts === 3 && info?.force_couts === before.resets + 1 &&
        view._data === info && role.gold === before.gold - price, '技能本重置回执和金币扣款');
      return withMetrics({ state: state(info), spent: price, clientMs: performance.now() - actionStarted });
    }

    // After a reset the client fetches a second, day-verified NPC detail before accepting a sweep.
    if (typeof view._day395 === 'function' && !view._day395()) {
      const ready = await waitFor(() => pane() === view && matches(view._data) && view._day395(), undefined, 4500);
      if (!ready) return { state: before, reason: '技能本当日次数尚未核实，未发起扫荡' };
      const refreshed = state(view._data);
      if (refreshed.left !== before.left || refreshed.resets !== before.resets ||
          refreshed.gold !== before.gold || refreshed.orders !== before.orders || !view._data.is_pass) {
        throw new Error('技能本核对期间次数、通关状态或资源已变化');
      }
      info = undefined;
    }
    if (before.left < 1 || !view._mopUpBtn?.activeInHierarchy ||
        !view._mopUpBtn.getComponent(cc.Button)?.interactable) throw new Error('技能本扫荡状态与预期不符');
    if (before.orders < before.left * 3) return { state: before, reason: '军令不足' };
    const { BattleResultEnum } = requireModule('BattleEnum');
    let battle;
    const drops = [];
    // The client sends one hard-PVE request. Its per-fight loot arrives before the NPC-tagged acknowledgement.
    listen(Protocol.S_2_C_BATTLE_DROPED_INFO, reply => { if (!battle && reply.is_auto === 1) drops.push(reply); });
    listen(Protocol.S_2_C_REQUEST_BATTLE_HARD_PVE, reply => { if (matches(reply)) battle = reply; });
    const actionStarted = performance.now();
    view._onMopUpBtn();
    await waitFor(() => battle && info && view._data === info, '技能本扫荡回执和次数刷新');
    const after = state(info);
    const consumed = before.left - after.left;
    if (after.resets !== before.resets || consumed < 0 || role.gold !== before.gold) {
      throw new Error('技能本扫荡回执与次数或金币余额不符');
    }
    const orderDelta = before.orders - after.orders;
    const orders = orderDelta === consumed * 3 ? orderDelta : null;
    let drop = null;
    if (drops.length === consumed && drops.every(reply =>
      Number.isSafeInteger(reply.skill_card_num) && reply.skill_card_num >= 0 &&
      (reply.skill_card_num === 0 || reply.skill_card_id === id))) {
      drop = drops.reduce((sum, reply) => sum + reply.skill_card_num, 0);
    }
    if (battle.result !== 0 || drops.some(reply => reply.win_type !== BattleResultEnum.WIN)) {
      return withMetrics({ state: after, drop, orders, reason: `游戏扫荡未完成（结果 ${battle.result}，剩余 ${after.left}/3）` });
    }
    if (after.left !== 0) throw new Error('技能本扫荡回执与剩余次数不符');
    return withMetrics({ state: after, drop, orders, clientMs: performance.now() - actionStarted });
  } finally { for (const response of watched) conn.off(response, name); }
}

export async function skillDungeonGame(context, books, price) {
  const opened = await context.evaluate(skillAction, [{ action: 'open', catalog: books.map(book => book.id) }], 24000);
  if (opened.reason) return opened;
  const targets = new Map(opened.books.map(book => [book.id, book]));
  const timed = async (args, timeout) => {
    const started = performance.now();
    const result = await context.evaluate(skillAction, [args], timeout);
    return { ...result, gameActionMs: result?.clientMs, clientMs: performance.now() - started };
  };
  return {
    order: [...targets.keys()],
    buyOrder: (_book, expectedState) => timed({ action: 'buyOrder', expectedState }, 25000),
    select: id => targets.has(id)
      ? timed({ action: 'select', target: targets.get(id) }, 22000)
      : { reason: '当前技能本地图未找到对应书目' },
    reset: (book, expected) => timed({ action: 'reset', target: targets.get(book.id), expected, price }, 22000),
    sweep: (book, expected) => timed({ action: 'sweep', target: targets.get(book.id), expected }, 15000),
  };
}
