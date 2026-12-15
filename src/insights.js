// So sanh cac ky khao sat (cac phien ban cung mot khao sat) + HR chinh sua ket qua phan tich AI.
import { NUMERIC_TYPES, searchNorm } from "./questions.js";
import { computeStats } from "./survey.js";

const str = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const r2 = (x) => Math.round(x * 100) / 100;
const SEVERITY = ["cao", "trung_binh", "thap"];
const RISK = ["cao", "trung_binh", "thap", "khong_ro"];
const SENTIMENT = ["tich_cuc", "tieu_cuc", "trung_lap"];
const LISTS = ["highlights", "issues", "positives", "notable", "recommendations", "quick_actions"];
const MAX_ITEMS = 12;

// Diem quy ve thang 5: thang/sao giu nguyen, NPS 0-10 -> 1-5
export const to5 = (type, mean) => (mean === null || mean === undefined ? null : r2(type === "nps" ? 1 + mean * 0.4 : mean));

// Tom tat so lieu cua mot ky (mot phien ban khao sat) de so sanh
export function roundSummary(version, questions, responses) {
  const stats = computeStats(questions, responses);
  const items = stats.filter(st => NUMERIC_TYPES.includes(st.type) && st.mean !== null && st.answered > 0)
    .map(st => ({ key: searchNorm(st.question), question: st.question, type: st.type, n: st.answered, mean5: to5(st.type, st.mean),
      ...(st.type === "nps" ? { nps: st.nps } : {}) }));
  const index = items.length ? r2(items.reduce((s, x) => s + x.mean5, 0) / items.length) : null;
  const nps = items.find(x => x.type === "nps")?.nps ?? null;
  return { ...version, n: responses.length, index, nps, items };
}

// ------------------------------------------------ HR chinh sua ket qua AI ----
// Chi cho sua LOI VIET (tom tat, nhan dinh, ten/mo ta/cam xuc chu de); khong cho sua con so, so nguoi, trich dan.
export function applyAnalysisEdit(analysis, edit, who) {
  const a = JSON.parse(JSON.stringify(analysis));
  const e = edit && typeof edit === "object" ? edit : {};

  const themeEdits = e.themes && typeof e.themes === "object" ? e.themes : {};
  const removed = new Set();
  for (const st of a.stats || []) {
    if (!Array.isArray(st.themes)) continue;
    st.themes = st.themes.filter(t => {
      const ed = themeEdits[t.code];
      if (ed?.deleted === true) { removed.add(t.code); return false; }
      if (ed && typeof ed === "object") {
        const name = str(ed.name, 80); if (name) t.name = name;
        if ("description" in ed) t.description = str(ed.description, 300);
        if (SENTIMENT.includes(ed.sentiment)) t.sentiment = ed.sentiment;
      }
      return true;
    });
  }
  const valid = new Map([...(a.stats || []).map(st => st.id), ...(a.sections || []).map(s => s.id),
    ...(a.stats || []).flatMap(st => (st.themes || []).map(t => t.code)),
    ...(a.stats || []).filter(st => st.serious).map(st => st.serious.code)].map(c => [String(c).toLowerCase(), c]));
  const ev = (list) => [...new Set((Array.isArray(list) ? list : []).map(c => valid.get(String(c).trim().toLowerCase())).filter(Boolean))];

  a.summary = a.summary || {};
  const s = a.summary, es = e.summary && typeof e.summary === "object" ? e.summary : {};
  if (typeof es.summary === "string") { if (es.summary.trim() !== String(s.summary || "").trim()) delete s.summary_unverified; s.summary = str(es.summary, 2000); }
  if (typeof es.limitations === "string") s.limitations = str(es.limitations, 1000);
  for (const key of LISTS) {
    if (!Array.isArray(es[key])) { if (Array.isArray(s[key])) s[key] = s[key].map(it => ({ ...it, evidence: ev(it.evidence) })); continue; }
    s[key] = es[key].slice(0, MAX_ITEMS).map(it => {
      const text = str(it?.text, 600);
      if (!text) return null;
      const out = { text, evidence: ev(it.evidence) };
      if (key === "issues") out.severity = SEVERITY.includes(it.severity) ? it.severity : "trung_binh";
      return out;
    }).filter(Boolean);
  }
  if (Array.isArray(s.issues)) s.issues.sort((x, y) => SEVERITY.indexOf(x.severity) - SEVERITY.indexOf(y.severity));
  if (s.retention_risk && es.retention_risk && typeof es.retention_risk === "object") {
    if (RISK.includes(es.retention_risk.level)) s.retention_risk.level = es.retention_risk.level;
    if (typeof es.retention_risk.reason === "string") s.retention_risk.reason = str(es.retention_risk.reason, 600);
  }
  if (s.retention_risk) s.retention_risk.evidence = ev(s.retention_risk.evidence);
  a.edited = { by: str(who, 100), at: Math.floor(Date.now() / 1000) };
  return a;
}