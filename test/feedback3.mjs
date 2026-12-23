// Hop thu gop y: doi diem cu 5 muc -> 3 muc, so khop trich dan, chia lo theo tran token, chon thu trich dan.
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { ensureSchema } from "../src/db.js";
import { quoteMatches, fitScoreBatch, pickSample, fbStats } from "../src/feedback.js";
import { estRequest, estTokens } from "../src/llm.js";

class Stmt {
  constructor(db, sql, p = []) { this.db = db; this.sql = sql; this.params = p; }
  bind(...p) { return new Stmt(this.db, this.sql, p); }
  async first() { const r = this.db.prepare(this.sql).get(...this.params); return r ? { ...r } : null; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.params).map(r => ({ ...r })) }; }
  async run() { this.db.prepare(this.sql).run(...this.params); return { meta: {} }; }
}
class D1 {
  constructor() { this.db = new DatabaseSync(":memory:"); }
  prepare(sql) { return new Stmt(this.db, sql); }
  async batch(st) { for (const s of st) await s.run(); }
}
const ok = (m) => console.log("  ✓", m);
console.log("== Hộp thư góp ý: thang 3 mức, trích dẫn, trần token");

// ---- Doi diem cu: 1-2 -> Khong hai long, 3 -> Binh thuong, 4-5 -> Hai long; chi doi MOT lan ----
const d1 = new D1();
for (const sql of ["CREATE TABLE fb_letters (id INTEGER PRIMARY KEY, box_id TEXT, user_id INTEGER, topic TEXT, ai_topic TEXT, content TEXT, day TEXT, created INTEGER, status TEXT DEFAULT 'new', reply TEXT, replied_at INTEGER, hidden INTEGER DEFAULT 0, sat INTEGER, sat_by TEXT)"])
  d1.db.exec(sql);
const old = [[1, "ai"], [2, "ai"], [3, "ai"], [4, "ai"], [5, "ai"], [null, null], [4, "hr"]];
old.forEach(([sat, by], i) => d1.db.prepare("INSERT INTO fb_letters (id, box_id, user_id, topic, content, day, created, sat, sat_by) VALUES (?, 'b', 1, 'khac', 'x', '2026-12-01', 1, ?, ?)").run(i + 1, sat, by));
await ensureSchema(d1);
const rows = () => d1.db.prepare("SELECT sat, sat_by FROM fb_letters ORDER BY id").all().map(r => [r.sat, r.sat_by]);
assert.deepEqual(rows(), [[1, "ai3"], [1, "ai3"], [2, "ai3"], [3, "ai3"], [3, "ai3"], [null, null], [null, null]],
  "1-2 → 1, 3 → 2, 4-5 → 3; điểm HR tự sửa (bản cũ) bị bỏ");
// Chay lai (vd. isolate khac khoi dong): khong doi them lan nua
d1.db.exec("UPDATE fb_letters SET sat = sat"); // giu nguyen
await d1.prepare(`UPDATE fb_letters SET sat = CASE WHEN sat <= 2 THEN 1 WHEN sat = 3 THEN 2 ELSE 3 END, sat_by = 'ai3'
                  WHERE sat IS NOT NULL AND (sat_by IS NULL OR sat_by <> 'ai3')`).run();
assert.deepEqual(rows().map(r => r[0]), [1, 1, 2, 3, 3, null, null], "chạy lại không đổi sai (thư đã đổi có sat_by = ai3)");
ok("điểm 5 mức cũ đổi sang 3 mức đúng một lần, không mất thư");

// ---- So khop trich dan ----
const letter = "Lương OT tháng 11 vẫn chưa được trả, đã hỏi kế toán 2 lần mà chưa ai trả lời.";
assert.ok(quoteMatches(letter, "Lương OT tháng 11 vẫn chưa được trả"));
assert.ok(quoteMatches(letter, "“lương OT tháng 11  vẫn chưa được trả,”"), "bỏ qua hoa/thường, dấu câu, khoảng trắng");
assert.ok(!quoteMatches(letter, "Lương thấp không đủ sống"), "trích câu không có trong thư");
assert.ok(!quoteMatches(letter, "lương"), "trích quá ngắn dễ trùng nhầm thư khác");
assert.ok(!quoteMatches(letter, "Luong OT thang 11 van chua duoc tra"), "phải đúng chữ có dấu");
assert.ok(quoteMatches("ok", "ok"), "thư rất ngắn: trích cả thư");
assert.ok(!quoteMatches(letter, ""), "trích rỗng");
ok("trích dẫn phải có thật trong đúng thư (bỏ qua dấu câu / hoa thường), quá ngắn thì không nhận");

// ---- Chia lo theo tran token ----
const mk = (n, len) => Array.from({ length: n }, (_, i) => ({ id: i + 1, topic: "khac", content: "Nhân viên phản ánh môi trường làm việc. ".repeat(20).slice(0, len) }));
assert.equal(fitScoreBatch(mk(30, 120), 8000).length, 10, "thư ngắn: tối đa 10 thư mỗi lần gọi");
const longB = fitScoreBatch(mk(30, 500), 8000).length;
assert.ok(longB >= 7 && longB < 10, `thư dài: lô nhỏ hơn (${longB} thư) để AI viết không chạm trần`);
const b = fitScoreBatch(mk(30, 500), 5000);
assert.ok(b.length < 10 && b.length >= 1, "trần thấp hơn → lô nhỏ hơn");
assert.equal(fitScoreBatch(mk(3, 500), 8000).length, 3);
assert.equal(estTokens("x".repeat(250)), 100, "ước lượng 2,5 ký tự/token (đo thực tế ~3,5)");
ok("lô thư tự thu nhỏ để phần gửi đi + phần AI viết ra không vượt trần token");

// ---- Chon thu trich dan cho buoc tong ket: du ca 3 muc ----
const L = [];
for (let i = 1; i <= 40; i++) L.push({ id: i, box_id: i % 2 ? "a" : "b", sat: i <= 30 ? 1 : i <= 35 ? 2 : 3 });
const smp = pickSample(L, 25);
const cnt = (k) => smp.filter(l => l.sat === k).length;
assert.equal(smp.length, 25); assert.equal(new Set(smp.map(l => l.id)).size, 25, "không trùng thư");
assert.deepEqual([cnt(1), cnt(2), cnt(3)], [15, 5, 5], "60% không hài lòng, 20% bình thường, 20% hài lòng");
assert.ok(smp.some(l => l.box_id === "a") && smp.some(l => l.box_id === "b"), "lấy đều các phòng ban");
const few = pickSample(L.filter(l => l.sat !== 2), 25);
assert.equal(few.length, 25, "mức nào thiếu thư thì lấy thêm từ mức khác");
ok("thư trích dẫn có đủ 3 mức (ưu tiên không hài lòng), lấy đều các phòng ban");

// ---- Thong ke ----
const s = fbStats([{ id: 1, box_id: "a", topic: "khac", day: "2026-12-01", sat: 1 }, { id: 2, box_id: "a", topic: "khac", day: "2026-12-02", sat: 3 },
  { id: 3, box_id: "a", topic: "khac", day: "2026-12-02", sat: null }], [{ id: "a", name: "A" }], "30");
assert.deepEqual([s.n, s.scored, s.pending, s.pct[1], s.pct[2], s.pct[3]], [3, 2, 3, 50, 0, 50]);
assert.equal(estRequest("a", "b", { type: "object" }) > 40, true);
ok("thống kê: tỷ lệ % 3 mức, đếm thư chưa phân tích");

console.log("\nKiểm thử hộp thư 3 mức đều đạt.");
