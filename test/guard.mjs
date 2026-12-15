// Kiem thu cac buoc kiem tra sau khi AI viet: y kien nghiem trong, mau nho, con so, dem chu de theo nhom. Khong can mang.
import assert from "node:assert/strict";
import { isSerious, findSerious, enforceSerious, softenSmallSample, smallSampleNote, numbersIn, verifyNumbers,
  newFacts, addFacts, distFacts, countByGroup, describeByGroup, concentrationOf, describeConcentration, enforceConcentration } from "../src/guard.js";
import { sanitizeThemes, surveyFacts, guardSummary } from "../src/survey.js";
import { fileFacts, describeFileStats, sanitizeFileStats } from "../src/fileanalysis.js";

// ---- 1. y kien nghiem trong: bat dung, khong bat nham
for (const t of ["Trưởng nhóm thường xuyên quát mắng, xúc phạm nhân viên trước mặt mọi người", "Có trường hợp bị quấy rối bằng lời nói",
  "Bị ép ký cam kết không nhận lương làm thêm giờ", "Công ty nợ lương 2 tháng", "Xưởng mất an toàn, đã có tai nạn"]) assert.ok(isSerious(t), `phải bắt: ${t}`);
for (const t of ["Áp lực công việc cao, deadline dồn dập", "Bị đánh giá KPI không công bằng", "Cứ từ từ rồi sẽ ổn", "Sắp tới kỳ thi chứng chỉ",
  "Lương thấp hơn thị trường", "Quản lý ít lắng nghe"]) assert.ok(!isSerious(t), `không được bắt nhầm: ${t}`);
{ const s = findSerious(["ok", "bị xúc phạm", "lương thấp", "bị quấy rối", "bị xúc phạm"]);
  assert.equal(s.count, 3); assert.deepEqual(s.idx, [1, 3, 4]); assert.equal(s.quotes.length, 2, "trích dẫn không trùng"); }
assert.equal(findSerious(["lương thấp", "ok"]), null);

// AI bo sot -> code tu them muc "cao"; AI co nhac nhung de muc thap -> nang len cao
{ const sm = { issues: [{ text: "Lương thấp", severity: "trung_binh", evidence: ["q1"] }] };
  enforceSerious(sm, [{ code: "K1", count: 3, question: "Điều gì khiến bạn muốn rời công ty?", by_group: { "Kinh doanh": 3 } }]);
  assert.equal(sm.issues[0].severity, "cao"); assert.deepEqual(sm.issues[0].evidence, ["K1"]); assert.equal(sm.issues[0].auto, true);
  assert.ok(/3 ý kiến/.test(sm.issues[0].text) && /Kinh doanh: 3/.test(sm.issues[0].text));
  const sm2 = { issues: [{ text: "Có ý kiến bị quấy rối", severity: "thap", evidence: ["K1"] }] };
  enforceSerious(sm2, [{ code: "K1", count: 1, question: "x" }]);
  assert.equal(sm2.issues.length, 1); assert.equal(sm2.issues[0].severity, "cao"); }

// ---- 2. mau nho
{ const sm = { issues: [{ text: "A", severity: "cao", evidence: ["q1"] }, { text: "B", severity: "cao", evidence: ["K1"] }],
    retention_risk: { level: "cao", reason: "Nhiều người muốn nghỉ", evidence: ["q2"] } };
  softenSmallSample(sm, 6, new Set(["K1"]));
  assert.equal(sm.issues[0].severity, "trung_binh"); assert.equal(sm.issues[0].softened, true);
  assert.equal(sm.issues[1].severity, "cao", "ý kiến nghiêm trọng giữ mức cao");
  assert.equal(sm.retention_risk.level, "khong_ro");
  assert.ok(/quá ít/.test(smallSampleNote(6)) && /Mẫu nhỏ/.test(smallSampleNote(20)) && smallSampleNote(50) === null);
  const big = { issues: [{ text: "A", severity: "cao", evidence: ["q1"] }] }; softenSmallSample(big, 50, new Set());
  assert.equal(big.issues[0].severity, "cao"); }

