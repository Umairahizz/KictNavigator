/*
 * Building overview: an animated top view of the whole KICT site, shown under the
 * "Building" button instead of every floor plan at once.
 *
 * Traced from the KICT Level 1 site plan (the framed plan in the building): the ring of
 * Blocks A–E around the circular plaza, the car bays and motorcycle bays on both sides of
 * the entrance (beside Block A and to the north-east), the road, the trees, the assembly
 * point and the court. The building itself comes from the Level 1 floor-plan data, so it
 * stays in step with the rooms. Click a block to choose a level.
 */

/* Site-plan measurements, in pixels of the site-plan photo (1280 × 960).
 * Positions around the plaza are [angle°, radius px] from the plaza centre
 * (0° = east/right, -90° = north/up). */
const SITE_PHOTO = {
  centre: [652, 456],
  // The plaza centre is pinned to the centre of the building's courtyard ring in the floor-plan
  // data, and this distance (the building's inner wall, around the plaza) to the ring's inner walkway.
  buildingInnerR: 255,

  plaza: { lawn: 150, innerRing: 176, ringIn: 214, ringOut: 232, paving: 240 },

  // Motorcycle bays (hatched on the plan): two back-to-back rows on each side.
  motorcycles: [
    { from: -114, to: -73, rows: [[262, 280], [284, 304]] },   // left side, beside Block A
    { from: -60, to: -20, rows: [[270, 286], [286, 302]] }     // right side, north-east
  ],
  // Car bays: [from°, to°, inner r, outer r, bays].
  cars: [
    [-115, -97, 334, 372, 6],    // beside Block A (left of the pavilion)
    [-88, -70, 334, 372, 6],     // right of the pavilion
    [-58, -22, 316, 356, 11],    // north-east, inside the road
    [-56, -19, 455, 500, 11]     // north-east, outer row beyond the trees
  ],
  planting: [[-114, -73, 306, 332], [-59, -26, 410, 450]],
  pavilion: { at: [-92.5, 341], size: 36 },
  // Road (the white dashes): centre radius changes from the top to the north-east.
  road: { from: -108, to: -26, width: 26, r: a => (a <= -75 ? 386 : a >= -55 ? 372 : 386 - (a + 75) * 0.7) },
  trees: [[-58.7, 419, 0], [-53, 428, 0], [-47.1, 445, 1], [-41, 438, 0], [-34.7, 441, 1], [-27.7, 444, 0]],
  assembly: [497, 140],
  // The court sits off the south-west corner of Block B (nudged out of the building, whose data outline is a little larger there).
  court: { centre: [262, 868], size: 125, turn: -42 },
  walks: [90, 180]
};

function overviewBlockInfo() {
  const info = {};
  LOCATIONS.forEach(l => {
    const b = info[l.block] || (info[l.block] = { floors: new Set(), places: 0 });
    b.floors.add(l.floor);
    b.places++;
  });
  return info;
}

