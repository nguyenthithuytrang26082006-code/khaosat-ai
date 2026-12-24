// Hop thu gop y.
// - HR tao hop thu (moi phong ban mot hop) + mot link chung liet ke cac hop.
// - Nhan vien PHAI dang nhap de gui (chong spam, gioi han/ngay, xem lai thu cua minh) nhung HR KHONG BAO GIO biet nguoi gui.
// - AI tu phan loai muc hai long va phan tich tung thu; HR chi xem ket qua, khong sua ket luan AI.
// - AI viet danh gia tong quan cho "tat ca phong ban" hoac tung phong ban.
import { HttpError, json, readJson, now, randomHex, vnDay } from "./http.js";
import { currentUser, requireUser } from "./auth.js";
import { llmJson, WaitSignal, Truncated, estRequest, tokenCap, chainLeft, activeLlm } from "./llm.js";

export const FB_TOPICS = { quan_ly: "Quản lý", luong_thuong: "Lương thưởng", moi_truong: "Môi trường làm việc",
  dong_nghiep: "Đồng nghiệp", phat_trien: "Phát triển", khac: "Khác" };
// Muc hai long: 3 muc, xep tu tieu cuc den tich cuc. Luu trong cot sat = 1 | 2 | 3 (sat_by = 'ai3').
// Diem cu (thang 5 muc) duoc doi mot lan trong ensureSchema: 1-2 -> 1, 3 -> 2, 4-5 -> 3.
export const SAT_LABELS = { 1: "Không hài lòng", 2: "Bình thường", 3: "Hài lòng" };
const SAT_KEYS = { khong_hai_long: 1, binh_thuong: 2, hai_long: 3 };
const SATS = [1, 2, 3];
const STATUSES = ["new", "doing", "done"];
const PERIODS = { 30: "30 ngày qua", 90: "90 ngày qua", all: "toàn bộ thời gian" };
const PERIOD_DAYS = { 30: 30, 90: 90, all: null };
const DAILY_LIMIT = 5;      // so thu moi nguoi duoc gui moi ngay
const MAX_BOXES = 50;
const MAX_CHARS = 2000;
const MAX_LETTERS = 200;    // so thu gan nhat dua vao moi lan phan tich
const SCORE_BATCH = 10;     // so thu toi da moi lan goi AI phan loai (it thu -> AI it bo sot / nham ma thu)
const SCORE_CHARS = 500;    // cat thu dai khi gui AI phan loai
const SCORE_OUT_BASE = 1400;      // token AI "suy nghi" + khung JSON cua mot lan goi
// Token AI viet cho moi thu (6 muc phan tich + trich dan): thu dai thi viet dai hon (do thuc te: thu 500 ky tu ~400 token)
const outPerLetter = (l) => 220 + Math.ceil(Math.min(l.content.length, SCORE_CHARS) / 3);
const MAX_TRIES = 2;        // moi thu duoc gui AI toi da 2 lan trong mot luot (lan 2 khi trich dan khong khop)
const SAMPLE = 25;          // so thu trich dan gui AI o buoc tong ket
const SAMPLE_CHARS = 250;
const SUMMARY_OUT = 4000;   // token AI viet o buoc tong ket (do thuc te ~1.700-2.800)
const MAX_STEPS = Math.ceil(MAX_LETTERS / SCORE_BATCH) * MAX_TRIES + 3;
const RISK_LEVELS = ["cao", "trung_binh", "thap", "khong_ro"];
const SEVERITY_ORDER = { cao: 0, trung_binh: 1, thap: 2 };
const ANALYSIS_V = 2;       // phien ban dinh dang phan tich tung thu (ban cu chua co -> phan tich lai)

const topicOf = (l) => (l.topic === "khac" && l.ai_topic ? l.ai_topic : l.topic);
const TOPIC_SQL = "(CASE WHEN l.topic = 'khac' AND l.ai_topic IS NOT NULL THEN l.ai_topic ELSE l.topic END)";
const validBoxId = (id) => /^[a-f0-9]{10}$/.test(id || "");
const clean = (s, max) => String(s ?? "").replace(/\r\n/g, "\n").trim().slice(0, max);
const parseAiAnalysis = (value) => {
  try {
    const parsed = value ? (typeof value === "string" ? JSON.parse(value) : value) : null;
    return parsed && typeof parsed === "object" && parsed.v === ANALYSIS_V ? parsed : null;
  } catch { return null; }
};
const hasAiAnalysis = (letter) => !!parseAiAnalysis(letter.ai_analysis);

// Thu gui cho HR: KHONG co user_id / ten / email / gio gui
const hrLetter = (l) => ({
  id: l.id, box_id: l.box_id, box_name: l.box_name, topic: topicOf(l), topic_label: FB_TOPICS[topicOf(l)] || FB_TOPICS.khac,
  topic_by_ai: l.topic === "khac" && !!l.ai_topic, content: l.content, day: l.day, status: l.status, reply: l.reply || "",
  hidden: !!l.hidden, sat: SATS.includes(l.sat) ? l.sat : null, ai_analysis: parseAiAnalysis(l.ai_analysis),
});

// ------------------------------------------------------------ thong ke ----
const pctOf = (k, total) => (total ? Math.round(100 * k / total) : null);
function summarize(list) {
  const s = list.filter(l => SATS.includes(l.sat));
  const dist = Object.fromEntries(SATS.map(k => [k, 0]));
  for (const l of s) dist[l.sat] += 1;
  const pct = Object.fromEntries(SATS.map(k => [k, pctOf(dist[k], s.length)]));
  return { n: list.length, scored: s.length, dist, pct, neg_pct: pct[1], pos_pct: pct[3] };
}

function topTopic(list) {
  const neg = list.filter(l => l.sat === 1);
  const src = neg.length ? neg : list;
  const c = {};
  for (const l of src) c[topicOf(l)] = (c[topicOf(l)] || 0) + 1;
  const best = Object.entries(c).sort((a, b) => b[1] - a[1])[0];
  return best ? FB_TOPICS[best[0]] : null;
}

function bucket(day, unit) {
  if (unit === "month") return day.slice(0, 7);
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // ve thu Hai dau tuan
  return d.toISOString().slice(0, 10);
}

