import { resourceKeys, resourceTotals } from './resource-names.mjs';

export function balanceChanges(before, after) {
  if (!before || !after) return {};
  const changes = new Map();
  function add(key, amount) {
    const resource = resourceKeys.get(key) ?? key;
    changes.set(resource, (changes.get(resource) ?? 0) + amount);
  }
  for (const [key, amount] of Object.entries(before)) {
    if (Number.isSafeInteger(amount) && Number.isSafeInteger(after[key])) add(key, after[key] - amount);
  }
  // Compare only inventories available on both sides. New stacks start at zero.
  for (const [group, items] of Object.entries(after.inventory ?? {})) {
    const previous = before.inventory?.[group];
    if (!previous) continue;
    for (const [name, amount] of Object.entries(items)) add(name, amount - (previous[name] ?? 0));
  }
  return Object.fromEntries([...changes].filter(([, amount]) => amount));
}

const costsOnly = new Set(['stable', 'confidant-talk', 'world-resources']);

export function settleTask(id, result, before, after) {
  const changes = balanceChanges(before, after);
  if (costsOnly.has(id)) {
    for (const key of Object.keys(changes)) if (changes[key] > 0) delete changes[key];
  }
  const entry = { ...result, id, changes, unverified: [...result.unverified] };
  if ((!after || result.error) && result.reconcileGold) entry.unverified.push('金币收入');
  if (id === 'manual-silver-delegation' && result.error && after &&
      Number.isSafeInteger(before?.silver) && Number.isSafeInteger(after.silver)) {
    const known = new Map(resourceTotals([result]).map(row => [row.resource, row]));
    const confirmedNet = (known.get('silver')?.spent ?? 0) - (known.get('silver')?.earned ?? 0);
    const observedSpent = before.silver - after.silver;
    const additionalSpent = observedSpent - confirmedNet;
    if (additionalSpent > 0) {
      entry.movements = [...result.movements, { resource: 'silver', direction: 'spent', amount: additionalSpent, source: 'balance' }];
      entry.details = [...(result.details ?? []), `余额核实银币减少 ${additionalSpent.toLocaleString('zh-CN')}，最后一批委派次数仍未确认。`];
    }
    if (observedSpent !== confirmedNet) entry.unverified.push('委派批次与银币扣款状态');
    return entry;
  }
  if (!after || result.error || result.status === 'skipped' || costsOnly.has(id)) return entry;

  let movements = [...result.movements];
  const details = [...(result.details ?? [])];
  const known = new Map(resourceTotals([result]).map(row => [row.resource, row]));
  if (before.inventory === null || after.inventory === null) entry.unverified.push('背包与材料变化');
  if (result.reconcileGold && result.completed > 0 && !known.get('gold')?.earned) {
    const income = after.gold - before.gold + (known.get('gold')?.spent ?? 0);
    if (!Number.isSafeInteger(income) || income < 0) entry.unverified.push('金币收入');
    else if (income) movements.push({ resource: 'gold', direction: 'earned', amount: income, source: 'balance' });
  }
  for (const [resource, amount] of Object.entries(changes)) {
    if (resource === 'gold' || known.has(resource)) continue;
    movements.push({ resource, direction: amount > 0 ? 'earned' : 'spent', amount: Math.abs(amount), source: 'balance' });
  }
  // A delayed refund may reach the role after the final level acknowledgement.
  const silver = known.get('silver');
  if (id === 'equipment-strengthen' && result.completed > 0 && result.completed === result.requested &&
      silver?.spent > silver?.earned && Number.isSafeInteger(before.silver) && before.silver === after.silver) {
    movements.push({ resource: 'silver', direction: 'earned', amount: silver.spent - silver.earned, source: 'balance' });
    entry.unverified = entry.unverified.filter(note => note !== '降级返还银币');
  }
  // A full warehouse can accept less than the face value on the receipt.
  if (id === 'largess' && Number.isSafeInteger(before.food) && Number.isSafeInteger(after.food)) {
    const food = known.get('food')?.earned;
    const actual = after.food - before.food;
    if (actual >= 0 && actual < food) {
      details.push(`粮食回执 ${food}，实际到账 ${actual}`);
      movements = movements.filter(item => item.resource !== 'food');
      if (actual) movements.push({ resource: 'food', direction: 'earned', amount: actual, source: 'balance' });
    }
  }
  const gold = resourceTotals([{ movements }]).find(row => row.resource === 'gold');
  if (Number.isSafeInteger(before.gold) && Number.isSafeInteger(after.gold) &&
      (gold?.earned ?? 0) - (gold?.spent ?? 0) !== after.gold - before.gold) {
    entry.unverified.push('金币收支与余额变化不一致');
  }
  return { ...entry, movements, details };
}
