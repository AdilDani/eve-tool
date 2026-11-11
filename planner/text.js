// Small text helpers shared by item-name and owner-name matching.

// Edit distance, giving up early once it exceeds `max`.
function levenshtein(a, b, max = 3) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

// The names closest to `query`: near-misspellings first, then names that
// contain every word of the query.
function closest(query, names, limit = 3) {
  const q = String(query).toLowerCase();
  const tokens = q.split(/\s+/).filter((t) => t.length > 1);
  const scored = [];
  for (const name of names) {
    const key = name.toLowerCase();
    let score = levenshtein(q, key, 3);
    if (score > 3 && tokens.length && tokens.every((tok) => key.includes(tok))) score = 3.5;
    if (score <= 3.5) scored.push([score, name]);
  }
  return scored.sort((a, b) => a[0] - b[0] || a[1].length - b[1].length).slice(0, limit).map((s) => s[1]);
}

module.exports = { levenshtein, closest };
