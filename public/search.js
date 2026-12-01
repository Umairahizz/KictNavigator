/*
 * Place search, shared by the public map and the admin panel.
 *
 * searchPlaces(places, query) -> places that match, best first.
 *
 * Forgiving on purpose: "lt1", "LT 1", "lt-1" and "lecture theatre 1" all find ICT LT1;
 * "e5-01" = "e5 1"; "ru6" finds Research Unit 6; "toilet", "tandas", "wc" find toilets;
 * small typos ("lecure") and partial words ("semin") still work.
 */

// Short forms people type <-> the words in the place names.
const SEARCH_ABBREVIATIONS = {
  lt: ["lecture theatre", "lecture theater", "lecture hall"],
  lr: ["lecture room", "classroom"],
  tl: ["teaching lab", "teaching laboratory"],
  ru: ["research unit"],
  mph: ["multi purpose hall", "multipurpose hall"],
  pg: ["postgraduate", "post graduate"],
  cs: ["computer science"],
  is: ["information systems"],
  lis: ["library and information science", "library information science"],
  it: ["information technology"],
  hfrc: ["hamzah fansuri resources centre"],
  csce: ["cyber security centre"],
  dept: ["department"],
  comp: ["computer", "computational"],
  intel: ["intelligence"]
};

// Words that mean the same thing (English / Malay / everyday words).
const SEARCH_SYNONYMS = [
  ["toilet", "toilets", "restroom", "washroom", "wc", "tandas", "bathroom", "loo"],
  ["musolla", "surau", "prayer", "mosque", "solat", "masjid"],
  ["lift", "elevator", "lif"],
  ["stairs", "staircase", "tangga", "steps"],
  ["lab", "laboratory", "makmal"],
  ["office", "pejabat"],
  ["lecturer", "lecturers", "staff", "pensyarah"],
  ["library", "perpustakaan"],
  ["room", "bilik"],
  ["meeting", "mesyuarat"],
  ["lounge", "rest", "resting"],
  ["centre", "center"],
  ["multipurpose", "multi purpose"],
  ["multimedia", "multi media"],
  ["theatre", "theater"]
];

function searchNormalize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/\b0+(\d)/g, "$1")
    .trim();
}

// Splits camelCase ids like "L4C_HCILab" before normalising.
const searchIdText = id => String(id || "").replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");

const SEARCH_CACHE = new WeakMap();   // kept off the place objects so it is never saved

function searchIndex(place) {
  const cached = SEARCH_CACHE.get(place);
  if (cached && cached.key === place.label + place.keywords + place.shortLabel) return cached;

  // Keywords usually end in "block x level n": that part goes into the low-weight context.
  const keywords = String(place.keywords || "").replace(/\bblock [a-e]\b|\blevel \d\b/gi, " ");
  const typeName = typeof LOCATION_TYPES !== "undefined" && LOCATION_TYPES[place.type] ? LOCATION_TYPES[place.type].name : place.type;
  let main = " " + searchNormalize([place.label, place.shortLabel, keywords, typeName].join(" ")) + " ";

  for (const [abbr, phrases] of Object.entries(SEARCH_ABBREVIATIONS)) {
    const forms = phrases.map(searchNormalize);
    if (main.includes(` ${abbr} `) || forms.some(p => main.includes(` ${p} `))) main += `${abbr} ${forms.join(" ")} `;
  }
  for (const group of SEARCH_SYNONYMS) {
    const forms = group.map(searchNormalize);
    if (forms.some(w => main.includes(` ${w} `))) main += forms.join(" ") + " ";
  }

  const context = searchNormalize(`block ${place.block} blk ${place.block} level ${place.floor} floor ${place.floor} l${place.floor} ${searchIdText(place.id)}`);
  const entry = {
    key: place.label + place.keywords + place.shortLabel,
    label: searchNormalize(place.shortLabel || place.label),
    fullLabel: searchNormalize(place.label),
    main: new Set(main.trim().split(" ")),
    context: new Set(context.split(" ")),
    compact: searchNormalize(`${place.label} ${place.shortLabel || ""}`).replace(/ /g, "") + "|" + searchNormalize(searchIdText(place.id)).replace(/ /g, "")
  };
  SEARCH_CACHE.set(place, entry);
  return entry;
}

function searchEditDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = cur[0];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

// How well one typed word matches a set of words (0 = not at all).
function searchTokenScore(token, words, weight) {
  if (words.has(token)) return 3 * weight;
  const numeric = /^\d+$/.test(token);
  let best = 0;
  for (const w of words) {
    if (numeric) {
      if (/^\d+$/.test(w) && w.startsWith(token)) best = Math.max(best, 1 * weight);
      continue;
    }
    if (token.length >= 2 && w.startsWith(token)) best = Math.max(best, 2 * weight);
    else if (token.length >= 3 && w.includes(token)) best = Math.max(best, 1 * weight);
    else if (token.length >= 4 && w.length >= 3) {
      const typo = searchEditDistance(token, w.slice(0, Math.max(w.length, token.length)), 1) <= 1 ||
                   (w.length > token.length && searchEditDistance(token, w.slice(0, token.length), 1) <= 1);
      if (typo) best = Math.max(best, 0.6 * weight);
    }
  }
  return best;
}

function searchPlaces(places, query) {
  // "l4", "level 4", "floor 4", "aras 4" and "block d", "blk d" narrow the search instead of being matched as words.
  let raw = String(query || "").toLowerCase(), floor = "", block = "";
  raw = raw.replace(/\b(?:l|lvl|level|floor|aras|tingkat)\s*-?\s*([1-5])\b/, (_, n) => { floor = n; return " "; });
  raw = raw.replace(/\b(?:block|blk|blok)\s*-?\s*([a-e])\b/, (_, b) => { block = b.toUpperCase(); return " "; });
  if (floor || block) places = places.filter(p => (!floor || String(p.floor) === floor) && (!block || p.block === block));

  const q = searchNormalize(raw);
  if (!q) return places.slice();
  const tokens = q.split(" ");
  const qCompact = q.replace(/ /g, "");

  const scored = [];
  for (const place of places) {
    const idx = searchIndex(place);
    let score = 0, ok = true;
    for (const t of tokens) {
      const s = Math.max(searchTokenScore(t, idx.main, 1), searchTokenScore(t, idx.context, 0.4));
      if (!s) { ok = false; break; }
      score += s;
    }
    const compactHit = qCompact.length >= 3 && idx.compact.includes(qCompact);
    if (!ok && !compactHit) continue;
    if (compactHit) score += 4;
    if (idx.label === q || idx.fullLabel === q) score += 12;
    else if (idx.label.startsWith(q) || idx.fullLabel.startsWith(q)) score += 6;
    else if (idx.label.endsWith(" " + q) || idx.fullLabel.endsWith(" " + q)) score += 5;
    scored.push({ place, score });
  }

  return scored
    .sort((a, b) => b.score - a.score || a.place.label.length - b.place.label.length || a.place.label.localeCompare(b.place.label))
    .map(s => s.place);
}
