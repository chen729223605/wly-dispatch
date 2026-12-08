import { outcome, runStandalone, movement, toggle } from '../core/task-kit.mjs';

async function manageResources({ double, patrol }) {
  const requireModule = window.__require;
  if (typeof requireModule !== 'function') throw new Error('请先进入游戏主城');
  const account = requireModule('Account').default.get();
  const conn = requireModule('Connection').default.get();
  if (!/^\d+$/.test(String(account.serverId)) || Number(account.serverId) <= 0 || conn.readyState !== WebSocket.OPEN) {
    throw new Error('请先登录区服并确认游戏连接在线');
  }

  const role = account.role;
  const ui = requireModule('UIManager').UIManager.instance;
  const { ViewModule: views, ViewShowType } = requireModule('ViewEnum');
  const { MenuStateEnum } = requireModule('GameEnum');
  const protocol = requireModule('ProtocolBase').Protocol;
  const typeEnum = requireModule('TypeEnum');
  const { FARMLAND, SILVER } = requireModule('WorldBuildItem').WorldObjectType;
  const { Formula } = requireModule('Formula');
  const staticData = requireModule('StaticData').default.instance;
  const cd = requireModule('CDManager').CDManager.instance;

  const visible = kind => {
    const view = ui.getView(kind);
    return view?.node.activeInHierarchy ? view : undefined;
  };
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

  async function waitFor(find, label, canSkip = false) {
    const deadline = performance.now() + 12000;
    while (performance.now() < deadline) {
      const value = find();
      if (value) return value;
      await delay(80);
    }
    const error = new Error(`${label}界面加载超时`);
    if (canSkip) error.name = 'TaskUnavailableError';
    throw error;
  }

  function request(send, reply, payload, match = () => true) {
    return new Promise((resolve, reject) => {
      const listener = `wly-world-res-${crypto.randomUUID()}`;
      const cleanup = () => {
        clearTimeout(timer);
        conn.off(reply, listener);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('等待资源操作回执超时，请查看当前资源状态'));
      }, 5000);
      conn.on(reply, data => {
        if (!match(data)) return;
        cleanup();
        resolve(data);
      }, listener);
      try {
        conn.send(send, payload);
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  const readOwner = tile => request(protocol.C_2_S_REQUEST_RES_OWNER_INFO, protocol.S_2_C_RES_OWNER_INFO, tile.location,
    reply => reply.area_id === tile.location.area_id && reply.page_id === tile.location.page_id &&
      reply.seq_no === tile.location.seq_no);
  const readOccupancy = () => request(protocol.C_2_S_RES_OCCUPANCY_INFO, protocol.S_2_C_RES_OCCUPANCY_INFO, {});

  async function enable(send, reply, tile) {
    const received = await request(send, reply, tile.location);
    if (received.ret !== 0) throw new Error(`游戏返回资源操作失败，代码 ${received.ret}`);
    return readOwner(tile);
  }

  return navigator.locks.request('wly-world-resources', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('已有世界资源脚本在运行');
    if (role.newWorld.playerStatus !== typeEnum.NEW_WORLD_PALYER_STATUS.OLD_WORLD) {
      throw Object.assign(new Error('当前账号的世界界面未开放这套农田和银矿功能'), { name: 'TaskUnavailableError' });
    }
    if (!visible(views.AREA_RESOURCE_VIEW)) {
      if (!visible(views.WORLD_MAP_VIEW) && !visible(views.AREA_MAP_VIEW)) {
        if (!visible(views.MAIN_CITY_VIEW)) throw new Error('请先返回主城或世界界面');
        ui.show(views.WORLD_MAP_VIEW, ViewShowType.REPLACE_ALL);
      }
      const world = await waitFor(() => visible(views.WORLD_MAP_VIEW) || visible(views.AREA_MAP_VIEW), '世界', true);
      if (!visible(views.MENU_VIEW)) {
        const state = world === visible(views.AREA_MAP_VIEW) ? MenuStateEnum.AREA : MenuStateEnum.WORLD;
        ui.show(views.MENU_VIEW, null, null, state);
      }
      const menu = await waitFor(() => {
        const view = visible(views.MENU_VIEW);
        return view?._resBtn?.activeInHierarchy && view;
      }, '世界', true);
      menu._onResNode();
    }
    const view = await waitFor(() => {
      const panel = visible(views.AREA_RESOURCE_VIEW);
      return panel?._items?.length && panel._items[0].yieldJson && panel;
    }, '资源', true);
    const area = view._areaId;
    if (area !== role.worldAreaId) throw new Error('请先切换到角色所在地区的资源界面');

    const tiles = [];
    for (let page = 1; page <= view._maxPage; page++) {
      const reply = await request(protocol.C_2_S_REQUEST_AREA_RES_INDO, protocol.S_2_C_AREA_RES_INFO,
        { area_id: area, page_id: page }, data => data.area_id === area && data.page_id === page);
      const status = new Map(reply.res_infos.map(item => [item.id, item]));
      for (const item of view._items) {
        if (item.json.type !== FARMLAND && item.json.type !== SILVER) continue;
        const owner = status.get(item.index);
        if (owner?.owner_name_len && owner.owner_name !== role.accName) continue;
        const yieldType = role.areaResouce.getYieldId(item.id, page);
        const info = staticData.types.getTypesByKeyAndIdent('Yield', yieldType);
        if (!info || !Number.isFinite(info.value)) continue;
        tiles.push({ type: item.json.type, name: info.name, yield: info.value, owned: !!owner?.owner_name_len,
          location: { area_id: area, page_id: page, seq_no: item.index } });
      }
    }
    tiles.sort((a, b) => b.yield - a.yield || a.location.page_id - b.location.page_id || a.location.seq_no - b.location.seq_no);

    const holdings = [];
    for (const [type, limit, countKey] of [
      [FARMLAND, Formula.getFieldNums(), 'farmResOccupyNum'],
      [SILVER, Formula.getOreNums(), 'silverResOccupyNum'],
    ]) {
      const candidates = tiles.filter(tile => tile.type === type);
      const controlled = candidates.filter(tile => tile.owned).slice(0, 2);
      for (const tile of candidates.filter(tile => !tile.owned)) {
        if (controlled.length >= 2) break;
        const occupancy = await readOccupancy();
        if (occupancy[countKey] >= Math.min(limit, 2) || occupancy.cdTime > 0 || cd.getCDTime('fight_time') > 0) break;
        const owner = await readOwner(tile);
        if (owner.owner_name_len || role.charInfo.soldier_num <= 0) continue;

        conn.send(protocol.C_2_S_REQUEST_OOCCUPY_RES, tile.location);
        let confirmed = await readOwner(tile);
        for (let attempt = 0; !confirmed.owner_name_len && attempt < 4; attempt++) {
          await delay(300);
          confirmed = await readOwner(tile);
        }
        if (confirmed.owner_name !== role.accName) {
          throw new Error(`未确认占领「${tile.name}」第 ${tile.location.page_id} 页的地块`);
        }
        controlled.push(tile);
      }

      holdings.push(...controlled);
    }

    let silverSpent = 0;
    let goldSpent = 0;
    let unknownBenefitCost = false;
    let error;
    const maxLevel = staticData.worldMap.getItemById(area).maxLevel;
    const doubleCost = role.level > 80 ? 500 : role.level > 60 ? 400 : 300;
    for (const tile of holdings) {
      const owner = await readOwner(tile);
      if (owner.owner_name !== role.accName) throw new Error(`「${tile.name}」的归属已变化`);
      if (double && owner.plunderFlag === 0 && maxLevel >= 60 && role.money >= doubleCost && !error) {
        const before = role.money;
        try {
          const confirmed = await enable(protocol.C_2_S_DOUBLE_RES_PRODUCT, protocol.S_2_C_DOUBLE_RES_PRODUCT, tile);
          if (confirmed.plunderFlag !== 1 && confirmed.plunderFlag !== 3) throw new Error('天道酬勤未核实');
          if (before - role.money === doubleCost) silverSpent += doubleCost;
          else unknownBenefitCost = true;
        } catch (failure) { error = failure.message; unknownBenefitCost = true; }
      }
    }

    const results = [];
    for (const tile of holdings) {
      let owner = await readOwner(tile);
      if (owner.owner_name !== role.accName) throw new Error(`「${tile.name}」的归属已变化`);
      if (patrol && owner.plunderFlag === 1 && (role.vipLevel >= 3 || role.gold >= 10) && !error) {
        const before = role.gold;
        try {
          owner = await enable(protocol.C_2_S_PATROL_RES, protocol.S_2_C_PATROL_RES, tile);
          if (owner.plunderFlag !== 3) throw new Error('加强巡逻未核实');
          const expected = role.vipLevel >= 3 ? 0 : 10;
          if (before - role.gold === expected) goldSpent += expected;
          else unknownBenefitCost = true;
        } catch (failure) { error = failure.message; unknownBenefitCost = true; }
      }
      if (owner.owner_name !== role.accName) throw new Error(`「${tile.name}」的归属已变化`);
      results.push({ type: tile.type, name: tile.name, page: tile.location.page_id, index: tile.location.seq_no,
        existing: tile.owned, doubled: owner.plunderFlag === 1 || owner.plunderFlag === 3, patrolled: owner.plunderFlag === 3 });
    }
    const occupancy = await readOccupancy();
    const { farmResOccupyNum: farms, silverResOccupyNum: mines } = occupancy;
    const complete = farms >= 2 && mines >= 2 && results.length === 4 &&
      results.every(tile => (!double || tile.doubled) && (!patrol || tile.patrolled));
    if (complete) {
      ui.show(views.MAIN_CITY_VIEW, ViewShowType.REPLACE_ALL);
      await waitFor(() => visible(views.MAIN_CITY_VIEW) && !visible(views.AREA_RESOURCE_VIEW), '主城');
      ui.show(views.MENU_VIEW, null, null, MenuStateEnum.MAIN_CITY);
      await waitFor(() => visible(views.MENU_VIEW)?._btnFightNode?.activeInHierarchy, '主城菜单');
    }
    return { results, farms, mines, complete, silverSpent, goldSpent, unknownBenefitCost, error };
  });
}

export const task = {
  id: 'world-resources', name: '世界资源', order: 110,
  maySpendGold: true,
  description: '保留已有地块并补齐农田和银矿。',
  options: { double: toggle('天道酬勤'), patrol: toggle('加强巡逻') },
  async run(context, settings) {
    const { results, farms, mines, complete, silverSpent, goldSpent, unknownBenefitCost, error } = await context.evaluate(manageResources, [settings], 210000);
    const details = results.map(tile => `${tile.name}·第 ${tile.page} 页${tile.existing ? '已持有' : '新占领'}${settings.double ? (tile.doubled ? '，天道酬勤已开启' : '，天道酬勤未开启') : ''}${settings.patrol ? (tile.patrolled ? '，加强巡逻已开启' : '，加强巡逻未开启') : ''}`);
    return outcome([`已核实占领 ${farms} 块农田、${mines} 座银矿。`, ...details].join('\n'), {
      status: complete && !error ? undefined : results.length > 0 ? 'partial' : error ? 'failed' : 'skipped', error,
      movements: [movement('silver', 'spent', silverSpent), movement('gold', 'spent', goldSpent)],
      unverified: [...(unknownBenefitCost ? ['世界资源效果费用（含可能的金币支出）'] : []), ...(results.some(tile => !tile.existing || tile.doubled || tile.patrolled) ? ['地块产出，按游戏实际结算'] : [])],
    });
  },
};

if (import.meta.main) await runStandalone(task);
