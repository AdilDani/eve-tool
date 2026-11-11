// Live market data from ESI: order books, daily history, average prices.
const { esiGet, esiGetAll } = require('./http');

// All open orders (buy and sell) for one item in one region. ESI refreshes
// these every 5 minutes; the cache follows its Expires header.
async function fetchOrders(regionId, typeId) {
  const { rows, stale } = await esiGetAll(`/markets/${regionId}/orders/?order_type=all&type_id=${typeId}`, {
    ns: 'orders',
    emptyOn: [400, 404],
  });
  const orders = Array.isArray(rows) ? rows : [];
  for (const o of orders) o.region_id = regionId;
  return { orders, stale };
}

// Daily trade history. Updated once a day by ESI.
async function fetchHistory(regionId, typeId) {
  try {
    const res = await esiGet(`/markets/${regionId}/history/?type_id=${typeId}`, {
      ns: 'history',
      minTtlMs: 6 * 3600 * 1000,
      emptyOn: [400, 404],
    });
    return Array.isArray(res.body) ? res.body : [];
  } catch {
    return [];
  }
}

// Game-wide average price of every item, in one call. Used for rough values
// (cargo worth, ship hull cost), never for the sale price itself.
async function fetchAveragePrices() {
  try {
    const res = await esiGet('/markets/prices/', { ns: 'prices', minTtlMs: 3600 * 1000 });
    const map = new Map();
    for (const p of res.body || []) map.set(p.type_id, p.average_price || p.adjusted_price || 0);
    return map;
  } catch {
    return new Map();
  }
}

// Summary of the last `days` of history rows.
function summarizeHistory(rows, days = 30) {
  if (!rows || !rows.length) return { days: 0, avgDailyVolume: 0, avgPrice: 0, activeDays: 0 };
  const cutoff = Date.now() - days * 24 * 3600 * 1000;
  const recent = rows.filter((r) => Date.parse(r.date) >= cutoff);
  if (!recent.length) return { days, avgDailyVolume: 0, avgPrice: 0, activeDays: 0 };
  const volume = recent.reduce((s, r) => s + r.volume, 0);
  const value = recent.reduce((s, r) => s + r.volume * r.average, 0);
  return {
    days,
    avgDailyVolume: volume / days, // days with no trades count as zero
    avgPrice: volume ? value / volume : 0,
    activeDays: recent.length,
  };
}

module.exports = { fetchOrders, fetchHistory, fetchAveragePrices, summarizeHistory };
