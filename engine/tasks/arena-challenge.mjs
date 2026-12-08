import { outcome, runStandalone, stateUncertain } from '../core/task-kit.mjs';

async function challengeFirstOpponent() {
  const requireModule = window.__require;
  if (typeof requireModule !== 'function') throw new Error('请先进入游戏主城');
  const account = requireModule('Account').default.get();
  const connection = requireModule('Connection').default.get();
  if (!account.role || !/^\d+$/.test(String(account.serverId)) || Number(account.serverId) <= 0 ||
      connection.readyState !== WebSocket.OPEN) {
    throw new Error('请先登录区服并确认游戏连接在线');
  }

  const ui = requireModule('UIManager').UIManager.instance;
  const { ViewModule: views } = requireModule('ViewEnum');
  const { Protocol } = requireModule('ProtocolBase');
  const visible = (type) => {
    const view = ui.getView(type);
    return view?.node.activeInHierarchy ? view : undefined;
  };

  async function waitFor(check, label, timeout = 12000) {
    const deadline = performance.now() + timeout;
    while (performance.now() < deadline) {
      if (connection.readyState !== WebSocket.OPEN) throw new Error('游戏连接已断开');
      const value = check();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (label) throw new Error(`${label}超时`);
  }

  return navigator.locks.request('wly-arena-challenge', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('已有竞技场挑战脚本在运行');
    const city = visible(views.MAIN_CITY_VIEW);
    const menu = visible(views.MENU_VIEW);
    if (!city || !menu || ui._curUIAry.some(node =>
      node.activeInHierarchy && node !== city.node && node !== menu.node)) {
      throw new Error('请先返回游戏主城');
    }

    const { ARENA } = requireModule('BuildEnum').BuildEnum;
    const buildingId = account.role.mainCity.getBuildIdByBuildType(ARENA);
    const building = city._getBuildItemById(buildingId);
    if (!building?.node.activeInHierarchy) throw Object.assign(new Error('主城竞技场入口不可用'), { name: 'TaskUnavailableError' });
    const listener = `wly-arena-${crypto.randomUUID()}`;
    const rewardListType = Protocol.S_2_C_ATHLETICS_VIEW_REWARD;
    let rewardListReceipt;
    let arena;
    connection.on(rewardListType, receipt => { rewardListReceipt = receipt; }, listener);
    try {
      building.node.emit(cc.Node.EventType.TOUCH_END, new cc.Event.EventTouch([], false));
      arena = await waitFor(() => {
        const view = visible(views.ARENA_VIEW);
        return Number.isSafeInteger(view?._athleticsData?.challenge_times) && view;
      });
      if (!arena) return { skipped: '界面加载超时', claimed: 0, rewardUnknown: true };
      await waitFor(() => rewardListReceipt);
    } finally {
      connection.off(rewardListType, listener);
    }
    const rewardLength = rewardListReceipt?.len;
    const pendingChests = rewardLength > 0 ? await waitFor(() =>
      arena._btnReward?.node.activeInHierarchy && typeof arena._onConfirmGetReward === 'function' &&
      arena._athleticsReward?.length) : 0;
    const rewardUnknown = !Number.isSafeInteger(rewardLength) || rewardLength < 0 || (rewardLength > 0 && !pendingChests);

    function firstOpponentView() {
      const first = arena?.node.getChildByName('enemy')?.children[0];
      const opponent = first?.getComponent(requireModule('ArenaEnemyView').default);
      const challenge = first?.getChildByName('npc_property')?.getChildByName('challenge');
      const firstOpponent = arena?._athleticsData?.challangers?.[0];
      return challenge?.activeInHierarchy && firstOpponent && opponent?._enemyData === firstOpponent && opponent;
    }

    async function leaveArena() {
      await waitFor(() => visible(views.ARENA_VIEW) === arena &&
        arena._headNode?.getChildByName('close_btn')?.activeInHierarchy, '等待竞技场返回按钮');
      arena._headNode.getChildByName('close_btn').emit('click');
      await waitFor(() => !visible(views.ARENA_VIEW) && visible(views.MAIN_CITY_VIEW) && visible(views.MENU_VIEW),
        '返回主城');
    }

    const rewardType = Protocol.S_2_C_ATHLETICS_DRAW_REWARD;
    let claimed = 0;
    let challenge;
    try {
      if (!rewardUnknown && pendingChests > 0) {
        const rewardDeadline = performance.now() + 30000;
        for (let left = pendingChests; left > 0; left--) {
          if (visible(views.ARENA_VIEW) !== arena || arena._athleticsReward?.length !== left) {
            throw new Error('竞技场宝箱状态与预期不符，请先核对领取状态');
          }
          if (performance.now() >= rewardDeadline) throw new Error('领取竞技场宝箱超时，请先核对领取状态');
          let receipt;
          connection.on(rewardType, value => { receipt = value; }, listener);
          try {
            arena._onConfirmGetReward();
            await waitFor(() => receipt, '等待竞技场宝箱回执，请先核对领取状态');
            if (receipt.res !== 1) throw new Error('服务器未确认竞技场宝箱领取，请先核对领取状态');
            claimed++;
            await waitFor(() => arena._athleticsReward?.length === left - 1, '核对竞技场宝箱领取状态');
          } finally {
            connection.off(rewardType, listener);
          }
        }
      }
      if (!arena.canChallenge || arena.cdTime > 0) {
        challenge = { skipped: !arena.canChallenge ? '可用挑战次数已用完' : '挑战仍在冷却中' };
      } else {
        const opponent = await waitFor(firstOpponentView);
        challenge = opponent ? await fight(opponent) : { skipped: '首位对手加载超时，已跳过挑战' };
      }
      await leaveArena();
      return { ...challenge, claimed, rewardUnknown };
    } catch (error) {
      if (!claimed && !Number.isSafeInteger(challenge?.timesAfter)) throw error;
      return { ...challenge, claimed, rewardUnknown, error: error.message };
    }

    async function fight(opponent) {
      if (arena.isChanged) throw new Error('竞技场有未保存的出战设置，请先在游戏中处理');

      const timesBefore = arena._athleticsData.challenge_times;
      const { rank } = opponent._enemyData;
      const { acc_name: name } = opponent._enemyData.id;
      const challengeType = Protocol.S_2_C_ATHLETICS_CHALLENGE_PLAYER;
      const battleType = Protocol.S_2_C_ATHLETICS_BATTLE_DATA;
      let challengeReceipt;
      let battleReceipt;
      connection.on(challengeType, receipt => { challengeReceipt = receipt; }, listener);
      connection.on(battleType, receipt => { battleReceipt = receipt; }, listener);
      try {
        // 未设置武将时，调用游戏在确认继续挑战后使用的处理函数。
        if (arena.hasNotGeneral) opponent._doChallenge();
        else opponent._checkChallengeData({ stopPropagationImmediate() {} });
        await waitFor(() => challengeReceipt && battleReceipt, '等待挑战回执，请先核对挑战次数', 25000);
        const reportId = battleReceipt.battle?.player_report_id;
        if (challengeReceipt.challenge_times !== timesBefore - 1 || !reportId?.length) {
          throw new Error('竞技场挑战次数或战报与本次挑战不符');
        }
        const duel = await waitFor(() => {
          const view = visible(views.ARENA_CHALLENGE_UI);
          if (view?._container?.getChildByName('close_btn')?.activeInHierarchy) return view;
          if (visible(views.BATTLE_VIEW)) return { directBattle: true };
        }, '等待单挑或战斗界面', 15000);
        if (!duel.directBattle) {
          if (duel._playerReportId !== reportId) throw new Error('当前单挑战报与本次挑战不符');
          duel._container.getChildByName('close_btn').emit(cc.Node.EventType.TOUCH_END);
        }

        const battle = await waitFor(() => {
          const view = visible(views.BATTLE_VIEW);
          const skip = view?.battleMgr?._funcBtnNode?.getChildByName('result_btn');
          return !visible(views.ARENA_CHALLENGE_UI) && view?._bg && skip?.activeInHierarchy ? view : undefined;
        }, '等待战斗画面的跳过按钮', 30000);
        battle.battleMgr._funcBtnNode.getChildByName('result_btn').emit('click');

        const settlement = await waitFor(() => {
          const view = visible(views.BATTLE_RESULT_VIEW);
          const exit = view?.node.getChildByName('result_info')?.getChildByName('sign_out_btn');
          return view?._layoutNode && view._report === battle._report && exit?.activeInHierarchy ? view : undefined;
        }, '加载战斗结算');
        settlement.node.getChildByName('result_info').getChildByName('sign_out_btn').emit('click');
        await waitFor(() => !visible(views.BATTLE_RESULT_VIEW) && !visible(views.BATTLE_VIEW) &&
          visible(views.ARENA_VIEW) === arena, '退出结算回到竞技场');
      } finally {
        connection.off(challengeType, listener);
        connection.off(battleType, listener);
      }

      return { name, rank, timesBefore, timesAfter: challengeReceipt.challenge_times };
    }
  });
}

