/*
 * Designed (vector) floor plans.
 *
 * planMarkup() turns the drawing data from /api/plans plus the places on a level
 * into an SVG string. It is shared by the public map and the admin editor.
 *
 *   helpers = { typeOf(location) -> type key, color(typeKey) -> "#rrggbb", esc(text) -> escaped text }
 */

// Places that don't need a photo: stairs, lifts and toilets, which look the same everywhere.
// Add a type to NO_PHOTO_TYPES or a word to NO_PHOTO_NAMES to leave out more.
// Their info card shows a slim coloured header instead, and the admin panel hides the photo upload.
const NO_PHOTO_TYPES = ["stairs", "elevator"];
const NO_PHOTO_NAMES = /\b(toilets?|restrooms?|washrooms?|wc|corridor)\b/i;

function placeNeedsPhoto(location) {
  return !NO_PHOTO_TYPES.includes(location.type) && !NO_PHOTO_NAMES.test(location.label || "");
}

// Wraps a room name to fit a rotated rectangle and picks the largest font that fits.
// With `minSize` (a plan's `minLabel`), names never shrink below it: if the name doesn't fit at
// that size it is wrapped by width and allowed to spill slightly past the room (drawn with a halo).
function layoutPlanLabel(text, length, thickness, minSize) {
  const words = text.replace(/-/g, "- ").split(/\s+/).filter(Boolean);

  for (let size = 22; size >= (minSize || 9); size--) {
    const maxChars = Math.floor((length - 12) / (size * 0.68));
    const lines = [];
    let line = "";

    words.forEach(word => {
      const glue = line.endsWith("-") ? "" : " ";
      const next = line ? line + glue + word : word;
      if (next.length <= maxChars) line = next;
      else { if (line) lines.push(line); line = word; }
    });
    lines.push(line);

    if (lines.some(l => l.length > maxChars)) continue;
    if (lines.length * size * 1.2 <= thickness - 10) return { lines, size };
  }
  if (minSize) {
    // Wrap one word per line where needed, at the minimum size; it may overflow the room a little.
    const lines = [];
    let line = "";
    const maxChars = Math.max(6, Math.floor((length - 6) / (minSize * 0.68)));
    words.forEach(word => {
      const next = line ? line + (line.endsWith("-") ? "" : " ") + word : word;
      if (next.length <= maxChars) line = next;
      else { if (line) lines.push(line); line = word; }
    });
    lines.push(line);
    return { lines, size: minSize, overflow: true };
  }
  return { lines: [text], size: 9 };
}

const PLAN_GLYPHS = {
  stairs: '<path d="M-10 9 h7 v-7 h7 v-7 h7 v-7" fill="none" stroke="#fff" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>',
  elevator: `<rect x="-11" y="-12" width="22" height="24" rx="4" fill="none" stroke="#fff" stroke-width="2.6"/>
             <path d="M-5 -2 l3.4 -5 l3.4 5 z M1.6 2 l3.4 5 l3.4 -5 z" fill="#fff" transform="translate(-1.6 0)"/>`,
  prayer: '<path d="M-9 9 V3 a9 9 0 0 1 18 0 V9 z" fill="#fff"/><rect x="-1.3" y="-12" width="2.6" height="6" rx="1.2" fill="#fff"/>',
  f: '<circle cy="-8" r="3.2" fill="#fff"/><path d="M0 -3 l-7 12 h14 z" fill="#fff"/>',
  m: '<circle cy="-8" r="3.2" fill="#fff"/><rect x="-4" y="-3" width="8" height="13" rx="2.5" fill="#fff"/>'
};


