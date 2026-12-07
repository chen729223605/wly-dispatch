import { outcome, runStandalone } from '../core/task-kit.mjs';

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
    throw new Error(`${label}超时`);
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
    if (!building?.node.activeInHierarchy) throw new Error('主城竞技场入口不可用');
    building.node.emit(cc.Node.EventType.TOUCH_END, new cc.Event.EventTouch([], false));

    const EnemyView = requireModule('ArenaEnemyView').default;
    const { arena, opponent } = await waitFor(() => {
      const arena = visible(views.ARENA_VIEW);
      const first = arena?.node.getChildByName('enemy')?.children[0];
      const opponent = first?.getComponent(EnemyView);
      const challenge = first?.getChildByName('npc_property')?.getChildByName('challenge');
      const firstOpponent = arena?._athleticsData?.challangers?.[0];
      return challenge?.activeInHierarchy && firstOpponent && opponent?._enemyData === firstOpponent &&
        Number.isSafeInteger(arena._athleticsData.challenge_times) ? { arena, opponent } : undefined;
    }, '加载竞技场首位对手');

    async function leaveArena() {
      await waitFor(() => visible(views.ARENA_VIEW) === arena &&
        arena._headNode?.getChildByName('close_btn')?.activeInHierarchy, '等待竞技场返回按钮');
      arena._headNode.getChildByName('close_btn').emit('click');
      await waitFor(() => !visible(views.ARENA_VIEW) && visible(views.MAIN_CITY_VIEW) && visible(views.MENU_VIEW),
        '返回主城');
    }

    if (!arena.canChallenge || arena.cdTime > 0) {
      const reason = !arena.canChallenge ? '可用挑战次数已用完' : '挑战仍在冷却中';
      await leaveArena();
      return { skipped: reason };
    }
    if (arena.isChanged) throw new Error('竞技场有未保存的出战设置，请先在游戏中处理');

    const timesBefore = arena._athleticsData.challenge_times;
    const { rank } = opponent._enemyData;
    const { acc_name: name } = opponent._enemyData.id;
    const challengeType = Protocol.S_2_C_ATHLETICS_CHALLENGE_PLAYER;
    const battleType = Protocol.S_2_C_ATHLETICS_BATTLE_DATA;
    const listener = `wly-arena-${crypto.randomUUID()}`;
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

    await leaveArena();
    return { name, rank, timesBefore, timesAfter: challengeReceipt.challenge_times };
  });
}

export const task = {
  id: 'arena-challenge', name: '竞技场挑战', order: 160,
  async run(context) {
    const { skipped, name, rank, timesBefore, timesAfter } = await context.evaluate(challengeFirstOpponent, [], 90000);
    if (skipped) return outcome(`竞技场${skipped}。`, { status: 'skipped' });
    return outcome(`已挑战「${name || `排名 ${rank}`}」，剩余次数 ${timesBefore} → ${timesAfter}。`, { completed: 1, requested: 1, unverified: ['竞技场奖励数量'] });
  },
};

if (import.meta.main) await runStandalone(task);
