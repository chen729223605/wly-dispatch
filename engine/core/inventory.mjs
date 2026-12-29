const warehouseTasks = new Set([
  'dispatch', 'login-reward', 'assistant', 'supreme-gift', 'ancient-city', 'refinement-stone-exchange',
  'arena-challenge', 'skill-dungeon', 'shake-lottery', 'vitality-rewards',
]);

export function needsWarehouse(id) {
  return warehouseTasks.has(id);
}

// The client can leave material balances cached until the warehouse is opened.
export async function refreshWarehouse() {
  const conn = window.__require('Connection').default.get();
  const { Protocol } = window.__require('ProtocolBase');
  const response = Protocol.S_2_C_LOAD_RESOURCE_WAREHOUSE;
  const request = Protocol.C_2_S_LOAD_RESOURCE_WAREHOUSE;
  if (!Number.isInteger(response) || !Number.isInteger(request)) return false;
  const key = 'wly-warehouse-' + crypto.randomUUID();
  let timer;
  try {
    return await new Promise(resolve => {
      timer = setTimeout(() => resolve(false), 2500);
      conn.on(response, reply => {
        try {
          const resources = JSON.parse(reply.data);
          resolve(!!resources && typeof resources === 'object' && !Array.isArray(resources));
        } catch { resolve(false); }
      }, key);
      conn.send(request, {});
    });
  } finally {
    clearTimeout(timer);
    conn.off(response, key);
  }
}

// Serialized into the game tab. Keep optional inventory reads separate from identity checks.
export function readInventory() {
  const role = window.__require('Account').default.get().role;
  const inventory = {};
  const types = window.__require('TypeEnum').REWARD_GOODS_TYPE;
  const balances = {
    军勋: role.merit ?? role._merit,
    功绩: role.insigniaNum ?? role._insigniaNum, 紫色龙玉: role.purpleJade,
    arenaPoints: role.arena?._currentIntegral, refinementStone: role.material?.resource?.[types.EW_STONE],
  };
  const bag = role.equipment;
  // The warehouse mirrors the item list. Count each item only once.
  for (const [group, items] of [['items', bag?._itemList], ['equipment', bag?._allEquipList]]) {
    if (!items?.size) continue;
    const counts = new Map();
    for (const item of items.values()) {
      const amount = group === 'items' ? item._leftNum : 1;
      if (item.name && Number.isSafeInteger(amount) && amount >= 0) {
        counts.set(item.name, (counts.get(item.name) ?? 0) + amount);
      }
    }
    inventory[group] = Object.fromEntries(counts);
  }

  const data = window.__require('StaticDataUtil').default;
  const resources = role.material?.resource ?? {};
  for (const [key, value] of Object.entries(resources)) {
    const type = Number(key);
    if (Array.isArray(value)) {
      const entries = [];
      for (const pair of value) {
        if (!Array.isArray(pair) || !Number.isSafeInteger(pair[1]) || pair[1] < 0) continue;
        const name = data.getCostInfo(type, pair[0])?.name;
        if (name) entries.push([name, pair[1]]);
      }
      inventory[key] = Object.fromEntries(entries);
    } else if (Number.isSafeInteger(value) && value >= 0 &&
        ![types.SOULWILL, types.ORANGE_JADE, types.PURPLE_JADE, types.EXPLOIT, types.ARMYSOUL,
          types.ARENA_INTEGRAL, types.EW_STONE, types.GOLD, types.COIN, types.FOOD, types.ORDERS,
          types.MILITARY, types.LEADERTAVERN, types.STRENGTHTAVERN, types.INTELLECTTAVERN, types.SOLDIERSTAVERN].includes(type)) {
      const name = data.getCostInfo(type, 1)?.name;
      if (name) balances[name] = value;
    }
  }
  return { inventory, balances };
}
