// Dashboard tong hop 3 cap (tong quan / theo chu de / AI insights). Moi chi so tinh tu du lieu that trong D1; khong co so gia lap.
// Chi so nao khong co cau hoi phu hop -> null ("chua co du lieu"), khong doan.
import { HttpError } from "./http.js";
import { TOPICS, TOPIC_INFO, FIELDS, CHOICE_TYPES, METRICS, dayToTs, searchNorm } from "./questions.js";
import { MIN_GROUP } from "./survey.js";
import { surveyMetrics, personIndex, DEPT_Q } from "./metrics.js";

export const MAX_SURVEYS = 40, MAX_RESPONSES = 8000;
const r2 = (x) => Math.round(x * 100) / 100;
const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const nrm = (t) => searchNorm(t);
const vnMonth = (ts) => new Date((ts + 7 * 3600) * 1000).toISOString().slice(0, 7);

const SEV = { cao: 0, trung_binh: 1, thap: 2 };
const RISK_TEXT = { cao: "cao", trung_binh: "trung bình", thap: "thấp" };
// Trong cung muc nghiem trong: "nguy co" truoc "van de", "lam ngay" truoc "dai han"
const KIND_RANK = { "nguy cơ": 0, "vấn đề": 1, "làm ngay": 0, "dài hạn": 1 };

// AI insights: KHONG cat bot. Chia theo chu de cua khao sat; "Tat ca" = ghep du cac nhom (moi nhom giong het khi loc rieng chu de do).
// Thu tu co dinh: trong nhom Cao > Trung binh > Thap (> khong co muc), roi theo loai, roi khao sat moi hon, roi thu tu AI viet.
// Nhom co nhieu muc "Cao" dung truoc, roi nhom nhieu muc hon, roi theo ten.
export function groupByTopic(list) {
  const cmp = (a, b) => (SEV[a.severity] ?? 3) - (SEV[b.severity] ?? 3) || (KIND_RANK[a.kind] ?? 0) - (KIND_RANK[b.kind] ?? 0)
    || b.created - a.created || String(a.code || "").localeCompare(String(b.code || "")) || a.i - b.i;
  const by = new Map();
  for (const it of list) { if (!by.has(it.topic)) by.set(it.topic, []); by.get(it.topic).push(it); }
  return [...by].map(([topic, items]) => ({
    topic, label: TOPICS[topic] || TOPICS.khac, n: items.length, high: items.filter(x => x.severity === "cao").length,
    items: items.sort(cmp).map(({ created, i, topic: _t, ...x }) => x),
  })).sort((a, b) => b.high - a.high || b.n - a.n || a.label.localeCompare(b.label, "vi"));
}

