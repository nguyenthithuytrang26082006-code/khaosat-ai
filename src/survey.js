// AI goi y cau hoi, thong ke (tinh bang code, khong giao cho LLM), nhom chu de, tom tat.
import { llmJson, LLMError, TooLarge, Truncated, promptRoom } from "./llm.js";
import { fitSummary, spreadCols } from "./fit.js";
import { QTYPES, CHOICE_TYPES, NUMERIC_TYPES, activeTopics, isActiveTopic, isHrTopic, identityRisks } from "./questions.js";
import { findSerious, sanitizeSerious, sanitizeByGroup, countByGroup, describeByGroup, enforceSerious, softenSmallSample,
  smallSampleHint, smallSampleNote, newFacts, addFacts, distFacts, verifyNumbers, concentrationOf, describeConcentration, enforceConcentration } from "./guard.js";

const SENTIMENTS = ["tich_cuc", "tieu_cuc", "trung_lap"];
const BATCH = 120;            // toi da so y kien (da gop trung) moi lan gui LLM: thuong ca cau hoi trong 1 lan; vuot tran token thi chia lo
const MAX_ANSWER_CHARS = 300; // cat y kien qua dai truoc khi gui LLM
export const MIN_GROUP = 8;   // nhom < 8 nguoi: chi hien so lieu, khong ket luan

// ------------------------------------------------------ AI goi y cau hoi ----
const SUGGEST_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    description: { type: "string" },
    topic: { type: "string" }, // chu de lay tu danh muc trong DB (thay doi duoc) nen kiem tra sau, khong dat enum co dinh
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          question: { type: "string" },
          type: { type: "string", enum: QTYPES },
          options: { type: "array", items: { type: "string" } },
          scale_min_label: { type: "string" },
          scale_max_label: { type: "string" },
        },
        required: ["question", "type", "options", "scale_min_label", "scale_max_label"],
      },
    },
  },
  required: ["title", "description", "topic", "questions"],
};

export const maxOpenQuestions = (count) => (count <= 4 ? 1 : Math.min(3, Math.max(2, Math.floor(count / 4))));

// Chi tra ve cau hoi MAU; nguoi tao se kiem tra va sua truoc khi dang
export async function suggestQuestions(ctx, llm, { purpose, count, audience, decision }) {
  const maxOpen = maxOpenQuestions(count);
  const system = "Bạn là chuyên gia nhân sự và thiết kế bảng khảo sát nhân viên, giúp doanh nghiệp hiểu nhân viên và giữ chân người giỏi. " +
    "Luôn viết bằng tiếng Việt có dấu. Câu hỏi phải rõ ràng, cụ thể, trung lập, không dẫn dắt.";
  const topics = Object.entries(activeTopics()).map(([k, v]) => `${k} (${v})`).join(", ");
  const user = `Mục đích khảo sát: "${purpose}"
Đối tượng trả lời: ${audience || "nhân viên trong công ty"}
Kết quả sẽ dùng để quyết định: ${decision || "không nêu"}

Hãy tạo đúng ${count} câu hỏi theo các quy tắc:
- Nếu đối tượng là nhân viên trong công ty: 2-3 câu đầu là câu single_choice phân nhóm người trả lời (phòng ban, thâm niên, cấp bậc), tính vào tổng số câu. Các câu này giúp so sánh giữa các nhóm.
- Có từ 1 đến ${maxOpen} câu open_text (KHÔNG nhiều hơn), đặt ở cuối.
- Mỗi câu chỉ hỏi MỘT ý, dùng từ ngữ cụ thể, không mơ hồ. Nhân viên phải dám trả lời thật: không hỏi điều có thể làm lộ danh tính.
- KHẢO SÁT ẨN DANH: TUYỆT ĐỐI không hỏi họ tên, email, số điện thoại, mã nhân viên, ngày sinh, CCCD, địa chỉ, tên quản lý/trưởng nhóm, chức danh cụ thể. Câu phân nhóm chỉ dùng nhóm RỘNG (vd. khối/phòng lớn, thâm niên theo khoảng, cấp bậc chung), tối đa 3 câu phân nhóm để không ghép lại được ra một người.
- Các loại câu hỏi:
  + single_choice (chọn 1) / dropdown (chọn 1 từ danh sách dài, >6 lựa chọn): lựa chọn không chồng lấn, bao quát mọi khả năng.
  + multiple_choice: 3-7 lựa chọn; câu hỏi nêu rõ tiêu chí chọn (vd. "Những yếu tố nào bạn CHƯA hài lòng?").
  + scale: thang 1-5; scale_min_label = ý nghĩa mức 1, scale_max_label = ý nghĩa mức 5. Với câu nhận định (vd. "Tôi được ghi nhận khi làm tốt."), dùng 1 = "Rất không đồng ý", 5 = "Rất đồng ý".
  + rating: đánh giá 1-5 sao (vd. đánh giá chung).
  + nps: thang 0-10, dùng cho eNPS "Bạn có sẵn lòng giới thiệu công ty là nơi đáng làm việc cho bạn bè, người thân không?" (tối đa 1 câu, chỉ khi phù hợp).
  + open_text: câu hỏi mở.
- Câu không phải scale: scale_min_label và scale_max_label là chuỗi rỗng. Câu không phải single_choice/multiple_choice/dropdown: options = [].
- Ưu tiên các câu giúp đưa ra quyết định nêu trên và giúp phát hiện nguy cơ nghỉ việc.
"title": tiêu đề ngắn. "description": 1-2 câu giới thiệu khảo sát cho người trả lời (nêu rõ khảo sát ẩn danh nếu phù hợp).
"topic": chủ đề phù hợp nhất, một trong: ${topics}.`;
  const out = await llmJson(ctx, llm, system, user, SUGGEST_SCHEMA, { temperature: 0.7, maxOut: 5500, minOut: 2500 });

  const questions = [];
  for (const q of out.questions || []) {
    const text = String(q.question || "").trim();
    let type = QTYPES.includes(q.type) ? q.type : "open_text";
    const opts = [...new Set((q.options || []).map(o => String(o).trim()).filter(Boolean))];
    if (CHOICE_TYPES.includes(type) && opts.length < 2) type = "open_text";
    if (!text) continue;
    const item = { id: `q${questions.length + 1}`, question: text, type, required: false,
      options: CHOICE_TYPES.includes(type) ? opts : [] };
    if (type === "multiple_choice" && !/chọn (nhiều|tất cả|các)/i.test(text)) item.question += " (có thể chọn nhiều)";
    if (type === "scale") item.scale = [String(q.scale_min_label || "").trim() || "Rất thấp", String(q.scale_max_label || "").trim() || "Rất cao"];
    questions.push(item);
  }
  // Lop chan bang code: bo cau AI lo goi y hoi thong tin dinh danh
  const risky = new Set(identityRisks(questions).map(r => r.index));
  const safe = questions.filter((_, i) => !risky.has(i)).map((q, i) => ({ ...q, id: `q${i + 1}` }));
  questions.length = 0; questions.push(...safe);
  if (!questions.length) throw new LLMError("AI không tạo được câu hỏi nào, hãy thử lại.");
  return { title: String(out.title || "").trim(), description: String(out.description || "").trim(),
    topic: isActiveTopic(out.topic) ? out.topic : "khac", questions };
}

