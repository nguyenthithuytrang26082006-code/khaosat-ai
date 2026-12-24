// Kiem thu cac ham giu moi lan goi AI trong tran token (chia phan, thu gon) va lam sach thong bao loi
import assert from "node:assert/strict";
import { splitText, packParts, spreadCols } from "../src/fit.js";
import { packBatches, describeStatsParts } from "../src/survey.js";
import { describeFileParts, describeFileStats, sanitizeFileStats } from "../src/fileanalysis.js";
import { cleanDetail } from "../src/llm.js";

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
assert.deepEqual(packBatches(Array(120).fill(5), 1e9).map(b => b[1]), [50, 50, 20], "tối đa 50 ý kiến một lô");
assert.deepEqual(packParts(["aaaa", "bbbb", "cc"], 10), [["aaaa", "bbbb"], ["cc"]]);
ok("packBatches/packParts: chia lô theo độ dài, tối đa 50 ý kiến");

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
console.log("Kiểm thử chia phần vừa trần token đều đạt.");