// Tinh hoan toan bang code tu muc hai long da luu cua tung thu
export function fbStats(letters, boxes, period) {
  const unit = period === "all" ? "month" : "week";
  const by_topic = Object.entries(FB_TOPICS).map(([key, label]) => ({ key, label, ...summarize(letters.filter(l => topicOf(l) === key)) }))
    .filter(t => t.n);
  const by_box = boxes.map(b => {
    const list = letters.filter(l => l.box_id === b.id);
    return { id: b.id, name: b.name, ...summarize(list), top_topic: topTopic(list) };
  });
  const groups = new Map();
  for (const l of letters) {
    const k = bucket(l.day, unit);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(l);
  }
  const trend = [...groups.keys()].sort().slice(-12).map(k => ({ key: k, ...summarize(groups.get(k)) }));
  return { period, unit, scale: 3, ...summarize(letters), pending: letters.filter(l => !hasAiAnalysis(l)).length, by_topic, by_box, trend };
}

// ------------------------------------------------------------ AI ----
const NOT_ENOUGH = "Chưa đủ thông tin từ nội dung góp ý để xác định.";
// So khop trich dan voi thu goc: bo dau cau, khoang trang, hoa/thuong (giu dau tieng Viet)
const normQuote = (v) => String(v ?? "").normalize("NFC").toLocaleLowerCase("vi").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export function quoteMatches(content, quote) {
  const c = normQuote(content), q = normQuote(quote);
  if (!q || !c.includes(q)) return false;
  return q.length >= Math.min(10, c.length); // trich qua ngan (vd. "lương") de trung nham thu khac
}

const SCORE_SCHEMA = {
  type: "object",
  properties: { items: { type: "array", items: { type: "object",
    properties: {
      id: { type: "integer" },
      evidence: { type: "string" },
      sat: { type: "string", enum: Object.keys(SAT_KEYS) },
      topic: { type: "string", enum: Object.keys(FB_TOPICS) },
      issue: { type: "string" },
      cause: { type: "string" },
      impact: { type: "string" },
      impact_level: { type: "string", enum: RISK_LEVELS },
      recommendation: { type: "string" },
    },
    required: ["id", "evidence", "sat", "topic", "issue", "cause", "impact", "impact_level", "recommendation"] } } },
  required: ["items"],
};

const SCORE_SYSTEM = "Bạn là chuyên viên phân tích nhân sự. Bạn đọc thư góp ý ẩn danh của nhân viên, phân loại mức hài lòng và tóm tắt đúng những gì thư nói. " +
  "Chỉ dựa vào nội dung từng thư. Phần nào thư không nói tới thì ghi đúng câu được yêu cầu cho riêng phần đó, không đoán, không tự thêm bối cảnh.";
function scorePrompt(letters) {
  const topics = Object.entries(FB_TOPICS).map(([k, v]) => `${k} (${v})`).join(", ");
  return `MỨC HÀI LÒNG ("sat") của người viết, chọn một:
- khong_hai_long: than phiền, phản ánh vấn đề, bức xúc, bị đối xử chưa tốt, áp lực, muốn nghỉ việc.
- binh_thuong: đề xuất, góp ý trung tính, hỏi thông tin, hoặc không thể hiện rõ thái độ (kể cả thư quá ngắn, chung chung).
- hai_long: khen ngợi, cảm ơn, đánh giá tích cực.
Thư vừa khen vừa chê: chọn theo ý chính; có phản ánh vấn đề cần xử lý thì chọn khong_hai_long. Không mặc định thư là tích cực.

"topic": chủ đề chính theo NỘI DUNG thư (không phụ thuộc chủ đề nhân viên đã chọn), một trong: ${topics}.

VỚI MỖI THƯ:
- evidence: chép NGUYÊN VĂN một cụm từ ngắn (5-15 từ) trong chính thư đó (không sửa chữ, không thêm ngoặc kép), là căn cứ cho mức hài lòng.
- issue: vấn đề hoặc nội dung chính thư nêu (thư khen thì ghi điều được khen).
- cause: nguyên nhân, chỉ ghi khi thư nói rõ.
- impact: ảnh hưởng, chỉ ghi khi thư nói rõ hoặc thể hiện trực tiếp (vd. "rất áp lực", "tính nghỉ việc").
- impact_level: cao, trung_binh, thap; chọn khong_ro khi thư không đủ căn cứ.
- recommendation: hướng xử lý cụ thể gắn với nội dung thư (thư khen thì có thể đề xuất duy trì, nhân rộng).
Phần nào không xác định được thì ghi chính xác: "${NOT_ENOUGH}"

Các thư (số trong ngoặc vuông là mã thư):
${letters.map(l => `[${l.id}] (nhân viên chọn chủ đề: ${FB_TOPICS[l.topic] || "Khác"}) ${l.content.slice(0, SCORE_CHARS).replace(/\s+/g, " ")}`).join("\n")}

Trả về đúng một mục cho MỖI thư, theo đúng thứ tự trên, "id" là mã thư. Viết súc tích, tiếng Việt có dấu.`;
}

// Chon so thu cho mot lan goi sao cho phan gui di + phan AI viet ra <= tran token
const scoreOut = (letters) => SCORE_OUT_BASE + letters.reduce((a, l) => a + outPerLetter(l), 0);
export function fitScoreBatch(letters, cap) {
  let k = Math.min(letters.length, SCORE_BATCH);
  while (k > 1 && estRequest(SCORE_SYSTEM, scorePrompt(letters.slice(0, k)), SCORE_SCHEMA) + scoreOut(letters.slice(0, k)) > cap) k--;
  return letters.slice(0, k);
}