// ------------------------------------------------------ Thong ke ----
const mean = (vals) => (vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100 : null);

export function computeStats(questions, responses) {
  return questions.map(q => {
    const vals = responses.filter(r => q.id in r).map(r => r[q.id]);
    const item = { id: q.id, question: q.question, type: q.type, answered: vals.length };
    if (CHOICE_TYPES.includes(q.type)) {
      const counts = Object.fromEntries(q.options.map(o => [o, 0]));
      for (const v of vals) for (const o of (Array.isArray(v) ? v : [v])) counts[o] = (counts[o] || 0) + 1;
      item.counts = counts;
    } else if (q.type === "scale" || q.type === "rating") {
      const dist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
      for (const v of vals) dist[v] += 1;
      item.distribution = dist;
      item.mean = mean(vals);
      item.scale = q.type === "scale" ? q.scale || ["Rất thấp", "Rất cao"] : ["1 sao", "5 sao"];
    } else if (q.type === "nps") {
      const dist = Object.fromEntries([...Array(11).keys()].map(k => [k, 0]));
      for (const v of vals) dist[v] += 1;
      const promoters = vals.filter(v => v >= 9).length, detractors = vals.filter(v => v <= 6).length;
      item.distribution = dist;
      item.mean = mean(vals);
      item.nps = vals.length ? Math.round(100 * (promoters - detractors) / vals.length) : null;
      item.groups = { promoters, passives: vals.length - promoters - detractors, detractors };
    } else {
      item.texts = vals;
    }
    return item;
  });
}

// Cau tra loi khong co noi dung -> dem rieng, khong gui LLM
const NO_CONTENT = new RegExp("^(không|ko|k|kh|hok|hông|ok|oke|okay|ổn|không có|không có gì|không có ý kiến|không ý kiến|" +
  "không góp ý|chưa có|chưa có ý kiến|bình thường|mọi thứ ổn|mọi thứ đều ổn|tất cả đều ổn|" +
  "không có gì để góp ý|n a|na|none|no|nothing)$");

const normText = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}\s_]/gu, " ").replace(/\s+/g, " ").trim();

export function prepareTexts(texts) {
  const groups = new Map(), uniq = [];
  let skipped = 0;
  texts.forEach((t, i) => {
    const n = normText(t);
    if (!n || NO_CONTENT.test(n)) skipped++;
    else if (groups.has(n)) groups.get(n).idx.push(i);
    else { const e = { text: t.slice(0, MAX_ANSWER_CHARS), idx: [i] }; groups.set(n, e); uniq.push(e); }
  });
  return { uniq, skipped };
}

// ------------------------------------------------------ Chu de ----
const themeItem = (extra) => ({
  type: "object",
  properties: { name: { type: "string" }, description: { type: "string" }, sentiment: { type: "string", enum: SENTIMENTS },
    [extra]: { type: "array", items: { type: "integer" } } },
  required: ["name", "description", "sentiment", extra],
});
const THEMES_SCHEMA = { type: "object", properties: { themes: { type: "array", items: themeItem("ids") } }, required: ["themes"] };
const MERGE_SCHEMA = { type: "object", properties: { themes: { type: "array", items: themeItem("sources") } }, required: ["themes"] };

const themeRange = (n) => (n <= 3 ? [1, Math.max(1, n)] : [3, Math.min(7, Math.max(3, Math.floor((n + 1) / 2)))]);
const sentimentOf = (s) => (SENTIMENTS.includes(s) ? s : "trung_lap");

