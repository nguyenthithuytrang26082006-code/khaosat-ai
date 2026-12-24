// Ban chuyen huong cho dia chi cu (scripts/chuyen-huong): giu nguyen duong dan + tham so
import assert from "node:assert/strict";
import * as mod from "../scripts/chuyen-huong/dist/_worker.js";
const worker = mod.default;

const go = async (url, method = "GET") => worker.fetch(new Request(url, { method, ...(method === "POST" ? { body: "{}" } : {}) }));
assert.deepEqual(Object.keys(mod), ["default"], "chỉ export default (Cloudflare coi mỗi export là một entrypoint)");
let r = await go("https://khaosat-ai-490.pages.dev/s/dfdca304db?ref=qr");
assert.equal(r.status, 301); assert.equal(r.headers.get("location"), "https://fptsurvey.pages.dev/s/dfdca304db?ref=qr");
r = await go("https://khaosat-ai-490.pages.dev/");
assert.equal(r.headers.get("location"), "https://fptsurvey.pages.dev/");
r = await go("https://khaosat-ai-490.pages.dev/results?id=abc&tab=2");
assert.equal(r.headers.get("location"), "https://fptsurvey.pages.dev/results?id=abc&tab=2");
r = await go("https://khaosat-ai-490.pages.dev/api/public/surveys/abc/responses", "POST");
assert.equal(r.status, 308, "POST giữ nguyên phương thức"); assert.equal(r.headers.get("location"), "https://fptsurvey.pages.dev/api/public/surveys/abc/responses");
console.log("  ✓ địa chỉ cũ chuyển sang fptsurvey.pages.dev, giữ nguyên đường dẫn và tham số (GET 301, POST 308)");
console.log("Kiểm thử chuyển hướng địa chỉ cũ đều đạt.");