// Tra ve { done: [{id, sat, topic, ai_analysis}], failed: [id] } — failed: AI bo sot / tra sai / trich dan khong khop thu
export async function scoreLetters(ctx, llm, letters) {
  const out = await llmJson(ctx, llm, SCORE_SYSTEM, scorePrompt(letters), SCORE_SCHEMA,
    { temperature: 0.1, effort: "medium", maxOut: scoreOut(letters) + 1500, minOut: 800 });
  const byId = new Map(letters.map(l => [l.id, l])), seen = new Set(), done = [];
  const field = (v, max) => { const t = clean(v, max); return t || NOT_ENOUGH; };
  for (const it of out.items || []) {
    const src = byId.get(it.id), sat = SAT_KEYS[it.sat];
    if (!src || seen.has(it.id) || !sat) continue;
    const evidence = clean(it.evidence, 300).replace(/^["“”'«»]+|["“”'«»]+$/g, "");
    // Trich dan phai co that trong DUNG thu nay: chong AI nham ma thu (gan diem cua thu khac) hoac tu bia
    if (!quoteMatches(src.content, evidence)) continue;
    seen.add(it.id);
    const issue = field(it.issue, 500);
    done.push({ id: it.id, sat, topic: FB_TOPICS[it.topic] ? it.topic : "khac", ai_analysis: {
      v: ANALYSIS_V, sufficient: issue !== NOT_ENOUGH, issue, cause: field(it.cause, 500), impact: field(it.impact, 500),
      impact_level: RISK_LEVELS.includes(it.impact_level) ? it.impact_level : "khong_ro",
      recommendation: field(it.recommendation, 700), evidence } });
  }
  return { done, failed: letters.filter(l => !seen.has(l.id)).map(l => l.id) };
}

const EVIDENCE = { type: "array", items: { type: "string" } };
const ITEM = { type: "object", properties: { text: { type: "string" }, evidence: EVIDENCE }, required: ["text", "evidence"] };
const SUMMARY_SCHEMA = {
  type: "object",
  properties: {
    overview: { type: "string" },
    issues: { type: "array", items: { type: "object",
      properties: { text: { type: "string" }, cause: { type: "string" }, severity: { type: "string", enum: ["cao", "trung_binh", "thap"] }, evidence: EVIDENCE },
      required: ["text", "cause", "severity", "evidence"] } },
    positives: { type: "array", items: ITEM },
    retention_risk: { type: "object", properties: { level: { type: "string", enum: RISK_LEVELS }, reason: { type: "string" }, evidence: EVIDENCE },
      required: ["level", "reason", "evidence"] },
    quick_actions: { type: "array", items: ITEM },
    departments: { type: "array", items: { type: "object", properties: { name: { type: "string" }, main_issue: { type: "string" } },
      required: ["name", "main_issue"] } },
    focus: { type: "object", properties: { name: { type: "string" }, reason: { type: "string" } }, required: ["name", "reason"] },
    limitations: { type: "string" },
  },
  required: ["overview", "issues", "positives", "retention_risk", "quick_actions", "departments", "focus", "limitations"],
};

function describe(stats, isAll, scopeName) {
  const line = (s) => `${s.n} thư, không hài lòng ${s.pct[1] ?? "–"}%, bình thường ${s.pct[2] ?? "–"}%, hài lòng ${s.pct[3] ?? "–"}%`;
  const out = [`Phạm vi: ${scopeName}. Khoảng thời gian: ${PERIODS[stats.period]}.`,
    `Tổng: ${stats.n} thư (đã phân loại mức hài lòng: ${stats.scored}).`,
    `Phân bố: ` + SATS.map(k => `${SAT_LABELS[k]} ${stats.dist[k]} thư (${stats.pct[k] ?? 0}%)`).join("; ") + ".",
    `\nTheo chủ đề:`, ...stats.by_topic.map(t => `- ${t.label}: ${line(t)}`)];
  if (isAll) out.push(`\nTheo phòng ban (mỗi hộp thư là một phòng ban):`,
    ...stats.by_box.map(b => `- ${b.name}: ${b.n ? line(b) + (b.top_topic ? `, chủ đề nổi bật: ${b.top_topic}` : "") : "chưa có thư"}`));
  if (stats.trend.length > 1) out.push(`\nXu hướng theo ${stats.unit === "month" ? "tháng" : "tuần (ngày đầu tuần)"}:`,
    stats.trend.map(t => `${t.key}: không hài lòng ${t.pct[1] ?? "–"}%, hài lòng ${t.pct[3] ?? "–"}% (${t.n} thư)`).join("; "));
  return out.join("\n");
}

// Chon thu trich dan: du ca 3 muc (uu tien khong hai long), lan luot qua cac phong ban de khong bi lech ve mot phong
export function pickSample(letters, size = SAMPLE) {
  const rated = letters.filter(l => SATS.includes(l.sat));
  const take = (list, n) => {
    const byBox = new Map();
    for (const l of [...list].sort((a, b) => b.id - a.id)) {
      if (!byBox.has(l.box_id)) byBox.set(l.box_id, []);
      byBox.get(l.box_id).push(l);
    }
    const queues = [...byBox.values()], out = [];
    while (out.length < n && queues.some(q => q.length)) for (const q of queues) if (q.length && out.length < n) out.push(q.shift());
    return out;
  };
  const groups = { 1: rated.filter(l => l.sat === 1), 2: rated.filter(l => l.sat === 2), 3: rated.filter(l => l.sat === 3) };
  const want = { 1: Math.round(size * 0.6), 2: Math.round(size * 0.2), 3: size - Math.round(size * 0.6) - Math.round(size * 0.2) };
  const out = [];
  for (const k of SATS) out.push(...take(groups[k], want[k]));
  // Muc nao thieu thu thi lay them tu cac muc con lai (uu tien khong hai long)
  for (const k of SATS) if (out.length < size) out.push(...take(groups[k].filter(l => !out.includes(l)), size - out.length));
  return out;
}

const SUMMARY_SYSTEM = "Bạn là chuyên gia nhân sự, phân tích thư góp ý ẩn danh của nhân viên để giúp công ty giữ chân nhân viên. " +
  "Chỉ dựa vào dữ liệu được cung cấp, không bịa thêm, không suy diễn, không tự tính lại các con số đã cho. Viết tiếng Việt có dấu, súc tích. " +
  "Không cố đoán danh tính người viết thư.";
function summaryPrompt(stats, isAll, scopeName, sample) {
  return `SỐ LIỆU (đã tính chính xác từ mức hài lòng của từng thư):
${describe(stats, isAll, scopeName)}

THƯ TRÍCH DẪN (mã T + số; có đủ 3 mức hài lòng, ưu tiên thư không hài lòng; ${sample.length} thư):
${sample.map(l => `[T${l.id}] (${l.box_name} · ${FB_TOPICS[topicOf(l)]} · ${SAT_LABELS[l.sat]}) ${l.content.slice(0, SAMPLE_CHARS).replace(/\s+/g, " ")}`).join("\n")}

Hãy viết:
- overview: 2-4 câu đánh giá tình hình tổng quan, có con số (dùng tỷ lệ % đã cho).
- issues: các vấn đề nhân viên chưa hài lòng, xếp theo mức nghiêm trọng. "cause": nguyên nhân nếu các thư nêu rõ, nếu không thì để chuỗi rỗng. "severity" (cao/trung_binh/thap) dựa trên mức ảnh hưởng (sức khỏe, an toàn, bị đối xử bất công, ý định nghỉ việc), không chỉ dựa vào số thư. Bằng chứng chỉ lấy thư "Không hài lòng" hoặc "Bình thường".
- positives: các nội dung được đánh giá tích cực, bằng chứng chỉ lấy thư "Hài lòng" (để trống nếu không có). Không coi thư chung chung hay trung tính là tích cực.
- retention_risk: mức nguy cơ nghỉ việc (cao/trung_binh/thap) dựa trên thư; "reason" 1-2 câu. Nếu không đủ dữ liệu thì level = "khong_ro".
- quick_actions: 2-4 đề xuất cải thiện cụ thể HR làm được ngay trong 30 ngày tới.
${isAll ? `- departments: với MỖI phòng ban có thư, một dòng "main_issue" nêu vấn đề chính (tối đa 15 từ). "name" phải đúng tên phòng ban ở trên.
- focus: phòng ban cần chú ý nhất ("name" đúng tên ở trên) và "reason" 1 câu kèm con số. Nếu không có phòng nào nổi bật thì name = "".`
    : `- departments: để trống []. focus: name = "", reason = "".`}
- limitations: 1-2 câu về hạn chế (vd. người viết thư góp ý thường là người có điều chưa vui, số thư ít...).
Mỗi mục trong issues/positives/quick_actions và retention_risk có "evidence": danh sách mã thư làm bằng chứng (vd. "T12"). Không có bằng chứng thì không viết mục đó (riêng quick_actions có thể để trống evidence).`;
}

export async function summarizeFeedback(ctx, llm, { letters, stats, isAll, scopeName, boxNames }) {
  // Bot thu trich dan cho toi khi vua tran token cua mot lan goi
  const cap = await tokenCap(ctx.db, ctx.cfg, await activeLlm(ctx, llm));   // tran cua model dang dung (Gemini / Groq)
  let sample = pickSample(letters);
  while (sample.length > 3 && estRequest(SUMMARY_SYSTEM, summaryPrompt(stats, isAll, scopeName, sample), SUMMARY_SCHEMA) + SUMMARY_OUT > cap) {
    sample = pickSample(letters, sample.length - 3);
  }
  const out = await llmJson(ctx, llm, SUMMARY_SYSTEM, summaryPrompt(stats, isAll, scopeName, sample), SUMMARY_SCHEMA,
    { temperature: 0.2, effort: "medium", maxOut: SUMMARY_OUT + 500, minOut: 2500 });

  const valid = new Map(sample.map(l => [`t${l.id}`, l]));
  const cited = new Map();
  // only: chi nhan thu co muc hai long thuoc danh sach (vd. diem tich cuc chi dan thu "Hai long")
  const cleanEv = (list, only = SATS) => {
    const ev = [];
    for (const c of Array.isArray(list) ? list : []) {
      const l = valid.get(String(c).trim().replace(/^\[|\]$/g, "").toLowerCase());
      if (l && only.includes(l.sat) && !ev.includes(`T${l.id}`)) { ev.push(`T${l.id}`); cited.set(l.id, l); }
    }
    return ev;
  };
  const items = (list, needEv, only) => (Array.isArray(list) ? list : [])
    .map(it => ({ ...it, text: String(it?.text || "").trim(), evidence: cleanEv(it?.evidence, only) }))
    .filter(it => it.text && (!needEv || it.evidence.length));
  const s = {
    overview: String(out.overview || "").trim(),
    issues: items(out.issues, true, [1, 2]).map(it => ({ text: it.text, cause: String(it.cause || "").trim(), evidence: it.evidence,
      severity: SEVERITY_ORDER[it.severity] !== undefined ? it.severity : "trung_binh" }))
      .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]),
    positives: items(out.positives, true, [3]).map(it => ({ text: it.text, evidence: it.evidence })),
    quick_actions: items(out.quick_actions, false).map(it => ({ text: it.text, evidence: it.evidence })),
    limitations: String(out.limitations || "").trim(),
  };
  const r = out.retention_risk || {};
  const rEv = cleanEv(r.evidence, [1, 2]);
  s.retention_risk = { level: rEv.length && RISK_LEVELS.includes(r.level) ? r.level : "khong_ro", reason: String(r.reason || "").trim(), evidence: rEv };
  const names = new Set(boxNames);
  s.departments = isAll ? (Array.isArray(out.departments) ? out.departments : [])
    .filter(d => names.has(String(d?.name || "").trim()) && String(d.main_issue || "").trim())
    .map(d => ({ name: d.name.trim(), main_issue: d.main_issue.trim() })) : [];
  s.focus = isAll && names.has(String(out.focus?.name || "").trim()) ? { name: out.focus.name.trim(), reason: String(out.focus.reason || "").trim() } : null;
  if (stats.scored < 5) s.note = `Chỉ có ${stats.scored} thư được phân loại, kết quả chỉ mang tính tham khảo.`;
  const quotes = Object.fromEntries([...cited.values()].map(l => [`T${l.id}`,
    { text: l.content.slice(0, 600), box: l.box_name, topic: FB_TOPICS[topicOf(l)], sat: l.sat ?? null, day: l.day }]));
  return { summary: s, quotes, sample: sample.length };
}

