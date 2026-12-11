// Kiem thu doc file + thong ke + lam sach phia may chu (khong can jsdom / mang).
import assert from "node:assert/strict";
import fs from "node:fs";
import "../public/assets/fileimport.js";
import { sanitizeFileStats, describeFileStats, cleanTexts } from "../src/fileanalysis.js";
const FI = globalThis.FileImport;

// ---- 1. file mau that (neu co): chuyen xlsx -> json bang python truoc
const sample = process.env.SAMPLE_JSON;
if (sample && fs.existsSync(sample)) {
  const sheets = JSON.parse(fs.readFileSync(sample, "utf8"));
  const t = FI.parseTable(sheets[0].rows), cols = FI.infer(t);
  assert.equal(cols[0].kind, "skip", "Dấu thời gian bị bỏ qua");
  const lik = cols.filter(c => c.kind === "likert").length;
  console.log(`  file mẫu: ${t.rows.length} người, ${cols.length} cột, ${lik} thang đo, loại:`, cols.map(c => c.kind[0]).join(""));
  assert.ok(lik >= 30, "nhận ra các câu thang đo");
  const a = FI.analyze(t, cols, { segIdx: cols.find(c => c.kind === "choice")?.idx });
  assert.equal(a.n, t.rows.length);
  assert.ok(a.sections.length >= 4 && a.sections.every(s => s.mean >= 1 && s.mean <= 5), "nhóm Phần A–E");
  assert.ok(a.overall.mean >= 1 && a.overall.mean <= 5);
  const san = sanitizeFileStats(JSON.parse(JSON.stringify(a)));
  assert.equal(san.n, a.n);
  const txt = describeFileStats(san);
  assert.ok(!/@/.test(txt) && txt.length < 60000, "mô tả gọn, không có email");
  console.log("  điểm tổng hợp", a.overall.mean, "| nhóm", a.sections.map(s => `${s.name.slice(0, 8)}=${s.mean}/α${s.alpha}`).join(", "));
  const d = FI.digest(sheets, "mau.xlsx");
  assert.ok(d.length <= 15000 && !/\d{4}-\d{2}-\d{2}T/.test(d), "digest không chứa thời gian");
}

// ---- 2. thang do khac nhau, so nguoi khac nhau, cot tuy y
const L7 = [1, 2, 3, 4, 5, 6, 7], names = ["An", "Bình", "Chi", "Dũng", "Em", "Phúc", "Giang", "Hà", "Khoa", "Lan", "Minh", "Nam"];
const head = ["Timestamp", "Email", "Họ và tên", "Hài lòng chung (1-7)", "Khuyên dùng 0-10", "1 - Rất tệ / 5 - Rất tốt", "Phòng ban", "Kênh biết đến (chọn nhiều)", "Góp ý"];
const mk = (n) => [head, ...Array.from({ length: n }, (_, i) => [`2026-12-01 10:${String(i % 60).padStart(2, "0")}:00`, `u${i}@x.vn`, names[i % 12],
  L7[i % 7], i % 11, `${(i % 5) + 1} - mức`, ["Kinh doanh", "Kỹ thuật", "Nhân sự"][i % 3], ["Facebook, Zalo", "Bạn bè (người quen), Zalo", "Google"][i % 3], i % 4 ? "Giá cao quá" : "Tạm ổn"])];
for (const n of [1, 3, 10, 200]) {
  const t = FI.parseTable(mk(n)), cols = FI.infer(t), k = Object.fromEntries(cols.map(c => [c.header.slice(0, 6), c.kind]));
  assert.equal(k.Timest, "skip"); assert.equal(k.Email, "skip"); assert.equal(k["Họ và "], "skip");
  assert.equal(k["Hài lò"], "numeric"); assert.equal(k["Phòng "], n >= 6 ? "choice" : k["Phòng "]);
  const a = FI.analyze(t, cols, { segIdx: cols.find(c => c.header === "Phòng ban").idx });
  assert.equal(a.n, n);
  const hl = a.stats.find(s => s.question.startsWith("Hài lòng"));
  assert.deepEqual(hl.scale, [1, 7], "thang 1-7 nhận đúng");
  const nps = a.stats.find(s => s.question.startsWith("Khuyên"));
  if (n >= 11) assert.deepEqual(nps.scale, [0, 10]);
  const san = sanitizeFileStats(a);
  assert.equal(san.n, n);
  assert.ok(a.skipped.length >= 3);
  JSON.stringify(a);
}
// dau phay trong ngoac khong tach
assert.deepEqual(FI.splitMulti("Bạn bè (người quen, đồng nghiệp), Zalo; Google"), ["Bạn bè (người quen, đồng nghiệp)", "Zalo", "Google"]);
// nhom < 8 nguoi bi danh dau
{ const t = FI.parseTable(mk(20)), cols = FI.infer(t), a = FI.analyze(t, cols, { segIdx: cols.find(c => c.header === "Phòng ban").idx });
  assert.ok(a.segments.groups.every(g => g.enough === (g.n >= 8)) && a.segments.groups.length === 3); }
