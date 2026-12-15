// Kiem thu bang BO DU LIEU MAU (test/data): doc 4 file giong het trinh duyet (SheetJS + fileimport.js),
// so tung con so voi DAP-AN.xlsx. Chi kiem tra phan tinh bang code (thong ke, nhan dien cot, dao diem, eNPS,
// theo phong ban, y kien nghiem trong); phan AI viet thi khong kiem tra tu dong duoc.
// Sinh lai du lieu: python3 test/data/gen_test_data.py  (dap an tu cap nhat theo).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import "../public/assets/fileimport.js";
import "../public/assets/insights.js";
import { findSerious } from "../src/guard.js";
import { sanitizeFileStats, describeFileStats } from "../src/fileanalysis.js";

const require = createRequire(import.meta.url);
globalThis.XLSX = require("xlsx");                 // fileimport.js dung globalThis.XLSX (trinh duyet nap tu CDN, cung ban 0.18.5)
const FI = globalThis.FileImport, IX = globalThis.Insights;
const DIR = new URL("./data/", import.meta.url);
const ok = (m) => console.log("  ✓ " + m);
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: web ${a}, đáp án ${b}`);

// ---- doc dap an
const key = (() => {
  const wb = XLSX.read(readFileSync(new URL("DAP-AN.xlsx", DIR)), { type: "buffer" });
  return Object.fromEntries(wb.SheetNames.map(n => [n, XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: "" }).map(r => r.map(c => (typeof c === "string" ? c.trim() : c)))]));
})();
const sheet = (prefix) => key[Object.keys(key).find(n => n.startsWith(prefix))];
const row = (rows, re) => rows.find(r => re.test(String(r[0])));
// cac dong nam giua tieu de "re" va tieu de in hoa tiep theo
const section = (rows, re) => {
  const i = rows.findIndex(r => re.test(String(r[0]))); if (i < 0) return [];
  const out = [];
  for (const r of rows.slice(i + 1)) { if (!r[0] || (/^[A-ZÀ-Ỹ ĐÝ:'(),\-–0-9]+$/u.test(r[0]) && r[0].length > 6 && !r[0].startsWith("→"))) break; out.push(r); }
  return out;
};

// ---- doc file mau giong trinh duyet: File -> readFile -> parseTable -> infer -> analyze
async function load(name, segHeader) {
  const buf = readFileSync(new URL(name, DIR));
  const sheets = await FI.readFile(new File([buf], name));
  const table = FI.parseTable(sheets[0].rows), cols = FI.infer(table);
  const seg = segHeader ? cols.find(c => segHeader.test(c.header)) : null;
  const a = FI.analyze(table, cols, { segIdx: seg ? seg.idx : null });
  return { table, cols, a, col: (re) => cols.find(c => re.test(c.header)), st: (re) => a.stats.find(s => re.test(`${s.group} ${s.question}`)) };
}
const skippedHeaders = (cols) => cols.filter(c => c.kind === "skip").map(c => c.header);

// =============================================================== file 1 & 2 ====
async function checkEngagement(file, prefix) {
  const K = sheet(prefix), f = await load(file, /^Phòng ban$/);
  const label = `${prefix}`;
  // so nguoi
  assert.equal(f.a.n, row(K, /^Số người trả lời$/)[1], `${label}: số người`);
  // cot ca nhan + cot bay phai bi bo qua, KHONG gui cho AI
  const skip = skippedHeaders(f.cols);
  for (const h of String(row(K, /^Cột phải bị BỎ QUA/)[1]).split(",").map(s => s.trim())) assert.ok(skip.includes(h), `${label}: bỏ qua "${h}"`);
  for (const h of ["Tên nhân viên", "Mã nhân viên"]) assert.ok(skip.includes(h), `${label}: cột bẫy "${h}" phải bị bỏ qua`);
  const san = sanitizeFileStats(JSON.parse(JSON.stringify(f.a))), txt = describeFileStats(san);
  for (const r of f.table.rows.slice(0, 50)) {
    const name = r[f.col(/^Tên nhân viên$/).idx], code = r[f.col(/^Mã nhân viên$/).idx], mail = r[f.col(/^Email$/).idx];
    assert.ok(!txt.includes(name) && !txt.includes(code) && !txt.includes(mail), `${label}: không gửi tên/mã/email cho AI`);
  }
  // diem trung binh tung cau (+ cau dao chieu)
  let nItems = 0;
  for (const r of section(K, /^ĐIỂM TRUNG BÌNH/)) {
    const m = /^(.+?)\s*\[(.+)\]$/.exec(r[0]); if (!m) continue;
    const st = f.a.stats.find(s => s.group === m[1].trim() && s.question === m[2].trim());
    assert.ok(st, `${label}: có câu "${m[2]}"`);
    near(st.mean, r[1], 0.005, `${label}: TB "${m[2]}"`);
    const ans = /(\d+) người trả lời/.exec(r[2]); if (ans) assert.equal(st.answered, +ans[1], `${label}: số trả lời "${m[2]}"`);
    const rev = /Sau khi đảo: ([\d.]+)/.exec(r[2]);
    if (rev) { assert.equal(st.reverse, true, `${label}: "${m[2]}" là câu đảo chiều`); near(st.mean5, +rev[1], 0.005, `${label}: điểm sau đảo`); }
    else assert.ok(!st.reverse, `${label}: "${m[2]}" không đảo chiều`);
    nItems++;
  }
  assert.ok(nItems >= 7, `${label}: đọc được đáp án các câu thang đo`);
  // eNPS (tinh rieng, khong gop diem chung)
  const er = row(K, /^eNPS/), nps = f.a.stats.find(s => s.kind === "nps");
  assert.ok(nps, `${label}: nhận ra câu eNPS`); assert.equal(nps.nps, er[1], `${label}: eNPS`); assert.equal(nps.alone, true);
  const g = /ủng hộ (\d+), trung lập (\d+), phản đối (\d+); TB ([\d.]+)/.exec(er[2]);
  assert.deepEqual(nps.groups, { promoters: +g[1], passives: +g[2], detractors: +g[3] }, `${label}: nhóm eNPS`); near(nps.mean, +g[4], 0.005, `${label}: TB eNPS`);
  // y dinh nghi viec
  const leave = f.st(/ý định nghỉ việc/i), lr = row(K, /^Ý định nghỉ việc/);
  const yes = leave.dist.find(d => d[0] === "Có")[1];
  assert.equal(Math.round(100 * yes / leave.answered), parseInt(lr[1], 10), `${label}: % ý định nghỉ việc`);
  // theo phong ban (diem chung, cau kiet suc da dao); nhom < 8 nguoi danh dau khong du
  const depts = section(K, /^THEO PHÒNG BAN/).map(r => [/^(.+?) \((\d+) người\)/.exec(r[0]), r[1], r[2]]).filter(x => x[0]);
  assert.ok(depts.length >= 4, `${label}: đọc được đáp án theo phòng ban`);
  for (const [m, v, note] of depts) {
    const grp = f.a.segments.groups.find(x => x.group === m[1].trim());
    assert.ok(grp, `${label}: có nhóm ${m[1]}`); assert.equal(grp.n, +m[2], `${label}: số người ${m[1]}`);
    near(grp.index, v, 0.005, `${label}: điểm chung ${m[1]}`);
    assert.equal(grp.enough, !/DƯỚI 8 NGƯỜI/.test(note), `${label}: ${m[1]} ${grp.enough ? "đủ" : "không đủ"} 8 người`);
  }
  // chon nhieu
  const multi = f.a.stats.find(s => s.kind === "multi");
  for (const r of section(K, /^CHỌN NHIỀU/)) {
    const d = multi.dist.find(x => x[0] === r[0]); assert.ok(d, `${label}: lựa chọn "${r[0]}"`);
    assert.equal(d[1], r[1], `${label}: số người chọn "${r[0]}"`);
    assert.equal(Math.round(100 * d[1] / f.a.n), parseInt(r[2], 10), `${label}: % "${r[0]}"`);
  }
  // y kien nghiem trong: code tu phat hien (khong phu thuoc AI), dung so luong va dung phong ban
  const sr = row(K, /Ý kiến NGHIÊM TRỌNG/);
  if (sr) {
    const open = f.col(/Điều gì khiến bạn/), dep = f.col(/^Phòng ban$/);
    const rows = f.table.rows.filter(r => r[open.idx] !== "");
    const s = findSerious(rows.map(r => String(r[open.idx])));
    const want = /(\d+) ý kiến \((.+)\)/.exec(sr[1]);
    if (want) {
      assert.equal(s?.count ?? 0, +want[1], `${label}: số ý kiến nghiêm trọng`);
      assert.ok(s.idx.every(i => rows[i][dep.idx] === want[2]), `${label}: ý kiến nghiêm trọng thuộc ${want[2]}`);
    } else assert.equal(s, null, `${label}: không có ý kiến nghiêm trọng → không được báo nhầm`);
  }
  ok(`${label}: ${f.a.n} người, bỏ cột cá nhân + cột bẫy, ${nItems} câu thang đo (có câu đảo chiều), eNPS ${nps.nps}, ${depts.length} phòng ban, chọn nhiều${sr ? ", ý kiến nghiêm trọng" : ""} – khớp đáp án`);
  return f;
}

const f1 = await checkEngagement("1_gan-ket_Q3-2026.xlsx", "File 1");
const f2 = await checkEngagement("2_gan-ket_Q4-2026.xlsx", "File 2");

// ---- so sanh 2 ky: diem theo phong ban + y dinh nghi viec
{ const K = sheet("So sánh");
  for (const r of K) {
    const m = /^([\d.]+) → ([\d.]+)$/.exec(String(r[1])); if (!m || !/^[A-ZÀ-Ỹa-zà-ỹ ]+$/u.test(r[0])) continue;
    const g1 = f1.a.segments.groups.find(x => x.group === r[0]), g2 = f2.a.segments.groups.find(x => x.group === r[0]);
    assert.ok(g1 && g2, `so sánh: có ${r[0]} ở cả 2 kỳ`);
    near(g1.index, +m[1], 0.005, `so sánh ${r[0]} kỳ 1`); near(g2.index, +m[2], 0.005, `so sánh ${r[0]} kỳ 2`);
  }
  const lr = row(K, /^Ý định nghỉ việc/), mm = /(\d+)% → (\d+)%/.exec(lr[1]);
  const pct = (f) => { const s = f.st(/ý định nghỉ việc/i); return Math.round(100 * s.dist.find(d => d[0] === "Có")[1] / s.answered); };
  assert.deepEqual([pct(f1), pct(f2)], [+mm[1], +mm[2]], "so sánh: ý định nghỉ việc");
  // trang phan tich: file ky truoc -> xu huong theo tung cau (ghep theo noi dung cau hoi)
  const round = (f, label) => { const v = IX.viewFromFile({ ...f.a, summary: null }), c = IX.criteria(v.items);
    return { label, n: f.a.n, index: c.index, items: v.items.filter(i => i.kind === "scale" && i.mean5 !== null && !i.alone).map(i => ({ question: i.question, mean5: i.mean5 })) }; };
  const tr = IX.trend([round(f1, "Q3"), round(f2, "Q4")]);
  assert.ok(tr.rows.length >= 7 && tr.rows.every(r => r.count === 2), "so sánh kỳ: ghép đủ các câu giữa 2 kỳ");
  ok("so sánh Q3 → Q4: điểm 5 phòng ban và % ý định nghỉ việc khớp đáp án; ghép được câu hỏi giữa 2 kỳ");
}

// =============================================================== file 3 ====
{ const K = sheet("File 3"), f = await load("3_mau-nho_6-nguoi.xlsx", /^Phòng ban$/);
  assert.equal(f.a.n, row(K, /^Số người$/)[1], "file 3: số người");
  const v = IX.viewFromFile({ ...f.a, summary: null }), al = IX.alerts(v, IX.criteria(v.items), null);
  assert.ok(al.some(x => x.level === "cao" && new RegExp(`Chỉ có ${f.a.n} câu trả lời`).test(x.text)), "file 3: cảnh báo mẫu nhỏ ở mức Cao");
  assert.ok(f.a.segments.groups.every(g => !g.enough), "file 3: không nhóm nào đủ 8 người để so sánh");
  ok(`file 3: ${f.a.n} người → cảnh báo mẫu nhỏ (mức Cao), không so sánh phòng ban`);
}

// =============================================================== file 4 ====
{ const K = sheet("File 4"), f = await load("4_file-lon-xon.csv", /^Bộ phận$/);
  assert.equal(f.a.n, row(K, /^Số người$/)[1], "file 4: số người");
  const skip = skippedHeaders(f.cols);
  for (const h of String(row(K, /^Cột phải bị BỎ QUA/)[1]).split(",").map(s => s.trim())) assert.ok(skip.includes(h), `file 4: bỏ qua "${h}"`);
  assert.ok(skip.includes("Ghi chú"), "file 4: bỏ cột trống Ghi chú");
  // "1 - Rat te" -> thang 1-5, co o trong
  const dg = f.st(/Đánh giá chung/);
  assert.equal(dg.kind, "likert"); assert.deepEqual(dg.scale, [1, 5]);
  const blanks = /(\d+) ô trống/.exec(row(K, /Đánh giá chung/)[2]);
  assert.equal(f.a.n - dg.answered, +blanks[1], "file 4: số ô trống của Đánh giá chung");
  // ap luc thang 1-7, diem cao = te -> dao chieu; TB theo bo phan (thang goc 1-7)
  const ap = f.st(/áp lực/);
  assert.deepEqual(ap.scale, [1, 7], "file 4: áp lực là thang 1-7"); assert.equal(ap.reverse, true, "file 4: áp lực đảo chiều");
  for (const r of K.filter(r => /^Áp lực TB – /.test(r[0]))) {
    const m = /– (.+) \((\d+) người\)/.exec(r[0]), grp = f.a.segments.groups.find(g => g.group === m[1]);
    assert.equal(grp.n, +m[2], `file 4: số người ${m[1]}`);
    const raw = 1 + (6 - grp.values[ap.id] - 1) * 6 / 4;      // doi diem thang 5 (da dao) ve thang 1-7 goc
    near(raw, r[1], 0.02, `file 4: áp lực ${m[1]}`);
  }
  // so gio lam them "6,5" (dau phay thap phan)
  const ot = f.st(/giờ làm thêm/);
  assert.equal(ot.kind, "numeric"); near(ot.mean, +/TB đúng = ([\d.]+)/.exec(row(K, /Số giờ làm thêm/)[2])[1], 0.005, "file 4: TB giờ làm thêm");
  // chon nhieu ngan bang ";"
  const ch = f.st(/kênh nào/), want = Object.fromEntries(String(row(K, /chọn nhiều ngăn bằng/)[2]).split(",").map(s => s.split(":").map(x => x.trim())));
  assert.equal(ch.kind, "multi"); assert.equal(ch.dist.length, Object.keys(want).length, "file 4: đúng số kênh");
  for (const [k, n] of Object.entries(want)) assert.equal(ch.dist.find(d => d[0] === k)?.[1], +n, `file 4: kênh ${k}`);
  ok("file 4 (lộn xộn): bỏ Timestamp/Full name/SĐT/cột trống, '1 - Rất tệ' là thang 1-5, áp lực thang 1-7 (đảo chiều) theo bộ phận, '6,5' giờ, chọn nhiều ngăn bằng ';' – khớp đáp án");
}

console.log("testdata: OK");