// ---- 3. con so
{ const ns = numbersIn("37% nhân viên kiệt sức (điểm 2.86/5), 31 người ủng hộ, eNPS âm -54, câu q4 thang 1-5 trong 12 tháng; trích “tăng 20-30%”; 4/6 người");
  const s = ns.map(x => `${x.kind}:${x.v}`);
  assert.deepEqual(s, ["pct:37", "dec:2.86", "cnt:31", "nps:-54", "cnt:4"], "chỉ lấy số kiểm tra được, bỏ mã câu, thang, trích dẫn");
  const f = newFacts();
  addFacts(f, "_global", { c: [290], p: [100] });
  const d = distFacts([40, 85, 106, 50, 9], 290);   // 14% 29% 37% 17% 3%
  assert.ok(!d.p.includes(31), "không cộng 2 mức không liền nhau (1 + 4 = 31%)");
  assert.ok(d.p.includes(43) && d.p.includes(20) && d.c.includes(125), "cộng mức liền nhau: 1-2 = 43%, 4-5 = 20%");
  addFacts(f, "q4", { v: [2.67], p: [20, 43, ...d.p], c: d.c });
  addFacts(f, "q7", { v: [3.14, 2.86], p: [30, 37] });
  addFacts(f, "q10", { v: [-54], c: [31, 70, 189] });
  const sm = { summary: "Có 37% kiệt sức và eNPS -54.", issues: [
      { text: "31% không hài lòng về lương thưởng", severity: "cao", evidence: ["q4"] },        // sai: dung la 43%
      { text: "43% không hài lòng về lương (2.67/5)", severity: "cao", evidence: ["q4"] },      // dung
      { text: "Lương: 29% + 14% = 43% chọn mức thấp", severity: "cao", evidence: ["q4"] },     // tong 2 muc -> dung
      { text: "Kiệt sức 37%, điểm sau đảo 2.9", severity: "cao", evidence: ["q7"] },            // lam tron 1 chu so -> dung
      { text: "eNPS -45", severity: "cao", evidence: ["q10"] },                                 // sai
      { text: "Hệ thống thêm 3 người", severity: "cao", evidence: ["K1"], auto: true }],        // muc tu them: bo qua
    highlights: [{ text: "Lương 2.76/5", evidence: ["q4"] }], positives: [], notable: [], recommendations: [{ text: "Tăng lương 10%", evidence: [] }] };
  const n = verifyNumbers(sm, f, ["highlights", "issues", "positives", "notable", "recommendations"]);
  assert.deepEqual(sm.issues[0].unverified, ["31%"]);
  for (const i of [1, 2, 3, 5]) assert.equal(sm.issues[i].unverified, undefined, `mục ${i} đúng`);
  assert.deepEqual(sm.issues[4].unverified, ["eNPS -45"]);
  assert.deepEqual(sm.highlights[0].unverified, ["2.76"], "điểm sai");
  assert.deepEqual(sm.recommendations[0].unverified, ["10%"], "đề xuất bịa số % cũng bị đánh dấu");
  assert.equal(sm.summary_unverified, undefined);
  assert.equal(n, 4);
}

// ---- 4. dem theo nhom: bo nhom nho (lo danh tinh)
{ const grp = ["Kỹ thuật", "Kỹ thuật", "Pháp chế", "Kinh doanh"];
  const bg = countByGroup([0, 1, 2, 3, 1], i => grp[i], { "Kỹ thuật": 120, "Pháp chế": 5, "Kinh doanh": 90 }, 8);
  assert.deepEqual(bg, { "Kỹ thuật": 2, "Kinh doanh": 1 }, "Pháp chế (5 người) không được hiện");
  assert.equal(describeByGroup({ "Kỹ thuật": 65, "Kinh doanh": 5 }, { "Kỹ thuật": 120, "Kinh doanh": 90 }, 8), " | theo nhóm: Kỹ thuật 65/120 người (54%); Kinh doanh 5/90 người (6%)"); }

// ---- 5. ghep vao luong phan tich file: chu de theo nhom + ma K + kiem tra so
{ const th = sanitizeThemes({ themes: [{ name: "Tăng ca", description: "Quá tải", sentiment: "tieu_cuc", count: 74, examples: ["Tăng ca liên tục"], idx: [1, 2, 2, -1, "x"],
    by_group: { "Kỹ thuật": 65, "Kinh doanh": 5 } }], no_content: 3, serious: { count: 3, quotes: ["bị quấy rối"], idx: [5], by_group: { "Kinh doanh": 3 } } });
  assert.deepEqual(th.themes[0].idx, [1, 2], "idx được làm sạch"); assert.deepEqual(th.themes[0].by_group, { "Kỹ thuật": 65, "Kinh doanh": 5 });
  assert.equal(th.serious.count, 3);
  const a = sanitizeFileStats({ n: 290, stats: [{ id: "q1", question: "Điều gì khiến bạn muốn rời công ty?", kind: "text", answered: 282 },
      { id: "q2", question: "Lương", kind: "likert", answered: 290, mean: 2.67, mean5: 2.67, high_pct: 20, low_pct: 43, dist: [["1", 40, 1], ["2", 85, 2], ["3", 106, 3], ["4", 50, 4], ["5", 9, 5]] }],
    segments: { question: "Phòng ban", cols: [], groups: [{ group: "Kỹ thuật", n: 120, index: 2.42, values: {} }, { group: "Kinh doanh", n: 90, index: 3.27, values: {} }] } });
  a.stats[0].themes = th.themes.map(t => ({ ...t, code: "C1" })); a.stats[0].serious = { code: "K1", ...th.serious };
  const txt = describeFileStats(a);
  assert.ok(/\[C1\] Tăng ca.*theo nhóm: Kỹ thuật 65\/120 người \(54%\)/.test(txt), "AI thấy tăng ca tập trung ở Kỹ thuật");
  assert.ok(/\[K1\] Ý KIẾN NGHIÊM TRỌNG.*3 người.*Kinh doanh 3\/90/.test(txt));
  const sm = { summary: "", issues: [{ text: "Tăng ca ở Kỹ thuật 54%", severity: "trung_binh", evidence: ["C1"] }, { text: "Lương thấp 31%", severity: "cao", evidence: ["q2"] }],
    highlights: [], positives: [], notable: [], recommendations: [] };
  guardSummary(sm, { n: a.n, serious: [{ ...a.stats[0].serious, question: a.stats[0].question }], facts: fileFacts(a), hr: false });
  assert.equal(sm.issues[0].evidence[0], "K1", "ý kiến nghiêm trọng đứng đầu, mức cao"); assert.equal(sm.issues[0].severity, "cao");
  assert.equal(sm.issues.find(i => /Tăng ca/.test(i.text)).unverified, undefined, "54% đúng theo nhóm");
  assert.deepEqual(sm.issues.find(i => /Lương/.test(i.text)).unverified, ["31%"]);
  assert.equal(sm.note, undefined, "290 người: không có ghi chú mẫu nhỏ");
}

