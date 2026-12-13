import { outcome, runStandalone, integer } from '../core/task-kit.mjs';

const mansionTimeout = 25000;
const confidantViewTimeout = 60000;
const talkButtonTimeout = 7000;
const receiptTimeout = 5500;

async function talkToConfidant({ rounds }, { mansionTimeout, confidantViewTimeout, talkButtonTimeout, receiptTimeout }) {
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
  const { CONFIDANT_TALK_TYPE, CONFIDANT_SHOW_TYPE, CONFIDANT_PANEL_KEY } = requireModule('ConfidantEnum');
  const maxLevel = Math.min(200, requireModule('StaticData').default.instance.womanLevelJson.getWomanMaxLv());
  const role = account.role;
  const confidant = role.confidant;

  const visible = kind => {
    const view = ui.getView(kind);
    return view?.node.activeInHierarchy ? view : undefined;
  };

  async function waitFor(find, label, timeout) {
    const deadline = performance.now() + timeout;
    while (performance.now() < deadline) {
      if (conn.readyState !== WebSocket.OPEN) throw new Error('知己界面加载时游戏连接已断开');
      const result = find();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    throw Object.assign(new Error(`${label}加载超时`), { name: 'TaskUnavailableError' });
  }

  function exchange(response, send, matches = () => true, initialRead = false) {
    return new Promise((resolve, reject) => {
      const listener = `wly-confidant-${crypto.randomUUID()}`;
      const cleanup = () => {
        clearTimeout(timeout);
        conn.off(response, listener);
      };
      const timeout = setTimeout(() => {
        cleanup();
        const error = new Error(initialRead ? '知己谈话次数加载超时' : '等待知己回执超时，请先查看今日谈话次数');
        if (initialRead) error.name = 'TaskUnavailableError';
        reject(error);
      }, receiptTimeout);
      conn.on(response, receipt => {
        if (!matches(receipt)) return;
        cleanup();
        resolve(receipt);
      }, listener);
      try {
        send();
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  return navigator.locks.request('wly-confidant-talk', { ifAvailable: true }, async lock => {
    if (!lock || confidant.isAutoTalking) throw new Error('已有知己谈话在运行');

    if (!visible(views.CONFIDANT_VIEW)) {
      if (!visible(views.MANSION_VIEW)) ui.show(views.MANSION_VIEW);
      await waitFor(() => visible(views.MANSION_VIEW)?._btnConfidant?.activeInHierarchy, '府邸', mansionTimeout);
      ui.show(views.CONFIDANT_VIEW);
    }
    const view = await waitFor(() => {
      const current = visible(views.CONFIDANT_VIEW);
      return current?._confidantHeadNode && current;
    }, '寻访界面', confidantViewTimeout);

    const readState = (initialRead = false) => exchange(protocol.S_2_C_CONFIDANT_INFO,
      () => conn.send(protocol.C_2_S_CONFIDANT_INFO, {}), undefined, initialRead);
    const before = await readState(true);
    if (!Number.isSafeInteger(before.talkNum) || before.talkNum < 0 || confidant.talkNum !== before.talkNum) {
      throw new Error('无法核实今日谈话次数');
    }
    const freeLimit = requireModule('CommonConfig').default.CONFIDANT_TOTAL_TALKS;
    if (!Number.isSafeInteger(freeLimit) || freeLimit < 0) throw new Error('无法核实知己免费谈话上限');
    const freeExhausted = '今日免费谈话次数已用完';
    function readPrice() {
      const price = confidant.getTalkPrice();
      if (!Number.isSafeInteger(price) || price < 0) throw new Error('无法读取谈话价格');
      return price;
    }
    if (before.talkNum >= freeLimit || readPrice() > 0) return { completed: 0, reason: freeExhausted + '，跳过知己谈话。' };

    const selected = [...confidant.confidantsMap.values()]
      .filter(person => Number.isSafeInteger(person.dearLv) && person.dearLv < maxLevel)
      .sort((left, right) => right.dearLv - left.dearLv || left.id - right.id)[0];
    if (!selected) throw Object.assign(new Error('没有低于 200 级的知己'), { name: 'TaskUnavailableError' });

    const personal = await exchange(protocol.S_2_C_CONFIDANT_PERSONAL_INFO,
      () => confidant.getPersonalInfo(selected.id), reply => reply.npcId === selected.id);
    const selectConfidant = () => view._onChooseConfidant({
      data: confidant.getConfidantData(selected.id), type: CONFIDANT_SHOW_TYPE.CONFIDANT,
    });
    selectConfidant();
    await waitFor(() => {
      // An initial list reply can arrive after personal info and return the UI to search.
      if (view._curPanelType === CONFIDANT_PANEL_KEY.SEARCH_PANEL) selectConfidant();
      const panel = view._infoPanel;
      return panel?.node.activeInHierarchy && panel._curData?.id === selected.id &&
        panel._btnTalk?.node.activeInHierarchy && panel._btnTalk.interactable;
    }, '知己谈话按钮', talkButtonTimeout);

    let completed = 0;
    let reason;
    let error;
    try {
      for (let step = 0; step < rounds; step++) {
        if (!visible(views.CONFIDANT_VIEW) || confidant.isAutoTalking ||
            confidant.talkNum !== before.talkNum + completed) {
          throw new Error('寻访界面或谈话次数已变化');
        }
        const person = confidant.getConfidantData(selected.id);
        if (!person) throw new Error(`「${selected.name}」已离开知己列表`);
        if (person.dearLv >= maxLevel) break;
        if (confidant.talkNum >= freeLimit || readPrice() > 0) { reason = freeExhausted; break; }

        await exchange(protocol.S_2_C_CONFIDANT_TALK,
          () => confidant.sendConfidantTalk(selected.id, 0, 1),
          reply => reply.npcId === selected.id && reply.op === CONFIDANT_TALK_TYPE.TALK);
        if (confidant.talkNum !== before.talkNum + completed + 1) throw new Error('谈话回执次数与预期不符');
        completed++;
      }
    } catch (failure) {
      error = failure.message;
    }

    let afterCount;
    try {
      const after = await readState();
      afterCount = after.talkNum;
      if (afterCount !== before.talkNum + completed) throw new Error('本轮谈话次数与服务器记录不符');
    } catch (failure) {
      error = error ? `${error}；${failure.message}` : failure.message;
    }
    return {
      name: selected.name, startLevel: personal.level, endLevel: confidant.getConfidantData(selected.id)?.dearLv,
      completed, before: before.talkNum, after: afterCount, reason, error,
    };
  });
}

export const task = {
  id: 'confidant-talk', name: '知己谈话', order: 40,
  description: '只使用今日剩余的免费谈话次数。',
  options: { rounds: integer('谈话次数', 1, 10, 10) },
  async run(context, settings, progress = () => {}) {
    progress('知己谈话 · 等待府邸及寻访界面加载…');
    const timeouts = { mansionTimeout, confidantViewTimeout, talkButtonTimeout, receiptTimeout };
    const timeout = mansionTimeout + confidantViewTimeout + talkButtonTimeout + (settings.rounds + 3) * receiptTimeout + 10000;
    const { name, startLevel, endLevel, completed, reason, error } =
      await context.evaluate(talkToConfidant, [settings, timeouts], timeout);
    if (!name && reason) return outcome(reason, { status: 'skipped', requested: settings.rounds });
    return outcome(`「${name}」谈话 ${completed}/${settings.rounds} 次，等级 ${startLevel} → ${endLevel}。`, {
      status: !error && completed < settings.rounds ? (completed ? 'partial' : 'skipped') : undefined,
      completed, requested: settings.rounds, error,
      details: reason ? [reason] : [], unverified: completed ? ['谈话奖励数量'] : [],
    });
  },
};

if (import.meta.main) await runStandalone(task);
