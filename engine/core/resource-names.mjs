export const resourceNames = Object.freeze({
  gold: '金币', silver: '银币', food: '粮食', soul: '将魂', merit: '战功',
  orangeJade: '橙玉', militaryOrder: '军令', arenaPoints: '积分', refinementStone: '淬炼石',
});
export const resourceKeys = new Map(Object.entries(resourceNames).map(([key, name]) => [name, key]));
resourceKeys.set('橙色龙玉', 'orangeJade');
resourceKeys.set('竞技场积分', 'arenaPoints');

export function resourceTotals(results) {
  const totals = new Map();
  for (const result of results) {
    for (const { resource, direction, amount } of result.movements) {
      const key = resourceKeys.get(resource) ?? resource;
      const row = totals.get(key) ?? { resource: key, spent: 0, earned: 0 };
      row[direction] += amount;
      totals.set(key, row);
    }
  }
  return [...totals.values()];
}
