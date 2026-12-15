// Kiem thu cac chi so nhan su (tu khoa, cam xuc, canh bao, uu tien, so sanh ky, sua ket qua AI, Excel). Khong can jsdom / mang.
import assert from "node:assert/strict";
import fs from "node:fs";
import "../public/assets/fileimport.js";
import "../public/assets/insights.js";
import { applyAnalysisEdit, roundSummary } from "../src/insights.js";
const IX = globalThis.Insights, FI = globalThis.FileImport;

// ---- 36. tu khoa
{ const kw = IX.keywords(["Lương thấp quá", "lương thấp so với thị trường", "Giá cơm đắt", "giá cơm đắt lắm", "Và của là có", "Máy lạnh hỏng"]);
  const w = kw.map(k => k.word);
  assert.ok(w.includes("lương thấp") && w.includes("giá cơm"), "cụm 2 từ");
  assert.equal(kw.find(k => k.word === "lương thấp").count, 2);
  assert.ok(!w.includes("lương") && !w.includes("thấp"), "bỏ từ đơn nằm trong cụm");
  assert.ok(!w.some(x => ["và", "của", "là", "có"].includes(x)), "bỏ từ nối");
  assert.ok(!w.includes("máy lạnh"), "chỉ 1 người nhắc thì không hiện");
  assert.deepEqual(IX.keywords([]), []); assert.deepEqual(IX.keywords(["x"]), []); }
{ const w = IX.keywords(["Lịch làm dở", "ca làm dở quá", "dở tệ"]).map(k => k.word); assert.ok(w.includes("dở"), "“dở” không bị coi là từ nối"); }
// tieng Viet tach tung tieng: khong con mau vo nghia ("ty", "viên", "ty linh", "cách đánh") tu cac cum thuong gap
{ const t = ["Công ty linh hoạt giờ giấc, được làm từ xa", "Công ty linh hoạt giờ giấc", "Mong công ty lắng nghe nhân viên nhiều hơn", "Mong công ty lắng nghe",
    "Cần minh bạch cách đánh giá KPI", "Cần minh bạch cách đánh giá KPI", "Cải thiện máy tính, thiết bị làm việc", "Cải thiện thiết bị làm việc", "được làm từ xa"];
  const w = IX.keywords(t).map(k => k.word);
  for (const x of ["linh hoạt", "giờ giấc", "lắng nghe", "đánh giá", "thiết bị", "từ xa", "minh bạch"]) assert.ok(w.includes(x), `có “${x}”`);
  for (const x of ["ty", "viên", "công", "ty linh", "hoạt giờ", "mong công", "cách đánh", "giá kpi", "thiết", "xa", "làm việc"]) assert.ok(!w.includes(x), `không có “${x}”`); }

// ---- khao sat: du lieu mau dang computeStats
const stats = [
  { id: "q1", type: "scale", question: "Tôi hài lòng với mức lương", answered: 10, mean: 2.2, distribution: { 1: 3, 2: 4, 3: 1, 4: 1, 5: 1 }, scale: ["a", "b"] },
  { id: "q2", type: "rating", question: "Quản lý lắng nghe ý kiến của tôi", answered: 10, mean: 4.4, distribution: { 1: 0, 2: 0, 3: 1, 4: 4, 5: 5 }, scale: ["1", "5"] },
  { id: "q3", type: "nps", question: "Bạn có giới thiệu công ty không", answered: 10, mean: 3, nps: -40, groups: { promoters: 1, passives: 3, detractors: 6 }, distribution: { 3: 6 } },
  { id: "q4", type: "single_choice", question: "Bạn thuộc phòng ban nào", answered: 10, counts: { A: 6, B: 4 } },
  { id: "q5", type: "open_text", question: "Góp ý thêm", answered: 10, texts: ["Lương thấp", "lương thấp", "Quản lý tốt"] },
];
const analysis = { n: 10, stats: stats.map(s => s.type === "open_text" ? { ...s, texts: undefined, themes: [
  { code: "C1", name: "Lương thấp", description: "Mức lương", sentiment: "tieu_cuc", count: 5, examples: ["Lương thấp"] },
  { code: "C2", name: "Quản lý tốt", description: "", sentiment: "tich_cuc", count: 2, examples: ["Quản lý tốt"] }], no_content: 3 } : s),
  summary: { summary: "Tóm tắt", highlights: [{ text: "H", evidence: ["q1"] }], issues: [{ text: "Lương thấp", severity: "cao", evidence: ["C1", "q1"] }, { text: "Ít vấn đề", severity: "thap", evidence: ["q9"] }],
    positives: [], notable: [], recommendations: [{ text: "Tăng lương", evidence: [] }], limitations: "" }, segments: { qid: "q4", question: "Phòng", min_group: 8, groups: [{ group: "A", n: 6, means: { q1: 2 }, enough: false }] } };