// ------------------------------------------------------------ routes ----
async function ensureHub(db, ownerId) {
  let u = await db.prepare("SELECT id, fb_hub, fb_title FROM users WHERE id = ?").bind(ownerId).first();
  if (!u) throw new HttpError(404, "Không tìm thấy người dùng.");
  if (!u.fb_hub) {
    await db.prepare("UPDATE users SET fb_hub = ? WHERE id = ? AND fb_hub IS NULL").bind(randomHex(5), ownerId).run();
    u = await db.prepare("SELECT id, fb_hub, fb_title FROM users WHERE id = ?").bind(ownerId).first();
  }
  return u;
}

async function ownBox(db, user, id) {
  const b = validBoxId(id) ? await db.prepare("SELECT * FROM fb_boxes WHERE id = ?").bind(id).first() : null;
  if (!b || (b.owner_id !== user.id && !user.is_admin)) throw new HttpError(404, "Không tìm thấy hộp thư.");
  return b;
}

// ownerId = null: admin xem hop thu cua moi tai khoan (moi phong ban)
async function boxesOf(db, ownerId) {
  if (ownerId == null) {
    return (await db.prepare(
      "SELECT b.id, b.name, u.name AS owner_name FROM fb_boxes b JOIN users u ON u.id = b.owner_id ORDER BY b.created").all()).results;
  }
  return (await db.prepare("SELECT id, name FROM fb_boxes WHERE owner_id = ? ORDER BY created").bind(ownerId).all()).results;
}

