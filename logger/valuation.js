// What loot is worth: the best buy order you could sell into at a trade hub
// station right now (instant sale, before tax). Prices are cached in the
// database and reused within a session, so a container's value is the value
// at the time it was logged.
const { fetchOrders } = require('../planner/market');
const { RangeIndex, eligible } = require('../planner/sell');

const HUBS = {
  Rens: { stationId: 60004588, regionId: 10000030, label: 'Rens' },
  Jita: { stationId: 60003760, regionId: 10000002, label: 'Jita 4-4' },
  Amarr: { stationId: 60008494, regionId: 10000043, label: 'Amarr' },
  Dodixie: { stationId: 60011866, regionId: 10000032, label: 'Dodixie' },
  Hek: { stationId: 60005686, regionId: 10000042, label: 'Hek' },
};

// Best buy price for one item at one hub station.
async function hubPrice(typeId, hub, uni, ranges) {
  const h = HUBS[hub];
  const station = uni.stations.get(h.stationId);
  if (!station) return null;
  const { orders } = await fetchOrders(h.regionId, typeId);
  let best = 0;
  for (const o of orders) {
    if (!o.is_buy_order || o.volume_remain <= 0) continue;
    if (!eligible(o, station, uni, ranges)) continue;
    if (o.price > best) best = o.price;
  }
  return best || null;
}

// Returns valueOf(typeIds) for the exploration log.
//   db, uni       database and map
//   hubs()        the hubs to use, e.g. ['Rens', 'Jita']; the best one wins
//   sessionStart  () => ms, prices older than this are fetched again
function makeValuer({ db, uni, hubs, sessionStart }) {
  const ranges = new RangeIndex(uni);
  const get = db.prepare('select price, fetched_at from prices where type_id = ? and hub = ?');
  const put = db.prepare('insert into prices (type_id, hub, price, fetched_at) values (?, ?, ?, ?) on conflict(type_id, hub) do update set price = excluded.price, fetched_at = excluded.fetched_at');
  return async function valueOf(typeIds) {
    const out = new Map();
    const since = Math.max(sessionStart() || 0, Date.now() - 6 * 3600 * 1000);
    for (const typeId of typeIds) {
      let best = null;
      for (const hub of hubs()) {
        if (!HUBS[hub]) continue;
        let row = get.get(typeId, hub);
        if (!row || row.fetched_at < since) {
          let price = null;
          try {
            price = await hubPrice(typeId, hub, uni, ranges);
          } catch {
            /* keep the old price if there is one */
          }
          if (price != null || !row) {
            put.run(typeId, hub, price, Date.now());
            row = { price, fetched_at: Date.now() };
          }
        }
        if (row && row.price && (!best || row.price > best.price)) best = { price: row.price, hub };
      }
      if (best) out.set(typeId, best);
    }
    return out;
  };
}

module.exports = { HUBS, hubPrice, makeValuer };
