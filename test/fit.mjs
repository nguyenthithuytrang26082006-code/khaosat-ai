// Kiem thu cac ham giu moi lan goi AI trong tran token (chia phan, thu gon) va lam sach thong bao loi
import assert from "node:assert/strict";
import { splitText, packParts, spreadCols } from "../src/fit.js";
import { packBatches, describeStatsParts, unionByName } from "../src/survey.js";
import "../public/assets/fileimport.js";
import { describeFileParts, describeFileStats, sanitizeFileStats } from "../src/fileanalysis.js";
import { cleanDetail, toGeminiSchema } from "../src/llm.js";
import { validateQuestions } from "../src/questions.js";

const ok = (m) => console.log("  ✓", m);
console.log("== Chia phần vừa trần token");

// splitText: moi phan <= room, phan nao cung co dong dau, khong tach cau hoi khoi lua chon
const lines = [];
for (let i = 1; i <= 60; i++) lines.push(`Câu ${i}. Anh chị thấy chính sách số ${i} thế nào?`, "A. Tốt", "B. Bình thường", "C. Chưa tốt");
const parts = splitText(lines.join("\n"), 600, { head: "Tên file: x.docx", isStart: (l) => /^Câu \d+/.test(l) });
assert.ok(parts.length > 3);
for (const p of parts) {
  assert.ok(p.length <= 600 + 1, `phần dài ${p.length}`);
  assert.ok(p.startsWith("Tên file: x.docx\nCâu "), "mỗi phần bắt đầu bằng tên file rồi tới một câu hỏi");
}
assert.equal(parts.map(p => p.split("\n").slice(1).join("\n")).join("\n"), lines.join("\n"), "ghép lại đúng văn bản gốc, không mất dòng");
// dong qua dai bi cat cung, khong mat chu
const longParts = splitText("x".repeat(1000), 300);
assert.equal(longParts.join(""), "x".repeat(1000));
assert.ok(longParts.every(p => p.length <= 300));
ok("splitText: phần nào cũng vừa trần, giữ tên file, cắt trước câu hỏi mới, không mất dòng");

assert.deepEqual(packBatches([10, 10, 10, 500, 10], 40), [[0, 3], [3, 1], [4, 1]], "ý kiến quá dài đứng một mình");
assert.deepEqual(packBatches(Array(300).fill(5), 1e9).map(b => b[1]), [120, 120, 60], "tối đa 120 ý kiến một lô (thường cả câu hỏi trong 1 lần gọi)");
assert.deepEqual(packParts(["aaaa", "bbbb", "cc"], 10), [["aaaa", "bbbb"], ["cc"]]);
ok("packBatches/packParts: chia lô theo độ dài, tối đa 120 ý kiến");

// spreadCols: chi giu cot chenh lech ro nhat, gia tri lay nguyen tu du lieu
const cols = [{ id: "a" }, { id: "b" }, { id: "c" }];
assert.deepEqual(spreadCols(cols, [{ values: { a: 3, b: 3.1, c: 2 } }, { values: { a: 4, b: 3.2, c: 4 } }]).map(c => c.id), ["c", "a"]);
ok("spreadCols: bản rất gọn chỉ giữ các cột chênh lệch rõ giữa các nhóm");

// Mo ta theo muc: cang gon cang ngan, van giu du ma cau hoi/chu de/y kien nghiem trong
const a = sanitizeFileStats({ n: 50, stats: [
  { id: "x1", question: "Câu hỏi rất dài ".repeat(20), group: "Nhóm A", kind: "choice", answered: 50, dist: Array.from({ length: 20 }, (_, k) => [`Lựa chọn ${k}`, 2 + k, null]) },
  { id: "x2", question: "Hài lòng", kind: "likert", answered: 50, mean: 3.5, mean5: 3.5, high_pct: 50, low_pct: 20, dist: [["1", 5, 1], ["5", 45, 5]] },
  { id: "x3", question: "Góp ý", kind: "text", answered: 50 }] });
