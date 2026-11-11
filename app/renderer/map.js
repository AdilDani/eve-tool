'use strict';

// The star map, drawn the way the game shows it: systems as dots on their
// real positions, gates as lines, the route highlighted, every system on the
// route labelled with its name and security. Scroll to zoom, drag to move.

// Security colours as the game client shows them.
const SEC_COLORS = { '1.0': '#2c74df', '0.9': '#3a9aeb', '0.8': '#4ecef8', '0.7': '#60dba3', '0.6': '#71e754', '0.5': '#f5ff83', '0.4': '#dc6c06', '0.3': '#ce440f', '0.2': '#bb1116', '0.1': '#731f1f', '0.0': '#8d3264' };
const secColor = (sec) => SEC_COLORS[sec <= 0 ? '0.0' : Math.min(1, sec).toFixed(1)] || '#8d3264';
const RISK_COLORS = { low: '#4fc98a', medium: '#e3b341', high: '#ec5a5e' };

function createStarMap(canvas, tip) {
  const ctx = canvas.getContext('2d');
  const FONT = '12px "Segoe UI", system-ui, sans-serif';
  let systems = new Map(); // id -> { id, name, x, y, sec, regionId }
  let gates = [];
  let regions = new Map();
  let scene = null; // what to draw on top of the map
  let view = null; // { cx, cy, scale }
  let fit = null;
  let sceneKey = '';
  let queued = false;
  let hoverTargets = []; // [{ x, y, r, system }] in screen pixels, for the tooltip

  const size = () => ({ W: canvas.clientWidth, H: canvas.clientHeight });
  const X = (x) => size().W / 2 + (x - view.cx) * view.scale;
  const Y = (y) => size().H / 2 - (y - view.cy) * view.scale; // map north is up

  function setData(data) {
    systems = new Map(data.systems.map((s) => [s[0], { id: s[0], name: s[1], x: s[2], y: s[3], sec: s[4], regionId: s[5] }]));
    gates = data.gates || [];
    regions = new Map(data.regions || []);
  }

  // Fit a set of system IDs in view, with room around them for labels.
  function fitTo(ids) {
    const pts = ids.map((id) => systems.get(id)).filter(Boolean);
    const { W, H } = size();
    if (!pts.length || !W) return { cx: 0, cy: 0, scale: 1 };
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const scale = Math.min((W - 220) / Math.max(maxX - minX, 300), (H - 110) / Math.max(maxY - minY, 300));
    return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, scale };
  }

  // scene = { key, mode: 'route' | 'market', route: [step], others: [{ label,
  //           ids, stopIds }], market: [{ systemId, system, net, ... }], homeId }
  function show(next) {
    scene = next;
    if (next.key !== sceneKey || !view) {
      sceneKey = next.key;
      const ids = next.route.map((s) => s.systemId);
      if (next.mode === 'market') for (const m of next.market) ids.push(m.systemId);
      fit = fitTo(ids);
      view = { ...fit };
    }
    redraw();
  }

  function redraw() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      draw();
    });
  }

  function draw() {
    const { W, H } = size();
    if (!W || !H || !view) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.font = FONT;
    ctx.textBaseline = 'middle';
    hoverTargets = [];
    const inView = (px, py, pad = 20) => px > -pad && px < W + pad && py > -pad && py < H + pad;

    // 1. The gate network and every system, faintly.
    ctx.strokeStyle = '#17202a';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const [a, b] of gates) {
      const A = systems.get(a);
      const B = systems.get(b);
      if (!A || !B) continue;
      const ax = X(A.x), ay = Y(A.y), bx = X(B.x), by = Y(B.y);
      if (!inView(ax, ay, 200) && !inView(bx, by, 200)) continue;
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
    }
    ctx.stroke();
    const regionSum = new Map();
    for (const s of systems.values()) {
      const px = X(s.x), py = Y(s.y);
      if (!inView(px, py)) continue;
      ctx.fillStyle = s.sec >= 0.5 ? '#33475c' : s.sec > 0 ? '#4f3a22' : '#3a2433';
      ctx.fillRect(px - 1.5, py - 1.5, 3, 3);
      hoverTargets.push({ x: px, y: py, r: 7, system: s });
      const r = regionSum.get(s.regionId) || { x: 0, y: 0, n: 0 };
      r.x += px;
      r.y += py;
      r.n++;
      regionSum.set(s.regionId, r);
    }

    // 2. Region names, large and faint, where enough of the region shows.
    ctx.save();
    ctx.font = '600 13px "Segoe UI", system-ui, sans-serif';
    if ('letterSpacing' in ctx) ctx.letterSpacing = '3px';
    ctx.fillStyle = '#2b3948';
    ctx.textAlign = 'center';
    for (const [id, r] of regionSum) {
      if (r.n < 6) continue;
      ctx.fillText(String(regions.get(id) || '').toUpperCase(), r.x / r.n, r.y / r.n);
    }
    ctx.restore();
    if (!scene) return;

    const pos = (id) => {
      const s = systems.get(id);
      return s ? [X(s.x), Y(s.y)] : null;
    };
    const path = (ids, color, width, dash) => {
      ctx.beginPath();
      let started = false;
      for (const id of ids) {
        const p = pos(id);
        if (!p) continue;
        if (started) ctx.lineTo(p[0], p[1]);
        else ctx.moveTo(p[0], p[1]);
        started = true;
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash || []);
      ctx.stroke();
      ctx.setLineDash([]);
    };

    const taken = []; // rectangles already used by labels and key dots
    const free = (x, y, w, h, important) => x >= 2 && y >= 2 && x + w <= W - 2 && y + h <= H - 2 && !taken.some((t) => !(important && t.minor) && x < t.x + t.w && x + w > t.x && y < t.y + t.h && y + h > t.y);
    // Put "Name 0.9" next to a point wherever there is room; skip it when
    // there is none (the tooltip still has it).
    const label = (px, py, name, sec, color, extra, important) => {
      const secText = sec == null ? '' : ` ${sec.toFixed(1)}`;
      const tail = extra ? `  ${extra}` : '';
      const w = ctx.measureText(name + secText + tail).width;
      const h = 15;
      const spots = [[px + 10, py - h / 2], [px - 10 - w, py - h / 2], [px - w / 2, py - h - 8], [px - w / 2, py + 8], [px + 8, py - h - 4], [px + 8, py + 5], [px - 8 - w, py - h - 4], [px - 8 - w, py + 5]];
      if (important) spots.push([px + 20, py - h / 2], [px - 20 - w, py - h / 2], [px - w / 2, py - h - 18], [px - w / 2, py + 18], [px + 16, py - h - 12], [px + 16, py + 12]);
      for (const [x, y] of spots) {
        if (!free(x - 2, y - 1, w + 4, h + 2, important)) continue;
        taken.push({ x: x - 2, y: y - 1, w: w + 4, h: h + 2 });
        ctx.textAlign = 'left';
        ctx.fillStyle = color;
        ctx.fillText(name, x, y + h / 2);
        let at = x + ctx.measureText(name).width;
        if (secText) {
          ctx.fillStyle = secColor(sec);
          ctx.fillText(secText, at, y + h / 2);
          at += ctx.measureText(secText).width;
        }
        if (tail) {
          ctx.fillStyle = '#e3b341';
          ctx.fillText(tail, at, y + h / 2);
        }
        return true;
      }
      return false;
    };

    const route = scene.route;
    const loaded = route.filter((s) => s.loaded);
    const lastLoaded = route.reduce((acc, s, i) => (s.loaded ? i : acc), 0);
    const onRoute = new Set(route.map((s) => s.systemId));

    // 3. The other plans' routes, quietly, so the choices can be compared.
    if (scene.mode === 'route') {
      for (const other of scene.others) path(other.ids, '#3a4756', 1.5);
    }

    // 4. Where the loot sells: one circle per system, sized by what selling
    //    everything there would pay.
    if (scene.mode === 'market' && scene.market.length) {
      const top = scene.market[0].net || 1;
      for (const m of scene.market.slice().reverse()) {
        const p = pos(m.systemId);
        if (!p || !inView(p[0], p[1], 40)) continue;
        // Raised to a power so the best-paying systems stand out from the many
        // that pay a little.
        const r = 2.5 + 12 * Math.pow(m.net / top, 1.5);
        ctx.beginPath();
        ctx.arc(p[0], p[1], r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(227, 179, 65, 0.10)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(227, 179, 65, 0.4)';
        ctx.lineWidth = 1;
        ctx.stroke();
        hoverTargets.push({ x: p[0], y: p[1], r: Math.max(r, 7), system: systems.get(m.systemId), market: m });
      }
    }

    // 5. The chosen route: the trip home dashed, the loaded part solid.
    path(route.slice(lastLoaded).map((s) => s.systemId), '#566575', 1.5, [5, 5]);
    path(loaded.map((s) => s.systemId), '#4ecef8', scene.mode === 'market' ? 1.5 : 2.5);

    // 6. Its systems: a dot in the security colour, a ring where there is
    //    gank risk, a white ring on home and on the stops.
    const dots = [];
    const seen = new Set();
    route.forEach((s, i) => {
      const p = pos(s.systemId);
      if (!p || seen.has(s.systemId)) return;
      seen.add(s.systemId);
      const level = s.risk ? s.risk.level : 'low';
      const key = i === 0 || s.stops.length > 0;
      dots.push({ s, p, level, key, home: i === 0 });
    });
    for (const d of dots) {
      const [px, py] = d.p;
      if (d.level !== 'low') {
        ctx.beginPath();
        ctx.arc(px, py, 9, 0, Math.PI * 2);
        ctx.strokeStyle = RISK_COLORS[d.level];
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(px, py, d.key ? 5.5 : 3.5, 0, Math.PI * 2);
      ctx.fillStyle = d.s.loaded ? secColor(d.s.sec) : '#566575';
      ctx.fill();
      if (d.key) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      taken.push({ x: px - 7, y: py - 7, w: 14, h: 14, minor: !d.key });
      hoverTargets.push({ x: px, y: py, r: 10, system: systems.get(d.s.systemId), step: d.s });
    }

    // 7. Names and security numbers. The important ones claim space first.
    const rank = (d) => (d.home ? 0 : d.s.stops.length ? 1 : d.level === 'high' ? 2 : d.level === 'medium' ? 3 : d.s.loaded ? 4 : 5);
    const marketBy = new Map(scene.market.map((m) => [m.systemId, m]));
    for (const d of dots.slice().sort((a, b) => rank(a) - rank(b))) {
      if (scene.mode === 'market' && !d.key) continue;
      const name = d.home ? `${d.s.name} (home)` : d.s.stops.length ? `${d.s.name} ★` : d.s.name;
      label(d.p[0], d.p[1], name, d.s.sec, d.s.loaded ? '#e3e8ee' : '#8794a3', null, d.key);
    }
    if (scene.mode === 'route') {
      for (const other of scene.others) {
        for (const id of other.stopIds) {
          if (onRoute.has(id)) continue;
          const s = systems.get(id);
          const p = pos(id);
          if (!s || !p || !inView(p[0], p[1])) continue;
          ctx.beginPath();
          ctx.arc(p[0], p[1], 4, 0, Math.PI * 2);
          ctx.strokeStyle = '#8794a3';
          ctx.lineWidth = 1.5;
          ctx.stroke();
          taken.push({ x: p[0] - 5, y: p[1] - 5, w: 10, h: 10 });
          label(p[0], p[1], s.name, s.sec, '#8794a3');
        }
      }
    } else {
      // One label per region: its best-paying system (the closest one when
      // several pay the same, which is common with region-wide buy orders).
      const bestIn = new Map();
      for (const m of scene.market) {
        const cur = bestIn.get(m.region);
        if (!cur || m.net > cur.net || (m.net === cur.net && m.jumps < cur.jumps)) bestIn.set(m.region, m);
      }
      for (const m of [...bestIn.values()].sort((a, b) => b.net - a.net).slice(0, 10)) {
        if (onRoute.has(m.systemId) && dots.some((d) => d.key && d.s.systemId === m.systemId)) continue;
        const s = systems.get(m.systemId);
        const p = pos(m.systemId);
        if (s && p && inView(p[0], p[1])) label(p[0], p[1], s.name, s.sec, '#c5ced8', shortIsk(m.net));
      }
    }
    void marketBy;
  }

  function shortIsk(n) {
    const a = Math.abs(n);
    if (a >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
    if (a >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
    if (a >= 1e3) return `${Math.round(n / 1e3)}k`;
    return String(Math.round(n));
  }

  // ---- zoom, pan, tooltip ----
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (!view) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const { W, H } = size();
      const before = [view.cx + (mx - W / 2) / view.scale, view.cy - (my - H / 2) / view.scale];
      const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
      view.scale = Math.min(fit.scale * 25, Math.max(fit.scale * 0.25, view.scale * factor));
      view.cx = before[0] - (mx - W / 2) / view.scale;
      view.cy = before[1] + (my - H / 2) / view.scale;
      redraw();
    },
    { passive: false },
  );
  let drag = null;
  canvas.addEventListener('mousedown', (e) => {
    if (!view) return;
    drag = { x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy };
    canvas.classList.add('dragging');
  });
  window.addEventListener('mouseup', () => {
    drag = null;
    canvas.classList.remove('dragging');
  });
  window.addEventListener('mousemove', (e) => {
    if (!drag || !view) return;
    view.cx = drag.cx - (e.clientX - drag.x) / view.scale;
    view.cy = drag.cy + (e.clientY - drag.y) / view.scale;
    redraw();
  });
  canvas.addEventListener('dblclick', () => {
    if (!fit) return;
    view = { ...fit };
    redraw();
  });
  canvas.addEventListener('mousemove', (e) => {
    if (drag) return void (tip.hidden = true);
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    let best = null;
    for (const t of hoverTargets) {
      const d = Math.hypot(t.x - mx, t.y - my);
      if (d > t.r) continue;
      // Something on the route or a selling system beats a plain dot.
      const weight = d - (t.step ? 100 : t.market ? 50 : 0);
      if (!best || weight < best.weight) best = { ...t, weight };
    }
    if (!best || !best.system) return void (tip.hidden = true);
    const s = best.system;
    const lines = [];
    const step = best.step || (scene && scene.route.find((r) => r.systemId === s.id));
    if (step && step.risk) lines.push(...step.risk.reasons.slice(0, 3));
    else if (step && !step.loaded) lines.push('On the way home, with an empty hold');
    const m = best.market || (scene && scene.market.find((x) => x.systemId === s.id));
    if (m) lines.push(`Selling everything here: ${Math.round(m.net).toLocaleString('en-US')} ISK`, m.station, `${m.jumps} ${m.jumps === 1 ? 'jump' : 'jumps'} for the trip`);
    tip.replaceChildren();
    const head = document.createElement('b');
    head.textContent = `${s.name} `;
    const sec = document.createElement('span');
    sec.textContent = s.sec.toFixed(1);
    sec.style.color = secColor(s.sec);
    const reg = document.createElement('span');
    reg.textContent = `  ${regions.get(s.regionId) || ''}`;
    reg.className = 'small';
    const top = document.createElement('div');
    top.append(head, sec, reg);
    tip.append(top);
    for (const text of lines) {
      const row = document.createElement('div');
      row.className = 'small';
      row.textContent = text;
      tip.append(row);
    }
    tip.hidden = false;
    const { W } = size();
    tip.style.left = `${Math.min(mx + 14, W - tip.offsetWidth - 6)}px`;
    tip.style.top = `${my + 14}px`;
  });
  canvas.addEventListener('mouseleave', () => (tip.hidden = true));

  return { setData, show, redraw };
}
