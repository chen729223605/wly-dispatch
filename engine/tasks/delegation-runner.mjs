export async function runSilverDelegation(adapter, { count }, { progress = () => {}, signal } = {}) {
  if (count !== null && (!Number.isSafeInteger(count) || count < 1 || count > 1000000)) {
    throw new TypeError('100 连委派次数必须是正整数，或留空表示持续委派');
  }
  let state = await adapter.read();
  if (!Number.isSafeInteger(state?.silver) || state.silver < 0 ||
      !Number.isSafeInteger(state.hundredCost) || state.hundredCost < 1 || typeof state.canDelegate100 !== 'boolean') {
    throw new Error('无法核实普通委派银币余额或 100 连条件');
  }

  let batches = 0;
  let delegated = 0;
  let silverSpent = 0;
  let reason;
  let error;
  let fatal = false;
  while (count === null || batches < count) {
    if (signal?.aborted) { reason = 'stopped'; break; }
    if (state.silver < state.hundredCost) { reason = 'insufficient-silver'; break; }
    if (!state.canDelegate100) { reason = 'unavailable'; break; }
    let receipt;
    try {
      receipt = await adapter.delegate100(state);
      if (receipt?.applied !== true || receipt.delegated !== 100 ||
          !Number.isSafeInteger(receipt.silverSpent) || receipt.silverSpent <= 0 ||
          !Number.isSafeInteger(receipt.next?.silver) || receipt.next.silver < 0 ||
          typeof receipt.next.canDelegate100 !== 'boolean') {
        throw new Error('银币 100 连委派回执或余额与预期不符');
      }
    } catch (failure) {
      error = failure.message;
      fatal = true;
      break;
    }
    batches++;
    delegated += receipt.delegated;
    silverSpent += receipt.silverSpent;
    state = receipt.next;
    progress({ batches, delegated, silverSpent, silverPerBatch: receipt.silverSpent, count });
  }
  if (!reason && count !== null && batches === count) reason = 'requested-count';
  return { batches, delegated, silverSpent, reason, error, fatal };
}