const THEME_SYSTEM = "Bạn là nhà phân tích dữ liệu khảo sát, chuyên mã hóa ý kiến mở thành chủ đề. Viết tiếng Việt có dấu.";
const THEME_OUT = 3000, THEME_MIN_OUT = 1500;   // phan model viet ra moi lo (chu de + danh sach ma)
const MERGE_OUT = 2500, MERGE_MIN_OUT = 1200;
const themeLine = (e, i) => `[${i}] ${e.text}` + (e.idx.length > 1 ? ` (x${e.idx.length} người)` : "");

// known: ten cac chu de da co (lan gui lai y kien bi bo sot) -> AI uu tien xep vao dung cac chu de nay
function themesPrompt(purpose, question, listing, n, known = []) {
  const [lo, hi] = themeRange(n);
  return `Mục đích khảo sát: ${purpose}
Câu hỏi: ${question}
${known.length ? `Các chủ đề đã có: ${known.join("; ")}.\n` : ""}Các ý kiến (số trong ngoặc vuông là mã; "(x3 người)" nghĩa là 3 người trả lời giống nhau):
${listing}

Yêu cầu:
${known.length ? `- Xếp từng ý kiến vào chủ đề đã có phù hợp (dùng ĐÚNG tên chủ đề ở trên). Chỉ tạo chủ đề mới (tối đa ${hi}) khi ý kiến không hợp chủ đề nào.`
    : `- Gộp thành ${lo}-${hi} chủ đề LỚN. Gộp các ý gần nghĩa vào cùng chủ đề (vd. "giá đắt" và "không đáng tiền" cùng thuộc chủ đề giá cả).`}
- "name": 2-6 từ. "description": 1 câu ngắn (tối đa 15 từ) mô tả chủ đề.
- Ý kiến lẻ không hợp chủ đề nào: đưa vào chủ đề tên "Khác". Riêng ý kiến lẻ nhưng NGHIÊM TRỌNG (ảnh hưởng sức khỏe, an toàn, quyền lợi) thì giữ thành chủ đề riêng.
- "ids": mã các ý kiến thuộc chủ đề. Một ý kiến nói nhiều ý có thể thuộc nhiều chủ đề. Không bỏ sót ý kiến nào.`;
}

// pos: vi tri cac y kien (trong uniq) gui lan nay; ma [i] = vi tri trong uniq
async function themesFor(ctx, llm, purpose, question, uniq, pos, known = []) {
  const listing = pos.map(i => themeLine(uniq[i], i)).join("\n");
  const out = await llmJson(ctx, llm, THEME_SYSTEM, themesPrompt(purpose, question, listing, pos.length, known), THEMES_SCHEMA,
    { temperature: 0.2, effort: "low", maxOut: THEME_OUT, minOut: THEME_MIN_OUT });
  const valid = new Set(pos);
  const themes = [];
  for (const t of out.themes || []) {
    const ids = [...new Set((t.ids || []).filter(i => Number.isInteger(i) && valid.has(i)))].sort((a, b) => a - b);
    if (ids.length && String(t.name || "").trim()) {
      themes.push({ name: t.name.trim(), description: String(t.description || "").trim(), sentiment: sentimentOf(t.sentiment), ids });
    }
  }
  return themes;
}

// Chia y kien thanh cac lo vua tran token (toi da BATCH y kien moi lo); tra ve [[vi tri bat dau, so y kien], ...]
export function packBatches(lengths, room, max = BATCH) {
  const out = [];
  let start = 0, used = 0;
  lengths.forEach((len, i) => {
    if (i > start && (i - start >= max || used + len + 1 > room)) { out.push([start, i - start]); start = i; used = 0; }
    used += len + 1;
  });
  if (lengths.length > start) out.push([start, lengths.length - start]);
  return out;
}

// Lo bi cat ngang (AI viet cham tran) hoac qua lon -> chia doi va goi lai, khong bo y kien nao
async function themesSafe(ctx, llm, purpose, question, uniq, pos, known = []) {
  try {
    return await themesFor(ctx, llm, purpose, question, uniq, pos, known);
  } catch (e) {
    if (!(e instanceof Truncated || e instanceof TooLarge) || pos.length < 2) throw e;
    const half = Math.ceil(pos.length / 2);
    return [...await themesSafe(ctx, llm, purpose, question, uniq, pos.slice(0, half), known),
      ...await themesSafe(ctx, llm, purpose, question, uniq, pos.slice(half), known)];
  }
}

// Gop chu de trung ten (khong phan biet hoa thuong, dau cau): hop danh sach y kien
export function unionByName(themes) {
  const key = (n) => n.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const map = new Map(), out = [];
  for (const t of themes) {
    const k = key(t.name), prev = map.get(k);
    if (!prev) { const c = { ...t, ids: [...t.ids] }; map.set(k, c); out.push(c); continue; }
    prev.ids = [...new Set([...prev.ids, ...t.ids])].sort((a, b) => a - b);
    if (!prev.description && t.description) prev.description = t.description;
  }
  return out;
}

