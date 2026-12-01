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

  for (let size = 17; size >= (minSize || 9); size--) {
    const maxChars = Math.floor((length - 18) / (size * 0.68));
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
      <rect width="${w}" height="208" class="plan-header"/>
      <text x="46" y="108" class="plan-title">${esc(plan.title)}</text>
      <text x="48" y="150" class="plan-subtitle">${esc(plan.subtitle)}  ·  ${esc(plan.caption)}</text>
      ${court}${floors}${dividers}${walkways}${corridors}${rooms}${toilets}${badges}${blocks}
    </svg>`;
}