// The outdoor site around the courtyard, laid out like the building overview (overview.js):
// motorcycle bays, the road with a moving car, car bays, trees, the pavilion, the court and
// the assembly point. Positions are the overview's site-plan angles/radii, turned to face the
// same way as the floor plans and squeezed a little (SITE_K) so they fit on the plan.
const PLAN_SITE = {
  centre: [652, 456], inner: 255, k: 1.3,
  motorcycles: [{ from: -114, to: -73, rows: [[262, 280], [284, 304]] }, { from: -60, to: -20, rows: [[270, 286], [286, 302]] }],
  cars: [[-115, -97, 334, 372, 6], [-88, -70, 334, 372, 6], [-58, -22, 316, 356, 11], [-56, -19, 455, 500, 11]],
  planting: [[-114, -73, 306, 332], [-59, -26, 410, 450]],
  pavilion: { at: [-92.5, 341], size: 36 },
  road: { from: -108, to: -26, width: 26, r: a => (a <= -75 ? 386 : a >= -55 ? 372 : 386 - (a + 75) * 0.7) },
  trees: [[-58.7, 419, 0], [-53, 428, 0], [-47.1, 445, 1], [-41, 438, 0], [-34.7, 441, 1], [-27.7, 444, 0]],
  assembly: [497, 140], court: { centre: [262, 868], size: 125, turn: -42 }
};