const MERGE_SYSTEM = "Bạn là nhà phân tích dữ liệu khảo sát. Viết tiếng Việt có dấu.";
const mergeLine = (t, i) => `[${i}] ${t.name}: ${t.description} (${t.ids.length} ý kiến)`;
const mergePrompt = (question, listing) => `Câu hỏi: ${question}
Các chủ đề được trích từ nhiều lô (có thể trùng ý nhau):
${listing}

Gộp các chủ đề trùng hoặc gần nghĩa thành tối đa 7 chủ đề. Mỗi chủ đề mới liệt kê mã ("sources") của các chủ đề cũ được gộp vào.
Mỗi chủ đề cũ phải nằm trong đúng một chủ đề mới.`;

async function mergeThemes(ctx, llm, question, themes) {
  const out = await llmJson(ctx, llm, MERGE_SYSTEM, mergePrompt(question, themes.map(mergeLine).join("\n")), MERGE_SCHEMA,
    { temperature: 0.1, effort: "low", maxOut: MERGE_OUT, minOut: MERGE_MIN_OUT });
  const merged = [], used = new Set();
  for (const t of out.themes || []) {
    const src = (t.sources || []).filter(i => Number.isInteger(i) && i >= 0 && i < themes.length && !used.has(i));
    if (!src.length) continue;
    src.forEach(i => used.add(i));
    merged.push({ name: String(t.name || "").trim() || themes[src[0]].name, description: String(t.description || "").trim(),
      sentiment: sentimentOf(t.sentiment), ids: [...new Set(src.flatMap(i => themes[i].ids))].sort((a, b) => a - b) });
  }
  themes.forEach((t, i) => { if (!used.has(i)) merged.push(t); }); // khong de mat chu de nao
  return merged;
}

// Gop bi cat ngang -> giu nguyen cac chu de (khong mat y kien nao), khong bao loi
async function mergeSafe(ctx, llm, question, themes) {
  try { return await mergeThemes(ctx, llm, question, themes); } catch (e) { if (e instanceof Truncated || e instanceof TooLarge) return themes; throw e; }
}

// Nhieu chu de qua (nhieu lo) -> gop theo tung nhom vua tran, lap lai den khi con mot nhom
async function mergeAll(ctx, llm, question, themes) {
  const room = await promptRoom(ctx, llm, MERGE_SYSTEM, MERGE_SCHEMA, MERGE_OUT) - mergePrompt(question, "").length - 100;
  for (let round = 0; round < 4; round++) {
    const groups = packBatches(themes.map((t, i) => mergeLine(t, i).length), room, 60);
    if (groups.length === 1) return mergeSafe(ctx, llm, question, themes);
    const next = [];
    for (const [start, count] of groups) next.push(...(count > 1 ? await mergeSafe(ctx, llm, question, themes.slice(start, start + count)) : themes.slice(start, start + count)));
    if (next.length >= themes.length) return next; // khong gop them duoc
    themes = next;
  }
  return themes;
}

// Mot buoc phan tich: nhom chu de cho 1 cau hoi mo
export async function analyzeOpenText(ctx, llm, purpose, question, texts) {
  const { uniq, skipped } = prepareTexts(texts);
  // Cho trong cho danh sach y kien = tran token - phan viet ra - loi dan (tinh voi so chu de lon nhat cho an toan).
  // Thuong ca cau hoi vua 1 lan goi (AI thay het y kien cung luc -> chia chu de nhat quan); qua tran thi chia lo roi gop.
  const room = await promptRoom(ctx, llm, THEME_SYSTEM, THEMES_SCHEMA, THEME_OUT) - themesPrompt(purpose, question, "", BATCH).length - 100;
  const lens = uniq.map((e, i) => themeLine(e, i).length);
  const batches = packBatches(lens, room);
  let themes = [];
  for (const [off, count] of batches) themes.push(...await themesSafe(ctx, llm, purpose, question, uniq, Array.from({ length: count }, (_, k) => off + k)));
  themes = unionByName(themes);
  // AI bo sot y kien (khong xep vao chu de nao) -> gui lai MOT lan rieng cac y kien do, kem ten chu de da co
  const covered = new Set(themes.flatMap(t => t.ids));
  const missing = uniq.map((_, i) => i).filter(i => !covered.has(i));
  let resent = 0;
  if (missing.length && themes.length) {
    const known = themes.map(t => t.name).slice(0, 20);
    const room2 = room - known.join("; ").length - 300;
    for (const [off, count] of packBatches(missing.map(i => lens[i]), room2)) {
      themes.push(...await themesSafe(ctx, llm, purpose, question, uniq, missing.slice(off, off + count), known));
    }
    themes = unionByName(themes);
    resent = missing.length;
  }
  if ((batches.length > 1 && themes.length > 1) || themes.length > 7) themes = await mergeAll(ctx, llm, question, themes);
  // Dem nguoi va lay trich dan nguyen van bang code -> khong the bi "bia"
  // idx = vi tri cac y kien (trong mang texts) thuoc chu de -> dung de dem theo nhom (phong ban...)
  const result = themes.map(t => {
    const idx = [...new Set(t.ids.flatMap(u => uniq[u].idx))].sort((a, b) => a - b);
    return { name: t.name, description: t.description, sentiment: t.sentiment, count: idx.length,
      examples: t.ids.slice(0, 3).map(u => uniq[u].text), idx };
  });
  result.sort((a, b) => (a.name.toLowerCase() === "khác") - (b.name.toLowerCase() === "khác") || b.count - a.count);
  // Y kien nghiem trong tim bang tu khoa (khong phu thuoc AI)
  const left = uniq.length - new Set(themes.flatMap(t => t.ids)).size;
  return { themes: result, no_content: skipped, serious: findSerious(texts), ...(resent ? { resent } : {}), ...(left > 0 ? { unassigned: left } : {}) };
}

