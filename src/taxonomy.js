// Danh muc Linh vuc -> Chu de, va ma khao sat [FIELD]-[TOPIC]-[NUMBER] (vd. HR-RET-001).
// Danh muc luu trong D1 (bang fields, topics); nap vao bo nho ngan han de cac ham dong bo (kiem tra, prompt AI) dung duoc.
import { HttpError } from "./http.js";
import { setTaxonomy, SEED_FIELDS, SEED_TOPICS } from "./questions.js";

const TTL = 15; // giay
let loadedAt = 0;
export const invalidateTaxonomy = () => { loadedAt = 0; };

export async function seedTaxonomy(db) {
  const stmts = [
    ...SEED_FIELDS.map((f, i) => db.prepare("INSERT OR IGNORE INTO fields (key, code, label, sort, active, builtin) VALUES (?, ?, ?, ?, 1, 1)").bind(f.key, f.code, f.label, i)),
    ...SEED_TOPICS.map((t, i) => db.prepare("INSERT OR IGNORE INTO topics (key, field_key, code, label, sort, active, builtin) VALUES (?, ?, ?, ?, ?, ?, 1)")
      .bind(t.key, t.field, t.code, t.label, i, t.active === false ? 0 : 1)),
  ];
  await db.batch(stmts);
}

export async function loadTaxonomy(db, force = false) {
  const t = Math.floor(Date.now() / 1000);
  if (!force && loadedAt && t - loadedAt < TTL) return;
  const { results: fields } = await db.prepare("SELECT key, code, label, sort, active, builtin FROM fields ORDER BY sort, key").all();
  const { results: topics } = await db.prepare("SELECT key, field_key, code, label, sort, active, builtin FROM topics ORDER BY sort, key").all();
  if (fields.length && topics.length) setTaxonomy(fields, topics);
  loadedAt = t;
}

// Cap ma moi. Mot lenh duy nhat (UPSERT + RETURNING) nen nhieu nguoi tao cung luc van khong trung so.
export async function nextCode(db, topicKey) {
  const t = await db.prepare("SELECT t.code AS tc, f.code AS fc FROM topics t JOIN fields f ON f.key = t.field_key WHERE t.key = ?").bind(topicKey).first()
    || await db.prepare("SELECT t.code AS tc, f.code AS fc FROM topics t JOIN fields f ON f.key = t.field_key WHERE t.key = 'khac'").first();
  const prefix = `${t.fc}-${t.tc}`;
  const r = await db.prepare("INSERT INTO code_counters (prefix, n) VALUES (?, 1) ON CONFLICT (prefix) DO UPDATE SET n = n + 1 RETURNING n").bind(prefix).first();
  return `${prefix}-${String(r.n).padStart(3, "0")}`;
}
export const codePrefix = (code) => String(code || "").replace(/-\d+$/, "");

// Khao sat cu chua co ma -> cap ma theo thu tu tao (cac phien ban cung root_id dung chung 1 ma)
export async function backfillCodes(db) {
  const { results } = await db.prepare(
    `SELECT root_id, (SELECT topic FROM surveys x WHERE x.root_id = s.root_id ORDER BY created LIMIT 1) AS topic
     FROM surveys s WHERE code IS NULL GROUP BY root_id ORDER BY MIN(created), root_id`).all();
  for (const r of results) {
    const code = await nextCode(db, r.topic);
    await db.prepare("UPDATE surveys SET code = ?, search_text = search_text || ' ' || ? WHERE root_id = ? AND code IS NULL").bind(code, code.toLowerCase(), r.root_id).run();
  }
}