function planSurroundings(plan, uid) {
  const c = plan.courtyard, S = PLAN_SITE, k = S.k;
  if (!c) return "";
  const ringR = c.r + 34;
  const f1 = v => v.toFixed(1);
  const radius = r => ringR + (r - S.inner) * k;
  const toData = (px, py) => {
    const dx = px - S.centre[0], dy = py - S.centre[1], r = Math.hypot(dx, dy) || 1, R = radius(r);
    return [c.cx - dx / r * R, c.cy - dy / r * R];
  };
  const pol = (deg, r) => toData(S.centre[0] + Math.cos(deg * Math.PI / 180) * r, S.centre[1] + Math.sin(deg * Math.PI / 180) * r);
  const pathOf = pts => pts.map((p, i) => `${i ? "L" : "M"}${f1(p[0])} ${f1(p[1])}`).join(" ");
  const arcPts = (a0, a1, r) => {
    const n = Math.max(2, Math.ceil(Math.abs(a1 - a0)));
    return Array.from({ length: n + 1 }, (_, i) => pol(a0 + (a1 - a0) * i / n, typeof r === "function" ? r(a0 + (a1 - a0) * i / n) : r));
  };
  const band = (a0, a1, r0, r1) => pathOf([...arcPts(a0, a1, r1), ...arcPts(a1, a0, r0)]) + " Z";
  const lines = (a0, a1, r0, r1, n) => Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + (a1 - a0) * i / n, [x0, y0] = pol(a, r0), [x1, y1] = pol(a, r1);
    return `<line x1="${f1(x0)}" y1="${f1(y0)}" x2="${f1(x1)}" y2="${f1(y1)}"/>`;
  }).join("");
  const vehicles = (a0, a1, r0, r1, n, pattern, cls, fill = 0.72, thick = 0.62) => Array.from({ length: n }, (_, i) => {
    if (!pattern[i % pattern.length]) return "";
    const a = a0 + (a1 - a0) * (i + 0.5) / n, [x, y] = pol(a, (r0 + r1) / 2);
    const [ix, iy] = pol(a, r0), [ox, oy] = pol(a, r1);
    const len = Math.hypot(ox - ix, oy - iy) * fill, wide = Math.abs(a1 - a0) / n * Math.PI / 180 * radius((r0 + r1) / 2) * thick;
    const rot = Math.atan2(oy - iy, ox - ix) * 180 / Math.PI;
    return `<rect class="${cls} c${i % 4}" x="${f1(-len / 2)}" y="${f1(-wide / 2)}" width="${f1(len)}" height="${f1(wide)}" rx="${f1(Math.min(6, wide / 3))}"
      transform="translate(${f1(x)} ${f1(y)}) rotate(${f1(rot)})" style="--k:${i}"/>`;
  }).join("");

  const carRows = S.cars.map(([a0, a1, r0, r1, n], j) => `
    <path d="${band(a0, a1, r0, r1)}" class="ov-lot"/>
    <g class="ov-bays">${lines(a0, a1, r0, r1, n)}</g>
    ${vehicles(a0, a1, r0, r1, n, [[1, 1, 0, 1, 0, 1], [0, 1, 1, 0, 1, 1], [1, 0, 1, 1, 1, 0, 0, 1], [0, 1, 1, 1, 0, 1, 0, 1, 1]][j], "ov-parked")}`).join("");
  const motorRows = S.motorcycles.map(side => side.rows.map(([r0, r1], j) => {
    const n = Math.round(Math.abs(side.to - side.from) / 1.15);
    return `<path d="${band(side.from, side.to, r0, r1)}" class="ov-motor-lot"/>
      <g class="ov-bays thin">${lines(side.from, side.to, r0, r1, n)}</g>
      ${vehicles(side.from, side.to, r0, r1, n, j ? [0, 1, 1, 0, 0, 1, 0, 1, 1, 1, 0, 0] : [1, 0, 0, 1, 1, 1, 0, 0, 1, 0, 1, 0], "ov-bike", 0.7, 0.55)}`;
  }).join("")).join("");
  const motorLabels = S.motorcycles.map((side, i) => `
    <path id="${uid}-motor${i}" d="${pathOf(arcPts(side.to, side.from, side.rows[1][1] + 22))}" fill="none"/>
    <text class="ov-lot-label small"><textPath href="#${uid}-motor${i}" startOffset="50%" text-anchor="middle">MOTORCYCLES</textPath></text>`).join("");

  const RD = S.road, edge = s => a => RD.r(a) + s * RD.width / 2;
  const road = `
    <path d="${pathOf([...arcPts(RD.from, RD.to, edge(1)), ...arcPts(RD.to, RD.from, edge(-1))])} Z" class="ov-aisle"/>
    <path d="${pathOf(arcPts(RD.from + 1, RD.to - 1, RD.r))}" class="ov-aisle-line"/>
    <g class="ov-car"><rect x="-24" y="-12" width="48" height="24" rx="7"/><rect x="4" y="-9" width="12" height="18" rx="3" class="ov-car-glass"/>
      <animateMotion dur="14s" repeatCount="indefinite" rotate="auto" keyPoints="0;1;1;0;0" keyTimes="0;0.46;0.5;0.96;1" calcMode="linear"
        path="${pathOf(arcPts(RD.from + 2, RD.to - 2, RD.r))}"/></g>`;

  const planting = S.planting.map(([a0, a1, r0, r1]) => `<path d="${band(a0, a1, r0, r1)}" class="ov-verge"/>`).join("");
  const trees = S.trees.map(([a, r, big], i) => {
    const [x, y] = pol(a, r);
    return `<circle class="ov-park-tree" cx="${f1(x)}" cy="${f1(y)}" r="${big ? 30 : 18}" style="--d:${(i * 0.4).toFixed(1)}s"/>`;
  }).join("");
  const [pvx, pvy] = pol(...S.pavilion.at), pv = S.pavilion.size * k;
  const pavilion = `<rect class="ov-pavilion" x="${f1(pvx - pv / 2)}" y="${f1(pvy - pv / 2)}" width="${f1(pv)}" height="${f1(pv)}" rx="6"/>`;
  const [asx, asy] = toData(...S.assembly);
  const assembly = `
    <g class="ov-assembly" transform="translate(${f1(asx)} ${f1(asy)}) scale(0.8)">
      <g class="ov-pin"><path d="M0 0 C-14 -26 -38 -40 -38 -70 A38 38 0 1 1 38 -70 C38 -40 14 -26 0 0 Z"/><circle cy="-70" r="15" class="ov-pin-dot"/></g>
      <text y="-118" text-anchor="middle">ASSEMBLY POINT</text>
    </g>`;
  const [ctx2, cty] = toData(...S.court.centre), cs = S.court.size * k, cell = cs / 3;
  const court = `
    <g class="ov-court" transform="translate(${f1(ctx2)} ${f1(cty)}) rotate(${S.court.turn})">
      <rect x="${f1(-cs / 2)}" y="${f1(-cs / 2)}" width="${f1(cs)}" height="${f1(cs)}" rx="6"/>
      ${[1, 2].map(i => `<line x1="${f1(-cs / 2 + i * cell)}" y1="${f1(-cs / 2)}" x2="${f1(-cs / 2 + i * cell)}" y2="${f1(cs / 2)}"/><line x1="${f1(-cs / 2)}" y1="${f1(-cs / 2 + i * cell)}" x2="${f1(cs / 2)}" y2="${f1(-cs / 2 + i * cell)}"/>`).join("")}
    </g>`;
  const [lx, ly] = pol(-36, 532);

  return `<g class="plan-site">
    <defs><pattern id="${uid}-paving" width="46" height="46" patternUnits="userSpaceOnUse"><path d="M46 0H0V46" fill="none" class="ov-paving-line"/></pattern></defs>
    <rect width="${plan.size[0]}" height="${plan.size[1]}" class="ov-ground"/>
    <rect width="${plan.size[0]}" height="${plan.size[1]}" fill="url(#${uid}-paving)"/>
    ${court}${planting}${road}${carRows}${motorRows}${trees}${motorLabels}
    <text class="ov-lot-label" text-anchor="middle" transform="translate(${f1(lx)} ${f1(ly)}) rotate(54)">CAR PARK</text>
    ${pavilion}${assembly}
  </g>`;
}