const view = IX.viewFromSurvey({ n: 10, stats }, analysis);
{ const c = IX.criteria(view.items);
  assert.equal(c.items, 3); assert.ok(c.index > 2 && c.index < 4);
  const keys = Object.fromEntries(c.groups.map(g => [g.key, g.mean5]));
  assert.equal(keys.luong, 2.2); assert.equal(keys.quanly, 4.4); assert.equal(keys.ganket, 2.2, "NPS 3/10 → 2.2/5");
  const s = IX.sentiment(view.items, view.themes);
  assert.deepEqual([s.scale.pos, s.scale.neu, s.scale.neg], [12, 5, 13], "tổng cảm xúc thang điểm");
  assert.deepEqual([s.open.pos, s.open.neu, s.open.neg], [2, 0, 5]); }
{ const c = IX.criteria(view.items), al = IX.alerts(view, c, null);
  assert.equal(al[0].level, "cao");
  const t = al.map(a => a.text).join("\n");
  assert.match(t, /NPS.*âm/); assert.match(t, /Chủ đề tiêu cực “Lương thấp”.*50%/); assert.match(t, /Mẫu nhỏ \(10 người\)/); assert.match(t, /Tiêu chí “Lương thưởng/);
  assert.ok(!/quản lý lắng nghe/i.test(al.filter(a => a.evidence.includes("q2")).map(a => a.text).join()), "câu tốt không bị cảnh báo");
  const prev = { n: 40, index: 4.0, items: [{ question: "Quản lý lắng nghe ý kiến của tôi", mean5: 4.9 }] };
  const a2 = IX.alerts(view, c, prev).map(a => a.text).join("\n");
  assert.match(a2, /giảm bất thường: 10 so với 40/); assert.match(a2, /Điểm gắn kết giảm mạnh/); assert.match(a2, /giảm 0.5 điểm|giảm 0,5 điểm|giảm 0\.5/);
  assert.deepEqual(IX.alerts({ ...view, n: 3 }, c, null)[0].text.match(/Chỉ có 3/)?.length, 1); }
// ---- 54. uu tien
{ const p = IX.priority(view);
  assert.equal(p[0].rank, 1); assert.equal(p[0].severity, "cao"); assert.equal(p[0].reach, 0.7, "lấy mức ảnh hưởng lớn nhất trong các bằng chứng");
  assert.ok(p.every((r, i) => i === 0 || r.score <= p[i - 1].score), "sắp xếp giảm dần");
  assert.ok(p.some(r => r.source === "Số liệu"), "bổ sung vấn đề từ số liệu"); }
// ---- 41/50. so sanh ky
{ const t = IX.trend([{ label: "Kỳ 1", n: 20, index: 3.5, items: [{ question: "A", mean5: 3 }, { question: "B", mean5: 4 }] },
    { label: "Kỳ 2", n: 25, index: 3.9, items: [{ question: "a ", mean5: 3.5 }, { question: "C", mean5: 5 }] }]);
  assert.equal(t.rows.find(r => r.question === "A").delta, 0.5); assert.deepEqual(t.rows.find(r => r.question === "B").vals, [4, null]);
  assert.equal(IX.trend([{ label: "x", items: [] }]), null);
  const html = IX.panelHtml(view, { rounds: [{ label: "Kỳ 1", n: 20, index: 3.5, items: [] }, { label: "Kỳ 2", n: 25, index: 3.9, items: [] }] });
  assert.ok(html.includes("Tăng 0.4 điểm") || html.includes("Tăng 0,4")); }
