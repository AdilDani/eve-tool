// A tiny made-up map for tests.
//
//   A(0.9) - B(0.8) - C(0.5) - F(0.6) - D(0.9)
//               \                        /
//                +------ E(0.4) --------+        E is low-sec
//
// Region 1: A, B, C, E.  Region 2: F, D.
const { Universe } = require('../planner/universe');

const SYS = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6 };
const ST = { A: 60000001, C: 60000003, D: 60000004, D2: 60000005, F: 60000006 };
const CORP = { home: 1000001, far: 1000002, lone: 1000003 };
const FACTION = { home: 500001, far: 500002 };

function toyUniverse() {
  const link = (id, a, b) => [
    [id, a, b],
    [id + 1, b, a],
  ];
  return new Universe({
    regions: [
      [1, 'Home Region'],
      [2, 'Far Region'],
    ],
    systems: [
      [SYS.A, 'Alpha', 1, 0.9, 0, 0],
      [SYS.B, 'Bravo', 1, 0.8, 1, 0],
      [SYS.C, 'Charlie', 1, 0.5, 2, 0],
      [SYS.D, 'Delta', 2, 0.9, 4, 0],
      [SYS.E, 'Echo', 1, 0.4, 2, 1],
      [SYS.F, 'Foxtrot', 2, 0.6, 3, 0],
    ],
    gates: [...link(100, SYS.A, SYS.B), ...link(102, SYS.B, SYS.C), ...link(104, SYS.C, SYS.F), ...link(106, SYS.F, SYS.D), ...link(108, SYS.B, SYS.E), ...link(110, SYS.E, SYS.D)],
    // Home Corp (Home Faction) owns the stations in region 1, Far Corp
    // (Far Faction) those in region 2. Lone Corp has no faction.
    stations: [
      [ST.A, SYS.A, 'Alpha Station', CORP.home],
      [ST.C, SYS.C, 'Charlie Station', CORP.home],
      [ST.D, SYS.D, 'Delta Hub', CORP.far],
      [ST.D2, SYS.D, 'Delta Annex', CORP.lone],
      [ST.F, SYS.F, 'Foxtrot Station', CORP.far],
    ],
    corps: [
      [CORP.home, 'Home Corp', FACTION.home],
      [CORP.far, 'Far Corp', FACTION.far],
      [CORP.lone, 'Lone Corp', 0],
    ],
    factions: [
      [FACTION.home, 'Home Faction'],
      [FACTION.far, 'Far Faction'],
    ],
  });
}

let nextOrder = 1;
function buyOrder(o) {
  const uni = o.uni;
  const station = uni.stations.get(o.location);
  return {
    order_id: o.id || nextOrder++,
    type_id: o.type || 1,
    is_buy_order: true,
    location_id: o.location,
    system_id: o.system || station.systemId,
    region_id: o.region || station.regionId,
    price: o.price,
    volume_remain: o.volume == null ? 1000 : o.volume,
    min_volume: o.min || 1,
    range: o.range || 'station',
  };
}

const highsecFrom = (uni, homeId, minSec = 0.5) => uni.bfs(homeId, (s) => s.dsec >= minSec || s.id === homeId);

module.exports = { SYS, ST, CORP, FACTION, toyUniverse, buyOrder, highsecFrom };
