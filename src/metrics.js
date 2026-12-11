// Chi so HR tinh tu cau tra loi. Uu tien NHAN do nguoi tao/AI gan cho tung cau (question.metric);
// cau chua co nhan moi tu nhan dang theo noi dung (tu khoa). Cau "dao chieu" (phat bieu tieu cuc) duoc dao diem truoc khi tinh.
import { NUMERIC_TYPES, CHOICE_TYPES, METRICS, searchNorm } from "./questions.js";

const r2 = (x) => Math.round(x * 100) / 100;
const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const nrm = (t) => searchNorm(t);

const TURNOVER = /(nghi viec|roi (cong ty|to chuc|doanh nghiep)|tim viec|chuyen viec|thoi viec|bo viec)/;
const STAY = /(gan bo|o lai|tiep tuc lam|lau dai)/;
const SAT = /hai long/;
const ENG = /(gan ket|gan bo|tu hao|thuoc ve|nhiet huyet|dong luc|gioi thieu|dong hanh|tan tam)/;
export const DEPT_Q = /(phong ban|bo phan|khoi|phong)/;

// Nhan tu nhan dang theo noi dung (khi nguoi tao chua gan nhan)
export function autoMetric(q) {
  const t = nrm(q.question || "");
  if (TURNOVER.test(t) && !STAY.test(t)) return "turnover";
  if (SAT.test(t)) return "sat";
  if (ENG.test(t)) return "eng";
  return "none";
}
export const metricOf = (q) => (METRICS[q.metric] ? q.metric : autoMetric(q));

// "Co / Dang tim viec / Du dinh..." (khong tinh "Khong", "Chua chac")
const YES_OPT = /^(co\b|dang\b|chac chan|du dinh|se\b|thuong xuyen|rat co)/;
export const isYes = (o) => { const t = nrm(o); return YES_OPT.test(t) && !/khong|chua/.test(t); };
const isNo = (o) => /^khong\b/.test(nrm(o));

// Gia tri thang 5 (da dao chieu neu la cau dao chieu); null neu khong phai cau cho diem
export function score5(q, v) {
  if (!NUMERIC_TYPES.includes(q.type) || !Number.isFinite(v)) return null;
  const x = q.type === "nps" ? 1 + v * 0.4 : v;
  return q.reverse ? 6 - x : x;
}

// Chu ky thang do cua mot chi so: dung de biet hai khao sat co so sanh duoc khong
export const signature = (qs) => qs.map(q => `${nrm(q.question)}|${q.type}|${q.reverse ? 1 : 0}`).sort().join("§");

/** Chi so cua mot khao sat. responses: mang { [qid]: value } */
export function surveyMetrics(questions, responses) {
  const per = {};            // metric -> { means:[], rates:[], qs:[] }
  const out = { n: responses.length, index: null, completion: null, sat: null, eng: null, turnover: null, by_metric: {}, sig: {} };
  const items = [];
  for (const q of questions) {
    const m = metricOf(q);
    const vals = [];
    if (NUMERIC_TYPES.includes(q.type)) {
      for (const r of responses) { const x = score5(q, Number(r[q.id])); if (r[q.id] !== undefined && x !== null) vals.push(x); }
      if (vals.length) items.push(avg(vals));
    }
    if (m === "none" || m === "demo") continue;
    const slot = per[m] || (per[m] = { means: [], rates: [], qs: [] });
    if (NUMERIC_TYPES.includes(q.type) && vals.length) {
      slot.means.push(avg(vals));
      slot.rates.push(vals.filter(x => x >= 4).length / vals.length);   // sat: % chấm 4-5; turnover (thang): % co y dinh
      slot.qs.push(q);
    } else if (m === "turnover" && CHOICE_TYPES.includes(q.type) && q.type !== "multiple_choice") {
      const a = responses.map(r => r[q.id]).filter(v => typeof v === "string");
      if (a.length) { slot.rates.push(a.filter(q.reverse ? isNo : isYes).length / a.length); slot.qs.push(q); }
    }
  }
  if (items.length) out.index = r2(avg(items));
  for (const [m, s] of Object.entries(per)) {
    if (!s.qs.length) continue;
    out.by_metric[m] = { mean5: s.means.length ? r2(avg(s.means)) : null, rate: Math.round(100 * avg(s.rates)), questions: s.qs.length };
    out.sig[m] = signature(s.qs);
  }
  if (out.by_metric.sat?.mean5 != null) out.sat = { mean5: out.by_metric.sat.mean5, rate: out.by_metric.sat.rate };
  if (out.by_metric.eng?.mean5 != null) out.eng = { mean5: out.by_metric.eng.mean5 };
  if (out.by_metric.turnover) out.turnover = { rate: out.by_metric.turnover.rate };
  const total = questions.length;
  if (total && responses.length) out.completion = Math.round(100 * avg(responses.map(r => Object.keys(r).length / total)));
  return out;
}

// Diem trung binh (thang 5, da dao chieu) cua mot nguoi tren cac cau cho diem
export function personIndex(questions, r) {
  const v = [];
  for (const q of questions) { const x = score5(q, Number(r[q.id])); if (r[q.id] !== undefined && x !== null) v.push(x); }
  return v.length ? avg(v) : null;
}