// ---- server: roundSummary
{ const qs = [{ id: "q1", question: "Hài lòng?", type: "scale", options: [], scale: ["a", "b"] }, { id: "q2", question: "NPS", type: "nps", options: [] }];
  const r = roundSummary({ id: "x", version: 2 }, qs, [{ q1: 4, q2: 10 }, { q1: 2, q2: 4 }]);
  assert.equal(r.n, 2); assert.equal(r.items.find(i => i.type === "nps").mean5, 3.8); assert.equal(r.index, 3.4); assert.equal(r.nps, 0); }

// ---- 42. sua ket qua AI: client va may chu cho ket qua GIONG NHAU, khong the lam gia so lieu
{ const edit = { summary: { summary: "  Viết lại  ", issues: [{ text: "Vấn đề mới", severity: "bậy", evidence: ["c1", "q9", "Q1"] }, { text: "  " }], recommendations: [{ text: "Đề xuất", evidence: ["C2"] }] },
    themes: { C1: { name: "Lương & thưởng", sentiment: "trung_lap", description: "mới" }, C2: { deleted: true } } };
  const srv = applyAnalysisEdit(analysis, edit, "HR"), cli = IX.applyEdit(analysis, edit, "HR");
  cli.edited.at = srv.edited.at;
  assert.deepEqual(cli, srv, "client và server cùng kết quả");
  assert.equal(srv.stats[4].themes.length, 1); assert.equal(srv.stats[4].themes[0].name, "Lương & thưởng"); assert.equal(srv.stats[4].themes[0].count, 5, "không sửa được số người");
  assert.deepEqual(srv.summary.issues[0].evidence, ["C1", "q1"]); assert.equal(srv.summary.issues[0].severity, "trung_binh");
  assert.deepEqual(srv.summary.recommendations[0].evidence, [], "mã chủ đề đã xóa bị bỏ"); assert.equal(srv.summary.summary, "Viết lại");
  assert.equal(srv.edited.by, "HR"); assert.equal(analysis.stats[4].themes.length, 2, "không đổi bản gốc");
  assert.equal(applyAnalysisEdit(analysis, null, "x").summary.highlights.length, 1, "sửa rỗng giữ nguyên"); }

// ---- 60. Excel: chong cong thuc, du cac sheet
{ const v = IX.viewFromSurvey({ n: 10, stats }, analysis);
  const rows = IX.workbookRows(v, { title: "=cmd", texts: ["+1+1 lương thấp", "lương thấp"], rounds: [{ label: "K1", n: 1, index: 3, items: [] }, { label: "K2", n: 1, index: 4, items: [] }] });
  const names = rows.map(r => r[0]); assert.deepEqual(names, ["Tổng quan", "Từng câu hỏi", "Phân bố", "Chủ đề", "Từ khóa", "Cảnh báo", "Ưu tiên", "Nhận xét AI", "So sánh nhóm", "So sánh kỳ"]);
  assert.equal(rows[0][1][0][1], "'=cmd", "ô bắt đầu bằng = bị vô hiệu");
  assert.ok(rows.flatMap(r => r[1]).flat().every(c => typeof c !== "string" || !/^[=+\-@]/.test(c))); }