const cleanIdx = (a) => (Array.isArray(a) ? [...new Set(a.filter(i => Number.isInteger(i) && i >= 0 && i < 100000))].slice(0, 5000) : null);

// Lam sach chu de do trinh duyet gui lai o buoc tom tat
export function sanitizeThemes(input) {
  const out = { themes: [], no_content: Math.max(0, parseInt(input?.no_content, 10) || 0) };
  for (const t of (Array.isArray(input?.themes) ? input.themes : []).slice(0, 20)) {
    const name = String(t?.name || "").trim().slice(0, 80);
    if (!name) continue;
    const th = {
      name, description: String(t.description || "").trim().slice(0, 200), sentiment: sentimentOf(t.sentiment),
      count: Math.max(0, parseInt(t.count, 10) || 0),
      examples: (Array.isArray(t.examples) ? t.examples : []).slice(0, 3).map(e => String(e).slice(0, MAX_ANSWER_CHARS)),
    };
    const idx = cleanIdx(t.idx); if (idx) th.idx = idx;
    const bg = sanitizeByGroup(t.by_group); if (bg) th.by_group = bg;
    out.themes.push(th);
  }
  const s = sanitizeSerious(input?.serious);
  if (s) { const idx = cleanIdx(input.serious.idx); if (idx) s.idx = idx; out.serious = s; }
  return out;
}

// ------------------------------------------------------ Tom tat ----
const EVIDENCE = { type: "array", items: { type: "string" } };
const ITEM = { type: "object", properties: { text: { type: "string" }, evidence: EVIDENCE }, required: ["text", "evidence"] };
const ISSUE = {
  type: "object",
  properties: { text: { type: "string" }, severity: { type: "string", enum: ["cao", "trung_binh", "thap"] }, evidence: EVIDENCE },
  required: ["text", "severity", "evidence"],
};
const SUMMARY_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    highlights: { type: "array", items: ITEM },
    issues: { type: "array", items: ISSUE },
    positives: { type: "array", items: ITEM },
    notable: { type: "array", items: ITEM },
    recommendations: { type: "array", items: ITEM },
    limitations: { type: "string" },
  },
  required: ["summary", "highlights", "issues", "positives", "notable", "recommendations", "limitations"],
};
// Khao sat nhan su: them muc nguy co nghi viec + viec nen lam ngay
const RISK_LEVELS = ["cao", "trung_binh", "thap", "khong_ro"];
const HR_SUMMARY_SCHEMA = {
  ...SUMMARY_SCHEMA,
  properties: {
    ...SUMMARY_SCHEMA.properties,
    retention_risk: { type: "object", properties: { level: { type: "string", enum: RISK_LEVELS }, reason: { type: "string" }, evidence: EVIDENCE },
      required: ["level", "reason", "evidence"] },
    quick_actions: { type: "array", items: ITEM },
  },
  required: [...SUMMARY_SCHEMA.required, "retention_risk", "quick_actions"],
};
const SEVERITY_ORDER = { cao: 0, trung_binh: 1, thap: 2 };

export const notableThreshold = (n) => Math.max(n < 20 ? 2 : 3, Math.ceil(0.1 * n));

export function computeSegments(questions, responses, stats, segQid) {
  const q = questions.find(q => q.id === segQid && (q.type === "single_choice" || q.type === "dropdown"));
  if (!q) return null;
  const numQs = stats.filter(st => NUMERIC_TYPES.includes(st.type));
  const groups = q.options.map(opt => {
    const members = responses.filter(r => r[segQid] === opt);
    const means = {};
    for (const st of numQs) means[st.id] = mean(members.filter(r => st.id in r).map(r => r[st.id]));
    return { group: opt, n: members.length, means, enough: members.length >= MIN_GROUP };
  });
  return { qid: segQid, question: q.question, min_group: MIN_GROUP,
    scale_questions: numQs.map(st => ({ id: st.id, question: st.question, type: st.type })), groups };
}

const LABELS = { single_choice: "chọn 1", multiple_choice: "chọn nhiều", dropdown: "chọn 1 từ danh sách", scale: "thang 1-5",
  rating: "đánh giá 1-5 sao", nps: "NPS 0-10", open_text: "câu hỏi mở" };
const SENT = { tich_cuc: "tích cực", tieu_cuc: "tiêu cực", trung_lap: "trung lập" };

export function describeStats(stats, n, segments, lvl = 0) {
  const r = describeStatsParts(stats, n, segments, lvl);
  return [r.head, ...r.items, r.tail].filter(Boolean).join("\n");
}

const clipT = (t, k) => (t.length > k ? t.slice(0, k - 1).trimEnd() + "…" : t);