a.stats[2].themes = [{ code: "C1", name: "Lương", description: "Lương thấp", sentiment: "tieu_cuc", count: 10, examples: ["Lương thấp quá", "Không đủ sống"] }];
a.stats[2].serious = { code: "K1", count: 2, quotes: ["bị quấy rối", "bị chửi"] };
const L = [0, 1, 2].map(l => describeFileStats(a, l));
assert.equal(L[0], describeFileStats(a), "mặc định = đầy đủ");
assert.ok(L[0].length > L[1].length && L[1].length > L[2].length, "càng gọn càng ngắn");
for (const t of L) for (const code of ["[q1]", "[q2]", "[q3]", "[C1]", "[K1]"]) assert.ok(t.includes(code), `${code} có ở mọi mức`);
assert.ok(L[0].includes("Lựa chọn 0") && !L[1].includes("Lựa chọn 0") && L[1].includes("Lựa chọn 19") && /\+12 lựa chọn/.test(L[1]), "bản gọn giữ lựa chọn nhiều người nhất");
assert.equal(describeFileParts(a, 1).items.length, 3, "mỗi câu hỏi một đoạn (để chia phần)");
const sv = describeStatsParts([{ id: "q1", question: "Hài lòng?", type: "scale", answered: 3, mean: 4, scale: ["Thấp", "Cao"], distribution: { 1: 0, 2: 0, 3: 1, 4: 1, 5: 1 } }], 3, null, 1);
assert.ok(sv.items[0].includes("Trung bình 4/5") && !sv.items[0].includes("phân bố"));
ok("mô tả kết quả 3 mức: giữ đủ mã câu hỏi, chủ đề, ý kiến nghiêm trọng; bản gọn bỏ chi tiết phụ");

const raw = "Request too large for model `openai/gpt-oss-120b` in organization `org_01m868ya38e7xrmmqcd2722bh2` service tier `on_demand` on tokens per minute (TPM): Limit 8000, Requested 8852, please reduce your message size and try again. Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing";
const c = cleanDetail(raw);
assert.ok(!/org_|on_demand|Upgrade|console\.groq/.test(c) && /Limit 8000, Requested 8852/.test(c), c);
ok("cleanDetail: bỏ mã tổ chức, gói dịch vụ, quảng cáo nâng cấp khỏi thông báo lỗi");
const g = cleanDetail("You exceeded your current quota, please check your plan. Please set up billing to upgrade to the paid tier at https://aistudio.google.com/billing.");
assert.ok(g.includes("upgrade to the paid tier at https://aistudio.google.com/billing"), "không cắt nhầm lỗi của Google: " + g);
ok("cleanDetail: giữ nguyên thông báo lỗi của Google (chỉ bỏ quảng cáo của Groq)");

// unionByName: chu de trung ten (khac hoa thuong / dau cau) -> hop y kien
const u = unionByName([{ name: "Lương thấp", description: "", sentiment: "tieu_cuc", ids: [0, 2] }, { name: "lương thấp.", description: "Lương thấp hơn thị trường", sentiment: "tieu_cuc", ids: [2, 5] },
  { name: "Đồng nghiệp", description: "Tốt", sentiment: "tich_cuc", ids: [1] }]);
assert.deepEqual(u.map(t => [t.name, t.ids]), [["Lương thấp", [0, 2, 5]], ["Đồng nghiệp", [1]]]);
assert.equal(u[0].description, "Lương thấp hơn thị trường");
ok("unionByName: gộp chủ đề trùng tên khi gửi lại ý kiến bị bỏ sót");

// Doc tieu de: dong ten phan (o gop, vai o co chu) o tren -> lay dong cau hoi ben duoi; file thuong khong doi
const FI = globalThis.FileImport;
const banner = ["", "", "A. GẠN LỌC", "", "B. THANG ĐO", "", ""];
const head = ["Dấu thời gian", "Mã nhân viên", "Bạn làm ở FPT?", "Phòng ban", "Tôi hài lòng với lương", "Tôi được ghi nhận", "Góp ý thêm"];
const body = Array.from({ length: 12 }, (_, i) => [`2026-01-0${(i % 9) + 1}`, `NV0${10 + i}`, "Có", i % 2 ? "Kỹ thuật" : "Kinh doanh", 1 + (i % 5), 1 + ((i + 2) % 5), `Ý kiến số ${i} về công việc`]);
const t1 = FI.parseTable([banner, head, ...body]);
assert.equal(t1.headerRow, 2); assert.deepEqual(t1.headers, head); assert.equal(t1.rows.length, 12, "không tính dòng câu hỏi là người trả lời");
const c1 = FI.infer(t1);
assert.equal(c1[1].kind, "skip", "Mã nhân viên bị loại"); assert.equal(c1[0].kind, "skip", "Dấu thời gian bị loại");
assert.ok(c1.every(c => !c.group), "cả thang đo nằm chung 1 phần -> không dùng tên phần làm nhóm");
// 2 phan cham diem khac nhau -> dung lam nhom cau hoi
const banner2 = ["", "", "", "", "Phần A – Lương", "Phần B – Ghi nhận", ""];
const c2 = FI.infer(FI.parseTable([banner2, head, ...body]));
assert.deepEqual([c2[4].group, c2[5].group], ["Phần A – Lương", "Phần B – Ghi nhận"]);
// dong tieu de bang (1 o) o tren -> van tim ra tieu de
const t3 = FI.parseTable([["KẾT QUẢ KHẢO SÁT 2026"], head, ...body]);
assert.equal(t3.headerRow, 2); assert.equal(t3.rows.length, 12);
// file binh thuong (dong 1 la tieu de) khong doi; file dong 1 thua nhung dong 2 la so lieu -> khong doan bua
const t4 = FI.parseTable([head, ...body]);
assert.ok(!t4.headerRow && t4.rows.length === 12);
const t5 = FI.parseTable([["Câu 1", "", "", "", "", "", ""], ...body]);
assert.ok(!t5.headerRow && t5.headers[0] === "Câu 1", "dòng 2 có số liệu -> không phải tiêu đề");
ok("đọc tiêu đề: bỏ dòng tên phần / tiêu đề bảng ở trên, loại mã nhân viên, tên phần chỉ thành nhóm khi chia ≥2 phần chấm điểm; file thường không đổi");