// ---- file ket qua that (neu co)
if (process.env.SAMPLE_JSON && fs.existsSync(process.env.SAMPLE_JSON)) {
  const sheets = JSON.parse(fs.readFileSync(process.env.SAMPLE_JSON, "utf8")), t = FI.parseTable(sheets[0].rows), cols = FI.infer(t);
  const a = FI.analyze(t, cols, { segIdx: cols.find(c => c.kind === "choice").idx });
  const v = IX.viewFromFile({ ...a, summary: null });
  const c = IX.criteria(v.items); assert.equal(c.basis, "group"); assert.ok(c.groups.length >= 4 && c.index >= 1 && c.index <= 5);
  const html = IX.panelHtml(v, { texts: [] }); assert.ok(html.includes("Điểm gắn kết") && html.includes("Vấn đề ưu tiên"));
  console.log(`  file mẫu: gắn kết ${c.index} (${c.level}); ${IX.alerts(v, c, null).length} cảnh báo; ${IX.priority(v).length} ưu tiên`);
}

// ---- cau dao chieu o khao sat da luu: dao diem + doi cho tich cuc/tieu cuc trong chi so nhan su
{ const res = { n: 10, stats: [{ id: "q1", question: "Tôi thường cảm thấy kiệt sức", type: "rating", answered: 10, mean: 4, distribution: { 1: 0, 2: 1, 3: 1, 4: 4, 5: 4 } }] };
  const raw = IX.viewFromSurvey(res, null), rev = IX.viewFromSurvey(res, null, [{ id: "q1", reverse: true }]);
  assert.equal(raw.items[0].mean5, 4); assert.equal(rev.items[0].mean5, 2, "đảo: 6 - 4 = 2");
  assert.equal(rev.items[0].low_pct, 80, "80% đồng ý kiệt sức = tiêu cực");
  assert.ok(IX.alerts(rev, IX.criteria(rev.items), null).some(a => /kiệt sức.*2\/5.*đảo chiều/.test(a.text)), "cảnh báo dùng điểm đã đảo");
}
// ---- dashboard: y kien nghiem trong dung dau, chu de co so luot + %, 4 khoi trong tam
{ const a = { n: 100, stats: [
      { id: "q1", question: "Tôi hài lòng với lương", kind: "likert", answered: 100, mean: 2, mean5: 2, dist: [["1", 40, 1], ["2", 30, 2], ["3", 20, 3], ["4", 10, 4]] },
      { id: "q2", question: "Điều gì khiến bạn muốn nghỉ việc?", kind: "text", answered: 90, serious: { code: "K1", count: 2, quotes: ["bị quấy rối"] },
        themes: [{ code: "C1", name: "Tăng ca", sentiment: "tieu_cuc", count: 45, description: "OT nhiều", examples: ["Tăng ca liên tục"], by_group: { "Kỹ thuật": 30 } }] }],
    sections: [], summary: { summary: "Tóm tắt.", issues: [{ text: "Lương thấp", severity: "cao", evidence: ["q1"], unverified: ["31%"] }], recommendations: [{ text: "Tăng lương", evidence: ["q1"] }] } };
  const v = IX.viewFromFile(a), pr = IX.priority(v);
  assert.deepEqual(pr[0].evidence, ["K1"], "ý kiến nghiêm trọng đứng đầu dù ít người"); assert.equal(pr[0].severity, "cao"); assert.equal(pr[0].reach, 0.02);
  assert.deepEqual(pr.find(r => r.text === "Lương thấp").unverified, ["31%"], "giữ dấu số chưa khớp");
  const h = IX.panelHtml(v, {});
  for (const t of ["1. Tóm tắt kết quả", "2. Vấn đề nổi bật", "3. Nhóm chủ đề ý kiến mở", "4. Đề xuất giữ chân nhân viên", "Chỉ số chi tiết"]) assert.ok(h.includes(t), t);
  assert.ok(/<b>45<\/b> lượt · <b>45%<\/b>/.test(h), "chủ đề: số lượt và %");
  assert.ok(h.includes("Theo nhóm: Kỹ thuật <b>30</b>") && h.includes('data-ev="C1"') && h.includes('data-ev="K1"'));
  assert.ok(h.includes("⚠ chưa khớp số liệu: 31%"));
  assert.ok(!IX.panelHtml(v, { summary: false }).includes("1. Tóm tắt kết quả"), "báo cáo in: bỏ khối tóm tắt (đã có ở phần AI)");
}
console.log("insights: OK");