function overviewMarkup() {
  const plan = state.plans["1"];
  if (!plan || !plan.courtyard) return "";

  const S = SITE_PHOTO;
  // Drawn the same way round as the floor plans. The site-plan photo faces the other way,
  // so photo positions are turned 180° about the plaza centre in toData().
  const { cx: ccx, cy: ccy } = plan.courtyard;
  const t = p => p;

  // Site-plan photo pixels -> floor-plan data units, keeping the plaza concentric with the
  // building's courtyard ring (centre = courtyard centre, inner wall = nearest ring walkway).
  const ringR = Math.min(...(plan.corridors || []).flatMap(cr => cr.points).map(p => Math.hypot(p[0] - ccx, p[1] - ccy)));
  // Inside the building wall the plaza is scaled to fit the ring; beyond it, distances keep the
  // scale of the building's rooms (fitted on 13 rooms: ≈ 1.8 data units per photo pixel), so the
  // car parks keep their true size. Both share the plaza centre, so everything stays round.
  const kIn = ringR / S.buildingInnerR, kOut = 1.8;
  const k = kOut;                                     // data units per photo pixel (sizes of bays, court, pavilion)
  const radius = r => (r <= S.buildingInnerR ? r * kIn : ringR + (r - S.buildingInnerR) * kOut);
  const toData = (px, py) => {
    const dx = px - S.centre[0], dy = py - S.centre[1], r = Math.hypot(dx, dy) || 1;
    const R2 = radius(r);
    return [ccx - dx / r * R2, ccy - dy / r * R2];
  };
  const pol = (deg, r) => toData(S.centre[0] + Math.cos(deg * Math.PI / 180) * r, S.centre[1] + Math.sin(deg * Math.PI / 180) * r);
  const [cx, cy] = [ccx, ccy];                        // plaza centre = courtyard centre

  const f1 = v => v.toFixed(1);
  const pathOf = pts => pts.map((p, i) => `${i ? "L" : "M"}${f1(p[0])} ${f1(p[1])}`).join(" ");
  const poly = pts => pts.map(p => p.map(Math.round).join(",")).join(" ");
  const arcPts = (a0, a1, r) => {
    const n = Math.max(2, Math.ceil(Math.abs(a1 - a0)));
    return Array.from({ length: n + 1 }, (_, i) => pol(a0 + (a1 - a0) * i / n, typeof r === "function" ? r(a0 + (a1 - a0) * i / n) : r));
  };
  const band = (a0, a1, r0, r1) => pathOf([...arcPts(a0, a1, r1), ...arcPts(a1, a0, r0)]) + " Z";
  const radial = (ang, r0, r1) => { const [x0, y0] = pol(ang, r0), [x1, y1] = pol(ang, r1); return `<line x1="${f1(x0)}" y1="${f1(y0)}" x2="${f1(x1)}" y2="${f1(y1)}"/>`; };
  const lines = (a0, a1, r0, r1, n) => Array.from({ length: n + 1 }, (_, i) => radial(a0 + (a1 - a0) * i / n, r0, r1)).join("");

  const rooms = LOCATIONS.filter(l => l.floor === "1" && l.shape && !["stairs", "elevator"].includes(l.type))
    .map(l => ({ ...l, pts: l.shape.map(t) }));
  const wings = (plan.floors || []).map(w => w.map(t));
  const corridors = (plan.corridors || []).map(cr => ({ width: cr.width, pts: cr.points.map(t) }));

  /* ---- block labels: just outside each block, facing away from the plaza ---- */
  const info = overviewBlockInfo();
  const blocks = [...new Set(rooms.map(r => r.block))].sort();
  const roomBoxes = rooms.map(r => [Math.min(...r.pts.map(p => p[0])), Math.min(...r.pts.map(p => p[1])), Math.max(...r.pts.map(p => p[0])), Math.max(...r.pts.map(p => p[1]))]);
  const insideWing = (x, y) => wings.some(w => {
    let hit = false;
    for (let i = 0, j = w.length - 1; i < w.length; j = i++) {
      if ((w[i][1] > y) !== (w[j][1] > y) && x < (w[j][0] - w[i][0]) * (y - w[i][1]) / (w[j][1] - w[i][1]) + w[i][0]) hit = !hit;
    }
    return hit;
  });
  const clear = (x, y) =>
    !roomBoxes.some(([x0, y0, x1, y1]) => x + 130 > x0 && x - 130 < x1 && y + 48 > y0 && y - 48 < y1) &&
    ![[-125, -44], [125, -44], [-125, 44], [125, 44], [0, 0]].some(([ox, oy]) => insideWing(x + ox, y + oy));
  const tags = {};
  blocks.forEach(block => {
    const pts = rooms.filter(r => r.block === block).flatMap(r => r.pts);
    const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const ang = Math.atan2(my - cy, mx - cx);
    let dist = 0;
    while (dist < 900 && !clear(mx + Math.cos(ang) * dist, my + Math.sin(ang) * dist)) dist += 20;
    tags[block] = [mx + Math.cos(ang) * dist, my + Math.sin(ang) * dist];
  });

  /* ---- plaza ---- */
  const P = S.plaza;
  const spokes = Array.from({ length: 20 }, (_, i) => radial(i * 18 + 9, P.innerRing, P.ringIn).replace("/>", ` style="--k:${i}"/>`)).join("");
  const columns = Array.from({ length: 24 }, (_, i) => {
    const [x, y] = pol(i * 15 + 7.5, (P.ringIn + P.ringOut) / 2);
    return `<circle cx="${f1(x)}" cy="${f1(y)}" r="7" style="--k:${i}"/>`;
  }).join("");
  const walks = S.walks.map(ang => radial(ang, P.paving - 6, P.paving + 90)).join("");

  /* ---- parking ---- */
  // Parked cars / motorcycles: fixed patterns, so the drawing doesn't change between visits.
  const vehicles = (a0, a1, r0, r1, n, pattern, cls, fill = 0.72, thick = 0.62) => Array.from({ length: n }, (_, i) => {
    if (!pattern[i % pattern.length]) return "";
    const ang = a0 + (a1 - a0) * (i + 0.5) / n;
    const [x, y] = pol(ang, (r0 + r1) / 2);
    const [ix, iy] = pol(ang, r0), [ox, oy] = pol(ang, r1);
    const len = Math.hypot(ox - ix, oy - iy) * fill;
    const wide = Math.abs(a1 - a0) / n * Math.PI / 180 * radius((r0 + r1) / 2) * thick;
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
    return `
      <path d="${band(side.from, side.to, r0, r1)}" class="ov-motor-lot"/>
      <g class="ov-bays thin">${lines(side.from, side.to, r0, r1, n)}</g>
      ${vehicles(side.from, side.to, r0, r1, n, j ? [0, 1, 1, 0, 0, 1, 0, 1, 1, 1, 0, 0] : [1, 0, 0, 1, 1, 1, 0, 0, 1, 0, 1, 0], "ov-bike", 0.7, 0.55)}`;
  }).join("")).join("");

  const motorLabels = S.motorcycles.map((side, i) => {
    // just outside the rows; the path runs backwards so the text reads upright now the photo is turned
    const r = side.rows[1][1] + 22;
    return `<path id="ovMotor${i}" d="${pathOf(arcPts(side.to, side.from, r))}" fill="none"/>
      <text class="ov-lot-label small"><textPath href="#ovMotor${i}" startOffset="50%" text-anchor="middle">MOTORCYCLES</textPath></text>`;
  }).join("");

  const RD = S.road;
  const roadEdge = s => ang => RD.r(ang) + s * RD.width / 2;
  const road = `
      <path d="${pathOf([...arcPts(RD.from, RD.to, roadEdge(1)), ...arcPts(RD.to, RD.from, roadEdge(-1))])} Z" class="ov-aisle"/>
      <path d="${pathOf(arcPts(RD.from + 1, RD.to - 1, RD.r))}" class="ov-aisle-line"/>
      <g class="ov-car"><rect x="-24" y="-12" width="48" height="24" rx="7"/><rect x="4" y="-9" width="12" height="18" rx="3" class="ov-car-glass"/>
        <animateMotion dur="14s" repeatCount="indefinite" rotate="auto" keyPoints="0;1;1;0;0" keyTimes="0;0.46;0.5;0.96;1" calcMode="linear"
          path="${pathOf(arcPts(RD.from + 2, RD.to - 2, RD.r))}"/></g>`;

  const planting = S.planting.map(([a0, a1, r0, r1]) => `<path d="${band(a0, a1, r0, r1)}" class="ov-verge"/>`).join("");
  const trees = S.trees.map(([ang, r, big], i) => {
    const [x, y] = pol(ang, r);
    return `<circle class="ov-park-tree" cx="${f1(x)}" cy="${f1(y)}" r="${big ? 30 : 18}" style="--d:${(i * 0.4).toFixed(1)}s"/>`;
  }).join("");

  const [pvx, pvy] = pol(...S.pavilion.at);
  const pv = S.pavilion.size * k;
  const pavilion = `<rect class="ov-pavilion" x="${f1(pvx - pv / 2)}" y="${f1(pvy - pv / 2)}" width="${f1(pv)}" height="${f1(pv)}" rx="6"/>`;

  const [asx, asy] = toData(...S.assembly);
  const assembly = `
    <g class="ov-assembly" transform="translate(${f1(asx)} ${f1(asy)})">
      <g class="ov-pin"><path d="M0 0 C-14 -26 -38 -40 -38 -70 A38 38 0 1 1 38 -70 C38 -40 14 -26 0 0 Z"/><circle cy="-70" r="15" class="ov-pin-dot"/></g>
      <text y="-118" text-anchor="middle">ASSEMBLY POINT</text>
    </g>`;

  const [ctx2, cty] = toData(...S.court.centre);
  const cs = S.court.size * k, cell = cs / 3;
  const court = `
    <g class="ov-court" transform="translate(${f1(ctx2)} ${f1(cty)}) rotate(${S.court.turn})">
      <rect x="${f1(-cs / 2)}" y="${f1(-cs / 2)}" width="${f1(cs)}" height="${f1(cs)}" rx="6"/>
      ${[1, 2].map(i => `<line x1="${f1(-cs / 2 + i * cell)}" y1="${f1(-cs / 2)}" x2="${f1(-cs / 2 + i * cell)}" y2="${f1(cs / 2)}"/><line x1="${f1(-cs / 2)}" y1="${f1(-cs / 2 + i * cell)}" x2="${f1(cs / 2)}" y2="${f1(-cs / 2 + i * cell)}"/>`).join("")}
    </g>`;

  /* ---- view box ---- */
  const allPts = [...wings.flat(), ...rooms.flatMap(r => r.pts),
    ...arcPts(-60, -10, 510), ...arcPts(-120, -60, 410), [asx, asy - 150], [asx - 160, asy - 150], [asx + 160, asy - 150],
    toData(S.court.centre[0] - 95, S.court.centre[1] + 95), toData(S.court.centre[0] - 95, S.court.centre[1] - 95),
    ...Object.values(tags).flatMap(([x, y]) => [[x - 130, y - 50], [x + 130, y + 50]])];
  const pad = 60;
  const vx = Math.floor(Math.min(...allPts.map(p => p[0])) - pad);
  const vy = Math.floor(Math.min(...allPts.map(p => p[1])) - pad);
  const vw = Math.ceil(Math.max(...allPts.map(p => p[0])) + pad) - vx;
  const vh = Math.ceil(Math.max(...allPts.map(p => p[1])) + pad) - vy;

  /* ---- building ---- */
  const blockGroups = blocks.map((block, i) => {
    const own = rooms.filter(r => r.block === block);
    const [tx, ty] = tags[block];
    const levels = info[block] ? info[block].floors.size : 0;
    return `
      <g class="ov-block" data-block="${block}" style="--i:${i}" tabindex="0" role="button"
         aria-label="Block ${block}, ${levels} levels. Choose a level.">
        ${own.map(r => `<polygon class="ov-roof" points="${poly(r.pts)}"/>`).join("")}
        <g class="ov-tag" transform="translate(${Math.round(tx)} ${Math.round(ty)})">
          <rect x="-125" y="-44" width="250" height="88" rx="44"/>
          <text y="-2" text-anchor="middle" class="ov-tag-name">BLOCK ${block}</text>
          <text y="30" text-anchor="middle" class="ov-tag-sub">${levels} level${levels === 1 ? "" : "s"}</text>
        </g>
      </g>`;
  }).join("");

  const wingShapes = wings.map(w => `<polygon points="${poly(w)}"/>`).join("");
  const corridorPaths = corridors.map(cr => `<path d="${pathOf(cr.pts)}" style="stroke-width:${cr.width + 8}px"/>`).join("");
  const circle = (r, cls) => `<circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(radius(r))}" class="${cls}"/>`;

  return `
    <svg class="ov-svg" viewBox="${vx} ${vy} ${vw} ${vh}" role="img"
         aria-label="Top view of the KICT site: Blocks A to E around the central plaza, with car and motorcycle parking, the road and the assembly point">
      <defs>
        <pattern id="ovPaving" width="46" height="46" patternUnits="userSpaceOnUse">
          <path d="M46 0H0V46" fill="none" class="ov-paving-line"/>
        </pattern>
        <filter id="ovSoft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="10"/></filter>
      </defs>

      <rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" class="ov-ground"/>
      <rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="url(#ovPaving)"/>

      ${court}
      <g class="ov-parking">
        ${planting}
        ${road}
        ${carRows}
        ${motorRows}
        ${trees}
        ${motorLabels}
        <text class="ov-lot-label" text-anchor="middle" transform="translate(${pol(-36, 545).map(f1).join(" ")}) rotate(54)">CAR PARK</text>
      </g>
      ${pavilion}

      <!-- Plaza -->
      <g class="ov-plaza">
        ${circle(P.paving, "ov-plaza-paving")}
        <g class="ov-walks">${walks}</g>
        ${circle(P.ringOut, "ov-ring")}
        ${circle(P.ringIn, "ov-ring")}
        <g class="ov-spokes">${spokes}</g>
        ${circle(P.innerRing, "ov-ring thin")}
        ${circle(P.lawn, "ov-lawn")}
        ${circle(P.lawn * 0.62, "ov-lawn-ring")}
        <g class="ov-columns">${columns}</g>
        <g transform="translate(${f1(cx)} ${f1(cy)})" class="ov-centre">
          <circle r="58" class="ov-tree"/><circle r="26" cx="-18" cy="-12" class="ov-tree-hi"/>
        </g>
      </g>

      <!-- Building -->
      <g class="ov-shadow" filter="url(#ovSoft)" transform="translate(14 20)">${wingShapes}</g>
      <g class="ov-wings">${wingShapes}</g>
      <g class="ov-corridors">${corridorPaths}</g>
      ${blockGroups}
      ${assembly}
    </svg>`;
}