// ---------------------------------------------------------------- CRUD (admin) ----
const KEY_RE = /^[a-z][a-z0-9_]{1,29}$/;
const CODE_RE = /^[A-Z][A-Z0-9]{1,5}$/;
const clean = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export async function adminTaxonomy(db, { method, path, body }) {
  let m;
  if (path === "/api/admin/taxonomy" && method === "GET") {
    const { results: fields } = await db.prepare(
      "SELECT f.*, (SELECT COUNT(*) FROM topics t WHERE t.field_key = f.key) AS topics FROM fields f ORDER BY f.sort, f.key").all();
    const { results: topics } = await db.prepare(
      "SELECT t.*, (SELECT COUNT(DISTINCT s.root_id) FROM surveys s WHERE s.topic = t.key) AS surveys FROM topics t ORDER BY t.sort, t.key").all();
    return { fields, topics };
  }
  if (path === "/api/admin/fields" && method === "POST") {
    const label = clean(body.label, 80), code = clean(body.code, 6).toUpperCase(), key = clean(body.key || code, 30).toLowerCase().replace(/[^a-z0-9_]/g, "_");
    if (label.length < 2) throw new HttpError(400, "Hãy nhập tên lĩnh vực.");
    if (!CODE_RE.test(code)) throw new HttpError(400, "Mã lĩnh vực gồm 2-6 chữ cái/số viết hoa, bắt đầu bằng chữ (vd. HR).");
    if (!KEY_RE.test(key)) throw new HttpError(400, "Khóa lĩnh vực không hợp lệ.");
    if (await db.prepare("SELECT 1 FROM fields WHERE key = ? OR code = ? OR LOWER(label) = LOWER(?)").bind(key, code, label).first())
      throw new HttpError(409, "Lĩnh vực này đã tồn tại (trùng tên hoặc mã).");
    const sort = (await db.prepare("SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM fields").first()).n;
    await db.prepare("INSERT INTO fields (key, code, label, sort, active, builtin) VALUES (?, ?, ?, ?, 1, 0)").bind(key, code, label, sort).run();
    invalidateTaxonomy(); return { ok: true, key };
  }
  if ((m = /^\/api\/admin\/fields\/([a-z0-9_]+)$/.exec(path)) && method === "POST") {
    const f = await db.prepare("SELECT * FROM fields WHERE key = ?").bind(m[1]).first();
    if (!f) throw new HttpError(404, "Không tìm thấy lĩnh vực.");
    if (body.delete) {
      if (f.builtin) throw new HttpError(409, "Lĩnh vực có sẵn không xóa được (có thể ẩn đi).");
      if ((await db.prepare("SELECT COUNT(*) AS n FROM topics WHERE field_key = ?").bind(f.key).first()).n) throw new HttpError(409, "Lĩnh vực còn chủ đề, hãy xóa hoặc chuyển chủ đề trước.");
      await db.prepare("DELETE FROM fields WHERE key = ?").bind(f.key).run();
    } else {
      const label = "label" in body ? clean(body.label, 80) : f.label;
      if (label.length < 2) throw new HttpError(400, "Hãy nhập tên lĩnh vực.");
      if (await db.prepare("SELECT 1 FROM fields WHERE LOWER(label) = LOWER(?) AND key <> ?").bind(label, f.key).first()) throw new HttpError(409, "Đã có lĩnh vực trùng tên.");
      const active = "active" in body ? (body.active ? 1 : 0) : f.active;
      await db.prepare("UPDATE fields SET label = ?, active = ? WHERE key = ?").bind(label, active, f.key).run(); // ma (code) khong doi de ma khao sat cu khong sai
    }
    invalidateTaxonomy(); return { ok: true };
  }
  if (path === "/api/admin/topics" && method === "POST") {
    const label = clean(body.label, 100), code = clean(body.code, 6).toUpperCase(), field = clean(body.field, 30);
    const key = clean(body.key || label, 30).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30);
    if (label.length < 2) throw new HttpError(400, "Hãy nhập tên chủ đề.");
    if (!CODE_RE.test(code)) throw new HttpError(400, "Mã chủ đề gồm 2-6 chữ cái/số viết hoa, bắt đầu bằng chữ (vd. RET).");
    if (!KEY_RE.test(key)) throw new HttpError(400, "Không tạo được khóa chủ đề từ tên này, hãy đặt tên khác.");
    if (!await db.prepare("SELECT 1 FROM fields WHERE key = ?").bind(field).first()) throw new HttpError(400, "Lĩnh vực không tồn tại.");
    if (await db.prepare("SELECT 1 FROM topics WHERE key = ? OR (field_key = ? AND (code = ? OR LOWER(label) = LOWER(?)))").bind(key, field, code, label).first())
      throw new HttpError(409, "Chủ đề này đã tồn tại trong lĩnh vực (trùng tên hoặc mã).");
    const sort = (await db.prepare("SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM topics").first()).n;
    await db.prepare("INSERT INTO topics (key, field_key, code, label, sort, active, builtin) VALUES (?, ?, ?, ?, ?, 1, 0)").bind(key, field, code, label, sort).run();
    invalidateTaxonomy(); return { ok: true, key };
  }
  if ((m = /^\/api\/admin\/topics\/([a-z0-9_]+)$/.exec(path)) && method === "POST") {
    const t = await db.prepare("SELECT * FROM topics WHERE key = ?").bind(m[1]).first();
    if (!t) throw new HttpError(404, "Không tìm thấy chủ đề.");
    if (body.delete) {
      if (t.builtin) throw new HttpError(409, "Chủ đề có sẵn không xóa được (có thể ẩn đi).");
      const n = (await db.prepare("SELECT COUNT(*) AS n FROM surveys WHERE topic = ?").bind(t.key).first()).n;
      if (n) throw new HttpError(409, `Còn ${n} khảo sát thuộc chủ đề này. Hãy chuyển sang chủ đề khác hoặc ẩn chủ đề thay vì xóa.`);
      await db.prepare("DELETE FROM topics WHERE key = ?").bind(t.key).run();
    } else {
      const label = "label" in body ? clean(body.label, 100) : t.label;
      if (label.length < 2) throw new HttpError(400, "Hãy nhập tên chủ đề.");
      if (await db.prepare("SELECT 1 FROM topics WHERE field_key = ? AND LOWER(label) = LOWER(?) AND key <> ?").bind(t.field_key, label, t.key).first()) throw new HttpError(409, "Đã có chủ đề trùng tên trong lĩnh vực.");
      if (t.key === "khac" && "active" in body && !body.active) throw new HttpError(409, "Không ẩn được chủ đề “Khác”.");
      const active = "active" in body ? (body.active ? 1 : 0) : t.active;
      await db.prepare("UPDATE topics SET label = ?, active = ? WHERE key = ?").bind(label, active, t.key).run();
    }
    invalidateTaxonomy(); return { ok: true };
  }
  return null;
}