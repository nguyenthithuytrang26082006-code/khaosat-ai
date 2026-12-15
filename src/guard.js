// Kiem tra bang code SAU khi AI viet nhan xet (dung chung cho khao sat tren web va phan tich file):
//  1. Y kien nghiem trong (quay roi, xuc pham, ep buoc...) tim bang tu khoa -> khong de AI bo sot.
//  2. Mau nho -> khong ket luan manh (ha muc "cao").
//  3. Con so AI viet phai khop so lieu cua cac ma bang chung -> danh dau neu khong khop.
//  4. Dem chu de y kien mo theo nhom (phong ban...) de AI thay van de tap trung o dau.

const nrm = (t) => String(t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().replace(/\s+/g, " ").trim();

// ------------------------------------------------- 1. y kien nghiem trong ----
// Viet khong dau, khop tron cum tu. Tranh tu mo ho: "ky thi" (ky thi / ky thi), "tu tu" (tu tu / tu tu), "bi danh" (bi danh gia)...
export const SERIOUS_RE = new RegExp("\\b(" + [
  "quat mang", "quat thao", "xuc pham", "si nhuc", "lang ma", "chui boi", "chui mang", "bi chui", "mat sat",
  "quay roi", "quay nhieu", "ga gam", "sam so", "tinh duc", "dung cham",
  "de doa", "doa duoi", "doa danh", "ep ky", "ep buoc", "cuong ep", "bi ep ky", "bi ep lam",
  "danh dap", "hanh hung", "bao luc", "bat nat", "tru dap", "co lap", "phan biet doi xu",
  "no luong", "quyt luong", "khong tra luong", "tru luong vo ly", "khong dong bao hiem",
  "tai nan", "mat an toan", "tu sat", "tram cam",
].join("|") + ")\\b");

export const isSerious = (t) => SERIOUS_RE.test(nrm(t));

// -> { count, quotes, idx } hoac null. idx = vi tri trong mang texts (de dem theo nhom)
export function findSerious(texts) {
  const idx = [], quotes = [];
  (texts || []).forEach((t, i) => {
    if (!isSerious(t)) return;
    idx.push(i);
    const q = String(t).trim().slice(0, 300);
    if (quotes.length < 5 && !quotes.includes(q)) quotes.push(q);
  });
  return idx.length ? { count: idx.length, quotes, idx } : null;
}

export function sanitizeSerious(s) {
  if (!s || typeof s !== "object") return null;
  const count = Math.max(0, Math.min(100000, parseInt(s.count, 10) || 0));
  if (!count) return null;
  const out = { count, quotes: (Array.isArray(s.quotes) ? s.quotes : []).slice(0, 5).map(q => String(q).slice(0, 300)).filter(Boolean) };
  const bg = sanitizeByGroup(s.by_group); if (bg) out.by_group = bg;
  return out;
}

// Bat buoc co muc "Van de" muc cao cho moi nhom y kien nghiem trong (AI quen thi code tu them)
// serious: [{ code, count, question, by_group (chi nhom >= MIN_GROUP) }]
export function enforceSerious(summary, serious) {
  for (const s of serious) {
    const hit = summary.issues.find(it => it.evidence.includes(s.code));
    if (hit) { hit.severity = "cao"; continue; }
    const where = s.by_group ? Object.entries(s.by_group).sort((a, b) => b[1] - a[1]).map(([g, c]) => `${g}: ${c}`).join(", ") : "";
    summary.issues.unshift({
      text: `${s.count} ý kiến phản ánh vấn đề nghiêm trọng (xúc phạm, quấy rối, ép buộc, an toàn…) ở câu “${String(s.question).slice(0, 80)}”${where ? ` (${where})` : ""}. ` +
        "Cần xác minh và xử lý riêng, bảo vệ người phản ánh.",
      severity: "cao", evidence: [s.code], auto: true,
    });
  }
}

// ---------------------------------------------------------- 2. mau nho ----
export const SMALL_N = 10;
export const smallSampleHint = (n) => (n < SMALL_N
  ? `\nMẪU RẤT NHỎ (${n} người): viết số người (vd. "4/${n} người") thay vì phần trăm; không kết luận chắc chắn; KHÔNG xếp vấn đề nào mức "cao" (trừ ý kiến nghiêm trọng [K…]); retention_risk (nếu có) để "khong_ro".`
  : "");

export function softenSmallSample(summary, n, seriousCodes) {
  if (n >= SMALL_N) return;
  for (const it of summary.issues) {
    if (it.severity === "cao" && !it.evidence.some(c => seriousCodes.has(c))) { it.severity = "trung_binh"; it.softened = true; }
  }
  const r = summary.retention_risk;
  if (r && r.level !== "khong_ro") { r.level = "khong_ro"; r.reason = `Mẫu quá nhỏ (${n} người) để đánh giá nguy cơ nghỉ việc. ${r.reason}`.trim(); }
}

export const smallSampleNote = (n) => (n < SMALL_N
  ? `Chỉ có ${n} câu trả lời: quá ít để kết luận, kết quả chỉ để tham khảo. Các vấn đề không được xếp mức “Cao” (trừ ý kiến nghiêm trọng).`
  : n < 30 ? `Mẫu nhỏ (${n} người): không nên khái quát cho toàn bộ đối tượng.` : null);

// ---------------------------------------------- 4. chu de theo nhom ----
export function sanitizeByGroup(bg) {
  if (!bg || typeof bg !== "object" || Array.isArray(bg)) return null;
  const out = {};
  for (const [k, v] of Object.entries(bg).slice(0, 12)) {
    const key = String(k).trim().slice(0, 100), c = parseInt(v, 10);
    if (key && Number.isInteger(c) && c >= 0 && c <= 100000) out[key] = c;
  }
  return Object.keys(out).length ? out : null;
}

// idx (vi tri trong danh sach y kien) -> { ten nhom: so nguoi }; groupOf(i) tra ve ten nhom cua y kien thu i.
// Chi giu nhom co tu minGroup nguoi tro len (sizes = so nguoi moi nhom): nhom nho de lo danh tinh nguoi viet.
export function countByGroup(idx, groupOf, sizes, minGroup) {
  const out = {};
  for (const i of new Set(idx || [])) {
    const g = groupOf(i);
    if (g === undefined || g === null || g === "" || (sizes[g] || 0) < minGroup) continue;
    out[g] = (out[g] || 0) + 1;
  }
  return Object.keys(out).length ? out : null;
}

// Mo ta cho AI: chi neu nhom du lon (>= minGroup nguoi)
export function describeByGroup(bg, sizes, minGroup) {
  if (!bg) return "";
  const parts = Object.entries(bg).filter(([g]) => (sizes[g] || 0) >= minGroup).sort((a, b) => b[1] - a[1])
    .map(([g, c]) => `${g} ${c}/${sizes[g]} người (${Math.round(100 * c / sizes[g])}%)`);
  return parts.length ? ` | theo nhóm: ${parts.join("; ")}` : "";
}

// Nhom ma chu de tieu cuc "tap trung": ty le trong nhom >= 2 lan muc chung, it nhat 5 nguoi va 30% so nguoi nhac chu de
export function concentrationOf(t, n, sizes, minGroup) {
  if (!t.by_group || t.sentiment === "tich_cuc" || !n || !t.count) return null;
  const overall = t.count / n;
  let best = null;
  for (const [g, c] of Object.entries(t.by_group)) {
    const size = sizes[g] || 0;
    if (size < minGroup || c < 5 || c < 0.3 * t.count) continue;
    const rate = c / size;
    if (rate >= 2 * overall && (!best || rate > best.rate)) best = { group: g, c, size, rate };
  }
  return best ? { ...best, pct: Math.round(100 * best.rate), overall: Math.round(100 * overall), times: Math.round(10 * best.rate / overall) / 10 } : null;
}
export const describeConcentration = (k) => (k ? ` → TẬP TRUNG ở nhóm ${k.group}: ${k.c}/${k.size} người (${k.pct}%), gấp ${String(k.times).replace(".", ",")} lần mức chung (${k.overall}%)` : "");

// conc: [{ code, name, group, c, size, pct }]. Van de nhac chu de ma khong neu nhom -> them; khong ai nhac -> them muc moi
export function enforceConcentration(summary, conc) {
  const has = (txt, g) => nrm(txt).includes(nrm(g));
  for (const k of conc) {
    const tail = `tập trung ở ${k.group} (${k.c}/${k.size} người, ${k.pct}%)`;
    const cited = [...summary.issues, ...(summary.highlights || [])].filter(it => it.evidence.includes(k.code));
    for (const it of cited) if (!has(it.text, k.group)) { it.text = `${it.text.replace(/[.\s]+$/, "")} — ${tail}.`; it.conc = true; }
    if (!cited.length) summary.issues.push({ text: `${k.name}: ${tail}, cao hơn hẳn các nhóm khác.`, severity: "trung_binh", evidence: [k.code], auto: true });
  }
}

// ------------------------------------------------- 3. kiem tra con so ----
// So lieu tach 3 loai de khong khop nham (vd. "40%" voi "40 nguoi"): p = phan tram, c = so nguoi, v = diem / gia tri khac
// facts = { all: {p,c,v}, byCode: Map<code, {p,c,v}> }
const pool = () => ({ p: [], c: [], v: [] });
export function newFacts() { return { all: pool(), byCode: new Map() }; }
export function addFacts(f, code, kinds) {
  for (const k of ["p", "c", "v"]) {
    const ok = (kinds[k] || []).filter(x => typeof x === "number" && Number.isFinite(x));
    f.all[k].push(...ok);
    if (code) { if (!f.byCode.has(code)) f.byCode.set(code, pool()); f.byCode.get(code)[k].push(...ok); }
  }
}
const pctOf = (c, tot) => (tot ? Math.round(100 * c / tot) : null);

// Phan phoi so nguoi theo muc -> so nguoi, %, va tong cac muc LIEN KE (AI hay cong "dong y + hoan toan dong y", "muc 1-3")
export function distFacts(counts, tot, extraBase) {
  const p = [], c = [], last = counts.length - 1;
  for (let i = 0; i <= last; i++) {
    let sum = 0;
    for (let j = i; j <= last; j++) {
      sum += counts[j];
      // 1-3 muc lien ke, hoac tinh tu dau / den cuoi thang (vd. NPS 0-6, 9-10)
      if (j - i < 3 || i === 0 || j === last) {
        c.push(sum); p.push(pctOf(sum, tot));
        if (extraBase) p.push(pctOf(sum, extraBase));
      }
    }
  }
  return { p, c };
}

const COUNT_WORDS = /^\s*(\/\s*\d+\s*)?(người|ý kiến|nhân viên|lượt|phiếu|câu trả lời|thư)/;
const NUM_RE = /(?<![\p{L}\p{N}_.,/])([-−+]?\d+(?:[.,]\d+)?)(\s*%)?/gu;

// Cac con so "kiem tra duoc" trong mot cau: %, so thap phan (diem), so nguoi, diem NPS
export function numbersIn(text) {
  const t = String(text || "").replace(/“[^”]*”|"[^"]*"/g, " ");   // bo phan trich dan nguyen van
  const out = [];
  for (const m of t.matchAll(NUM_RE)) {
    const raw = m[1].replace("−", "-"), v = parseFloat(raw.replace(",", "."));
    const after = t.slice(m.index + m[0].length, m.index + m[0].length + 16).toLowerCase();
    const before = t.slice(Math.max(0, m.index - 14), m.index).toLowerCase();
    if (/^\d{1,3}([.,]\d{3})+$/.test(raw)) continue;                    // 1.200 (hang nghin) -> bo qua
    if (m[2]) out.push({ s: `${raw}%`, v, kind: "pct" });
    else if (/[.,]/.test(raw)) out.push({ s: raw, v, kind: "dec", d: raw.split(/[.,]/)[1].length });
    else if (COUNT_WORDS.test(after)) out.push({ s: `${raw} ${after.match(COUNT_WORDS)[2]}`, v, kind: "cnt" });
    else if (/nps[^0-9]{0,10}$/.test(before)) out.push({ s: `eNPS ${raw}`, v, kind: "nps" });
  }
  return out;
}

const near = (x, list, tol) => list.some(y => Math.abs(x - y) <= tol + 1e-9);
const KIND_POOL = { pct: "p", cnt: "c", dec: "v", nps: "v" };
function check(text, pools) {
  const bad = [];
  for (const x of numbersIn(text)) {
    const tol = x.kind === "pct" ? 1 : x.kind === "dec" ? (x.d >= 2 ? 0.011 : 0.051) : x.kind === "nps" ? 1 : 0;
    if (!near(x.v, pools[KIND_POOL[x.kind]], tol) && !bad.includes(x.s)) bad.push(x.s);
  }
  return bad;
}

// Gan "unverified" (cac so khong khop) cho tung muc; so trong cau chi duoc doi chieu voi so lieu cua chinh cac ma bang chung
export function verifyNumbers(summary, facts, keys) {
  const poolFor = (ev) => {
    if (!ev || !ev.length) return facts.all;
    const out = pool(), add = (src) => { if (src) for (const k of ["p", "c", "v"]) out[k].push(...src[k]); };
    add(facts.byCode.get("_global"));
    for (const c of ev) add(facts.byCode.get(c));
    return out;
  };
  let flagged = 0;
  for (const key of keys) {
    for (const it of Array.isArray(summary[key]) ? summary[key] : []) {
      delete it.unverified;
      if (it.auto) continue;
      const bad = check(it.text, poolFor(it.evidence));
      if (bad.length) { it.unverified = bad; flagged += bad.length; }
    }
  }
  const sb = check(summary.summary, facts.all);
  if (sb.length) { summary.summary_unverified = sb; flagged += sb.length; } else delete summary.summary_unverified;
  const r = summary.retention_risk;
  if (r && typeof r === "object") {
    const rb = check(r.reason, poolFor(r.evidence));
    if (rb.length) { r.unverified = rb; flagged += rb.length; } else delete r.unverified;
  }
  return flagged;
}