// Builds the overview (drawing + block popover) inside `wrapper`.
function renderOverview(wrapper) {
  const markup = overviewMarkup();
  if (!markup) {
    wrapper.insertAdjacentHTML("beforeend", `<div class="map-unavailable">The building overview needs the Level 1 floor plan.</div>`);
    return;
  }

  wrapper.insertAdjacentHTML("beforeend", `
    <div class="ov-stage">
      ${markup}
      <div class="ov-pop" hidden></div>
      <p class="ov-hint"><i class="fas fa-hand-pointer"></i> Tap a block to pick a level</p>
    </div>`);

  const info = overviewBlockInfo();
  const stage = wrapper.querySelector(".ov-stage");
  const pop = wrapper.querySelector(".ov-pop");
  const svg = wrapper.querySelector(".ov-svg");

  const closePop = () => {
    pop.hidden = true;
    svg.querySelectorAll(".ov-block.active").forEach(el => el.classList.remove("active"));
  };

  function openPop(group) {
    const block = group.dataset.block;
    const floors = [...(info[block] ? info[block].floors : [])].sort();
    const tag = group.querySelector(".ov-tag").getBoundingClientRect();
    const box = stage.getBoundingClientRect();

    closePop();
    group.classList.add("active");
    pop.innerHTML = `
      <strong>Block ${block}</strong>
      <span>${info[block] ? info[block].places : 0} places · choose a level</span>
      <div class="ov-pop-levels">
        ${floors.map(f => {
          const off = state.routeGenerated && !state.routeFloors.has(f);
          return `<button type="button" data-floor="${f}" ${off ? "disabled" : ""}>L${f}</button>`;
        }).join("")}
      </div>`;

    // Keep the popover inside the drawing.
    const left = Math.min(box.width - 110, Math.max(110, tag.left + tag.width / 2 - box.left));
    const below = tag.bottom - box.top;
    pop.style.left = left + "px";
    pop.style.top = (below + 150 > box.height ? tag.top - box.top - 150 : below) + "px";
    pop.hidden = false;

    pop.querySelectorAll("button").forEach(btn => {
      btn.onclick = () => {
        closePop();
        openBlockOnLevel(btn.dataset.floor, block);
      };
    });
  }

  svg.querySelectorAll(".ov-block").forEach(group => {
    group.addEventListener("click", event => { event.stopPropagation(); openPop(group); });
    group.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openPop(group); }
    });
  });

  stage.addEventListener("click", event => { if (!event.target.closest(".ov-pop")) closePop(); });
}

// Opens a level and zooms to one block on it.
function openBlockOnLevel(floor, block) {
  changeLevel(floor);
  const wrapper = document.querySelector(`.map-wrapper[data-floor="${floor}"]`);
  const button = wrapper && wrapper.querySelector(`.block-bar button[data-block="${block}"]`);
  if (button) button.click();
}
