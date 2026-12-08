import { outcome, runStandalone, movement, integer } from '../core/task-kit.mjs';

async function upgradeTrainingGeneral({ rounds }) {
  const requireModule = window.__require;
  if (typeof requireModule !== 'function') throw new Error('请先进入游戏主城');
  const account = requireModule('Account').default.get();
  const conn = requireModule('Connection').default.get();
  if (!/^\d+$/.test(String(account.serverId)) || Number(account.serverId) <= 0 || conn.readyState !== WebSocket.OPEN) {
    throw new Error('请先登录区服并确认游戏连接在线');
  }

  const ui = requireModule('UIManager').UIManager.instance;
  const { COMMON_VIEW } = requireModule('ViewEnum').ViewModule;
  const { MOUDLE_GENERAL_GENERAL: generalTab, MOUDLE_GENERAL_DRILL: trainingTab } = requireModule('MoudleEnum').MOUDLE_TYPE;
  const { GeneralDrillUI } = requireModule('GeneralDrillUI');
  const { GeneralDrillInfoUI } = requireModule('GeneralDrillInfoUI');
  const { GeneralListPanel } = requireModule('GeneralListPanel');
  const { GeneralHeadItem } = requireModule('GeneralHeadItem');
  const { GENERAL_MAX_VALUE_ID } = requireModule('CommonConfig').default;
  const protocol = requireModule('ProtocolBase').Protocol;
  const role = account.role;

  async function waitFor(read, label) {
    const deadline = performance.now() + 7000;
    while (performance.now() < deadline) {
      const value = read();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    throw Object.assign(new Error(`${label}加载超时`), { name: 'TaskUnavailableError' });
  }

  const inTraining = general => general?.train_time > 0 && general.train_time !== GENERAL_MAX_VALUE_ID;
  const canUpgrade = general => inTraining(general) && general.level < role.level &&
    !role.general.inheritCellGenerals.has(general.id);

  function upgradeOnce(info, general) {
    const response = protocol.S_2_C_SUDDLEN_RES;
    return new Promise((resolve, reject) => {
      const listener = `wly-training-${crypto.randomUUID()}`;
      const cleanup = () => {
        clearTimeout(timer);
        conn.off(response, listener);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('等待战功升级回执超时，请先核对武将等级'));
      }, 5500);
      conn.on(response, receipt => {
        if (receipt.general_id !== general.id) return;
        cleanup();
        resolve(receipt);
      }, listener);
      try {
        if (!info._lvlUpClickEvent()) {
          cleanup();
          reject(new Error('游戏当前无法执行战功升级，请查看训练界面提示'));
        }
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  return navigator.locks.request('wly-general-training', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('已有战功升级脚本在运行');

    const currentMenu = () => ui.getView(COMMON_VIEW, trainingTab);
    if (!currentMenu()?.node.activeInHierarchy) {
      const config = requireModule('StaticData').default.instance.mainCityDialogConfig;
      ui.show(COMMON_VIEW, null, null, generalTab, config.getMenuGroup(generalTab).menusId);
    }
    const menu = await waitFor(() => {
      const view = currentMenu();
      return view?.node.activeInHierarchy && view._menuBtnMap?.has(trainingTab) && view;
    }, '武将菜单');
    if (menu._requestedMenuId !== trainingTab) menu._onBtnClick(trainingTab);

    const { info, list } = await waitFor(() => {
      const node = menu._menuViewMap.get(trainingTab);
      const drill = node?.getComponent(GeneralDrillUI);
      const info = drill?._generalDrillInfoNode?.getComponent(GeneralDrillInfoUI);
      const list = drill?._generalListNode?.getComponent(GeneralListPanel)?.svGeneralList;
      return node?.activeInHierarchy && info?._fieldDataReady && info._generalData && list?.content.childrenCount && { info, list };
    }, '武将训练');

    const candidates = role.general.allGenerals.filter(general => canUpgrade(general) && general.level + rounds <= role.level);
    if (!candidates.length) throw Object.assign(new Error('没有正在训练且还能升 5 级的武将'), { name: 'TaskUnavailableError' });
    const candidateIds = new Set(candidates.map(general => general.id));
    const head = await waitFor(() => list.content.children.map(node => node.getComponent(GeneralHeadItem))
      .find(item => item?.node.activeInHierarchy && candidateIds.has(item.generlData?.id)), '可升级的武将头像');
    const id = head.generlData.id;
    if (info._generalData.id !== id) head.autoHandle();
    const selected = await waitFor(() => info._generalData?.id === id && info._generalData, '武将选择');
    const startLevel = selected.level;
    let spent = 0;
    let meritUnverified = false;
    const button = info._downNode.getChildByName('btnLvlUp');
    let count = 0;
    let endLevel = startLevel;
    let error;

    try {
      for (let step = 0; step < rounds; step++) {
        const general = role.general.getGeneralById(id);
        if (!button.activeInHierarchy || info._generalData?.id !== id || !canUpgrade(general)) {
          throw new Error('所选武将已变化或当前无法进行战功升级');
        }
        const levelBefore = general.level;
        const meritBefore = role.geste;
        const receipt = await upgradeOnce(info, general);
        if (receipt.level !== levelBefore + 1) throw new Error('武将升级回执与预期等级不符');
        endLevel = receipt.level;
        count++;
        const deduction = meritBefore - role.geste;
        if (Number.isSafeInteger(deduction) && deduction > 0) spent += deduction;
        else meritUnverified = true;
      }
      if (role.general.getGeneralById(id)?.level !== endLevel) throw new Error('训练界面等级与服务器回执不符');
    } catch (failure) {
      error = failure.message;
    }

    return { name: selected.name, startLevel, endLevel, count, rounds, spent, meritUnverified, error };
  });
}

export const task = {
  id: 'general-training', name: '武将战功升级', order: 90,
  options: { rounds: integer('升级次数', 1, 5, 5) },
  async run(context, settings) {
    const { name, startLevel, endLevel, count, rounds, spent, meritUnverified, error } = await context.evaluate(upgradeTrainingGeneral, [settings], 67000);
    return outcome(`「${name}」升级 ${count}/${rounds} 次，等级 ${startLevel} → ${endLevel}。`, {
      completed: count, requested: rounds, error, movements: [movement('merit', 'spent', spent)],
      unverified: meritUnverified || error ? ['未核实的战功支出'] : [],
    });
  },
};

if (import.meta.main) await runStandalone(task);