function planMarkup(plan, places, nodes, floorKey, helpers) {
  const { typeOf, color, esc } = helpers;
  const [w, h] = plan.size;
  const uid = "plan" + floorKey;
  const path = pts => pts.map((p, i) => `${i ? "L" : "M"}${p[0]} ${p[1]}`).join(" ");

  const court = plan.courtyard ? `
    <g class="plan-court">
      <circle cx="${plan.courtyard.cx}" cy="${plan.courtyard.cy}" r="${plan.courtyard.r}" fill="#dcd5c7"/>
      <circle cx="${plan.courtyard.cx}" cy="${plan.courtyard.cy}" r="${plan.courtyard.r - 46}" fill="#d2dcc6"/>
      <circle cx="${plan.courtyard.cx}" cy="${plan.courtyard.cy}" r="${plan.courtyard.r - 160}" fill="none" stroke="#ebe5d8" stroke-width="30"/>
      <circle cx="${plan.courtyard.cx}" cy="${plan.courtyard.cy}" r="${plan.courtyard.r - 160}" fill="none" stroke="#c4cdb8" stroke-width="2" stroke-dasharray="14 12"/>
      <g transform="translate(${plan.courtyard.fx} ${plan.courtyard.fy})">
        <circle r="66" fill="#c2d2b5"/><circle r="66" fill="none" stroke="#fff" stroke-width="4" opacity=".7"/>
        <rect x="-4" y="6" width="8" height="26" rx="3" fill="#7a6a58"/>
        <circle cy="-8" r="30" fill="#7f9373"/><circle cx="-14" cy="2" r="18" fill="#8da281"/><circle cx="15" cy="3" r="17" fill="#6f8663"/>
      </g>
      <text x="${plan.courtyard.fx}" y="${plan.courtyard.fy + 120}" text-anchor="middle" class="plan-court-label">COURTYARD</text>
    </g>` : "";

  const floors = (plan.floors || []).map(pts => `<polygon class="plan-floor" points="${pts.map(q => q.join(",")).join(" ")}"/>`).join("");

  const [divTop, divBottom] = plan.dividerSpan || [236, 440];
  const dividers = (plan.dividers || []).map(x =>
    `<line x1="${x}" y1="${divTop}" x2="${x}" y2="${divBottom}" class="plan-divider"/>`).join("");

  // Walkways traced from the original drawing (filled outlines), drawn in the same style as corridors.
  const walkD = (plan.walkways || []).map(path).map(d => d + " Z").join(" ");
  const walkways = walkD
    ? `<path d="${walkD}" class="plan-corridor-edge plan-walkway-edge" fill-rule="evenodd"/><path d="${walkD}" class="plan-walkway" fill-rule="evenodd"/>`
    : "";

  const blocks = (plan.blocks || []).map(b => `
    <g transform="translate(${b.x} ${b.y})">
      <rect x="-62" y="-22" width="124" height="44" rx="22" class="plan-block-pill"/>
      <text y="6" text-anchor="middle" class="plan-block-text">BLOCK ${b.name}</text>
    </g>`).join("");

  const corridors =
    (plan.corridors || []).map(c => `<path d="${path(c.points)}" class="plan-corridor-edge" style="stroke-width:${c.width + 10}px"/>`).join("") +
    (plan.corridors || []).map(c => `<path d="${path(c.points)}" class="plan-corridor" style="stroke-width:${c.width}px"/>`).join("");

  // Stairs, lifts and small prayer-room icons are drawn as round badges; real rooms keep their shape.
  const isConnector = loc => ["stairs", "elevator"].includes(typeOf(loc)) || (typeOf(loc) === "prayer" && loc.shape.length === 8);

  const rooms = places.filter(l => !isConnector(l)).map(loc => {
    const pts = loc.shape;

    // Rectangles are measured from their corners; irregular shapes carry their own label box.
    let [cx, cy, angle, length, thickness] = loc.labelBox || [
      pts.reduce((s, p) => s + p[0], 0) / pts.length,
      pts.reduce((s, p) => s + p[1], 0) / pts.length,
      Math.atan2(pts[1][1] - pts[0][1], pts[1][0] - pts[0][0]) * 180 / Math.PI,
      Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]),
      Math.hypot(pts[2][0] - pts[1][0], pts[2][1] - pts[1][1])
    ];

    if (angle > 90) angle -= 180;
    if (angle < -90) angle += 180;

    const text = layoutPlanLabel(loc.shortLabel || loc.label, length, thickness, plan.minLabel);
    const lineHeight = text.size * 1.2;
    const start = -((text.lines.length - 1) * lineHeight) / 2 + text.size * 0.34;

    return `
    <g class="plan-room" style="--rc:${color(typeOf(loc))}">
      <polygon points="${pts.map(p => p.join(",")).join(" ")}" filter="url(#${uid}-shadow)"/>
      <text transform="translate(${cx} ${cy}) rotate(${angle})" text-anchor="middle" font-size="${text.size}"${text.overflow ? ' class="plan-label-halo"' : ""}>
        ${text.lines.map((line, i) => `<tspan x="0" y="${start + i * lineHeight}">${esc(line)}</tspan>`).join("")}
      </text>
    </g>`;
  }).join("");

  const badges = places.filter(isConnector).filter(l => nodes[l.id]).map(loc => {
    const { x, y } = nodes[loc.id];
    const type = typeOf(loc);
    return `<g transform="translate(${x} ${y}) scale(${plan.badgeScale || 1})" class="plan-badge" style="--rc:${color(type)}">
      <circle r="27" filter="url(#${uid}-shadow)"/>${PLAN_GLYPHS[type]}</g>`;
  }).join("");

  const toilets = (plan.toilets || []).map(([x, y, kind]) => `
    <g transform="translate(${x} ${y}) scale(${plan.badgeScale || 1})" class="plan-toilet"><rect x="-19" y="-19" width="38" height="38" rx="11"/>${PLAN_GLYPHS[kind]}</g>`).join("");

  return `
    <svg class="plan-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <filter id="${uid}-shadow" x="-10%" y="-10%" width="120%" height="130%">
          <feDropShadow dx="0" dy="3" stdDeviation="4" flood-color="#392e26" flood-opacity="0.22"/>
        </filter>
      </defs>
      <rect width="${w}" height="${h}" class="plan-ground"/>
      ${planSurroundings(plan, uid)}${court}${floors}${dividers}${walkways}${corridors}${rooms}${toilets}${badges}${blocks}
    </svg>`;
}