// Pham vi phan tich: "all" (moi hop thu cua HR) hoac id mot hop thu
async function resolveScope(db, ownerId, scope, period) {
  if (!(String(period) in PERIODS)) throw new HttpError(400, "Khoảng thời gian không hợp lệ.");
  const boxes = await boxesOf(db, ownerId);
  if (scope === "all") return { boxes, isAll: true, scopeName: "Tất cả phòng ban" };
  const b = boxes.find(x => x.id === scope);
  if (!b) throw new HttpError(400, "Hộp thư không hợp lệ.");
  return { boxes: [b], isAll: false, scopeName: b.name };
}

async function scopeLetters(db, ownerId, scope, period, limit) {
  const where = ["l.hidden = 0"], params = [];
  if (ownerId != null) { where.push("b.owner_id = ?"); params.push(ownerId); }
  if (scope !== "all") { where.push("l.box_id = ?"); params.push(scope); }
  if (PERIOD_DAYS[period]) { where.push("l.created >= ?"); params.push(now() - PERIOD_DAYS[period] * 86400); }
  return (await db.prepare(
    `SELECT l.id, l.box_id, b.name AS box_name, l.topic, l.ai_topic, l.content, l.day, l.sat, l.ai_analysis
     FROM fb_letters l JOIN fb_boxes b ON b.id = l.box_id WHERE ${where.join(" AND ")} ORDER BY l.id DESC LIMIT ?`)
    .bind(...params, limit).all()).results;
}

const runKey = (ownerId, scope, period) => `fb:${ownerId ?? "admin"}:${scope}:${period}`;

async function checkRun(db, b, user, key) {
  const run = await db.prepare("SELECT * FROM analysis_runs WHERE id = ?").bind(String(b.run || "")).first();
  if (!run || run.survey_id !== key || run.user_id !== user.id || run.created < now() - 3600) {
    throw new HttpError(400, "Phiên phân tích không hợp lệ hoặc đã hết hạn. Hãy bấm phân tích lại.");
  }
  if (run.steps >= MAX_STEPS) throw new HttpError(429, "Phiên phân tích đã dùng quá số bước cho phép. Hãy bấm phân tích lại.");
  return run;
}

async function runStep(db, run, user, quota, fn) {
  await db.prepare("UPDATE analysis_runs SET steps = steps + 1 WHERE id = ?").bind(run.id).run();
  const usage = { tokens: 0, calls: 0 };
  try {
    const result = await fn(usage);
    await quota.add(user.id, "ana", 0, usage.tokens);
    return { result, usage };
  } catch (e) {
    if (e instanceof WaitSignal) await db.prepare("UPDATE analysis_runs SET steps = steps - 1 WHERE id = ?").bind(run.id).run();
    if (usage.tokens) await quota.add(user.id, "ana", 0, usage.tokens);
    throw e;
  }
}

// Thu chua phan tich nam NGOAI khoang thoi gian dang chon (de nhac chon "Toan bo thoi gian")
async function pendingOutside(db, ownerId, scope, period) {
  if (!PERIOD_DAYS[period]) return 0;
  const where = ["l.hidden = 0", "l.created < ?", "(l.ai_analysis IS NULL OR json_extract(l.ai_analysis, '$.v') IS NOT ?)"],
    params = [now() - PERIOD_DAYS[period] * 86400, ANALYSIS_V];
  if (ownerId != null) { where.push("b.owner_id = ?"); params.push(ownerId); }
  if (scope !== "all") { where.push("l.box_id = ?"); params.push(scope); }
  return (await db.prepare(`SELECT COUNT(*) AS n FROM fb_letters l JOIN fb_boxes b ON b.id = l.box_id WHERE ${where.join(" AND ")}`)
    .bind(...params).first()).n;
}

// Uoc luong han muc can cho mot luot: moi lo <= tran token; tinh them 25% lo gui lai + 1 lan tong ket
const SCORE_CALL_TOKENS = 6000, SUMMARY_CALL_TOKENS = 7000;
function budgetNeed(unscored, cfg) {
  const batches = Math.ceil(unscored / SCORE_BATCH), retry = Math.ceil(batches * 0.25);
  const capped = (t) => Math.min(t, cfg.tokenCap || 8000);
  return { calls: batches + retry + 1, tokens: (batches + retry) * capped(SCORE_CALL_TOKENS) + capped(SUMMARY_CALL_TOKENS) };
}
function lettersFit(left, cfg) {
  let calls = left.calls === null ? Infinity : left.calls - 1;
  if (left.tokens !== null) calls = Math.min(calls, Math.floor((left.tokens - Math.min(SUMMARY_CALL_TOKENS, cfg.tokenCap || 8000)) / Math.min(SCORE_CALL_TOKENS, cfg.tokenCap || 8000)));
  return calls === Infinity ? MAX_LETTERS : Math.max(0, Math.floor(calls / 1.25) * SCORE_BATCH);
}
const fmtK = (n) => (n >= 1000 ? `${Math.round(n / 100) / 10}k`.replace(".", ",") : String(n));