// Cau chon co tieu de giong cau mo ("Điều gì…") nhung chi vai dap an lap lai -> van la cau chon
const opts = ["Văn hóa tổ chức", "Sự ghi nhận", "Công việc có ý nghĩa"];
const t6 = FI.parseTable([["Điều gì khiến bạn gắn kết nhất?", "Góp ý thêm cho công ty"], ...Array.from({ length: 30 }, (_, i) => [opts[i % 3], `Ý kiến riêng số ${i}: mong công ty cải thiện chế độ`])]);
const c6 = FI.infer(t6);
assert.deepEqual(c6.map(c => c.kind), ["choice", "text"]);
ok("câu chọn có tiêu đề giống câu mở (vài đáp án lặp lại) vẫn là câu chọn; câu mở thật vẫn là câu mở");
const gsch = toGeminiSchema({ type: "object", additionalProperties: false, required: ["type", "changes"],
  properties: { type: { type: "string", enum: ["a", "b"] }, changes: { type: "array", items: { type: "object", additionalProperties: false, required: ["text"], properties: { text: { type: "string" } } } } } });
assert.deepEqual(gsch, { type: "OBJECT", required: ["type", "changes"],
  properties: { type: { type: "STRING", enum: ["a", "b"] }, changes: { type: "ARRAY", items: { type: "OBJECT", required: ["text"], properties: { text: { type: "STRING" } } } } } });
ok("khuôn JSON gửi Gemini: bỏ additionalProperties ở mọi cấp, kiểu viết hoa, giữ nguyên tên trường (kể cả trường tên \"type\") và giá trị enum");
// Thang tan suat (HR-SAT): "Chưa từng" ~25% cau tra loi -> truoc day duoi nguong 80% nen bi doc la cau chon (nam khac lai doc la thang 4 muc)
const FREQ = ["Chưa từng", "Hiếm khi", "Thỉnh thoảng", "Thường xuyên", "Rất thường xuyên"];
const t7 = FI.parseTable([["Bạn gặp tình trạng phải làm lại việc ở mức nào?"], ...Array.from({ length: 100 }, (_, i) => [FREQ[i < 26 ? 0 : 1 + (i % 4)]])]);
const c7 = FI.infer(t7)[0];
assert.equal(c7.kind, "likert"); assert.equal(c7.likert.scores.size, 5, "đủ 5 mức");
assert.deepEqual(FREQ.map(f => c7.likert.scores.get(f)), [1, 2, 3, 4, 5]);
ok("thang tần suất Chưa từng → Rất thường xuyên: luôn nhận là thang 5 mức (trước đây lúc là câu chọn, lúc chỉ 4 mức)");
const vq = validateQuestions([{ id: "q1", question: "Không gian làm việc", type: "rating", crit: "khong_gian", crit_by: "ai" },
  { id: "q2", question: "Góp ý", type: "open_text", crit: "khong_gian" }, { id: "q3", question: "Thiết bị", type: "scale", crit: "Bad Key!", crit_by: "nguoi" }]);
assert.deepEqual(vq.map(q => [q.crit, q.crit_by]), [["khong_gian", "ai"], [undefined, undefined], [undefined, undefined]]);
ok("lưu bản nháp giữ tiêu chí con của câu cho điểm (bỏ ở câu mở, bỏ mã sai)");
console.log("Kiểm thử chia phần vừa trần token đều đạt.");