// lvl: 0 = day du; 1 = gon (bo phan bo diem cau da co diem TB, 1 trich dan ngan); 2 = rat gon (cat cau hoi, it lua chon, khong trich dan)
export function describeStatsParts(stats, n, segments, lvl = 0) {
  const head = [`Tổng số người trả lời: ${n} (mỗi người ≈ ${(100 / n).toFixed(1)}%).`,
    `Ngưỡng "nổi bật": chủ đề/lựa chọn có từ ${notableThreshold(n)} người trở lên.`];
  const sizes = Object.fromEntries((segments?.groups || []).map(g => [g.group, g.n]));
  const qLen = [1e9, 110, 60][lvl], items = [];
  for (const st of stats) {
    const a = st.answered, lines = [];
    const head1 = `[${st.id}] ${clipT(st.question, qLen)} (${LABELS[st.type]}, ${a} người trả lời`;
    if (st.counts) {
      lines.push(head1 + ")");
      const all = Object.entries(st.counts).sort((x, y) => y[1] - x[1]), keep = lvl ? all.slice(0, [99, 8, 5][lvl]) : all;
      for (const [o, c] of keep) lines.push(`   - ${lvl ? clipT(o, 60) : o}: ${c} (${a ? Math.round(100 * c / a) : 0}%)`);
      if (all.length > keep.length) lines.push(`   - (+${all.length - keep.length} lựa chọn ít người hơn)`);
    } else if (st.type === "nps") {
      lines.push(head1 + "; 0 = chắc chắn không, 10 = chắc chắn có)");
      lines.push(`   Điểm NPS ${st.nps} (ủng hộ 9-10: ${st.groups.promoters}, trung lập 7-8: ${st.groups.passives}, phản đối 0-6: ${st.groups.detractors}); TB ${st.mean}/10`);
    } else if (st.distribution) {
      lines.push(head1 + `; 1 = ${st.scale[0]}, 5 = ${st.scale[1]})`);
      lines.push(`   Trung bình ${st.mean}/5` + (lvl ? "" : "; phân bố: " + Object.entries(st.distribution).map(([k, v]) => `${k}đ: ${v}`).join(", ")));
    } else {
      lines.push(head1 + (st.no_content ? `; ${st.no_content} người không góp ý cụ thể)` : ")"));
      for (const t of st.themes || []) {
        const ex = t.examples[0] && lvl < 2 ? ` VD: "${t.examples[0].slice(0, lvl ? 80 : 120)}"` : "";
        lines.push(`   - [${t.code}] ${t.name} (${SENT[t.sentiment]}): ${t.count} người (${Math.round(100 * t.count / n)}%)${lvl < 2 ? ` — ${t.description}.` : ""}${ex}` +
          describeByGroup(t.by_group, sizes, MIN_GROUP) + describeConcentration(concentrationOf(t, n, sizes, MIN_GROUP)));
      }
      if (st.serious) lines.push(`   - [${st.serious.code}] Ý KIẾN NGHIÊM TRỌNG (code tự phát hiện theo từ khóa): ${st.serious.count} người` +
        describeByGroup(st.serious.by_group, sizes, MIN_GROUP) + ` — trích: ${st.serious.quotes.slice(0, [3, 2, 1][lvl]).map(q => `"${q.slice(0, [150, 120, 100][lvl])}"`).join("; ")}`);
    }
    items.push("\n" + lines.join("\n"));
  }
  const tail = [];
  if (segments) {
    const ok = segments.groups.filter(g => g.enough);
    tail.push(`\nSO SÁNH THEO NHÓM (theo [${segments.qid}]), chỉ tính nhóm có từ ${MIN_GROUP} người${lvl < 2 ? "" : "; chỉ liệt kê các câu chênh lệch rõ nhất giữa các nhóm"}:`);
    if (ok.length >= 2 && segments.scale_questions.length) {
      const cols = lvl < 2 ? segments.scale_questions : spreadCols(segments.scale_questions, ok);
      for (const g of ok) tail.push(`   - ${g.group} (n=${g.n}): ` + cols.map(c => [c.id, g.means[c.id]]).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => `[${k}] TB ${v}`).join("; "));
    } else {
      tail.push(`   Không đủ nhóm có từ ${MIN_GROUP} người để so sánh → KHÔNG kết luận về khác biệt giữa các nhóm.`);
    }
  }
  return { head: head.join("\n"), items, tail: tail.join("\n") };
}

// Chi giu ma bang chung hop le; bo nhan dinh khong co bang chung
export function cleanSummary(summary, validCodes, hr = false) {
  const canon = new Map(validCodes.map(c => [c.toLowerCase(), c]));
  const cleanEv = (list) => {
    const ev = [];
    for (const c of Array.isArray(list) ? list : []) {
      const code = canon.get(String(c).trim().replace(/^\[|\]$/g, "").toLowerCase());
      if (code && !ev.includes(code)) ev.push(code);
    }
    return ev;
  };
  const keys = ["highlights", "issues", "positives", "notable", "recommendations", ...(hr ? ["quick_actions"] : [])];
  for (const key of keys) {
    const items = [];
    for (const it of Array.isArray(summary[key]) ? summary[key] : []) {
      if (!it || typeof it !== "object" || !String(it.text || "").trim()) continue;
      it.evidence = cleanEv(it.evidence);
      if (it.evidence.length || key === "recommendations" || key === "quick_actions") items.push(it);
    }
    summary[key] = items;
  }
  if (hr) {
    const r = summary.retention_risk && typeof summary.retention_risk === "object" ? summary.retention_risk : {};
    const evidence = cleanEv(r.evidence);
    let level = RISK_LEVELS.includes(r.level) ? r.level : "khong_ro";
    if (!evidence.length) level = "khong_ro"; // khong co bang chung -> khong ket luan
    summary.retention_risk = { level, reason: String(r.reason || "").trim(), evidence };
  } else {
    delete summary.retention_risk; delete summary.quick_actions;
  }
  summary.issues.sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 3) - (SEVERITY_ORDER[b.severity] ?? 3));
  summary.summary = String(summary.summary || "");
  summary.limitations = String(summary.limitations || "");
  return summary;
}

