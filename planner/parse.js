// Turn pasted inventory text into { name, qty } rows.
// The EVE inventory window copies as tab-separated columns: name, quantity,
// then optional group / size / volume / price columns. Hand-typed lists
// ("Thruster Console 235", "235x Thruster Console") are accepted too.

const SEPARATORS = /[\s.,'’   ]/g;

// "1,351" / "1.351" / "1 351" -> 1351. Quantities are always whole numbers,
// so every separator is a thousands separator.
function parseQty(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  if (!/^\d[\d\s.,'’   ]*$/.test(t)) return null;
  const n = Number(t.replace(SEPARATORS, ''));
  return Number.isSafeInteger(n) ? n : null;
}

function cleanName(text) {
  return String(text || '')
    .replace(/ /g, ' ')
    .replace(/\*+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseLine(line) {
  if (!line.trim()) return null;
  if (line.includes('\t')) {
    const cols = line.split('\t');
    const name = cleanName(cols[0]);
    if (!name) return null;
    const qty = parseQty(cols[1]);
    // An empty quantity column means a single unstacked item.
    return { name, qty: qty == null ? 1 : qty };
  }
  const text = cleanName(line);
  let m = text.match(/^(\d[\d.,']*)\s*x\s+(.+)$/i); // 235x Name / 235 x Name
  if (m && parseQty(m[1]) != null) return { name: cleanName(m[2]), qty: parseQty(m[1]) };
  m = text.match(/^(.+?)\s+x\s*(\d[\d.,']*)$/i); // Name x235
  if (m && parseQty(m[2]) != null) return { name: cleanName(m[1]), qty: parseQty(m[2]) };
  m = text.match(/^(.+?)\s+(\d{1,3}(?:[ .,'’  ]\d{3})+|\d+)$/); // Name 235
  if (m && parseQty(m[2]) != null) return { name: cleanName(m[1]), qty: parseQty(m[2]) };
  return { name: text, qty: 1 };
}

// Returns rows merged by name (the same item on two lines is summed).
function parseInventory(text) {
  const merged = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const row = parseLine(line);
    if (!row || row.qty <= 0) continue;
    const key = row.name.toLowerCase();
    const prev = merged.get(key);
    if (prev) prev.qty += row.qty;
    else merged.set(key, { name: row.name, qty: row.qty });
  }
  return [...merged.values()];
}

module.exports = { parseInventory, parseQty, parseLine };