// loi file
assert.throws(() => FI.parseTable([["a", "b"]]), /ít nhất 1 dòng/);
assert.throws(() => FI.parseTable([]), /dòng tiêu đề/);
// chuoi Likert chu + khong chuoi nao cung nhan
{ const rows = [["Tôi hài lòng"], ...["Đồng ý", "Rất đồng ý", "Phân vân", "Không đồng ý", "Hoàn toàn đồng ý", "Đồng ý"].map(v => [v])];
  const t = FI.parseTable(rows), c = FI.infer(t)[0]; assert.equal(c.kind, "likert");
  const a = FI.analyze(t, [c], {}); assert.equal(a.stats[0].mean5, a.stats[0].mean); }
// may chu: lam sach du lieu doc hai
{ const bad = { n: 5, stats: [{ id: "q1", kind: "evil", question: "x" }, { id: "../x", kind: "choice", question: "<b>Hỏi</b>", answered: 9999, dist: [["a", -5, null], ["b", "x", 1]] }], sections: [{ name: "S", mean: "abc" }] };
  const s = sanitizeFileStats(bad); assert.equal(s.stats.length, 1); assert.equal(s.stats[0].id, "q1"); assert.equal(s.stats[0].answered, 5);
  assert.ok(s.stats[0].dist.every(d => d[1] >= 0)); assert.equal(s.sections.length, 0);
  assert.throws(() => sanitizeFileStats({ n: 0, stats: [] })); assert.equal(cleanTexts(["a", "", 5, "x".repeat(999)]).length, 3); }
// ---- doc Word/PDF (thu vien gia lap; thu vien that chi chay duoc trong trinh duyet)
{ globalThis.document = {};
  await import("../public/assets/fileimport.js");
  const F = globalThis.FileImport, mk = (name, size = 10, txt = "") => ({ name, size, text: async () => txt, arrayBuffer: async () => new ArrayBuffer(1) });
  await assert.rejects(F.readDocument(mk("kq.xlsx")), /Word/, "Excel bị từ chối");
  await assert.rejects(F.readDocument(mk("cu.doc")), /\.docx/);
  await assert.rejects(F.readDocument(mk("a.png")), /Chỉ nhận/);
  await assert.rejects(F.readDocument(mk("lon.pdf", 11e6)), /10 MB/);
  await assert.rejects(F.readDocument(mk("trong.txt", 3, " \n ")), /Không tìm thấy chữ/);
  globalThis.mammoth = { extractRawText: async () => ({ value: "Câu 1. Bạn thích gì?\r\n\r\nA. Cơm\nB. Phở" }) };
  assert.equal(await F.readDocument(mk("k.docx")), "Câu 1. Bạn thích gì?\nA. Cơm\nB. Phở");
  globalThis.pdfjsLib = { GlobalWorkerOptions: {}, getDocument: () => ({ promise: Promise.resolve({ numPages: 1, getPage: async () => ({ getTextContent: async () => ({ items: [
    { str: "A. Cơm", transform: [1, 0, 0, 1, 10, 680] }, { str: "Câu 1.", transform: [1, 0, 0, 1, 10, 700] }, { str: "Bạn thích gì?", transform: [1, 0, 0, 1, 60, 700] }] }) }) }) }) };
  assert.equal(await F.readDocument(mk("k.pdf")), "Câu 1. Bạn thích gì?\nA. Cơm", "PDF: ghép chữ theo dòng, đúng thứ tự");
  assert.ok(F.digestText("Nội dung", "k.pdf").startsWith("Tên file: k.pdf")); }
// ---- luu ket qua thanh khao sat: toSurvey
{ const hdr = ["Phòng", "Bạn hài lòng với công việc?", "Điểm gắn kết (1-7)", "Góp ý"];
  const rows = [["IT", "Hài lòng", "7", "Tốt"], ["IT", "Rất hài lòng", "4", ""], ["Kế toán", "Không hài lòng", "1", "Lương thấp"], ["Kế toán", "Hài lòng", "6", ""]];
  const t = FI.parseTable([hdr, ...rows]), cols = FI.infer(t), a = FI.analyze(t, cols, {});
  const out = FI.toSurvey(t, cols, a);
  assert.ok(out.questions.length >= 3 && out.rows.length === 4, "đủ câu hỏi và 4 người");
  assert.ok(out.questions.every(q => /^q\d+$/.test(q.id)));
  const likert = out.questions.find(q => /hài lòng với/.test(q.question)), eng = out.questions.find(q => /gắn kết/.test(q.question));
  if (likert) assert.equal(likert.type, "rating");
  if (eng) { assert.equal(eng.type, "rating"); assert.equal(out.rows[0][eng.id], 5, "7/7 -> 5"); assert.equal(out.rows[2][eng.id], 1, "1/7 -> 1"); }
  assert.ok(out.rows.every(r => Object.values(r).every(v => v !== "" && v !== undefined)), "không có ô rỗng");
  assert.ok(out.questions.find(q => /Phòng/.test(q.question))?.options?.length === 2, "cột chọn một thành câu có đáp án"); }
console.log("fileanalysis: OK");