export const task = {
  id: 'arena-challenge', name: '竞技场挑战', order: 160,
  async run(context) {
    const { skipped, name, rank, timesBefore, timesAfter, claimed, rewardUnknown, error } =
      await context.evaluate(challengeFirstOpponent, [], 240000);
    const fought = Number.isSafeInteger(timesAfter);
    const completed = (fought ? 1 : 0) + claimed;
    const details = [
      ...(claimed ? [`已领取 ${claimed} 个竞技场宝箱`] : []),
      ...(rewardUnknown ? ['未能核实竞技场宝箱领取状态'] : []),
      ...(!claimed && !rewardUnknown && !error ? ['暂无可领取的竞技场宝箱'] : []),
      ...(fought ? [`已挑战「${name || `排名 ${rank}`}」，剩余次数 ${timesBefore} → ${timesAfter}`] : []),
      ...(skipped ? [`竞技场${skipped}`] : []),
      ...(error ? [error] : []),
    ];
    return {
      ...outcome(`${details.join('；')}。`, {
        status: !completed && !error ? 'skipped' : undefined,
        completed,
        requested: completed || undefined,
        error,
        unverified: [
          ...(fought ? ['竞技场挑战奖励数量'] : []),
          ...(claimed ? ['竞技场宝箱奖励数量和金币收入'] : []),
          ...(rewardUnknown ? ['竞技场宝箱领取状态'] : []),
        ],
      }),
      fatal: error ? stateUncertain(error) : false,
    };
  },
};

if (import.meta.main) await runStandalone(task);
