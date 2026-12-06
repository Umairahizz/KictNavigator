/*
 * QR-based "You are here".
 *
 * One QR code per block + level (A1..A4, B1..B5, C1..C5, D1..D5, E1..E5).
 * Each code opens   <base>/?qr=KICT-<block><level>   and is tied to ONE existing node in nodes.json.
 * Nothing is stored per code except an optional override of that node, so there is no
 * second copy of the building to keep in sync.
 */
const fs = require("fs");
const path = require("path");
const QRCode = require("qrcode");

const LIFT_BLOCKS = new Set(["B", "D"]);              // the only blocks with elevators
const isLift = node => /Elevator|Lift/.test(node.label || "");
const isStairs = node => /Stairs/.test(node.label || "");
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

module.exports = function mountQr({ app, api, building, dataDir, readJSON, writeJSON, bad, text }) {
  const FILE = path.join(dataDir, "qr.json");
  let store = fs.existsSync(FILE) ? readJSON(FILE) : {};
  store.baseUrl = store.baseUrl || "";
  store.anchors = store.anchors || {};

  const codeId = (block, floor) => `KICT-${block}${floor}`;

  // Nodes on this block+level that are valid anchors (stairs, or elevator in B/D only).
  function candidates(block, floor) {
    return Object.entries(building.nodes)
      .filter(([, n]) => n.block === block && String(n.floor) === String(floor))
      .filter(([, n]) => isStairs(n) || (isLift(n) && LIFT_BLOCKS.has(block)))
      .map(([id, n]) => ({ id, label: n.label, kind: isLift(n) ? "elevator" : "stairs" }));
  }

  // Default anchor: elevator lobby in B/D (where visitors arrive), otherwise the first staircase.
  function defaultAnchor(block, floor) {
    const list = candidates(block, floor);
    return (LIFT_BLOCKS.has(block) && list.find(c => c.kind === "elevator")) || list.find(c => c.kind === "stairs") || list[0] || null;
  }

  function checkAnchor(block, floor, nodeId) {
    const n = building.nodes[nodeId];
    if (!n) return "That point no longer exists in nodes.json.";
    if (n.block !== block || String(n.floor) !== String(floor)) return `That point is on Block ${n.block} Level ${n.floor}, not Block ${block} Level ${floor}.`;
    if (isLift(n) && !LIFT_BLOCKS.has(block)) return `Block ${block} has no elevator.`;
    if (!building.edges[nodeId] || !Object.keys(building.edges[nodeId]).length) return "That point is not connected to the route network.";
    return "";
  }

  // Every block+level that exists on the map gets a code.
  function allCodes() {
    const seen = new Set();
    for (const n of Object.values(building.nodes)) if (n.block && n.floor) seen.add(`${n.block}|${n.floor}`);
    return [...seen]
      .map(k => k.split("|"))
      .sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1])
      .map(([block, floor]) => {
        const id = codeId(block, floor);
        const saved = store.anchors[id];
        let nodeId = saved && saved.nodeId;
        let error = nodeId ? checkAnchor(block, floor, nodeId) : "";
        if (!nodeId || error) {
          const d = defaultAnchor(block, floor);
          nodeId = d ? d.id : null;
          error = nodeId ? checkAnchor(block, floor, nodeId) : "No stairs or elevator on this level.";
        }
        const node = nodeId ? building.nodes[nodeId] : null;
        const position = node ? (isLift(node) ? "Elevator lobby" : "Staircase landing") : "";
        return { id, block, floor: Number(floor), nodeId, nodeLabel: node ? node.label : "", position, note: (saved && saved.note) || "", error, custom: !!saved };
      });
  }

  function baseUrl(req) {
    return (store.baseUrl || process.env.PUBLIC_URL || `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "");
  }
  const urlFor = (req, id) => `${baseUrl(req)}/?qr=${encodeURIComponent(id)}`;
  const find = id => allCodes().find(c => c.id === id);

  /* ---- public: resolve a scanned code ---- */
  app.get("/api/qr/:id", (req, res) => {
    const code = find(req.params.id.toUpperCase());
    if (!code || !code.nodeId || code.error) return bad(res, "This QR code is not recognised.", 404);
    res.json({ id: code.id, block: code.block, floor: code.floor, nodeId: code.nodeId, label: code.nodeLabel, position: code.position });
  });

  /* ---- admin ---- */
  api.get("/qr", (req, res) => {
    res.json({
      baseUrl: store.baseUrl, effectiveBase: baseUrl(req),
      codes: allCodes().map(c => ({ ...c, url: urlFor(req, c.id), candidates: candidates(c.block, c.floor) }))
    });
  });

  api.put("/qr-settings", (req, res) => {
    const value = text(req.body.baseUrl, 200);
    if (value && !/^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(value)) return bad(res, "Enter a full address such as https://kict.example.edu.my");
    store.baseUrl = value.replace(/\/+$/, "");
    writeJSON(FILE, store);
    res.json({ ok: true });
  });

  api.put("/qr/:id", (req, res) => {
    const code = find(req.params.id);
    if (!code) return bad(res, "Unknown QR code.", 404);
    const nodeId = text(req.body.nodeId, 80);
    const error = checkAnchor(code.block, code.floor, nodeId);
    if (error) return bad(res, error);
    store.anchors[code.id] = { nodeId, note: text(req.body.note, 140) };
    writeJSON(FILE, store);
    res.json({ ok: true });
  });

  api.delete("/qr/:id", (req, res) => {          // back to the automatic default
    delete store.anchors[req.params.id];
    writeJSON(FILE, store);
    res.json({ ok: true });
  });

  api.get("/qr/:id/image.:ext(svg|png)", async (req, res) => {
    const code = find(req.params.id);
    if (!code) return bad(res, "Unknown QR code.", 404);
    const opts = { errorCorrectionLevel: "M", margin: 2, width: 1024 };
    res.setHeader("Content-Disposition", `attachment; filename="${code.id}.${req.params.ext}"`);
    if (req.params.ext === "svg") res.type("image/svg+xml").send(await QRCode.toString(urlFor(req, code.id), { ...opts, type: "svg" }));
    else res.type("image/png").send(await QRCode.toBuffer(urlFor(req, code.id), opts));
  });

  // Printable A4 sheet: one label per code (Print -> Save as PDF, or straight to a printer).
  api.get("/qr-sheet", async (req, res) => {
    const only = req.query.ids ? new Set(String(req.query.ids).split(",")) : null;
    const codes = allCodes().filter(c => !c.error && (!only || only.has(c.id)));
    const cards = await Promise.all(codes.map(async c => {
      const svg = await QRCode.toString(urlFor(req, c.id), { type: "svg", margin: 1, errorCorrectionLevel: "M" });
      return `<figure>${svg}<figcaption><b>Block ${esc(c.block)} · Level ${c.floor}</b>
        <span>${esc(c.position)}${c.note ? " · " + esc(c.note) : ""}</span>
        <small>Scan to set “You are here” · ${esc(c.id)}</small></figcaption></figure>`;
    }));
    res.type("html").send(`<!doctype html><meta charset="utf-8"><title>KICT QR codes</title>
<style>
 body{font-family:system-ui,sans-serif;margin:0;padding:12mm}
 .bar{margin-bottom:8mm}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8mm}
 figure{margin:0;border:1.5px solid #000;border-radius:3mm;padding:5mm;text-align:center;break-inside:avoid}
 figure svg{width:100%;height:auto} b{display:block;font-size:17pt} span{display:block;font-size:11pt;margin:1mm 0}
 small{color:#444;font-size:8pt}
 @media print{.bar{display:none}body{padding:0}}
</style>
<div class="bar"><button onclick="print()">Print / Save as PDF</button> ${codes.length} code(s)</div>
<div class="grid">${cards.join("")}</div>`);
  });
};
