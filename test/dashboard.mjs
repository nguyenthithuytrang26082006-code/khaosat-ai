import assert from "node:assert/strict";
import { buildDashboard } from "../src/dashboard.js";

const surveys = [
  { id: "aaaaaaaaaa", code: "HR-001", title: "Nguy cơ cao", topic: "nghi_viec", status: "published", audience: "Toàn công ty", department: "", invited: 10, questions: "[]", root_id: "aaaaaaaaaa", published_at: 1, created: 4 },
  { id: "bbbbbbbbbb", code: "HR-002", title: "Không rõ", topic: "nghi_viec", status: "published", audience: "Toàn công ty", department: "", invited: 10, questions: "[]", root_id: "bbbbbbbbbb", published_at: 1, created: 3 },
  { id: "cccccccccc", code: "HR-003", title: "Không có trường nguy cơ", topic: "nghi_viec", status: "published", audience: "Toàn công ty", department: "", invited: 10, questions: "[]", root_id: "cccccccccc", published_at: 1, created: 2 },
  { id: "dddddddddd", code: "HR-004", title: "Chưa phân tích", topic: "nghi_viec", status: "published", audience: "Toàn công ty", department: "", invited: 10, questions: "[]", root_id: "dddddddddd", published_at: 1, created: 1 },
];
const analyses = [
  { survey_id: "aaaaaaaaaa", data: JSON.stringify({ summary: { retention_risk: { level: "cao", reason: "Nhiều dấu hiệu rời đi", evidence: ["q3"] } } }) },
  { survey_id: "bbbbbbbbbb", data: JSON.stringify({ summary: { retention_risk: { level: "khong_ro", reason: "Thiếu dữ liệu", evidence: [] } } }) },
  { survey_id: "cccccccccc", data: JSON.stringify({ summary: { summary: "Không có trường retention risk." } }) },
];
const db = {
  prepare(sql) {
    return { bind(...args) { return { async all() {
      if (/FROM surveys s WHERE/.test(sql)) return { results: surveys };
      if (/FROM responses WHERE/.test(sql)) return { results: [] };
      if (/FROM analyses WHERE/.test(sql)) return { results: analyses.filter(a => args.includes(a.survey_id)) };
      throw new Error("SQL chưa được mock: " + sql);
    } }; } };
  },
};
const out = await buildDashboard(db, { is_admin: true, id: 1 }, new URLSearchParams());
const ai = out.level3;
assert.equal(ai.surveys_with_analysis, 3);
assert.equal(ai.surveys_without_analysis, 1);
assert.equal(ai.surveys_without_risk, 1);
assert.equal(ai.risk.cao, 1);
assert.equal(ai.risk.khong_ro, 1);
assert.equal(ai.risk.trung_binh, 0);
assert.equal(ai.risk.thap, 0);
assert.equal(ai.risk.high_risk_surveys.length, 1);
assert.equal(ai.risk.high_risk_surveys[0].id, "aaaaaaaaaa");
console.log("dashboard: OK");
