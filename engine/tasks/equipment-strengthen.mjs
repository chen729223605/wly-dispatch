import { outcome, runStandalone, movement, integer } from '../core/task-kit.mjs';

async function strengthenEquipment(preview, { rounds }) {
  const requireModule = window.__require;
  if (typeof requireModule !== 'function') throw new Error('请先进入游戏主城');
  const account = requireModule('Account').default.get();
  const conn = requireModule('Connection').default.get();
  if (!/^\d+$/.test(String(account.serverId)) || Number(account.serverId) <= 0 || conn.readyState !== WebSocket.OPEN) {
    throw new Error('请先登录区服并确认游戏连接在线');
  }

  const ui = requireModule('UIManager').UIManager.instance;
  const { COMMON_VIEW, MAIN_CITY_VIEW } = requireModule('ViewEnum').ViewModule;
  const { MOUDLE_EQUIP_INTENSIFY: tab } = requireModule('MoudleEnum').MOUDLE_TYPE;
  const IntensifyView = requireModule('IntensifyView').default;
  const { default: IntensifyItemList, EQUIP_CATEGORY } = requireModule('IntensifyItemList');
  const IntensifyMiddleBox = requireModule('IntensifyMiddleBox').default;
  const EquipmentItem = requireModule('EquipmentItem').default;
  const { ITEM_TYPE, EQUIP_ACTION } = requireModule('ItemEnum');
  const { EQUIPMENT_LOCK_TYPE } = requireModule('TypeEnum');
  const { Formula } = requireModule('Formula');
  const { SHOP } = requireModule('BuildEnum').BuildEnum;
  const protocol = requireModule('ProtocolBase').Protocol;
  const role = account.role;

  async function waitFor(read, label, timeout = 6500) {
    const deadline = performance.now() + timeout;
    while (performance.now() < deadline) {
      const value = read();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    throw Object.assign(new Error(`${label}加载超时`), { name: 'TaskUnavailableError' });
  }

  function waitForEquipmentReply(response, id, send, action) {
    return new Promise((resolve, reject) => {
      const listener = `wly-equipment-${crypto.randomUUID()}`;
      const cleanup = () => {
        clearTimeout(timer);
        conn.off(response, listener);
      };
      const timer = setTimeout(() => {
        cleanup();
        if (action === undefined) {
          reject(Object.assign(new Error('装备详情加载超时'), { name: 'TaskUnavailableError' }));
        } else {
          reject(new Error('等待装备回执超时，请先核对装备当前等级'));
        }
      }, 5500);
      conn.on(response, reply => {
        if (reply.ep_db_id !== id || (action !== undefined && reply.action_id !== action)) return;
        cleanup();
        if (action === undefined || reply.ret === 0) resolve(reply);
        else reject(new Error(`游戏返回装备操作失败，代码 ${reply.ret}`));
      }, listener);
      try {
        send();
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  const changeLevel = (id, action, send) => waitForEquipmentReply(protocol.S_2_C_EQUIPMENT_ACTION, id, send, action);

  return navigator.locks.request('wly-equipment-strengthen', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('已有装备强化脚本在运行');

    const currentMenu = () => ui.getView(COMMON_VIEW, tab);
    if (!currentMenu()?.node.activeInHierarchy) {
      if (!ui.getView(MAIN_CITY_VIEW)?.node.activeInHierarchy) throw new Error('请先返回游戏主城');
      ui.show(COMMON_VIEW, null, null, tab, '5, 99, 100, 95, 96');
    }
    const menu = await waitFor(() => {
      const view = currentMenu();
      return view?.node.activeInHierarchy && view._menuBtnMap?.has(tab) && view;
    }, '强化菜单');
    if (menu._requestedMenuId !== tab) menu._onBtnClick(tab);

    const { middle, itemList, list } = await waitFor(() => {
      const node = menu._menuViewMap.get(tab);
      const view = node?.getComponent(IntensifyView);
      const itemList = view?._equipmentList?.getComponent(IntensifyItemList);
      const list = itemList?._eqHandleList;
      const middle = node?.getComponentInChildren(IntensifyMiddleBox);
      return node?.activeInHierarchy && itemList?._checkNode && list?.content && middle?._downLvlBox &&
        { middle, itemList, list };
    }, '强化界面');

    if (itemList._checkStat !== EQUIP_CATEGORY.ALL) itemList._checkSelHandler(EQUIP_CATEGORY.ALL);
    await waitFor(() => list._isLoadingFinished && Array.isArray(list.itemInfoList) &&
      list.content.childrenCount === list.itemInfoList.length, '完整强化列表', 15000);

    const equipment = role.equipment.equipList;
    const shopLevel = role.mainCity.getBuildLevelById(SHOP);
    const candidates = list.content.children.flatMap(node => {
      const row = node.getComponent(EquipmentItem);
      const item = row?.itemData;
      const cached = equipment.get(item?.dbId);
      if (!node.activeInHierarchy || !cached || item.dbId <= 1 || item.type === ITEM_TYPE.ITEM_FLAG ||
          cached.expireTime > 0 || item.leaveType !== EQUIPMENT_LOCK_TYPE.UNLOCK ||
          !Number.isSafeInteger(item.level) || item.level < 1 || item.level !== cached.level ||
          item.level + rounds > shopLevel) return [];
      return [row];
    });
    candidates.sort((a, b) => a.itemData.level - b.itemData.level || a.itemData.dbId - b.itemData.dbId);
    const row = candidates[0];
    if (!row) throw Object.assign(new Error('强化列表中没有能完成五次强化和降级的装备'), { name: 'TaskUnavailableError' });
    const { dbId: id, name, qualityType, type, level: startLevel } = row.itemData;
    const serverItem = await waitForEquipmentReply(protocol.S_2_C_LOAD_SINGLE_EQUIPMENT_INFO, id,
      () => conn.send(protocol.C_2_S_LOAD_SINGLE_EQUIPMENT_INFO, { ep_db_id: id }));
    if (serverItem.ep_level !== startLevel || serverItem.bind_type !== EQUIPMENT_LOCK_TYPE.UNLOCK ||
        row.itemData?.dbId !== id || row.itemData.level !== startLevel) {
      throw new Error(`「${name}」的服务器等级或锁定状态与强化列表不一致`);
    }
    if (preview) return { name, id, startLevel };

    const costs = Array.from({ length: rounds }, (_, step) => middle._calcOneLevelCost(qualityType, type, startLevel + step));
    if (costs.some(([silver, jade]) => !Number.isSafeInteger(silver) || silver <= 0 || !Number.isSafeInteger(jade) || jade < 0)) {
      throw new Error('无法核实五次强化所需资源');
    }
    const silver = costs.reduce((sum, price) => sum + price[0], 0);
    const jade = costs.reduce((sum, price) => sum + price[1], 0);
    if (silver > role.money || jade > role.orangeJade) throw new Error('资源不足，无法强化五次');
    if (role.money > Formula.getMaxCoin()) throw new Error('降级返还的银币会超过仓储上限');

    row.setSelect(true);
    let completed = 0;
    let silverSpent = 0;
    let jadeSpent = 0;
    let silverBack = 0;
    let silverRefundUnverified = false;
    let level = startLevel;
    let downgraded = 0;
    let error;
    const selection = () => middle.node.activeInHierarchy && middle._selectCom?.itemData?.dbId === id &&
      middle._selectCom.itemData.level === level;

    try {
      for (let step = 0; step < rounds; step++) {
        if (!selection() || !middle._btnUpdate.activeInHierarchy) throw new Error('当前强化装备或等级已变化');
        const [price, jadeCost] = costs[step];
        const reply = await changeLevel(id, EQUIP_ACTION.UPGRADE, () => middle._onOk(1, price, jadeCost));
        if (reply.ep_level !== level + 1) throw new Error('强化回执等级与预期不符');
        level = reply.ep_level;
        completed++;
        silverSpent += costs[step][0];
        jadeSpent += costs[step][1];
      }

      await new Promise(resolve => setTimeout(resolve, 1000));
      if (!selection()) throw new Error('当前装备已变化，无法确认降级目标');
      if (!middle._downLvlBox.active) middle._btnOneKeyDownCallback();
      const toggle = middle._downLvlBox.getChildByName('tg_group').getChildByName('tg_down').getComponent(cc.Toggle);
      toggle.check();
      for (let step = 0; step < rounds; step++) {
        if (!selection() || !middle._downLvlBox.activeInHierarchy || !toggle.isChecked || level <= startLevel ||
            middle._selectCom.itemData.leaveType !== EQUIPMENT_LOCK_TYPE.UNLOCK) {
          throw new Error('当前装备或降级选项已变化');
        }
        const silverBefore = role.money;
        const expectedRefund = middle._downGet;
        if (role.money + expectedRefund > Formula.getMaxCoin()) throw new Error('降级返还的银币会超过仓储上限');

        const reply = await changeLevel(id, EQUIP_ACTION.DEMOTION, () => middle._btnSureDown());
        if (reply.ep_level !== level - 1) throw new Error('降级回执等级与预期不符');
        level = reply.ep_level;
        downgraded++;
        const refunded = role.money - silverBefore;
        if (refunded > 0 && (refunded === expectedRefund || refunded === costs[rounds - step - 1][0])) silverBack += refunded;
        else silverRefundUnverified = true;
      }
      if (level !== startLevel || !selection()) throw new Error('降级后的装备等级与原等级不符');
      middle._closeDownLvlBox();
    } catch (failure) {
      error = failure.message;
    }

    return { name, startLevel, level, completed, downgraded, error, silverSpent, jadeSpent, silverBack, silverRefundUnverified };
  });
}

export const task = {
  id: 'equipment-strengthen', name: '装备强化与降级', order: 100,
  description: '对同一件装备先强化再降回。',
  options: { rounds: integer('强化及降级次数（各）', 1, 5, 5) },
  async run(context, settings) {
    const result = await context.evaluate(strengthenEquipment, [false, settings], 125000);
    const { name, startLevel, level, completed, downgraded, error, silverSpent, jadeSpent, silverBack, silverRefundUnverified } = result;
    return outcome(`「${name}」强化 ${completed}/${settings.rounds} 次，降级 ${downgraded}/${settings.rounds} 次，+${startLevel} → +${level}。`, {
      completed: completed + downgraded, requested: settings.rounds * 2, error,
      movements: [movement('silver', 'spent', silverSpent), movement('orangeJade', 'spent', jadeSpent), movement('silver', 'earned', silverBack)],
      unverified: [...(error ? ['未核实操作的装备资源变化'] : []), ...(silverRefundUnverified ? ['降级返还银币'] : [])],
    });
  },
};

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length === 0) await runStandalone(task);
  else if (args.length === 1 && args[0] === '--preview') {
    await runStandalone(task, {}, async (context, settings) => {
      const result = await context.evaluate(strengthenEquipment, [true, settings], 28000);
      return outcome(`候选装备「${result.name}」，编号 ${result.id}，服务器确认等级 +${result.startLevel}。`);
    });
  } else {
    console.error('用法：node equipment-strengthen.mjs [--preview]');
    process.exitCode = 1;
  }
}