export async function handleFeedback({ request, env, url, path, method, db, cfg, llm, quota }) {
  let m;

  // ---------------- Cong khai: trang hop thu cho nhan vien ----------------
  m = /^\/api\/fb\/hub\/([a-f0-9]{10})$/.exec(path);
  if (m && method === "GET") {
    const o = await db.prepare("SELECT id, fb_title, locked FROM users WHERE fb_hub = ?").bind(m[1]).first();
    if (!o || o.locked) throw new HttpError(404, "Không tìm thấy hộp thư góp ý.");
    const { results } = await db.prepare("SELECT id, name, description, status FROM fb_boxes WHERE owner_id = ? ORDER BY name").bind(o.id).all();
    return json({ title: o.fb_title || "", boxes: results });
  }

  m = /^\/api\/fb\/box\/([a-f0-9]{10})(\/letters)?$/.exec(path);
  if (m) {
    const box = await db.prepare(`SELECT b.*, u.fb_title, u.fb_hub, u.locked FROM fb_boxes b JOIN users u ON u.id = b.owner_id WHERE b.id = ?`)
      .bind(m[1]).first();
    if (!box || box.locked) throw new HttpError(404, "Không tìm thấy hộp thư góp ý.");
    const user = await currentUser(request, env);
    const sentToday = async () => user
      ? (await db.prepare("SELECT COUNT(*) AS n FROM fb_letters WHERE user_id = ? AND day = ?").bind(user.id, vnDay()).first()).n : 0;
    if (method === "GET" && !m[2]) {
      return json({ id: box.id, name: box.name, description: box.description, status: box.status, title: box.fb_title || "", hub: box.fb_hub,
        topics: FB_TOPICS, daily_limit: DAILY_LIMIT,
        viewer: { logged_in: !!user, is_owner: user?.id === box.owner_id, sent_today: await sentToday() } });
    }
    if (method === "POST" && m[2]) {
      if (!user) throw new HttpError(401, "Bạn cần đăng nhập để gửi góp ý.");
      if (user.id === box.owner_id) throw new HttpError(403, "Bạn là người tạo hộp thư này nên không thể tự gửi góp ý.");
      if (box.status !== "open") throw new HttpError(403, "Hộp thư này đang đóng, tạm thời không nhận góp ý.");
      const b = await readJson(request);
      const content = String(b.content ?? "").replace(/\r\n/g, "\n").trim();
      if (content.length < 10) throw new HttpError(400, "Nội dung góp ý cần ít nhất 10 ký tự.");
      if (content.length > MAX_CHARS) throw new HttpError(400, `Nội dung góp ý tối đa ${MAX_CHARS} ký tự.`);
      if (await sentToday() >= DAILY_LIMIT) throw new HttpError(429, `Bạn đã gửi ${DAILY_LIMIT} góp ý hôm nay. Hãy thử lại vào ngày mai.`);
      const topic = FB_TOPICS[b.topic] ? b.topic : "khac";
      const r = await db.prepare("INSERT INTO fb_letters (box_id, user_id, topic, content, day, created) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(box.id, user.id, topic, content, vnDay(), now()).run();
      return json({ ok: true, id: r.meta.last_row_id });
    }
    throw new HttpError(405, "Phương thức không hỗ trợ.");
  }

  const user = await requireUser(request, env);

  // ---------------- Nhan vien: thu toi da gui ----------------
  if (path === "/api/fb/mine" && method === "GET") {
    const { results } = await db.prepare(
      `SELECT l.id, l.topic, l.ai_topic, l.content, l.created, l.status, l.reply, l.replied_at, b.name AS box_name, u.fb_title
       FROM fb_letters l JOIN fb_boxes b ON b.id = l.box_id JOIN users u ON u.id = b.owner_id
       WHERE l.user_id = ? ORDER BY l.id DESC LIMIT 200`).bind(user.id).all();
    return json(results.map(l => ({ id: l.id, topic_label: FB_TOPICS[l.topic] || FB_TOPICS.khac, content: l.content, created: l.created,
      status: l.status, reply: l.reply || "", replied_at: l.replied_at, box_name: l.box_name, title: l.fb_title || "" })));
  }

  // ---------------- Admin: CHI XEM thu gop y ----------------
  // Admin khong tao/sua/xoa hop thu, khong tra loi, an thu, cham diem, khong chay phan tich AI va khong xuat bao cao AI.
  const ADMIN_READONLY = "Quản trị viên chỉ được xem thư góp ý, không có quyền thao tác trên hộp thư.";
  if (user.is_admin && method !== "GET") throw new HttpError(403, ADMIN_READONLY);
  if (user.is_admin && path === "/api/fb/analysis") throw new HttpError(403, "Quản trị viên không xem được bản phân tích AI.");

  // ---------------- HR (admin xem duoc cua nguoi khac qua ?owner=) ----------------
  const o = parseInt(url.searchParams.get("owner"), 10);
  const ownerId = user.is_admin && o > 0 ? o : user.id;
  // Admin khong chon ?owner= thi xem hop thu cua TAT CA tai khoan HR (readOwner = null)
  const isAll = user.is_admin && !(o > 0);
  const readOwner = isAll ? null : ownerId;
  // Chi tai khoan HR (hoac admin) moi tao hop thu. Nguoi bi go quyen HR van quan ly duoc hop thu da tao.
  const NOT_HR = "Chỉ tài khoản HR mới tạo được hộp thư góp ý. Hãy liên hệ quản trị viên để được cấp quyền.";
  const hasBoxes = async () => !!await db.prepare("SELECT 1 FROM fb_boxes WHERE owner_id = ?").bind(ownerId).first();
  if (!user.is_hr && !await hasBoxes()) throw Object.assign(new HttpError(403, NOT_HR), { code: "not_hr" });

  if (path === "/api/fb/boxes" && method === "GET") {
    const hub = isAll ? { fb_hub: null, fb_title: "" } : await ensureHub(db, ownerId); // admin khong co link gop y
    const { results } = await db.prepare(
      `SELECT b.id, b.name, b.description, b.status, b.created,
              (SELECT COUNT(*) FROM fb_letters l WHERE l.box_id = b.id AND l.hidden = 0) AS n,
              (SELECT COUNT(*) FROM fb_letters l WHERE l.box_id = b.id AND l.hidden = 0 AND l.status = 'new') AS n_new
       FROM fb_boxes b ${isAll ? "" : "WHERE b.owner_id = ?"} ORDER BY b.created`).bind(...(isAll ? [] : [ownerId])).all();
    if (isAll) {
      const names = new Map((await db.prepare("SELECT id, name FROM users").all()).results.map(x => [x.id, x.name]));
      const owners = new Map((await db.prepare("SELECT id, owner_id FROM fb_boxes").all()).results.map(x => [x.id, x.owner_id]));
      for (const r of results) r.owner_name = names.get(owners.get(r.id)) || "";
    }
    return json({ hub: hub.fb_hub, title: hub.fb_title || "", boxes: results, topics: FB_TOPICS, sat_labels: SAT_LABELS,
      is_own: ownerId === user.id, is_all: isAll, can_create: user.is_hr && !user.is_admin });
  }

  if (path === "/api/fb/boxes" && method === "POST") {
    if (!user.is_hr) throw new HttpError(403, NOT_HR);
    const b = await readJson(request);
    const name = clean(b.name, 80).replace(/\s+/g, " "), description = clean(b.description, 300);
    if (name.length < 2) throw new HttpError(400, "Tên hộp thư cần ít nhất 2 ký tự (vd. tên phòng ban).");
    const n = (await db.prepare("SELECT COUNT(*) AS n FROM fb_boxes WHERE owner_id = ?").bind(ownerId).first()).n;
    if (n >= MAX_BOXES) throw new HttpError(400, `Tối đa ${MAX_BOXES} hộp thư.`);
    if (await db.prepare("SELECT 1 FROM fb_boxes WHERE owner_id = ? AND name = ?").bind(ownerId, name).first()) {
      throw new HttpError(409, "Đã có hộp thư trùng tên.");
    }
    const id = randomHex(5);
    await db.prepare("INSERT INTO fb_boxes (id, owner_id, name, description, created, updated) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(id, ownerId, name, description, now(), now()).run();
    return json({ id });
  }

  if (path === "/api/fb/hub" && method === "POST") {
    const title = clean((await readJson(request)).title, 100).replace(/\s+/g, " ");
    await db.prepare("UPDATE users SET fb_title = ? WHERE id = ?").bind(title || null, ownerId).run();
    return json({ ok: true, title });
  }

  m = /^\/api\/fb\/boxes\/([a-f0-9]{10})(\/delete)?$/.exec(path);
  if (m && method === "POST") {
    const box = await ownBox(db, user, m[1]);
    if (m[2]) {
      await db.batch([
        db.prepare("DELETE FROM fb_letters WHERE box_id = ?").bind(box.id),
        db.prepare("DELETE FROM fb_analyses WHERE owner_id = ? AND scope = ?").bind(box.owner_id, box.id),
        db.prepare("DELETE FROM fb_boxes WHERE id = ?").bind(box.id),
      ]);
      return json({ ok: true });
    }
    const b = await readJson(request);
    const name = "name" in b ? clean(b.name, 80).replace(/\s+/g, " ") : box.name;
    if (name.length < 2) throw new HttpError(400, "Tên hộp thư cần ít nhất 2 ký tự.");
    if (name !== box.name && await db.prepare("SELECT 1 FROM fb_boxes WHERE owner_id = ? AND name = ?").bind(box.owner_id, name).first()) {
      throw new HttpError(409, "Đã có hộp thư trùng tên.");
    }
    const description = "description" in b ? clean(b.description, 300) : box.description;
    const status = b.status === "open" || b.status === "closed" ? b.status : box.status;
    await db.prepare("UPDATE fb_boxes SET name = ?, description = ?, status = ?, updated = ? WHERE id = ?")
      .bind(name, description, status, now(), box.id).run();
    return json({ ok: true });
  }

  if (path === "/api/fb/letters" && method === "GET") {
    const p = url.searchParams;
    const where = [], params = [];
    if (!isAll) { where.push("b.owner_id = ?"); params.push(ownerId); }
    where.push(p.get("hidden") === "1" ? "l.hidden = 1" : "l.hidden = 0");
    if (p.get("box")) { await ownBox(db, user, p.get("box")); where.push("l.box_id = ?"); params.push(p.get("box")); }
    if (FB_TOPICS[p.get("topic")]) { where.push(`${TOPIC_SQL} = ?`); params.push(p.get("topic")); }
    if (STATUSES.includes(p.get("status"))) { where.push("l.status = ?"); params.push(p.get("status")); }
    const sat = p.get("sat");
    if (sat === "none") where.push("l.sat IS NULL");
    else if (SATS.includes(+sat)) { where.push("l.sat = ?"); params.push(+sat); }
    if (PERIOD_DAYS[p.get("period")]) { where.push("l.created >= ?"); params.push(now() - PERIOD_DAYS[p.get("period")] * 86400); }
    const page = Math.max(0, parseInt(p.get("page"), 10) || 0), size = 30;
    const total = (await db.prepare(`SELECT COUNT(*) AS n FROM fb_letters l JOIN fb_boxes b ON b.id = l.box_id WHERE ${where.join(" AND ")}`)
      .bind(...params).first()).n;
    const { results } = await db.prepare(
      `SELECT l.*, b.name AS box_name FROM fb_letters l JOIN fb_boxes b ON b.id = l.box_id
       WHERE ${where.join(" AND ")} ORDER BY l.id DESC LIMIT ? OFFSET ?`).bind(...params, size, page * size).all();
    return json({ total, page, more: (page + 1) * size < total, items: results.map(hrLetter) });
  }

  m = /^\/api\/fb\/letters\/(\d+)$/.exec(path);
  if (m && method === "POST") {
    const l = await db.prepare("SELECT l.id, l.box_id, b.owner_id FROM fb_letters l JOIN fb_boxes b ON b.id = l.box_id WHERE l.id = ?")
      .bind(+m[1]).first();
    if (!l || (l.owner_id !== user.id && !user.is_admin)) throw new HttpError(404, "Không tìm thấy thư góp ý.");
    const b = await readJson(request), stmts = [];
    if (STATUSES.includes(b.status)) stmts.push(db.prepare("UPDATE fb_letters SET status = ? WHERE id = ?").bind(b.status, l.id));
    if ("reply" in b) {
      const reply = clean(b.reply, MAX_CHARS);
      stmts.push(db.prepare("UPDATE fb_letters SET reply = ?, replied_at = ? WHERE id = ?").bind(reply || null, reply ? now() : null, l.id));
    }
    if ("hidden" in b) stmts.push(db.prepare("UPDATE fb_letters SET hidden = ? WHERE id = ?").bind(b.hidden ? 1 : 0, l.id));
    if ("sat" in b) throw new HttpError(400, "Mức phân loại do AI tự động thực hiện; HR không thể chỉnh sửa kết luận.");
    if (stmts.length) await db.batch(stmts);
    const row = await db.prepare("SELECT l.*, b.name AS box_name FROM fb_letters l JOIN fb_boxes b ON b.id = l.box_id WHERE l.id = ?").bind(l.id).first();
    return json(hrLetter(row));
  }

  if (path === "/api/fb/stats" && method === "GET") {
    const scope = url.searchParams.get("scope") || "all", period = url.searchParams.get("period") || "30";
    const { boxes } = await resolveScope(db, readOwner, scope, period);
    const letters = await scopeLetters(db, readOwner, scope, period, 5000);
    return json({ ...fbStats(letters, boxes, period), pending_outside: await pendingOutside(db, readOwner, scope, period) });
  }

  if (path === "/api/fb/analysis" && method === "GET") {
    const row = await db.prepare("SELECT data FROM fb_analyses WHERE owner_id = ? AND scope = ? AND period = ?")
      .bind(readOwner ?? 0, url.searchParams.get("scope") || "all", url.searchParams.get("period") || "30").first();
    return json({ analysis: row ? JSON.parse(row.data) : null });
  }

  m = /^\/api\/fb\/analyze\/(start|score|summary)$/.exec(path);
  if (m && method === "POST") {
    const b = await readJson(request);
    const scope = String(b.scope || "all"), period = String(b.period || "30");
    const sc = await resolveScope(db, readOwner, scope, period);
    const key = runKey(readOwner, scope, period);

    if (m[1] === "start") {
      const letters = await scopeLetters(db, readOwner, scope, period, MAX_LETTERS);
      if (!letters.length) throw new HttpError(400, "Chưa có thư góp ý nào trong phạm vi và khoảng thời gian này để phân tích.");
      await quota.assert(user, "ana");
      const unscored = letters.filter(l => !hasAiAnalysis(l)).length;
      // Kiem tra han muc AI trong ngay TRUOC khi chay: khong de luot phan tich dung giua chung
      const need = budgetNeed(unscored, cfg), left = await chainLeft(db, cfg, llm);   // ca chuoi Gemini -> Groq
      const short = (left.calls !== null && need.calls > left.calls) || (left.tokens !== null && need.tokens > left.tokens);
      if (short) {
        const fit = lettersFit(left, cfg);
        throw new HttpError(429, `Hôm nay không đủ hạn mức AI để phân tích ${unscored} thư (cần khoảng ${need.calls} lần gọi, ${fmtK(need.tokens)} token; ` +
          `còn ${left.calls ?? "không giới hạn"} lần gọi, ${left.tokens === null ? "không giới hạn" : fmtK(left.tokens)} token). ` +
          (fit > 0 ? `Hạn mức còn lại đủ cho khoảng ${fit} thư: hãy chọn một phòng ban hoặc khoảng thời gian ngắn hơn, hoặc thử lại vào ngày mai.`
            : "Hãy thử lại vào ngày mai."));
      }
      const run = randomHex(8);
      await db.batch([
        db.prepare("INSERT INTO analysis_runs (id, survey_id, user_id, created) VALUES (?, ?, ?, ?)").bind(run, key, user.id, now()),
        db.prepare("DELETE FROM analysis_runs WHERE created < ?").bind(now() - 86400),
        db.prepare("DELETE FROM kv WHERE key LIKE 'fbtry:%' AND CAST(json_extract(value, '$.at') AS INTEGER) < ?").bind(now() - 86400),
      ]);
      await quota.add(user.id, "ana", 1, 0);
      return json({ run, total: letters.length, unscored, need, pending_outside: await pendingOutside(db, readOwner, scope, period),
        quota: await quota.info(user) });
    }

    const run = await checkRun(db, b, user, key);
    const letters = await scopeLetters(db, readOwner, scope, period, MAX_LETTERS);

    if (m[1] === "score") {
      // Trang thai cua luot (luu trong kv): so lan moi thu da gui AI (thu loi duoc gui lai 1 lan, khong lap vo han)
      // va co lo toi da (giam khi AI viet cham tran token)
      const triesKey = `fbtry:${run.id}`;
      const st = JSON.parse((await db.prepare("SELECT value FROM kv WHERE key = ?").bind(triesKey).first())?.value || "{}");
      const tries = st.ids || {};
      const save = (extra = []) => db.batch([...extra, db.prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(triesKey, JSON.stringify({ at: now(), ids: tries, max: st.max || SCORE_BATCH }))]);
      const eligible = () => letters.filter(l => !hasAiAnalysis(l) && (tries[l.id] || 0) < MAX_TRIES).sort((a, b) => a.id - b.id);
      const skipped = () => letters.filter(l => !hasAiAnalysis(l) && (tries[l.id] || 0) >= MAX_TRIES).length;
      const todo = eligible();
      if (!todo.length) return json({ scored: 0, failed: 0, remaining: 0, skipped: skipped(), usage: { tokens: 0, calls: 0 } });
      const batch = fitScoreBatch(todo.slice(0, st.max || SCORE_BATCH), await tokenCap(db, cfg, await activeLlm({ db, cfg }, llm)));
      let res;
      try {
        res = await runStep(db, run, user, quota, (usage) => scoreLetters({ db, cfg, usage }, llm, batch));
      } catch (e) {
        if (!(e instanceof Truncated)) throw e;
        // AI viet cham tran token: lan sau gui lo nho hon; lo 1 thu van cham tran -> tinh la mot lan thu loi
        if (batch.length > 1) st.max = Math.ceil(batch.length / 2);
        else tries[batch[0].id] = (tries[batch[0].id] || 0) + 1;
        await save();
        return json({ scored: 0, failed: batch.length > 1 ? 0 : 1, remaining: eligible().length, skipped: skipped(), shrunk: batch.length > 1,
          usage: { tokens: 0, calls: 1 } });
      }
      const { result, usage } = res;
      const byId = new Map(batch.map(l => [l.id, l]));
      for (const l of batch) tries[l.id] = (tries[l.id] || 0) + 1;
      await save(result.done.map(r => db.prepare(
        "UPDATE fb_letters SET sat = ?, sat_by = 'ai3', ai_topic = ?, ai_analysis = ? WHERE id = ?")
        .bind(r.sat, byId.get(r.id).topic === "khac" && r.topic !== "khac" ? r.topic : null, JSON.stringify(r.ai_analysis), r.id)));
      for (const r of result.done) byId.get(r.id).ai_analysis = JSON.stringify(r.ai_analysis);
      return json({ scored: result.done.length, failed: result.failed.length, remaining: eligible().length, skipped: skipped(), usage });
    }

    // summary
    const stats = fbStats(letters, sc.boxes, period);
    if (!stats.scored) throw new HttpError(400, "Chưa có thư nào được phân loại mức hài lòng. Hãy bấm phân tích lại.");
    const { result, usage } = await runStep(db, run, user, quota, (usage) => summarizeFeedback({ db, cfg, usage }, llm,
      { letters, stats, isAll: sc.isAll, scopeName: sc.scopeName, boxNames: sc.boxes.map(x => x.name) }));
    const prev = b.usage || {};
    const { sample, ...rest } = result;
    const analysis = { at: now(), provider: usage.provider || llm.provider, model: usage.model || llm.model, scope, scope_name: sc.scopeName, period, period_label: PERIODS[period],
      scale: 3, n: stats.n, scored: stats.scored, pending: stats.pending, pct: stats.pct, ...rest,
      usage: { tokens: usage.tokens + (parseInt(prev.tokens, 10) || 0), calls: usage.calls + (parseInt(prev.calls, 10) || 0),
        max_request: Math.max(usage.max_request || 0, parseInt(prev.max_request, 10) || 0) } };
    await db.prepare(`INSERT INTO fb_analyses (owner_id, scope, period, data, created) VALUES (?, ?, ?, ?, ?)
                      ON CONFLICT (owner_id, scope, period) DO UPDATE SET data = excluded.data, created = excluded.created`)
      .bind(readOwner ?? 0, scope, period, JSON.stringify(analysis), now()).run();
    return json(analysis);
  }

  throw new HttpError(404, "Không tìm thấy.");
}
