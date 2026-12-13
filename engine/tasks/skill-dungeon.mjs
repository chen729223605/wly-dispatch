import { choice, multiChoice, movement, outcome, toggle } from '../core/task-kit.mjs';
import { skillDungeonGame } from './skill-dungeon-game.mjs';

export const skillBooks = [
  [1, '士气系辅助技能书'], [5, '单体物理系技能书'], [12, '群体战法系技能书'],
  [14, '直线计策系技能书'], [2, '治疗系辅助技能书'], [7, '横排物理系技能书'],
  [8, '群体物理系技能书'], [9, '单体战法系技能书'], [16, '群体计策系技能书'],
  [3, '增益系辅助技能书'], [6, '直线物理系技能书'], [4, '减益系辅助技能书'],
  [11, '横排战法系技能书'], [10, '直线战法系技能书'], [15, '横排计策系技能书'],
  [13, '单体计策系技能书'], [17, '万能技能书'],
].map(([id, name]) => ({ id, name }));

export const resetPrice = 20;
export const maxRounds = 16;
const ordersPerBattle = 3;

export async function playSkillDungeon(settings, game, { signal, progress = () => {} } = {}) {
  const entries = [];
  const movements = [];
  const unverified = [];
  const catalog = new Map(skillBooks.map(book => [book.id, book]));
  const chosen = new Set(settings.books);
  const order = [...game.order, ...settings.books.filter(id => !game.order.includes(id))];
  let requested = 0;
  let completed = 0;
  let error;
  let goldAccountingComplete = true;
  const reportTiming = (bookName, action, result) => {
    if (!result?.timing && !Number.isFinite(result?.clientMs)) return;
    const waits = result.timing?.waits ?? [];
    const wait = waits.length ? `回执/状态刷新等待 ${waits.reduce((sum, item) => sum + item.elapsedMs, 0)} ms` : '';
    const polls = waits.length ? `本地轮询 ${waits.reduce((sum, item) => sum + item.polls, 0)} 次（30 ms间隔）` : '';
    const total = Number.isFinite(result.clientMs) ? `操作往返 ${Math.round(result.clientMs)} ms` : '';
    progress(`${bookName} · ${action}耗时 ${[wait, polls, total].filter(Boolean).join(' · ')}`);
  };

  for (const id of order.filter(id => chosen.has(id))) {
    if (signal?.aborted) break;
    const book = catalog.get(id);
    const entry = { book: book.name, rounds: 0, resets: 0, spent: 0, dropped: 0, orders: 0 };
    entries.push(entry);
    try {
      let state = await game.select(id);
      if (state.reason) {
        entry.reason = state.reason;
        progress(`${book.name} · 已跳过：${state.reason}`);
        continue;
      }
      // Each reset can only follow an exhausted batch. A zero balance also exhausts the current batch.
      const prior = state.resets + Number(state.left === 0);
      const remaining = settings.rounds === 'limit' ? maxRounds : Math.max(0, settings.rounds - prior);
      const available = Number(state.left > 0) + Math.max(0, state.maxReset - state.resets);
      const target = settings.rounds === 'limit' ? Math.min(remaining, available) : remaining;
      entry.daily = { prior, goal: settings.rounds, resets: state.resets, maxReset: state.maxReset, left: state.left };
      progress(book.name + ' · ' + dailyCounts(entry));
      requested += Math.min(target, available);
      if (state.resets >= state.maxReset) entry.cap = true;
      if (!remaining) entry.reason = '达到今日目标';
      else if (!available) entry.reason = '达到 VIP 次数上限';
      while (entry.rounds < target) {
        if (signal?.aborted) { entry.reason = '已停止'; break; }
        const needsReset = state.left === 0;
        if (needsReset && state.resets >= state.maxReset) { entry.reason = '达到 VIP 次数上限'; break; }
        const requiredOrders = (needsReset ? 3 : state.left) * ordersPerBattle;
        if (state.orders < requiredOrders) {
          if (!settings.autoBuyOrders || typeof game.buyOrder !== 'function') {
            entry.reason = `军令不足（需要 ${requiredOrders}）`; break;
          }
          while (state.orders < requiredOrders) {
            if (signal?.aborted) { entry.reason = '已停止'; break; }
            progress(`${book.name} · 军令不足，尝试购买至满足当前操作（需要 ${requiredOrders}）`);
            let purchase;
            try { purchase = await game.buyOrder(book, state, requiredOrders); }
            catch (cause) {
              goldAccountingComplete = false;
              unverified.push('技能本军令购买金币支出');
              throw cause;
            }
            reportTiming(book.name, '购买军令', purchase);
            if (purchase.reason) { entry.reason = purchase.reason; break; }
            if (!Number.isSafeInteger(purchase.spent) || purchase.spent < 0 ||
                !Number.isSafeInteger(purchase.gained) || purchase.gained < 1 ||
                !Number.isSafeInteger(purchase.state?.orders) || purchase.state.orders <= state.orders ||
                purchase.state.orders - state.orders !== purchase.gained ||
                !Number.isSafeInteger(purchase.state?.gold) || purchase.state.gold !== state.gold - purchase.spent) {
              goldAccountingComplete = false;
              unverified.push('技能本军令购买金币支出');
              throw new Error('军令购买回执与军令或金币变化不符');
            }
            state = purchase.state;
            entry.spent += purchase.spent;
            entry.purchasedOrders = (entry.purchasedOrders ?? 0) + purchase.gained;
            movements.push(movement('gold', 'spent', purchase.spent));
            movements.push(movement('militaryOrder', 'earned', purchase.gained));
          }
          if (entry.reason || state.orders < requiredOrders) break;
        }
        progress(`${book.name} · 正在扫荡 ${entry.rounds + 1}/${target}`);
        if (needsReset) {
          if (state.gold < resetPrice) { entry.reason = '金币不足'; break; }
          let reset;
          try { reset = await game.reset(book, state); reportTiming(book.name, '重置', reset); }
          catch (cause) { goldAccountingComplete = false; throw cause; }
          if (reset.reason) { entry.reason = reset.reason; break; }
          entry.resets++;
          entry.spent += reset.spent;
          movements.push(movement('gold', 'spent', reset.spent));
          state = reset.state;
          entry.daily.resets = state.resets;
          entry.daily.left = state.left;
        }
        const sweep = await game.sweep(book, state);
        reportTiming(book.name, '扫荡', sweep);
        state = sweep.state;
        entry.daily.left = state.left;
        if (Number.isSafeInteger(sweep.orders)) {
          entry.orders += sweep.orders;
          movements.push(movement('militaryOrder', 'spent', sweep.orders));
        } else if (sweep.orders === null) unverified.push(`${book.name}军令消耗`);
        if (Number.isSafeInteger(sweep.drop)) {
          entry.dropped += sweep.drop;
          movements.push(movement(book.name, 'earned', sweep.drop));
        } else if (sweep.drop === null) {
          entry.dropUnknown = true;
          unverified.push(`${book.name}掉落数量`);
        }
        if (!sweep.reason) {
          entry.rounds++;
          completed++;
        }
        if (sweep.drop === null) throw new Error('技能书掉落回执缺失或与当前 NPC 不符');
        if (sweep.reason) { entry.reason = sweep.reason; break; }
      }
      entry.cap = state.resets >= state.maxReset;
      if (entry.rounds && !entry.reason && settings.rounds !== 'limit' && prior + entry.rounds >= settings.rounds) {
        entry.reason = '达到今日目标';
      }
    } catch (cause) {
      entry.reason = cause.message;
      error = cause.message;
      break;
    }
  }

  const details = entries.map(entry => {
    const counts = `本轮扫荡 ${entry.rounds} 次 · 本轮重置 ${entry.resets} 次 · 确认金币支出 ${entry.spent} 金币` +
      (entry.purchasedOrders ? ` · 购买军令 ${entry.purchasedOrders}` : '');
    const drops = entry.dropUnknown ? `已确认掉落 ${entry.dropped} 本，部分数量待核对` : `掉落 ${entry.dropped} 本`;
    const cap = entry.cap && entry.reason !== '达到 VIP 次数上限' ? '达到 VIP 次数上限' : '';
    return [entry.book, dailyCounts(entry), counts, drops, entry.reason, cap].filter(Boolean).join(' · ');
  });
  const message = !error && !completed && entries[0]?.reason
    ? `技能本已跳过：${entries[0].book} · ${entries[0].reason}。`
    : `技能本完成 ${completed}/${requested} 轮扫荡。`;
  return {
    ...outcome(message, {
      status: error ? (completed || movements.length ? 'partial' : 'failed')
        : !completed ? 'skipped' : completed < requested ? 'partial' : 'completed',
      completed, requested, movements, details, unverified: [...new Set(unverified)], error,
    }),
    fatal: Boolean(error), goldAccountingComplete,
  };
}

