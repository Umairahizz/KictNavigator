/*
 * Interactive indoor map viewer.
 *
 *  - Zoom (buttons, double-click, Ctrl+scroll, pinch) and drag to pan.
 *  - Level of detail: icons and labels grow as you zoom in, and fewer
 *    labels are shown when zoomed out (priority + collision avoidance).
 *  - Clickable locations with an info card.
 *  - Route overlay: animated dotted path, walker, start dot, destination pin
 *    and "take the elevator / stairs" bubbles, auto-framed to the route.
 *
 * Location details (description, hours, photo...) are managed in the admin panel;
 * without a photo, a themed placeholder is shown instead.
 */

const MIN_ZOOM = 1;
const MAX_ZOOM = 6;
const SMOOTH_MS = 280;

const LOCATION_TYPES = {
  elevator:   { name: "Elevator",         icon: "fa-elevator",           color: "#6b8a8f", priority: 2, about: "Lift connecting the levels of this block. Step-free and suitable for wheelchair users." },
  stairs:     { name: "Stairs",           icon: "fa-stairs",             color: "#7f9373", priority: 3, about: "Staircase connecting the levels of this block." },
  lab:        { name: "Teaching Lab",     icon: "fa-computer",           color: "#8a6f7d", priority: 2, about: "Computer / teaching laboratory used for practical sessions." },
  lecture:    { name: "Lecture Room",     icon: "fa-chalkboard-user",    color: "#b0875a", priority: 1, about: "Room used for lectures and classes." },
  department: { name: "Department",       icon: "fa-building-columns",   color: "#a2594a", priority: 1, about: "Academic department office." },
  research:   { name: "Research Unit",    icon: "fa-flask",              color: "#5f8470", priority: 1, about: "Research unit workspace." },
  food:       { name: "Food & Drink",    icon: "fa-utensils",           color: "#a8684a", priority: 1, about: "Place to eat and drink." },
  facility:   { name: "Facility",         icon: "fa-door-open",          color: "#64798f", priority: 2, about: "Shared space or facility." },
  prayer:     { name: "Prayer Room",      icon: "fa-mosque",             color: "#5f8470", priority: 2, about: "Prayer room (surau)." },
  office:     { name: "Office",           icon: "fa-briefcase",          color: "#6e1f2f", priority: 1, about: "Staff and administration area." }
};

// Zoom level at which a marker icon / its label first becomes visible, by priority.
// Priority 0 (route stops) is always shown.
const ICON_MIN_ZOOM  = [0, 0, 1.15, 1.8];
const LABEL_MIN_ZOOM = [0, 1, 1.5, 2.4];

function getLocationType(location) {
  return LOCATION_TYPES[location.type] ? location.type : "office";
}

function getLocationDetails(location) {
  const type = LOCATION_TYPES[getLocationType(location)];

  return {
    type,
    description: location.description || type.about,
    hours: location.hours,
    phone: location.phone,
    email: location.email,
    tags: location.tags || [],
    photo: placeNeedsPhoto(location) ? location.photo || `photos/${location.id}.jpg` : ""
  };
}

const measureCtx = document.createElement("canvas").getContext("2d");

/* ---------- Viewer ---------- */