// Buoc cuoi: ghep thong ke + chu de -> nho LLM viet tom tat. KHONG gui ten/email len AI.
export async function summarize(ctx, llm, survey, responses, themesByQ, decision, segQid) {
  const n = responses.length;
  const stats = computeStats(survey.questions, responses);
  const segments = segQid ? computeSegments(survey.questions, responses, stats, segQid) : null;
  const sizes = Object.fromEntries((segments?.groups || []).map(g => [g.group, g.n]));
  let code = 0, kcode = 0;
  const serious = [];
  for (const st of stats) {
    if (st.type !== "open_text") continue;
    if (st.texts.length && !themesByQ[st.id]) throw Object.assign(new Error(`Thiếu kết quả nhóm chủ đề cho câu ${st.id}.`), { status: 400 });
    const t = sanitizeThemes(st.texts.length ? themesByQ[st.id] : null);
    // y kien thu i cua cau nay <-> nguoi tra loi thu i trong so nguoi da tra loi cau nay (cung thu tu nhu buoc chu de)
    const who = responses.filter(r => st.id in r);
    const groupOf = (i) => (who[i] ? who[i][segQid] : undefined);
    for (const th of t.themes) {
      th.code = `C${++code}`;
      if (segments && th.idx) th.by_group = countByGroup(th.idx, groupOf, sizes, MIN_GROUP) || undefined;
      delete th.idx;
    }
    // Y kien nghiem trong: code tu tim lai tren du lieu that (khong tin so lieu trinh duyet gui)
    const sv = findSerious(st.texts);
    if (sv) {
      st.serious = { code: `K${++kcode}`, count: sv.count, quotes: sv.quotes };
      if (segments) st.serious.by_group = countByGroup(sv.idx, groupOf, sizes, MIN_GROUP) || undefined;
      serious.push({ ...st.serious, question: st.question });
    }
    st.themes = t.themes;
    st.no_content = t.no_content;
    delete st.texts;
  }
  const purpose = survey.purpose || `${survey.title}. ${survey.description}`.trim();
  const hr = isHrTopic(survey.topic);

  const system = "Bạn là nhà phân tích khảo sát cẩn thận. Chỉ dựa vào dữ liệu được cung cấp, không bịa thêm. " +
    "Không tự tính lại hay làm tròn khác các con số đã cho. Viết tiếng Việt có dấu, súc tích.";
  const context = `Mục đích khảo sát: ${purpose}
Quyết định cần đưa ra từ kết quả: ${decision || "không nêu"}`;
  const prompt = (data) => `${context}

KẾT QUẢ (đã tính chính xác):
${data}

Hãy viết:
- summary: 3-5 câu tóm tắt kết quả chung${decision ? ", hướng vào quyết định cần đưa ra" : ""}.
- highlights: 3-5 điểm nổi bật nhất. Đây là DỮ KIỆN: mỗi điểm kèm con số đã cho, chỉ nêu điều đạt ngưỡng nổi bật.
- issues: các vấn đề. "severity" (cao/trung_binh/thap) dựa trên mức ảnh hưởng (sức khỏe, an toàn, mức độ bức xúc), không chỉ dựa vào số người nhắc.
- positives: các điểm tích cực.
- notable: 0-3 ý kiến trái chiều, hoặc ít người nêu nhưng đáng chú ý. Để trống nếu không có.
- recommendations: 3-5 đề xuất cụ thể, mỗi đề xuất giải quyết một vấn đề. Đây là DIỄN GIẢI của bạn.
- limitations: 1-2 câu về hạn chế của dữ liệu (cỡ mẫu, cách hỏi...).
${hr ? `\nĐây là khảo sát NHÂN SỰ, mục tiêu cuối cùng là giữ chân nhân viên. Viết thêm:
- retention_risk: mức nguy cơ nghỉ việc chung (cao/trung_binh/thap) dựa trên các câu liên quan (ý định gắn bó, eNPS, mức hài lòng, căng thẳng, lý do muốn rời đi...). "reason": 1-2 câu giải thích kèm con số; nếu có nhóm (đủ ${MIN_GROUP} người) nguy cơ cao hơn hẳn thì nêu ra. Nếu khảo sát không có câu nào liên quan thì level = "khong_ro".
- quick_actions: 2-4 việc cụ thể làm được ngay trong 30 ngày tới, ưu tiên vấn đề nghiêm trọng nhất. Khác với recommendations (dài hạn).
` : ""}Mỗi mục trong highlights/issues/positives/notable/recommendations${hr ? "/quick_actions và retention_risk" : ""} có "evidence": danh sách mã làm bằng chứng — mã câu hỏi (vd. "q3"), mã chủ đề (vd. "C1") hoặc mã ý kiến nghiêm trọng (vd. "K1"). Không có bằng chứng thì không viết mục đó.
${SERIOUS_RULE}${SEGMENT_RULE}Mọi con số phải lấy đúng từ KẾT QUẢ ở trên và kèm mã của chính câu/chủ đề chứa con số đó.${smallSampleHint(n)}
Nếu dữ liệu không đủ để kết luận điều gì, hãy nói rõ "không đủ dữ liệu".`;
  let summary = await fitSummary(ctx, llm, { system, schema: hr ? HR_SUMMARY_SCHEMA : SUMMARY_SCHEMA,
    render: (lvl) => describeStatsParts(stats, n, segments, lvl), prompt, context, rules: SERIOUS_RULE + SEGMENT_RULE });
  const valid = [...stats.map(st => st.id), ...stats.flatMap(st => (st.themes || []).map(t => t.code)), ...serious.map(s => s.code)];
  summary = cleanSummary(summary, valid, hr);
  guardSummary(summary, { n, serious, facts: surveyFacts(stats, n, segments), hr, conc: concList(stats, n, segments) });
  return { at: Date.now() / 1000, provider: ctx.usage?.provider || llm.provider, model: ctx.usage?.model || llm.model, n, threshold: notableThreshold(n),
    decision, hr, stats, segments, summary };
}