function dailyCounts(entry) {
  if (!entry.daily) return '';
  const { prior, goal, resets, maxReset, left } = entry.daily;
  const today = prior + entry.rounds;
  const target = goal === 'limit' ? today + ' 次（扫到上限）' : today + '/' + goal;
  return '今日已扫荡 ' + target + ' · 今日已重置 ' + resets + '/' + maxReset + ' · 剩余 ' + left + '/3';
}

export const task = {
  id: 'skill-dungeon', name: '技能本', order: 165,
  maySpendGold: true, stopsAfterRound: true,
  description: '按地图顺序扫荡。次数是每个 NPC 的当天目标，重登后按服务器次数补差；扫到上限则按 VIP 剩余额度执行，每轮最多 16 次。86 区核对的重置价格为 20 金币/次。开启自动购买后，仅购买满足下一步扫荡或重置所需的军令，并统计确认的金币支出。',
  options: {
    books: multiChoice('技能书', skillBooks.map(({ id, name }) => ({ value: id, label: name })), [17]),
    rounds: choice('每本每日扫荡目标', 'limit', [
      ...Array.from({ length: maxRounds }, (_, index) => ({ value: index + 1, label: `${index + 1} 次` })),
      { value: 'limit', label: '扫到上限' },
    ]),
    autoBuyOrders: toggle('军令不足时自动购买', false),
  },
  async run(context, settings, progress, signal) {
    if (!settings.books.length) return outcome('未选择技能书。', { status: 'skipped' });
    let result;
    try {
      const game = await skillDungeonGame(context, skillBooks, resetPrice);
      result = game.reason ? outcome(game.reason, { status: 'skipped' })
        : await playSkillDungeon(settings, game, { signal, progress });
    } finally {
      try { await context.prepare(); }
      catch (cause) {
        if (!result) throw cause;
        const message = '技能本返回主城失败：' + cause.message;
        result.error = [result.error, message].filter(Boolean).join('。');
        result.status = result.completed || result.movements.length ? 'partial' : 'failed';
        result.fatal = true;
      }
    }
    return result;
  },
};