// `route` is optional: { path, nodes } for the route drawn on this floor.
function createMapViewer(wrapper, floorKey, route) {
  const viewport = document.createElement("div");
  viewport.className = "map-viewport";

  const stage = document.createElement("div");
  stage.className = "map-stage";

  const canvas = document.createElement("canvas");
  canvas.width = 1200;
  canvas.height = 700;
  canvas.className = "mapCanvas";

  stage.appendChild(canvas);
  viewport.appendChild(stage);
  wrapper.appendChild(viewport);

  const view = { scale: 1, x: 0, y: 0 };
  const markers = [];
  let card = null;
  let cardFor = null;   // { location, details } of the open card, so it can be refreshed
  let frame = 0;
  let smoothTimer = 0;
  let pendingFit = null;
  let touched = false;   // true once the visitor has moved or zoomed the map
  let autoFit = null;    // route box framed automatically; re-applied when the level becomes visible/resized

  /* ----- View transform ----- */

  const stageHeight = () => stage.offsetHeight || viewport.clientHeight;

  function clamp() {
    const w = viewport.clientWidth;
    const h = viewport.clientHeight;
    const sw = w * view.scale;
    const sh = stageHeight() * view.scale;

    view.x = sw <= w ? (w - sw) / 2 : Math.min(0, Math.max(w - sw, view.x));
    view.y = sh <= h ? (h - sh) / 2 : Math.min(0, Math.max(h - sh, view.y));
  }

  function apply(smooth) {
    clamp();

    if (smooth) {
      stage.classList.add("smooth");
      clearTimeout(smoothTimer);
      smoothTimer = setTimeout(() => stage.classList.remove("smooth"), SMOOTH_MS + 40);
    }

    stage.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    stage.style.setProperty("--zoom", view.scale);
    viewport.classList.toggle("zoomed", view.scale > 1.01);

    scheduleDetail();
  }

  // Zoom keeping the point (px, py), in viewport coordinates, fixed.
  function zoomAt(factor, px, py, smooth) {
    touched = true;
    autoFit = null;
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.scale * factor));
    const ratio = next / view.scale;
    view.x = px - (px - view.x) * ratio;
    view.y = py - (py - view.y) * ratio;
    view.scale = next;
    apply(smooth);
  }

  function zoomCenter(factor) {
    zoomAt(factor, viewport.clientWidth / 2, viewport.clientHeight / 2, true);
  }

  // The "home" view: the whole plan on wide screens; on tall, narrow screens (phones)
  // the plan is enlarged to fill the available height and can be panned sideways.
  function homeScale() {
    const vh = viewport.clientHeight;
    const sh = stageHeight();
    if (!vh || !sh) return 1;
    return vh > sh * 1.1 ? Math.min(3, vh / sh) : Math.min(1, vh / sh);
  }

  function home(smooth) {
    autoFit = null;
    const w = viewport.clientWidth;
    const h = viewport.clientHeight;

    view.scale = homeScale();
    view.x = (w - w * view.scale) / 2;
    view.y = (h - stageHeight() * view.scale) / 2;
    apply(smooth);
  }

  const reset = () => home(true);

  // Frame a bounding box given in image pixels.
  function fitTo(box) {
    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;
    if (!vw || !vh) {
      pendingFit = box;
      return;
    }
    pendingFit = null;
    touched = true;
    autoFit = box;

    const fw = Math.max((box.maxX - box.minX) / canvas.width, 0.02);
    const fh = Math.max((box.maxY - box.minY) / canvas.height * (stageHeight() / vh), 0.02);
    const scale = Math.min(3.2, Math.max(1, Math.min(0.62 / fw, 0.62 / fh)));
    const cx = ((box.minX + box.maxX) / 2 / canvas.width) * vw;
    const cy = ((box.minY + box.maxY) / 2 / canvas.height) * stageHeight();

    view.scale = scale;
    view.x = vw / 2 - cx * scale;
    view.y = vh / 2 - cy * scale;
    apply(true);
  }

  // Centre an image point in the viewport (slightly right of centre, clear of the info card).
  function flyTo(point, scale, anchorX = 0.6, anchorY = 0.5) {
    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;
    if (!vw || !vh) return;

    touched = true;
    autoFit = null;
    view.scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
    view.x = vw * anchorX - (point.x / canvas.width) * vw * view.scale;
    view.y = vh * anchorY - (point.y / canvas.height) * stageHeight() * view.scale;
    apply(true);
  }

  /* ----- Controls ----- */

  const controls = document.createElement("div");
  controls.className = "map-controls";
  controls.innerHTML = `
    <button type="button" title="Zoom in" aria-label="Zoom in"><i class="fas fa-plus"></i></button>
    <button type="button" title="Zoom out" aria-label="Zoom out"><i class="fas fa-minus"></i></button>
    <button type="button" title="Reset view" aria-label="Reset view"><i class="fas fa-expand"></i></button>
    <button type="button" title="Show or hide clickable room highlights" aria-label="Toggle room highlights" class="toggle-rooms"><i class="fas fa-eye"></i></button>
    <button type="button" title="Full screen" aria-label="Full screen" class="toggle-full"><i class="fas fa-maximize"></i></button>`;
  const [zoomInBtn, zoomOutBtn, resetBtn, roomsBtn, fullBtn] = controls.querySelectorAll("button");
  zoomInBtn.onclick = () => zoomCenter(1.6);
  zoomOutBtn.onclick = () => zoomCenter(1 / 1.6);
  resetBtn.onclick = reset;
  fullBtn.onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (viewport.requestFullscreen) viewport.requestFullscreen();
  };
  document.addEventListener("fullscreenchange", () => {
    const on = document.fullscreenElement === viewport;
    fullBtn.innerHTML = `<i class="fas ${on ? "fa-minimize" : "fa-maximize"}"></i>`;
    fullBtn.title = on ? "Exit full screen" : "Full screen";
    if (on || viewport.clientWidth) setTimeout(() => (view.scale <= 1.01 ? reset() : apply()), 60);
  });
  roomsBtn.onclick = () => {
    const hidden = document.body.classList.toggle("hide-regions");
    document.querySelectorAll(".toggle-rooms i").forEach(i => { i.className = hidden ? "fas fa-eye-slash" : "fas fa-eye"; });
  };
  viewport.appendChild(controls);

  const hint = document.createElement("div");
  hint.className = "map-hint";
  hint.textContent = "Tap any room for details · drag to move · pinch or use + / − to zoom";
  viewport.appendChild(hint);

  const zoomBadge = document.createElement("div");
  zoomBadge.className = "zoom-badge";
  viewport.appendChild(zoomBadge);

  /* ----- Wheel, double-click, drag, pinch ----- */

  viewport.addEventListener("wheel", event => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();

    const rect = viewport.getBoundingClientRect();
    zoomAt(event.deltaY < 0 ? 1.2 : 1 / 1.2, event.clientX - rect.left, event.clientY - rect.top);
  }, { passive: false });

  viewport.addEventListener("dblclick", event => {
    if (event.target.closest(".map-marker, .room, .block-bar, .location-card, .map-controls")) return;

    const rect = viewport.getBoundingClientRect();
    zoomAt(2, event.clientX - rect.left, event.clientY - rect.top, true);
  });

  const pointers = new Map();
  let dragMoved = false;
  let pinchDistance = 0;

  viewport.addEventListener("pointerdown", event => {
    if (event.target.closest(".location-card, .map-controls, .block-bar")) return;

    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    dragMoved = false;
    pinchDistance = 0;
  });

  window.addEventListener("pointermove", event => {
    const last = pointers.get(event.pointerId);
    if (!last) return;

    const current = { x: event.clientX, y: event.clientY };

    if (pointers.size === 2) {
      pointers.set(event.pointerId, current);
      const [a, b] = [...pointers.values()];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      const rect = viewport.getBoundingClientRect();

      if (pinchDistance) {
        zoomAt(distance / pinchDistance, (a.x + b.x) / 2 - rect.left, (a.y + b.y) / 2 - rect.top);
      }
      pinchDistance = distance;
      dragMoved = true;
      return;
    }

    const dx = current.x - last.x;
    const dy = current.y - last.y;

    if (!dragMoved && Math.hypot(dx, dy) < 4) return;

    dragMoved = true;
    touched = true;
    autoFit = null;
    viewport.classList.add("dragging");
    view.x += dx;
    view.y += dy;
    pointers.set(event.pointerId, current);
    apply();
  });

  const endPointer = event => {
    pointers.delete(event.pointerId);
    pinchDistance = 0;
    viewport.classList.remove("dragging");
  };
  window.addEventListener("pointerup", endPointer);
  window.addEventListener("pointercancel", endPointer);

  // A drag must not count as a click on a marker.
  viewport.addEventListener("click", event => {
    if (dragMoved) {
      event.stopPropagation();
      event.preventDefault();
      dragMoved = false;
    }
  }, true);

  // Re-layout when the viewport size changes (also fires when it first becomes visible).
  new ResizeObserver(() => {
    if (pendingFit) fitTo(pendingFit);
    else if (autoFit) fitTo(autoFit);
    else if (!touched && !route) home(false);   // rotated phone, resized window...
    else apply();
  }).observe(viewport);

  /* ----- Level of detail ----- */

  function scheduleDetail() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; updateDetail(); });
  }

  function overlaps(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  // Icons and labels grow with zoom; labels are placed by priority and
  // dropped when they would collide, so zooming out shows fewer words.
  function updateDetail() {
    const z = view.scale;
    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;

    zoomBadge.textContent = Math.round(z * 100) + "%";

    if (!vw || !vh || !markers.length) return;

    const iconSize = Math.min(36, 19 + 5 * (z - 1));
    const fontSize = Math.min(17, 10.5 + 2.2 * (z - 1));
    stage.style.setProperty("--msize", iconSize + "px");
    stage.style.setProperty("--lsize", fontSize + "px");

    measureCtx.font = `600 ${fontSize}px "Plus Jakarta Sans", sans-serif`;

    const iconRects = [];
    const visible = [];

    markers.forEach(m => {
      const sx = view.x + m.fx * vw * z;
      const sy = view.y + m.fy * stageHeight() * z;
      const inView = sx > -30 && sx < vw + 30 && sy > -30 && sy < vh + 30;
      const show = !m.skip && inView && z >= ICON_MIN_ZOOM[m.priority];

      m.el.classList.toggle("is-hidden", !show);
      m.el.classList.remove("label-on", "label-left");
      if (!show) return;

      m.sx = sx;
      m.sy = sy;
      m.rect = { x: sx - iconSize / 2, y: sy - iconSize / 2, w: iconSize, h: iconSize, owner: m };
      iconRects.push(m.rect);
      visible.push(m);
    });

    const labelRects = [];
    const lh = fontSize * 1.5;

    visible
      .slice()
      .sort((a, b) => a.priority - b.priority)
      .forEach(m => {
        if (z < LABEL_MIN_ZOOM[m.priority]) return;

        const w = measureCtx.measureText(m.text).width + 10;
        const right = { x: m.sx + iconSize / 2 + 3, y: m.sy - lh / 2, w, h: lh };
        const left = { x: m.sx - iconSize / 2 - 3 - w, y: m.sy - lh / 2, w, h: lh };

        const free = rect =>
          rect.x > 0 && rect.x + rect.w < vw &&
          !iconRects.some(o => o.owner !== m && overlaps(rect, o)) &&
          !labelRects.some(o => overlaps(rect, o));

        const spot = free(right) ? right : free(left) ? left : null;
        if (m.priority > 0 && !spot) return;

        const chosen = spot || right;
        labelRects.push(chosen);
        m.el.classList.add("label-on");
        m.el.classList.toggle("label-left", chosen === left);
      });
  }

  /* ----- Markers ----- */

  // Locations on this route that are drawn as route overlays instead.
  const routeStops = new Set();
  if (route) {
    const { path, nodes } = route;
    routeStops.add(path[0]);
    routeStops.add(path[path.length - 1]);
    path.forEach((id, i) => {
      if (i > 0 && String(nodes[id].floor) !== String(nodes[path[i - 1]].floor)) {
        routeStops.add(id);
        routeStops.add(path[i - 1]);
      }
    });
  }

  function addMarkers() {
    stage.querySelectorAll(".map-marker").forEach(el => el.remove());
    markers.length = 0;

    LOCATIONS.filter(loc => loc.floor === floorKey).forEach(location => {
      const node = state.nodes[location.id];
      if (!node || location.shape) return;   // rooms with a shape are clickable regions instead

      const details = getLocationDetails(location);
      const marker = document.createElement("button");
      marker.type = "button";
      marker.className = "map-marker";
      marker.style.left = (node.x / canvas.width * 100) + "%";
      marker.style.top = (node.y / canvas.height * 100) + "%";
      marker.style.setProperty("--marker-color", details.type.color);
      marker.setAttribute("aria-label", location.label);
      marker.innerHTML = `<i class="fas ${details.type.icon}"></i><span class="marker-label">${escapeHtml(location.label)}</span>`;

      marker.addEventListener("click", event => {
        event.stopPropagation();
        stage.querySelectorAll(".map-marker.selected").forEach(el => el.classList.remove("selected"));
        marker.classList.add("selected");
        showCard(location, details);
      });

      stage.appendChild(marker);
      markers.push({
        el: marker,
        text: location.label,
        priority: details.type.priority,
        fx: node.x / canvas.width,
        fy: node.y / canvas.height,
        skip: routeStops.has(location.id)
      });
    });
  }

  /* ----- Designed floor plan (vector, see plan.js) ----- */

  function addPlan() {
    const plan = state.plans && state.plans[floorKey];
    if (!plan) return;

    const places = LOCATIONS.filter(l => l.floor === floorKey && l.shape);
    stage.insertAdjacentHTML("afterbegin", planMarkup(plan, places, state.nodes, floorKey, {
      typeOf: getLocationType,
      color: type => LOCATION_TYPES[type].color,
      esc: escapeHtml
    }));

    viewport.classList.add("has-plan");
  }

  /* ----- Clickable rooms ----- */

  const regionEls = new Map();
  let tip = null;

  const boundsOf = pts => ({
    minX: Math.min(...pts.map(p => p[0])), maxX: Math.max(...pts.map(p => p[0])),
    minY: Math.min(...pts.map(p => p[1])), maxY: Math.max(...pts.map(p => p[1]))
  });

  function showTip(location) {
    const b = boundsOf(location.shape);
    const type = getLocationDetails(location).type;

    tip.innerHTML = `<i class="fas ${type.icon}" style="color:${type.color}"></i> ${escapeHtml(location.label)}`;
    tip.style.left = ((b.minX + b.maxX) / 2 / canvas.width * 100) + "%";
    tip.style.top = (b.minY / canvas.height * 100) + "%";
    tip.classList.add("on");
  }

  const hideTip = () => tip && tip.classList.remove("on");

  function selectRegion(location, fly) {
    closeCard();
    const el = regionEls.get(location.id);
    if (el) el.classList.add("selected");

    showCard(location, getLocationDetails(location));

    const node = state.nodes[location.id];
    if (fly && node) flyTo(node, Math.max(view.scale, 1.8));
  }

  function addRegions() {
    viewport.querySelectorAll(".block-bar").forEach(el => el.remove());
    stage.querySelectorAll(".region-svg, .region-tip").forEach(el => el.remove());
    regionEls.clear();

    const shaped = LOCATIONS.filter(l => l.floor === floorKey && l.shape && state.nodes[l.id]);
    if (!shaped.length) return;

    const polygons = shaped.map(loc => `
      <polygon class="room" data-id="${loc.id}" tabindex="0" role="button" aria-label="${escapeHtml(loc.label)}"
               style="--rc:${getLocationDetails(loc).type.color}" points="${loc.shape.map(p => p.join(",")).join(" ")}"/>`).join("");

    stage.insertAdjacentHTML("beforeend", `
      <svg class="region-svg" viewBox="0 0 ${canvas.width} ${canvas.height}" preserveAspectRatio="none">${polygons}</svg>
      <div class="region-tip"></div>`);

    tip = stage.querySelector(".region-tip");

    shaped.forEach(loc => {
      const el = stage.querySelector(`.room[data-id="${loc.id}"]`);
      regionEls.set(loc.id, el);

      el.addEventListener("pointerenter", () => showTip(loc));
      el.addEventListener("pointerleave", hideTip);
      el.addEventListener("focus", () => showTip(loc));
      el.addEventListener("blur", hideTip);
      el.addEventListener("click", event => {
        event.stopPropagation();
        selectRegion(loc, true);
      });
      el.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          selectRegion(loc, true);
        }
      });
    });

    // Jump-to-block bar, in a fixed order on every level (blocks a level doesn't have are skipped).
    const BLOCK_ORDER = ["E", "D", "C", "B", "A"];
    const rank = b => (BLOCK_ORDER.includes(b) ? BLOCK_ORDER.indexOf(b) : BLOCK_ORDER.length);
    const blocks = [...new Set(shaped.map(l => l.block))]
      .map(block => {
        const pts = shaped.filter(l => l.block === block).flatMap(l => l.shape);
        return { block, box: boundsOf(pts) };
      })
      .sort((a, b) => rank(a.block) - rank(b.block) || a.block.localeCompare(b.block));

    if (blocks.length > 1) {
      const bar = document.createElement("div");
      bar.className = "block-bar";
      bar.innerHTML = `<span>Jump to</span>` +
        blocks.map(b => `<button type="button" data-block="${b.block}">Block ${b.block}</button>`).join("") +
        `<button type="button" data-block="*" title="Show whole level"><i class="fas fa-expand"></i></button>`;

      bar.querySelectorAll("button").forEach(btn => {
        btn.onclick = () => {
          closeCard();
          if (btn.dataset.block === "*") return reset();

          const { box } = blocks.find(b => b.block === btn.dataset.block);
          const pad = 60;
          fitTo({ minX: box.minX - pad, maxX: box.maxX + pad, minY: box.minY - pad, maxY: box.maxY + pad });
        };
      });
      viewport.appendChild(bar);
    }
  }

  // Rooms chosen in the search boxes are outlined (green = start, red = destination).
  function applyPicks() {
    if (route) return;

    [["start", "is-start"], ["end", "is-end"]].forEach(([type, cls]) => {
      const el = regionEls.get(state.picked[type]);
      if (el) el.classList.add(cls);
    });

    const last = LOCATIONS.find(l => l.id === state.picked[state.lastPick]);
    if (last && last.floor === floorKey && regionEls.has(last.id) && state.nodes[last.id]) {
      flyTo(state.nodes[last.id], 1.9, 0.5);
    }
  }

  /* ----- Route overlay ----- */

  function addRoute() {
    const { path, nodes } = route;
    const onFloor = id => nodes[id] && String(nodes[id].floor) === String(floorKey);
    const pct = node => `left:${node.x / canvas.width * 100}%;top:${node.y / canvas.height * 100}%`;
    const edge = node => (node.x / canvas.width < 0.1 ? " near-left" : node.x / canvas.width > 0.9 ? " near-right" : "");

    // Contiguous runs of the path that lie on this floor.
    const runs = [];
    let run = [];
    path.forEach(id => {
      if (onFloor(id)) {
        run.push(nodes[id]);
      } else if (run.length) {
        runs.push(run);
        run = [];
      }
    });
    if (run.length) runs.push(run);
    if (!runs.length) return;

    const toD = pts => pts.map((p, i) => `${i ? "L" : "M"}${p.x} ${p.y}`).join(" ");
    const lengthOf = pts => pts.reduce((sum, p, i) => sum + (i ? Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) : 0), 0);
    const longest = runs.reduce((a, b) => (lengthOf(b) > lengthOf(a) ? b : a));
    const walkSeconds = Math.max(4, lengthOf(longest) / 140);

    const lines = runs.map(pts => {
      const d = toD(pts);
      return `<path class="route-casing" d="${d}"/><path class="route-line" d="${d}"/>`;
    }).join("");

    stage.insertAdjacentHTML("beforeend", `
      <svg class="route-svg" viewBox="0 0 ${canvas.width} ${canvas.height}" preserveAspectRatio="none" aria-hidden="true">
        ${lines}
        <g class="route-walker">
          <circle r="15"><animateMotion dur="${walkSeconds}s" repeatCount="indefinite" path="${toD(longest)}"/></circle>
          <circle r="5" class="walker-core"><animateMotion dur="${walkSeconds}s" repeatCount="indefinite" path="${toD(longest)}"/></circle>
        </g>
      </svg>`);

    const startId = path[0];
    const endId = path[path.length - 1];

    if (onFloor(startId)) {
      stage.insertAdjacentHTML("beforeend", `
        <div class="route-pin route-start${edge(nodes[startId])}" style="${pct(nodes[startId])}">
          <div class="pin-bubble">${escapeHtml(nodes[startId].label || "Start")}</div>
          <span class="start-dot"></span>
        </div>`);
    }

    if (onFloor(endId)) {
      stage.insertAdjacentHTML("beforeend", `
        <div class="route-pin route-end${edge(nodes[endId])}" style="${pct(nodes[endId])}">
          <div class="pin-bubble dark">${escapeHtml(nodes[endId].label || "Destination")}</div>
          <i class="fas fa-location-dot"></i>
        </div>`);
    }

    // "Take the elevator / stairs" bubbles where the route changes floor.
    path.forEach((id, i) => {
      if (i === 0) return;

      const prevId = path[i - 1];
      const a = nodes[prevId];
      const b = nodes[id];
      if (String(a.floor) === String(b.floor)) return;

      const up = Number(b.floor) > Number(a.floor);
      const mode = /Elevator|Lift/.test(prevId) ? "elevator" : prevId.includes("Stairs") ? "stairs" : "";
      const icon = mode === "elevator" ? "fa-elevator" : mode === "stairs" ? "fa-stairs" : up ? "fa-arrow-up" : "fa-arrow-down";
      const verb = mode ? `Take the ${mode}` : "Go";

      if (onFloor(prevId)) {
        stage.insertAdjacentHTML("beforeend", `
          <div class="route-pin route-transfer" style="${pct(a)}">
            <button type="button" class="transfer-bubble go" onclick="changeLevel('${b.floor}')" title="Show Level ${b.floor}" aria-label="${verb} ${up ? "up" : "down"} to Level ${b.floor}. Show that level.">
              <span class="transfer-icon"><i class="fas ${icon}"></i></span>
              <span>${verb} ${up ? "up" : "down"} to Level ${b.floor}</span>
              <i class="fas fa-arrow-right transfer-go"></i>
            </button>
            <span class="transfer-dot"></span>
          </div>`);
      }

      if (onFloor(id)) {
        stage.insertAdjacentHTML("beforeend", `
          <div class="route-pin route-transfer arrive" style="${pct(b)}">
            <div class="transfer-bubble">
              <span class="transfer-icon"><i class="fas ${icon}"></i></span>
              <span>Arrive from Level ${a.floor}</span>
            </div>
            <span class="transfer-dot"></span>
          </div>`);
      }
    });

    const all = runs.flat();
    fitTo({
      minX: Math.min(...all.map(p => p.x)),
      maxX: Math.max(...all.map(p => p.x)),
      minY: Math.min(...all.map(p => p.y)),
      maxY: Math.max(...all.map(p => p.y))
    });
  }

  /* ----- Reported issues ----- */

  function addIssueBadges() {
    stage.querySelectorAll(".issue-badge").forEach(el => el.remove());

    const byPlace = new Map();
    state.issues.filter(i => String(i.floor) === String(floorKey)).forEach(issue => {
      if (!byPlace.has(issue.locationId)) byPlace.set(issue.locationId, []);
      byPlace.get(issue.locationId).push(issue);
    });

    byPlace.forEach((list, locationId) => {
      const node = state.nodes[locationId];
      if (!node) return;

      // Sit the badge on the top-right corner of the room when it has a shape.
      const location = LOCATIONS.find(l => l.id === locationId);
      const corner = location && location.shape ? boundsOf(location.shape) : null;
      const x = corner ? corner.maxX - 6 : node.x;
      const y = corner ? corner.minY + 6 : node.y;

      const worst = [...list].sort((a, b) => issueRank(b) - issueRank(a))[0];
      const badge = document.createElement("button");
      badge.type = "button";
      badge.className = `issue-badge ${worst.status}${worst.blocking ? " blocking" : ""}`;
      badge.style.left = (x / canvas.width * 100) + "%";
      badge.style.top = (y / canvas.height * 100) + "%";
      badge.title = `${worst.label}: ${worst.kindLabel}`;
      badge.setAttribute("aria-label", `${worst.label}: ${worst.kindLabel}`);
      badge.innerHTML = `<i class="fas ${ISSUE_ICONS[worst.kind]}"></i>${list.length > 1 ? `<span class="ib-count">${list.length}</span>` : ""}`;
      badge.onclick = event => {
        event.stopPropagation();
        openLocation(locationId);
      };
      stage.appendChild(badge);
    });
  }

  function openLocation(locationId) {
    const location = LOCATIONS.find(l => l.id === locationId && l.floor === floorKey);
    if (!location) return;

    if (regionEls.has(locationId)) return selectRegion(location, true);

    showCard(location, getLocationDetails(location));
    if (state.nodes[locationId]) flyTo(state.nodes[locationId], Math.max(view.scale, 1.8));
  }

  // Called when the list of issues changes.
  function refreshIssues() {
    addIssueBadges();

    if (card && cardFor) {
      const { location, details } = cardFor;
      const selected = regionEls.get(location.id);
      const wasSelected = selected && selected.classList.contains("selected");
      showCard(location, details);
      if (wasSelected && selected) selected.classList.add("selected");
    }
  }

  wrapper.mapViewer = { refreshIssues, openLocation };

  /* ----- Info card ----- */

  function closeCard() {
    if (card) card.remove();
    card = null;
    cardFor = null;
    stage.querySelectorAll(".map-marker.selected, .room.selected").forEach(el => el.classList.remove("selected"));
  }

  function showCard(location, details) {
    closeCard();
    cardFor = { location, details };

    const rows = [
      [`fa-layer-group`, `${FLOOR_LABELS[location.floor] || "Level " + location.floor}`],
      [`fa-location-dot`, `Block ${location.block}`],
      [details.type.icon, details.type.name]
    ];
    if (details.hours) rows.push(["fa-clock", details.hours]);
    if (details.phone) rows.push(["fa-phone", details.phone]);
    if (details.email) rows.push(["fa-envelope", details.email]);

    card = document.createElement("div");
    card.className = "location-card";
    card.style.setProperty("--marker-color", details.type.color);
    card.innerHTML = `
      <button type="button" class="card-close" aria-label="Close">&times;</button>
      <div class="card-photo${details.photo ? "" : " slim"}">
        <i class="fas ${details.type.icon}"></i>
        ${details.photo ? `<img alt="${escapeHtml(location.label)}" src="${escapeHtml(details.photo)}" onload="this.parentNode.style.aspectRatio=this.naturalWidth+'/'+this.naturalHeight*0.75">` : ""}
      </div>
      <div class="card-body">
        <h4>${escapeHtml(location.label)}</h4>
        ${issueCardHtml(location.id)}
        <ul class="card-rows">
          ${rows.map(([icon, text]) => `<li><i class="fas ${icon}"></i><span>${escapeHtml(text)}</span></li>`).join("")}
        </ul>
        <p class="card-desc">${escapeHtml(details.description)}</p>
        ${details.tags.length ? `<div class="card-tags">${details.tags.map(t => `<span>${escapeHtml(t)}</span>`).join("")}</div>` : ""}
        <div class="card-actions">
          <button type="button" class="act-start" data-set="start"><i class="fas fa-map-marker-alt"></i> Start here</button>
          <button type="button" class="act-end" data-set="end"><i class="fas fa-flag-checkered"></i> Go here</button>
        </div>
        <button type="button" class="card-report" data-report><i class="fas fa-flag"></i> Report a problem here</button>
      </div>`;

    const img = card.querySelector("img");
    if (img) img.onerror = () => img.remove();

    card.querySelector(".card-close").onclick = closeCard;
    card.querySelectorAll("[data-set]").forEach(btn => {
      btn.onclick = () => {
        selectLocation(btn.dataset.set, location);
        $("output").innerHTML =
          `<div class="empty-state"><i class="fas fa-location-dot"></i><p><strong>${escapeHtml(location.label)}</strong> set as your ${btn.dataset.set === "start" ? "start location" : "destination"}.</p></div>`;
        document.querySelector(".planner").scrollIntoView({ behavior: "smooth", block: "center" });
      };
    });

    bindIssueCard(card, location);
    viewport.appendChild(card);
  }

  // Clicking empty map closes the card.
  viewport.addEventListener("click", event => {
    if (!event.target.closest(".map-marker, .location-card")) closeCard();
  });

  document.addEventListener("keydown", event => {
    if (event.key === "Escape") closeCard();
  });

  canvas.addEventListener("mapready", () => {
    addMarkers();
    addPlan();
    addRegions();
    addIssueBadges();
    if (route) addRoute();
    else { home(false); applyPicks(); }
    apply();
  });

  return canvas;
}