// ---- 6. luong khao sat tren web: so lieu tu computeStats
{ const stats = [{ id: "q1", type: "single_choice", answered: 10, counts: { "Có": 3, "Không": 7 } },
    { id: "q2", type: "nps", answered: 10, mean: 6, nps: -20, groups: { promoters: 2, passives: 4, detractors: 4 } },
    { id: "q3", type: "open_text", answered: 8, themes: [{ code: "C1", count: 5 }], serious: { code: "K1", count: 1 } }];
  const f = surveyFacts(stats, 10, null);
  const sm = { summary: "30% muốn nghỉ, eNPS -20, 5 người nêu C1.", issues: [], highlights: [{ text: "70% không nghỉ", evidence: ["q1"] }],
    positives: [], notable: [], recommendations: [] };
  verifyNumbers(sm, f, ["highlights"]);
  assert.equal(sm.summary_unverified, undefined); assert.equal(sm.highlights[0].unverified, undefined); }

// ---- 7. van de tap trung o mot nhom (dap an file 1: tang ca 65/74 o Ky thuat)
{ const sizes = { "Kỹ thuật": 120, "Kinh doanh": 90, "Nhân sự": 40, "Kế toán": 35 };
  const k = concentrationOf({ count: 74, sentiment: "tieu_cuc", by_group: { "Kỹ thuật": 65, "Kinh doanh": 5, "Nhân sự": 2, "Kế toán": 2 } }, 290, sizes, 8);
  assert.equal(k.group, "Kỹ thuật"); assert.equal(k.pct, 54); assert.equal(k.overall, 26);
  assert.ok(/TẬP TRUNG ở nhóm Kỹ thuật: 65\/120 người \(54%\), gấp 2,1 lần/.test(describeConcentration(k)));
  assert.equal(concentrationOf({ count: 67, sentiment: "tich_cuc", by_group: { "Kỹ thuật": 60 } }, 290, sizes, 8), null, "chủ đề tích cực: bỏ qua");
  assert.equal(concentrationOf({ count: 40, sentiment: "tieu_cuc", by_group: { "Kỹ thuật": 17, "Kinh doanh": 12, "Nhân sự": 6, "Kế toán": 5 } }, 290, sizes, 8), null, "phân bố đều: không tập trung");
  const conc = [{ code: "C1", name: "Tăng ca", ...k }];
  const sm = { issues: [{ text: "Khối lượng công việc quá tải.", severity: "cao", evidence: ["C1"] }], highlights: [] };
  enforceConcentration(sm, conc);
  assert.equal(sm.issues[0].text, "Khối lượng công việc quá tải — tập trung ở Kỹ thuật (65/120 người, 54%).");
  const sm2 = { issues: [{ text: "Tăng ca ở phòng Kỹ thuật", severity: "cao", evidence: ["C1"] }], highlights: [] };
  enforceConcentration(sm2, conc); assert.equal(sm2.issues[0].text, "Tăng ca ở phòng Kỹ thuật", "đã nêu nhóm: giữ nguyên");
  const sm3 = { issues: [], highlights: [] }; enforceConcentration(sm3, conc);
  assert.ok(sm3.issues[0].auto && /Tăng ca: tập trung ở Kỹ thuật/.test(sm3.issues[0].text), "AI không nhắc: hệ thống thêm");
}

console.log("guard: OK");
