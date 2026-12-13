import { outcome, runStandalone, movement, choice } from '../core/task-kit.mjs';

const viewTimeout = 25000;
const receiptTimeout = 15000;
const fixedRounds = 2;
const stopPrice = 300;

// Runs in the logged-in tab and uses the same request as the training interaction button.
async function runStableInteractions({ rounds, stopPrice }, { viewTimeout, receiptTimeout }) {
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
  const { HORSE_INTERACT } = requireModule('TypeEnum').DISCOUNT_TYPE;
  const role = account.role;
  const stable = role.stable;

  const visible = (kind) => {
    const view = ui.getView(kind);
    return view?.node.activeInHierarchy ? view : undefined;
  };

  async function waitForView(kind, ready) {
    const deadline = performance.now() + viewTimeout;
    while (performance.now() < deadline) {
      if (conn.readyState !== WebSocket.OPEN) throw new Error('马场加载时游戏连接已断开');
      const view = visible(kind);
      if (view && ready(view)) return view;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    return undefined;
  }

  function exchange(request, response, payload = {}, matches = () => true, initialRead = false) {
    return new Promise((resolve, reject) => {
      const listener = `wly-stable-${crypto.randomUUID()}`;
      const cleanup = () => {
        clearTimeout(timeout);
        conn.off(response, listener);
      };
      const timeout = setTimeout(() => {
        cleanup();
        const error = new Error(initialRead ? '马场互动次数加载超时' : '等待马场服务器回执超时，请先查看互动次数');
        if (initialRead) error.name = 'TaskUnavailableError';
        reject(error);
      }, receiptTimeout);
      conn.on(response, receipt => {
        if (!matches(receipt)) return;
        cleanup();
        resolve(receipt);
      }, listener);
      try {
        conn.send(request, payload);
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  return navigator.locks.request('wly-stable-interactions', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('已有马场互动脚本在运行');

    if (!visible(views.STABLE_VIEW)) {
      if (!visible(views.MANSION_VIEW)) ui.show(views.MANSION_VIEW);
      const mansion = await waitForView(views.MANSION_VIEW, view => view._btnHorse?.activeInHierarchy);
      if (!mansion) return { loadTimeout: '府邸' };
      ui.show(views.STABLE_VIEW);
    }
    const ready = view => view._horseData && view._rushBtn && stable.isHorseInfoReady;
    const view = await waitForView(views.STABLE_VIEW, ready);
    if (!view) return { loadTimeout: '马场' };
    const readState = (initialRead = false) => exchange(protocol.C_2_S_HORSE_INFO, protocol.S_2_C_HORSE_INFO,
      undefined, undefined, initialRead);
    const before = await readState(true);
    const canInteract = horse => horse?.isTrain && !horse.isMaxStar;
    const completed = [];
    let selectedBlood = view._horseData.blood;
    let count = before.rushTrainNum;
    let reason;
    let error;

    try {
      while (rounds === null || completed.length < rounds) {
        const currentView = visible(views.STABLE_VIEW);
        if (currentView?._horseData?.blood !== selectedBlood || stable.curRushTrainNum !== count) {
          throw new Error('所选马匹或互动次数已变化');
        }
        if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(stable.lashRushNum)) {
          throw new Error('无法核实今日马场互动次数');
        }
        if (stable.lashRushNum <= 0) { reason = '今日马场互动次数已用完'; break; }

        const basePrice = stable.getCurPaymentVal();
        const price = Math.trunc(basePrice * role.getDiscountById(HORSE_INTERACT));
        if (!Number.isSafeInteger(basePrice) || basePrice < 0 || !Number.isSafeInteger(price) || price < 0) {
          throw new Error('无法读取互动价格');
        }
        if (stopPrice !== null && basePrice >= stopPrice) {
          reason = '下一次互动达到 ' + stopPrice + ' 金币价格档，已停止';
          break;
        }
        if (role.gold < price) { reason = '金币余额不足'; break; }

        let horse = stable.getHorseByBloodId(selectedBlood);
        if (!canInteract(horse)) {
          horse = stable.getShowList().find(canInteract);
          if (!horse) throw new Error('马场没有可互动的驯养中马匹');
          currentView._onSelHorse(horse);
          selectedBlood = horse.blood;
        }
        const { blood, name } = horse;
        const button = currentView._rushBtn;
        if (!button.node.activeInHierarchy || !button.interactable) {
          throw new Error(`「${name}」当前无法互动`);
        }

        const gold = role.gold;
        if (!Number.isSafeInteger(gold) || gold < 0 || stable.getCurPaymentVal() !== basePrice ||
            Math.trunc(basePrice * role.getDiscountById(HORSE_INTERACT)) !== price) {
          throw new Error('发起互动前金币或价格已变化');
        }

        await exchange(protocol.C_2_S_HORSE_TRAIN_RUSH, protocol.S_2_C_HORSE_TRAIN_RUSH,
          { blood }, receipt => receipt.blood === blood);

        const after = await readState();
        if (after.rushTrainNum !== count + 1) throw new Error('服务端互动次数与预期不符');
        count = after.rushTrainNum;
        const charged = gold - role.gold;
        if (charged !== price) {
          completed.push({ name });
          throw new Error('马场金币扣款与报价不符，请核对游戏进度');
        }
        completed.push({ name, price });
      }
    } catch (failure) {
      error = failure.message;
    }

    return { completed, before: before.rushTrainNum, after: count, reason, error };
  });
}

export const task = {
  id: 'stable', name: '马场互动', order: 20,
  maySpendGold: true,
  description: '互动按当前报价扣费。可互动 2 次，或在下一次进入 300 金币档前停止。',
  options: { mode: choice('互动方式', 'two', [
    { value: 'two', label: '互动 2 次' }, { value: 'until300', label: '互动到 300 金' },
  ]) },
  async run(context, { mode }, progress = () => {}) {
    progress('马场互动 · 正在加载马场并核对互动次数…');
    const until300 = mode === 'until300';
    const rounds = until300 ? null : fixedRounds;
    const timeout = until300 ? 1200000 : 2 * viewTimeout + (1 + 2 * fixedRounds) * receiptTimeout + 10000;
    const result = await context.evaluate(runStableInteractions,
      [{ rounds, stopPrice: until300 ? stopPrice : null }, { viewTimeout, receiptTimeout }], timeout);
    if (result.loadTimeout) {
      return outcome(`${result.loadTimeout}界面加载超时，未发起互动。`, {
        status: 'skipped', completed: 0, requested: rounds ?? undefined,
      });
    }
    const { completed, before, after, reason, error } = result;
    const unverified = completed.length ? ['互动奖励数量'] : [];
    if (completed.some(item => item.price === undefined)) unverified.push('部分互动金币支出');
    const report = outcome('马场互动 ' + completed.length + ' 次，今日 ' + before + ' → ' + after + '。', {
      status: error ? undefined : !completed.length ? 'skipped' : rounds !== null && completed.length < rounds ? 'partial' : undefined,
      completed: completed.length, requested: rounds ?? undefined, error, details: reason ? [reason] : [],
      movements: completed.map(item => movement('gold', 'spent', item.price)), unverified,
    });
    return { ...report, fatal: unverified.includes('部分互动金币支出') };
  },
};

if (import.meta.main) await runStandalone(task);
