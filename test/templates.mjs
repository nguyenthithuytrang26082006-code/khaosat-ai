import assert from "node:assert/strict";
import { TEMPLATES } from "../src/templates.js";
import { TOPICS } from "../src/questions.js";
const keys = ["yeu_to_gan_ket","dong_luc","ghi_nhan","gan_ket_quan_ly","nguy_co_nghi_viec","nguyen_nhan_nghi","yeu_to_giu_chan","phong_van_giu_chan","cam_ket_to_chuc","tin_tuong_to_chuc"];
assert.equal(Object.keys(TEMPLATES).length, 30);
for (const k of keys) {
  const t = TEMPLATES[k];
  assert.ok(t, k);
  assert.ok(TOPICS[t.topic], k);
  assert.equal(t.count, t.questions.length);
  assert.ok(t.count >= 8 && t.count <= 15);
  assert.ok(t.minutes > 0);
  assert.equal(new Set(t.questions.map(q => q.id)).size, t.count);
  for (const q of t.questions) {
    assert.ok(q.question && q.type);
    if (q.type.includes("choice")) assert.ok(q.options.length);
    if (q.type === "scale") assert.equal(q.scale.length, 2);
  }
}
console.log("Template data tests passed.");
