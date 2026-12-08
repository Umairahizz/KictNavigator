// Keeps admin edits forever on hosts without a persistent disk (e.g. Render free).
// With MONGODB_URI set, the admin-editable files (places, graph, admin accounts, QR
// settings and place photos) are mirrored to MongoDB and restored on every start.
// Without it, everything stays on local disk exactly as before.
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, "data");
const PHOTO_DIR = process.env.DATA_DIR ? path.join(DATA_DIR, "photos") : path.join(ROOT, "public", "photos");
const JSON_FILES = ["nodes.json", "locations.json", "admin.json", "qr.json"];

let col = null;

// key = "nodes.json" or "photos/<file>"
const pathFor = key => key.startsWith("photos/") ? path.join(PHOTO_DIR, key.slice(7)) : path.join(DATA_DIR, key);
const keyFor = file => {
  const f = path.resolve(file);
  if (f.startsWith(path.resolve(PHOTO_DIR) + path.sep)) return "photos/" + path.basename(f);
  if (path.dirname(f) === path.resolve(DATA_DIR) && JSON_FILES.includes(path.basename(f))) return path.basename(f);
  return null;
};

function push(file) {
  if (!col) return;
  const key = keyFor(file);
  if (!key || !fs.existsSync(file)) return;
  col.replaceOne({ _id: key }, { _id: key, data: fs.readFileSync(file), at: Date.now() }, { upsert: true })
    .catch(e => console.error("Mongo save failed:", key, e.message));
}

function drop(file) {
  if (!col) return;
  const key = keyFor(file);
  if (key) col.deleteOne({ _id: key }).catch(e => console.error("Mongo delete failed:", key, e.message));
}

async function init() {
  if (!process.env.MONGODB_URI) return;
  try {
    const { MongoClient } = require("mongodb");
    const client = new MongoClient(process.env.MONGODB_URI);
    await client.connect();
    col = client.db(process.env.MONGODB_DB || "kict").collection("files");

    const saved = new Set();
    for await (const doc of col.find({})) {
      saved.add(doc._id);
      const dest = pathFor(doc._id);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, doc.data.buffer ? Buffer.from(doc.data.buffer) : Buffer.from(doc.data));
    }
    // First run: upload what the deploy shipped with so it becomes the saved copy.
    for (const name of JSON_FILES) if (!saved.has(name)) push(path.join(DATA_DIR, name));
    if (fs.existsSync(PHOTO_DIR))
      for (const f of fs.readdirSync(PHOTO_DIR)) if (!saved.has("photos/" + f)) push(path.join(PHOTO_DIR, f));
    console.log(`Admin data restored from MongoDB (${saved.size} saved files)`);
  } catch (e) {
    console.error("MongoDB unavailable for admin data, using local files:", e.message);
    col = null;
  }
}

module.exports = { init, push, drop };