// Loi dan chung cho AI (khao sat tren web + phan tich file)
export const SERIOUS_RULE = `Mục [K…] là ý kiến NGHIÊM TRỌNG (xúc phạm, quấy rối, ép buộc, an toàn…): BẮT BUỘC đưa vào issues với severity "cao" và evidence chứa mã K đó, dù ít người nêu.\n`;
export const SEGMENT_RULE = `Chủ đề có dòng "→ TẬP TRUNG ở nhóm …": khi viết về vấn đề đó PHẢI nêu tên nhóm và số liệu của nhóm (vd. "tập trung ở Kỹ thuật: 65/120 người").\n`;

// Cac chu de tieu cuc tap trung o mot nhom (de bat buoc nhac ten nhom)
export function concList(stats, n, segments) {
  const sizes = Object.fromEntries((segments?.groups || []).map(g => [g.group, g.n]));
  const out = [];
  for (const st of stats) for (const t of st.themes || []) {
    const k = concentrationOf(t, n, sizes, MIN_GROUP);
    if (k) out.push({ code: t.code, name: t.name, ...k });
  }
  return out;
}

// Cac buoc kiem tra bang code sau khi AI viet (y kien nghiem trong, mau nho, con so)
export function guardSummary(summary, { n, serious, facts, hr, conc = [] }) {
  enforceSerious(summary, serious);
  enforceConcentration(summary, conc);
  softenSmallSample(summary, n, new Set(serious.map(s => s.code)));
  summary.issues.sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 3) - (SEVERITY_ORDER[b.severity] ?? 3));
  verifyNumbers(summary, facts, ["highlights", "issues", "positives", "notable", "recommendations", ...(hr ? ["quick_actions"] : [])]);
  const note = smallSampleNote(n);
  if (note) summary.note = note; else delete summary.note;
  return summary;
}

// So lieu de doi chieu con so AI viet (theo tung ma bang chung)
export function surveyFacts(stats, n, segments) {
  const f = newFacts();
  addFacts(f, "_global", { c: [n], p: [100] });
  const sizes = Object.fromEntries((segments?.groups || []).map(g => [g.group, g.n]));
  for (const st of stats) {
    const k = { p: [pctOf(st.answered, n)], c: [st.answered], v: [st.mean, st.nps] };
    const addDist = (counts, tot, extra) => { const d = distFacts(counts, tot, extra); k.p.push(...d.p); k.c.push(...d.c); };
    if (st.counts) addDist(Object.values(st.counts), st.answered, n);
    if (st.distribution) addDist(Object.values(st.distribution), st.answered);
    if (st.groups) for (const c of Object.values(st.groups)) { k.c.push(c); k.p.push(pctOf(c, st.answered)); }
    if (st.type === "nps" && Number.isFinite(st.mean)) k.v.push(Math.round((1 + st.mean * 0.4) * 100) / 100);
    if (st.no_content) { k.c.push(st.no_content); k.p.push(pctOf(st.no_content, n)); }
    addFacts(f, st.id, k);
    for (const t of st.themes || []) addFacts(f, t.code, merge({ c: [t.count], p: [pctOf(t.count, n), pctOf(t.count, st.answered)] }, byGroupFacts(t.by_group, sizes)));
    if (st.serious) addFacts(f, st.serious.code, merge({ c: [st.serious.count], p: [pctOf(st.serious.count, n)] }, byGroupFacts(st.serious.by_group, sizes)));
  }
  for (const g of segments?.groups || []) {
    if (!g.enough) continue;
    // so nguoi moi nhom da co trong so lieu cua cau phan nhom (q...)
    for (const [q, v] of Object.entries(g.means || {})) addFacts(f, q, { v: [v] });
  }
  return f;
}
const pctOf = (c, tot) => (tot && Number.isFinite(c) ? Math.round(100 * c / tot) : null);
const merge = (a, b) => ({ p: [...(a.p || []), ...(b.p || [])], c: [...(a.c || []), ...(b.c || [])], v: [...(a.v || []), ...(b.v || [])] });
// Chu de theo nhom: so nguoi, co nhom, % trong nhom
export function byGroupFacts(bg, sizes) {
  const out = { p: [], c: [] };
  for (const [g, c] of Object.entries(bg || {})) { out.c.push(c, sizes[g]); out.p.push(pctOf(c, sizes[g])); }
  return out;
}