import { outcome, movement } from '../core/task-kit.mjs';
import { runSilverDelegation } from './delegation-runner.mjs';

export async function openSilverDelegation({ waitTimeout }) {
  const requireModule = window.__require;
  if (typeof requireModule !== 'function') throw new Error('请先进入游戏主城');
  const account = requireModule('Account').default.get();
  const conn = requireModule('Connection').default.get();
  if (!account.role || conn.readyState !== WebSocket.OPEN) throw new Error('请先登录区服并确认游戏连接在线');
  const role = account.role;
  const appoint = role.appoint;
  appoint.skipAnim = true;
  if (!appoint.canHundredAppointBySILVER()) {
    throw Object.assign(new Error('当前角色等级不足，无法使用银币 100 连委派。'), { name: 'TaskUnavailableError' });
  }

  const ui = requireModule('UIManager').UIManager.instance;
  const { COMMON_VIEW, MAIN_CITY_VIEW } = requireModule('ViewEnum').ViewModule;
  const { MOUDLE_EQUIP_WAREHOUSE: warehouse, MOUDLE_EQUIP_DELEGATED: delegation } = requireModule('MoudleEnum').MOUDLE_TYPE;
  const { BT_SILVER } = requireModule('Appoint').AppointType;
  const AppointSilver = requireModule('AppointSilver').default;
  const currentMenu = () => ui.getView(COMMON_VIEW, delegation);

  async function waitFor(find, label) {
    const deadline = performance.now() + waitTimeout;
    while (performance.now() < deadline) {
      if (conn.readyState !== WebSocket.OPEN) throw new Error(`${label}加载时游戏连接已断开`);
      const value = find();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    throw Object.assign(new Error(`${label}加载超时`), { name: 'TaskUnavailableError' });
  }

  if (!ui.getView(MAIN_CITY_VIEW)?.node.activeInHierarchy) {
    throw Object.assign(new Error('主城未就绪，无法打开装备委派。'), { name: 'TaskUnavailableError' });
  }
  if (!currentMenu()?.node.activeInHierarchy) {
    const config = requireModule('StaticData').default.instance.mainCityDialogConfig;
    ui.show(COMMON_VIEW, null, null, warehouse, config.getMenuGroup(warehouse).menusId);
  }
  const menu = await waitFor(() => {
    const view = currentMenu();
    return view?.node.activeInHierarchy && view._menuBtnMap?.has(delegation) && view;
  }, '装备菜单');
  if (menu._requestedMenuId !== delegation) menu._onBtnClick(delegation);
  const panel = await waitFor(() => {
    const node = menu._menuViewMap.get(delegation);
    const value = node?.getComponentInChildren(AppointSilver);
    return value?.node.activeInHierarchy && value._type === BT_SILVER && value;
  }, '普通委派面板');
  const hundredCost = Number(String(panel._costTen?.string ?? '').replaceAll(',', ''));
  const button = panel.node.getChildByName('appoint_10')?.getComponent(cc.Button);
  if (!Number.isSafeInteger(hundredCost) || hundredCost <= 0 || !button) {
    throw new Error('无法核实银币 100 连委派价格或按钮状态');
  }
  return {
    silver: role.money,
    hundredCost,
    canDelegate100: role.money >= hundredCost && button.interactable,
  };
}

export async function delegateSilverHundred({ hundredCost, waitTimeout }) {
  const requireModule = window.__require;
  const account = requireModule('Account').default.get();
  const conn = requireModule('Connection').default.get();
  const ui = requireModule('UIManager').UIManager.instance;
  const { COMMON_VIEW, MESSAGE_BOX_VIEW, APPOINT_TEN } = requireModule('ViewEnum').ViewModule;
  const { MOUDLE_EQUIP_DELEGATED: delegation } = requireModule('MoudleEnum').MOUDLE_TYPE;
  const { BT_SILVER } = requireModule('Appoint').AppointType;
  const AppointSilver = requireModule('AppointSilver').default;
  const role = account.role;
  const appoint = role?.appoint;
  appoint.skipAnim = true;
  if (!appoint || conn.readyState !== WebSocket.OPEN || !Number.isSafeInteger(hundredCost) || hundredCost < 1) {
    throw new Error('银币 100 连委派状态不可用');
  }
  const silverBefore = role.money;
  const itemsBefore = appoint.items;
  if (!Number.isSafeInteger(silverBefore) || silverBefore < hundredCost) {
    throw new Error('银币不足以支付下一批 100 连委派');
  }
  if (ui.getView(MESSAGE_BOX_VIEW)?.node.activeInHierarchy) {
    throw new Error('游戏中已有确认弹窗，无法安全开始委派');
  }

  const tenView = ui.getView(APPOINT_TEN);
  if (tenView?.node.activeInHierarchy) {
    if (tenView._type !== BT_SILVER || tenView._SilverType !== 100) {
      throw new Error('当前委派结果面板不是银币 100 连');
    }
    const skipToggle = tenView.node.getChildByName('skip_anim')?.getComponent(cc.Toggle);
    if (skipToggle) skipToggle.isChecked = true;
    tenView.skipAnim({ isChecked: true });
    tenView.appoint();
  } else {
    const menu = ui.getView(COMMON_VIEW, delegation);
    const panel = menu?._menuViewMap.get(delegation)?.getComponentInChildren(AppointSilver);
    const currentCost = Number(String(panel?._costTen?.string ?? '').replaceAll(',', ''));
    if (!menu?.node.activeInHierarchy || !panel?.node.activeInHierarchy || panel._type !== BT_SILVER ||
        currentCost !== hundredCost || !panel.node.getChildByName('appoint_10')?.getComponent(cc.Button)?.interactable) {
      throw new Error('普通委派面板或银币 100 连按钮状态已变化');
    }
    panel.appointTen();
  }

  const deadline = performance.now() + waitTimeout;
  let message;
  while (performance.now() < deadline) {
    if (conn.readyState !== WebSocket.OPEN) throw new Error('确认委派消耗时游戏连接已断开');
    message = ui.getView(MESSAGE_BOX_VIEW);
    if (message?.node.activeInHierarchy) break;
    if (ui.getView(APPOINT_TEN)?.node.activeInHierarchy) break;
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  if (message?.node.activeInHierarchy) {
    const text = message.node.getComponentsInChildren(cc.Label).map(label => label.string).join('').replaceAll(',', '');
    if (!text.includes(String(hundredCost)) || !text.includes('确定')) {
      message._onBtnCancelClick?.();
      throw new Error('委派银币确认弹窗的金额或按钮文案与当前价格不符');
    }
    if (typeof message._onBtnConfirmClick !== 'function') throw new Error('无法确认银币委派弹窗');
    message._onBtnConfirmClick();
  }

  while (performance.now() < deadline) {
    if (conn.readyState !== WebSocket.OPEN) throw new Error('等待银币委派结果时游戏连接已断开');
    const currentTen = ui.getView(APPOINT_TEN);
    const silver = role.money;
    const items = appoint.items;
    if (currentTen?.node.activeInHierarchy && silver === silverBefore - hundredCost &&
        Array.isArray(items) && items.length > 0 && items !== itemsBefore) {
      return {
        applied: true,
        delegated: 100,
        silverSpent: silverBefore - silver,
        next: {
          silver,
          hundredCost,
          canDelegate100: appoint.canHundredAppointBySILVER() && silver >= hundredCost,
        },
      };
    }
    if (silver < silverBefore - hundredCost) {
      throw new Error('银币扣除超过当前批次费用，委派结果需要核对');
    }
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  throw new Error('银币 100 连委派结果面板或扣款未核实，请先核对，勿重复启动');
}

export const manualSilverDelegationTask = {
  id: 'manual-silver-delegation', name: '手动银币 100 连委派',
  async run(context, settings, progress = () => {}, signal) {
    const adapter = {
      async read() {
        return context.evaluate(openSilverDelegation, [{ waitTimeout: 10000 }], 25000);
      },
      async delegate100(state) {
        return context.evaluate(delegateSilverHundred, [{
          hundredCost: state.hundredCost, waitTimeout: 20000,
        }], 25000);
      },
    };
    const result = await runSilverDelegation(adapter, settings, {
      signal,
      progress: state => progress(`银币 100 连委派 · 已完成 ${state.batches} 批（${state.delegated} 次），单批 ${state.silverPerBatch.toLocaleString('zh-CN')} 银币，累计 ${state.silverSpent.toLocaleString('zh-CN')} 银币${state.count === null ? '' : ` / 目标 ${state.count} 批`}。`),
    });
    const details = [];
    if (result.reason === 'insufficient-silver') details.push('银币不足以开始下一批 100 连委派，已停止。');
    if (result.reason === 'unavailable') details.push('普通委派面板暂不可继续操作，已停止。');
    if (result.reason === 'requested-count') details.push('已达到设定的 100 连委派批次数。');
    if (result.reason === 'stopped') details.push('已在最近一批结果面板确认后停止。');
    const error = result.error;
    const incompleteCount = result.reason === 'insufficient-silver' && settings.count !== null && result.batches < settings.count;
    const finalError = error ?? (incompleteCount ? `银币不足，目标 ${settings.count} 批，仅完成 ${result.batches} 批。` : undefined);
    const status = finalError ? (result.batches ? 'partial' : 'failed')
      : result.reason === 'stopped' ? 'stopped' : result.reason === 'unavailable' ? (result.batches ? 'partial' : 'skipped') : result.batches ? 'completed' : 'skipped';
    return {
      ...outcome(`银币 100 连委派完成 ${result.batches} 批，共 ${result.delegated} 次。`, {
        status, completed: result.batches, requested: settings.count ?? undefined, error: finalError, details,
        movements: [movement('silver', 'spent', result.silverSpent)],
        unverified: error ? ['最后一批委派状态'] : [],
      }),
      fatal: result.fatal,
    };
  },
};
