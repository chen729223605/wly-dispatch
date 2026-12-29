export function matchesDispatchColor(quality, color) {
  return color === 'any' ||
    (quality === 'purple' && (color === 'purple' || color === 'purple-or-red')) ||
    (quality === 'red' && color === 'purple-or-red');
}

/** The adapter reads the server's task list and acknowledges each mutation. */
export async function runDispatch(adapter, { maxGold, maxDispatches = 10, color = 'purple', onProgress = () => {} }) {
  if (!Number.isSafeInteger(maxGold) || maxGold < 0) {
    throw new TypeError('金币上限必须是非负整数');
  }

  if (!['purple', 'purple-or-red', 'any'].includes(color)) {
    throw new TypeError('无效的派遣颜色设置');
  }

  let refreshed = 0;
  let goldSpent = 0;
  let dispatched = 0;
  let state = await adapter.read();
  const { day } = state;
  const result = reason => ({
    reason, dispatched, dispatchedCount: state.dispatchedCount, taskCount: state.tasks.length, refreshed, goldSpent,
  });

  for (;;) {
    if (state.day !== day) return result('day-changed');
    if (!Number.isSafeInteger(state.dispatchedCount) || state.dispatchedCount < 0) {
      throw new Error('服务端派遣次数未知');
    }
    if (state.tasks.some(task => task.claimable)) {
      const claim = await adapter.claim(state);
      state = claim.state;
      if (!claim.applied) continue;
      if (state.day !== day) return result('day-changed');
      const claimedIds = new Set(claim.claimedIds);
      if (state.tasks.some(task => task.claimable && claimedIds.has(task.id))) return result('claim-unverified');
      onProgress({ type: 'claim', claimed: claimedIds.size, rewards: claim.rewards, incomplete: claim.incomplete, ...result('progress') });
      continue;
    }
    if (state.dispatchedCount === state.tasks.length) return result('done');
    if (dispatched >= maxDispatches) return result('dispatch-limit');

    const task = state.tasks.find(task => task.available && matchesDispatchColor(task.quality, color));
    if (task) {
      const dispatch = await adapter.dispatch(task.id, state, color);
      state = dispatch.state;
      if (!dispatch.applied) continue;
      if (state.day !== day) return result('day-changed');
      if (!state.tasks.some(next => next.id === task.id && !next.available)) return result('dispatch-unverified');
      dispatched++;
      onProgress({ type: 'dispatch', name: task.name, ...result('progress') });
      continue;
    }

    if (!state.canRefresh) return result('refresh-unavailable');
    const remaining = maxGold - goldSpent;
    if (state.refreshCost > remaining) return result('gold-limit');
    const price = state.refreshCost;
    const refresh = await adapter.refresh(state, remaining, color);
    state = refresh.state;
    if (!refresh.applied) continue;
    goldSpent += price;
    refreshed++;
    onProgress({ type: 'refresh', ...result('progress') });
  }
}