export async function buildDashboard(db, user, p) {
  const field = FIELDS[p.get("field")] ? p.get("field") : "", topic = TOPICS[p.get("topic")] ? p.get("topic") : "";
  const code = nrm(p.get("code") || ""), dept = String(p.get("dept") || "").trim(), audience = String(p.get("audience") || "").trim();
  const fromD = p.get("from") || null, toD = p.get("to") || null;
  const from = dayToTs(fromD, "Từ ngày"), toS = dayToTs(toD, "Đến ngày"), to = toS === null ? null : toS + 86400;
  if (from !== null && to !== null && from >= to) throw new HttpError(400, "“Từ ngày” phải trước hoặc bằng “đến ngày”.");

  // Pham vi: HR va admin xem tong quan TOAN BO khao sat (giong nhau); nguoi dung thuong chi thay khao sat cua minh.
  // Ban nhap khong co du lieu nen bo qua.
  const where = ["s.status <> 'draft'"], args = [];
  if (!user.is_hr) { where.push("s.owner_id = ?"); args.push(user.id); }
  if (topic) { where.push("s.topic = ?"); args.push(topic); }
  else if (field) { const ts = FIELDS[field].topics; where.push(`s.topic IN (${ts.map(() => "?").join(",") || "''"})`); args.push(...ts); }
  if (audience) { where.push("s.audience = ?"); args.push(audience); }
  const { results: all } = await db.prepare(
    `SELECT s.id, s.code, s.title, s.topic, s.status, s.audience, s.department, s.invited, s.questions, s.root_id, s.published_at, s.created, s.owner_id,
            (SELECT u.name FROM users u WHERE u.id = s.owner_id) AS owner_name
     FROM surveys s WHERE ${where.join(" AND ")} ORDER BY s.created DESC`).bind(...args).all();
  let surveys = all.filter(s => !code || nrm(`${s.code || ""} ${s.title}`).includes(code));
  const matched = surveys.length;
  surveys = surveys.slice(0, MAX_SURVEYS).map(s => ({ ...s, questions: JSON.parse(s.questions) }));

  // Tuy chon cho bo loc (tu chinh du lieu dang co)
  const options = { departments: new Set(), audiences: new Set(all.map(s => s.audience).filter(Boolean)) };

  // Phan hoi, loc theo thoi gian tai SQL
  const byS = new Map(surveys.map(s => [s.id, []]));
  let truncated = matched > MAX_SURVEYS;
  if (surveys.length) {
    const ids = surveys.map(s => s.id);
    const { results } = await db.prepare(
      `SELECT survey_id, user_id, answers, created FROM responses WHERE survey_id IN (${ids.map(() => "?").join(",")}) AND created >= ? AND created < ? ORDER BY id LIMIT ?`)
      .bind(...ids, from ?? 0, to ?? 4e9, MAX_RESPONSES + 1).all();
    if (results.length > MAX_RESPONSES) { truncated = true; results.length = MAX_RESPONSES; }
    for (const r of results) byS.get(r.survey_id).push({ a: JSON.parse(r.answers), at: r.created, u: r.user_id < 0 ? `g${r.survey_id}:${r.user_id}` : `u${r.user_id}` });
  }

  const rows = [], deptAgg = new Map(), monthAgg = new Map(), topicAgg = new Map(), metricAgg = new Map(), people = new Set();
  const aiScopeIds = new Set();
  let nAll = 0, invitedSum = 0, invitedN = 0, invitedSurveys = 0;
  const acc = { sat: [], satRate: [], eng: [], turn: [], comp: [] }; // (gia tri, trong so n)
  const w = (arr, v, n) => { if (v !== null && v !== undefined) arr.push([v, n]); };
  const wavg = (arr) => (arr.length ? arr.reduce((s, [v, n]) => s + v * n, 0) / arr.reduce((s, [, n]) => s + n, 0) : null);

  for (const s of surveys) {
    const deptQ = s.questions.find(q => (q.metric === "demo" || !q.metric) && CHOICE_TYPES.includes(q.type) && q.type !== "multiple_choice" && DEPT_Q.test(nrm(q.question)));
    for (const o of deptQ?.options || []) options.departments.add(o);
    if (s.department) options.departments.add(s.department);
    let list = byS.get(s.id);
    if (dept) {
      if (deptQ) list = list.filter(r => r.a[deptQ.id] === dept);
      else if (nrm(s.department || "") !== nrm(dept)) list = [];
    }
    if ((!dept && from === null && to === null) || list.length) aiScopeIds.add(s.id);
    const resp = list.map(r => r.a);
    const m = surveyMetrics(s.questions, resp);
    for (const r of list) people.add(r.u);
    for (const [k, v] of Object.entries(m.by_metric)) if (v.mean5 !== null) { const t = metricAgg.get(k) || []; t.push([v.mean5, m.n]); metricAgg.set(k, t); }
    const info = TOPIC_INFO[s.topic] || TOPIC_INFO.khac;
    rows.push({ id: s.id, code: s.code, title: s.title, topic: s.topic, topic_label: TOPICS[s.topic] || TOPICS.khac, field_label: info?.field_label || "",
      owner_name: s.owner_name || "", mine: s.owner_id === user.id, can_open: s.owner_id === user.id || !!user.is_admin,
      status: s.status, n: m.n, invited: s.invited, rate: s.invited ? Math.min(100, Math.round(100 * m.n / s.invited)) : null,
      index: m.index, sat: m.sat?.mean5 ?? null, eng: m.eng?.mean5 ?? null, turnover: m.turnover?.rate ?? null });
    nAll += m.n;
    if (s.invited) { invitedSum += s.invited; invitedN += Math.min(m.n, s.invited); invitedSurveys++; }
    w(acc.sat, m.sat?.mean5, m.n); w(acc.satRate, m.sat?.rate, m.n); w(acc.eng, m.eng?.mean5, m.n);
    w(acc.turn, m.turnover?.rate, m.n); w(acc.comp, m.completion, m.n);

    const t = topicAgg.get(s.topic) || { topic: s.topic, label: TOPICS[s.topic] || TOPICS.khac, code: info?.code || "", surveys: 0, n: 0, idx: [], sat: [], eng: [], turn: [] };
    t.surveys++; t.n += m.n; w(t.idx, m.index, m.n); w(t.sat, m.sat?.mean5, m.n); w(t.eng, m.eng?.mean5, m.n); w(t.turn, m.turnover?.rate, m.n);
    topicAgg.set(s.topic, t);

    for (const r of list) {
      const pi = personIndex(s.questions, r.a);
      if (pi === null) continue;
      const mo = vnMonth(r.at);
      const ma = monthAgg.get(mo) || []; ma.push(pi); monthAgg.set(mo, ma);
      if (deptQ && r.a[deptQ.id]) { const d = deptAgg.get(r.a[deptQ.id]) || []; d.push(pi); deptAgg.set(r.a[deptQ.id], d); }
    }
  }

  const active = surveys.filter(s => s.status === "published").length;
  const lvl1 = {
    surveys: matched, active, responses: nAll, participants: people.size,
    completion: wavg(acc.comp) === null ? null : Math.round(wavg(acc.comp)),
    satisfaction: wavg(acc.sat) === null ? null : { mean5: r2(wavg(acc.sat)), rate: wavg(acc.satRate) === null ? null : Math.round(wavg(acc.satRate)) },
    engagement: wavg(acc.eng) === null ? null : { mean5: r2(wavg(acc.eng)) },
    turnover: wavg(acc.turn) === null ? null : { rate: Math.round(wavg(acc.turn)) },
    response_rate: invitedSum ? { rate: Math.min(100, Math.round(100 * invitedN / invitedSum)), surveys: invitedSurveys, of: surveys.length } : null,
  };
  const lvl2 = {
    by_topic: [...topicAgg.values()].map(t => ({ topic: t.topic, label: t.label, code: t.code, surveys: t.surveys, n: t.n,
      index: wavg(t.idx) === null ? null : r2(wavg(t.idx)), sat: wavg(t.sat) === null ? null : r2(wavg(t.sat)),
      eng: wavg(t.eng) === null ? null : r2(wavg(t.eng)), turnover: wavg(t.turn) === null ? null : Math.round(wavg(t.turn)) }))
      .sort((a, b) => (b.n - a.n)),
    by_dept: [...deptAgg.entries()].map(([name, v]) => ({ name, n: v.length, enough: v.length >= MIN_GROUP, index: v.length >= MIN_GROUP ? r2(avg(v)) : null }))
      .sort((a, b) => b.n - a.n),
    by_metric: [...metricAgg.entries()].map(([k, v]) => ({ metric: k, label: METRICS[k], mean5: r2(wavg(v)), surveys: v.length })).sort((a, b) => b.mean5 - a.mean5),
    trend: [...monthAgg.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([month, v]) => ({ month, n: v.length, index: r2(avg(v)) })),
  };

  // Cap 3: ket qua AI da luu cua cac khao sat trong pham vi (khong goi lai AI)
  const aiScopeSurveys = surveys.filter(s => aiScopeIds.has(s.id));
  const aiIds = aiScopeSurveys.map(s => s.id);
  const ai = { surveys_with_analysis: 0, surveys_total: aiScopeSurveys.length,
    scope_note: (dept || from !== null || to !== null)
      ? "Bộ lọc phòng ban/thời gian chỉ chọn các khảo sát có phản hồi phù hợp; mức nguy cơ AI vẫn là kết luận cấp toàn khảo sát, không phải kết luận riêng cho phòng ban hoặc khoảng thời gian."
      : "",
    surveys_without_analysis: 0, surveys_without_risk: 0,
    risk: { cao: 0, trung_binh: 0, thap: 0, khong_ro: 0, high_risk_surveys: [] },
    issues: [], leave: [], positives: [], actions: [] };
  if (aiIds.length) {
    const { results } = await db.prepare(`SELECT survey_id, data FROM analyses WHERE survey_id IN (${aiIds.map(() => "?").join(",")})`).bind(...aiIds).all();
    const sv = new Map(aiScopeSurveys.map(s => [s.id, s]));
    for (const r of results) {
      let a; try { a = JSON.parse(r.data); } catch { continue; }
      const s = sv.get(r.survey_id), sm = a?.summary;
      if (!s || !sm) continue;
      ai.surveys_with_analysis++;
      const base = { code: s.code, survey: s.title, topic: TOPICS[s.topic] ? s.topic : "khac", created: s.created || 0 };
      const add = (list, it, i, extra = {}) => { if (it?.text) list.push({ text: String(it.text).slice(0, 300), severity: null, ...base, i, ...extra }); };
      const sevOf = (it) => (SEV[it?.severity] !== undefined ? it.severity : null);
      (sm.issues || []).forEach((it, i) => {
        add(ai.issues, it, i, { severity: sevOf(it) });
        if (s.topic === "nghi_viec") add(ai.leave, it, i, { severity: sevOf(it), kind: "vấn đề" });
      });
      // Ghi nhan ca 4 muc; khong_ro khac voi chua phan tich va khong co truong danh gia.
      const rr = sm.retention_risk;
      if (rr && ["cao", "trung_binh", "thap", "khong_ro"].includes(rr.level)) {
        ai.risk[rr.level]++;
        if (rr.level === "cao") {
          ai.risk.high_risk_surveys.push({
            id: s.id, code: s.code, survey: s.title,
            reason: String(rr.reason || "").trim(),
            evidence: Array.isArray(rr.evidence) ? rr.evidence.filter(x => typeof x === "string").slice(0, 12) : [],
            created: s.created || 0,
          });
        }
        if (rr.level !== "khong_ro") {
          add(ai.leave, { text: String(rr.reason || "").trim() || `Nguy cơ nghỉ việc ở mức ${RISK_TEXT[rr.level]}.` }, -1, { severity: rr.level, kind: "nguy cơ" });
        }
      } else {
        ai.surveys_without_risk++;
      }
      (sm.positives || []).forEach((it, i) => add(ai.positives, it, i));
      (sm.quick_actions || []).forEach((it, i) => add(ai.actions, it, i, { kind: "làm ngay" }));
      (sm.recommendations || []).forEach((it, i) => add(ai.actions, it, i, { kind: "dài hạn" }));
    }
  }
  ai.surveys_without_analysis = Math.max(0, ai.surveys_total - ai.surveys_with_analysis);
  ai.risk.high_risk_surveys.sort((a, b) => b.created - a.created);
  for (const k of ["issues", "leave", "positives", "actions"]) ai[k] = groupByTopic(ai[k]);

  return {
    filters: { field, topic, code: p.get("code") || "", dept, audience, from: fromD, to: toD },
    options: { departments: [...options.departments].sort(), audiences: [...options.audiences].sort() },
    truncated, limits: { surveys: MAX_SURVEYS, responses: MAX_RESPONSES, min_group: MIN_GROUP },
    level1: lvl1, level2: lvl2, level3: ai, surveys: rows,
    defs: {
      completion: "Trung bình tỷ lệ câu hỏi mà mỗi người đã trả lời.",
      satisfaction: "Các câu thang điểm/sao/NPS gắn nhãn “Hài lòng” (hoặc có chữ “hài lòng” khi chưa gắn nhãn), thang 5; tỷ lệ hài lòng = % trả lời 4-5.",
      engagement: "Các câu thang điểm/sao/NPS về gắn kết, gắn bó, tự hào, thuộc về, giới thiệu (quy về thang 5).",
      turnover: "Câu hỏi về ý định nghỉ việc: % chọn “Có/Đang tìm việc…” (câu chọn) hoặc % chấm 4-5 (câu thang điểm).",
      response_rate: "Số người trả lời / số người được mời (chỉ tính khảo sát có nhập số người được mời).",
      index: "Điểm trung bình mọi câu thang điểm, sao, NPS của khảo sát, quy về thang 5 (câu đảo chiều đã được đảo điểm).",
      participants: "Số người khác nhau: tài khoản được tính 1 lần dù trả lời nhiều khảo sát; khách không đăng nhập tính theo từng khảo sát (không thể nhận ra là cùng một người).",
      labels: "Chỉ số lấy theo nhãn do người tạo hoặc AI gắn cho câu hỏi; câu chưa gắn nhãn được nhận diện tự động theo từ khóa.",
    },
  };
}