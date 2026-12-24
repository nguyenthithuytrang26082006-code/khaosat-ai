// Goi LLM (Groq / Gemini) voi structured output + dieu tiet theo gioi han toc do.
// Trang thai gioi han luu trong D1 (bang kv) vi moi request co the chay o isolate khac nhau.
import { vnDay } from "./http.js";

export const PROVIDERS = { groq: "Groq", gemini: "Gemini" };
const UA = "survey-app/1.0"; // Cloudflare (truoc Groq) chan UA mac dinh cua mot so thu vien (loi 1010)

export class LLMError extends Error {}

export class RateLimited extends LLMError {
  constructor(name, detail, wait) {
    const daily = /per day|\(RPD\)|\(TPD\)|daily/i.test(detail);
    super(daily
      ? `${name}: đã hết hạn mức trong ngày của model này. Hãy chọn model khác (mỗi model có hạn mức riêng) hoặc thử lại sau ${fmtSeconds(wait)}. Chi tiết: ${detail.slice(0, 200)}`
      : `${name}: vượt giới hạn tốc độ. Chi tiết: ${detail.slice(0, 200)}`);
    this.wait = wait;
    this.daily = daily;
  }
}

// Yeu cau qua lon so voi tran token cua mot lan goi (khong goi API, hoac Groq bao 413)
export class TooLarge extends LLMError {}
// Model viet cham tran token nen bi cat ngang (JSON dang do)
export class Truncated extends LLMError {}
// Nha cung cap tam thoi khong phuc vu duoc: qua tai (503), loi may chu (500/502/504), treo / mat ket noi
export class Unavailable extends LLMError {}
// Loi cau hinh cua mot model: khoa sai / bi thu hoi (401, 400 "API key not valid"), project khong duoc dung (403),
// model khong con (404). Thu lai khong co ich -> chuyen ngay sang model sau.
export class Misconfigured extends LLMError {}
// Gemini tu choi vi tri cua may goi toi (400 "User location is not supported"): Google xet vi tri trung tam du lieu Cloudflare
// dang chay code (vd. Hong Kong), khong phai vi tri nguoi dung. Chi anh huong nguoi dung vao qua khu vuc do.
export class RegionBlocked extends LLMError {}

// Bao cho trinh duyet: "hay cho `wait` giay roi goi lai buoc nay"
// reason: cau hien cho nguoi dung khi khong phai cho gioi han toc do (vd. "Gemini đang quá tải, thử lại lần 2/5")
export class WaitSignal extends Error {
  constructor(wait, label, reason) {
    super("wait");
    this.wait = wait;
    this.label = label;
    this.reason = reason;
  }
}

export function config(env) {
  return {
    defaultProvider: PROVIDERS[env.LLM_PROVIDER] ? env.LLM_PROVIDER : "groq",
    groqUrl: (env.GROQ_URL || "https://api.groq.com/openai/v1").replace(/\/$/, ""),
    geminiUrl: (env.GEMINI_URL || "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, ""),
    models: { groq: env.GROQ_MODEL || "openai/gpt-oss-120b", gemini: env.GEMINI_MODEL || "gemini-3.5-flash-lite" },
    // Model Gemini du phong (han muc rieng): dung khi model chinh qua tai / het han muc, truoc khi chuyen sang Groq
    geminiFallback: env.GEMINI_FALLBACK_MODEL === undefined ? "gemini-3.1-flash-lite" : env.GEMINI_FALLBACK_MODEL,
    keys: { groq: env.GROQ_API_KEY || "", gemini: env.GEMINI_API_KEY || "" },
    // Tran token cho MOT lan goi (phan gui di uoc luong + phan model viet ra), theo tung nha cung cap.
    // Groq goi mien phi: 8.000 token/phut. Gemini Flash Lite mien phi: 250.000 token/phut.
    tokenCap: posInt(env.LLM_TOKEN_CAP) || 8000,
    tokenCaps: { groq: posInt(env.LLM_TOKEN_CAP) || 8000, gemini: posInt(env.GEMINI_TOKEN_CAP) || 30000 },
    // Han muc trong ngay. Groq goi mien phi (gpt-oss-120b): 200.000 token, 100 lan goi.
    // Gemini Flash Lite mien phi: 500 lan goi / ngay / model, khong gioi han token theo ngay.
    daily: {
      groq: { tokens: posInt(env.GROQ_DAILY_TOKENS) || 200000, calls: posInt(env.GROQ_DAILY_CALLS) || 100 },
      gemini: { tokens: posInt(env.GEMINI_DAILY_TOKENS) || null, calls: posInt(env.GEMINI_DAILY_CALLS) || null },
    },
    // Qua tai: cho cac khoang nay (giay) roi thu lai; loi lan thu (so khoang + 1) lien tiep thi chuyen sang model tiep theo
    retryWaits: String(env.LLM_RETRY_WAITS || "5,10,15,20").split(",").map(Number).filter(n => n >= 0),
    downMinutes: posInt(env.LLM_DOWN_MINUTES) || 15,
  };
}

const posInt = (v) => (/^\d+$/.test(String(v ?? "")) && +v > 0 ? +v : null);

// Uoc luong token phia an toan: tieng Viet + JSON do thuc te ~3,4-3,7 ky tu/token; tinh 2,5 ky tu/token de luon du.
export const CHARS_PER_TOKEN = 2.5;
export const estTokens = (text) => Math.ceil(String(text || "").length / CHARS_PER_TOKEN);
export const estRequest = (system, user, schema) => estTokens(system) + estTokens(user) + estTokens(JSON.stringify(strictSchema(schema))) + 40;
// Chi dung toi 95% tran: phong khi noi dung nhieu chu so lam uoc luong lech (thuc te uoc luong cao hon that 5-30%)
export const SAFETY = 0.95;

function fmtSeconds(s) {
  s = Math.round(s || 0);
  return s >= 3600 ? `${Math.floor(s / 3600)} giờ ${Math.floor((s % 3600) / 60)} phút` : `${Math.floor(s / 60)} phút ${s % 60} giây`;
}

// '1m26.4s' / '659ms' / '7.5s' -> so giay, hoac null
export function parseDuration(text) {
  let found = false, total = 0;
  for (const m of String(text || "").matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
    found = true;
    total += parseFloat(m[1]) * { ms: 0.001, s: 1, m: 60, h: 3600 }[m[2]];
  }
  return found ? total : null;
}

function retryAfter(headers, detail) {
  const h = headers?.get("retry-after");
  if (h && !isNaN(parseFloat(h))) return parseFloat(h);
  const m = /try again in ([\dhms.]+)/i.exec(detail || "") || /retry in ([\dhms.]+)/i.exec(detail || "");
  const d = m ? parseDuration(m[1]) : null;
  return d ?? 20;
}

// Bo thong tin tai khoan (ma to chuc Groq...) va loi quang cao khoi loi tra ve truoc khi hien cho nguoi dung
// Chi bo dung cac cum cua Groq ("Need more tokens? Upgrade to Dev Tier…"), khong dung toi loi cua nha cung cap khac.
export function cleanDetail(text) {
  return String(text || "").replace(/\s*in organization `?org_[\w-]+`?/gi, "").replace(/`?org_[\w-]{6,}`?/g, "")
    .replace(/\s*service tier `?[\w-]+`?/gi, "").replace(/\s*Need more tokens\?[\s\S]*$/i, "").replace(/\s*Upgrade to Dev Tier[^.]*\.?/gi, "")
    .replace(/https?:\/\/console\.groq\.com\S*/g, "").trim();
}

async function httpJson(url, { body, headers = {}, name, timeoutMs = 120000 } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method: body !== undefined ? "POST" : "GET",
      headers: { "Content-Type": "application/json", "User-Agent": UA, ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    // Het thoi gian cho / mat ket noi: coi nhu tam thoi khong phuc vu duoc (thu lai, roi chuyen model)
    throw new Unavailable(`Không kết nối được ${name} (${e.name === "TimeoutError" ? "quá thời gian chờ" : e.message}).`);
  }
  let text;
  try { text = await res.text(); } catch (e) { throw new Unavailable(`Không đọc được phản hồi của ${name} (${e.message}).`); }
  let data = null;
  try { data = JSON.parse(text); } catch { /* xu ly ben duoi */ }
  if (!res.ok) {
    const raw = String(data?.error?.message || text).slice(0, 600), detail = cleanDetail(raw).slice(0, 400);
    if (res.status === 429) throw new RateLimited(name, detail, retryAfter(res.headers, raw));
    if (res.status === 413) throw new TooLarge(`Dữ liệu gửi cho AI quá lớn so với giới hạn của gói AI miễn phí (${name} báo lỗi 413).`);
    if ([498, 500, 502, 503, 504].includes(res.status)) throw new Unavailable(`${name} đang quá tải hoặc gặp sự cố (lỗi ${res.status}).`);
    if (/user location is not supported/i.test(raw)) throw new RegionBlocked(`${name} không hỗ trợ khu vực máy chủ đang gọi (lỗi ${res.status}): ${detail.slice(0, 200)}`);
    if ([401, 403, 404].includes(res.status) || (res.status === 400 && /api[ _-]?key/i.test(raw))) {
      throw new Misconfigured(`${name} từ chối (lỗi ${res.status}: ${res.status === 404 ? "model không còn" : "khóa API / quyền truy cập"}): ${detail.slice(0, 200)}`);
    }
    throw new LLMError(`${name} lỗi ${res.status}: ${detail.slice(0, 300)}`);
  }
  if (data === null) throw new LLMError(`${name} trả về dữ liệu không hợp lệ.`);
  return { data, headers: res.headers };
}

// Structured Outputs che do strict cua Groq can additionalProperties=false o moi object
export function strictSchema(schema) {
  if (Array.isArray(schema)) return schema.map(strictSchema);
  if (schema && typeof schema === "object") {
    const out = Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, strictSchema(v)]));
    if (out.type === "object" && out.properties && typeof out.properties === "object") out.additionalProperties = false;
    return out;
  }
  return schema;
}

// Gemini responseSchema dung kieu viet hoa (STRING, OBJECT, ...) va KHONG nhan "additionalProperties"
// (chi Groq can; gui kem thi Gemini tu choi ca yeu cau: loi 400 "Unknown name additionalProperties") -> bo di.
// Ten cac truong trong "properties" giu nguyen (ke ca truong ten "type").
export function toGeminiSchema(schema) {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (!schema || typeof schema !== "object") return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === "additionalProperties") continue;
    if (k === "type" && typeof v === "string") out[k] = v.toUpperCase();
    else if (k === "properties" && v && typeof v === "object") out[k] = Object.fromEntries(Object.entries(v).map(([name, s]) => [name, toGeminiSchema(s)]));
    else if (k === "enum" || k === "required") out[k] = v;
    else out[k] = toGeminiSchema(v);
  }
  return out;
}

async function groqCall(cfg, model, system, user, schema, temperature, effort, maxOut) {
  if (!cfg.keys.groq) throw new LLMError("Chưa có GROQ_API_KEY. Hãy thêm secret GROQ_API_KEY cho dự án Cloudflare Pages.");
  const body = {
    model, temperature,
    messages: [{ role: "system", content: system }, { role: "user", content: user }],
    response_format: { type: "json_schema", json_schema: { name: "result", strict: true, schema: strictSchema(schema) } },
  };
  if (effort && model.startsWith("openai/gpt-oss")) body.reasoning_effort = effort; // giam token "suy nghi"
  if (maxOut) body.max_completion_tokens = maxOut; // tran phan model viet ra (ca phan "suy nghi")
  const headers = { Authorization: `Bearer ${cfg.keys.groq}` };
  let r;
  try {
    r = await httpJson(cfg.groqUrl + "/chat/completions", { body, headers, name: "Groq" });
  } catch (e) {
    // Model khong ho tro json_schema -> dung JSON mode va dua schema vao prompt
    if (e instanceof RateLimited || !String(e.message).includes("lỗi 400")) throw e;
    delete body.reasoning_effort;
    body.response_format = { type: "json_object" };
    body.messages[1].content = user + "\n\nChỉ trả về một đối tượng JSON đúng theo JSON schema sau:\n" + JSON.stringify(schema);
    r = await httpJson(cfg.groqUrl + "/chat/completions", { body, headers, name: "Groq" });
  }
  const choice = r.data.choices?.[0];
  if (!choice) throw new LLMError(`Groq không trả kết quả: ${JSON.stringify(r.data).slice(0, 300)}`);
  return { content: choice.message?.content || "", tokens: r.data.usage?.total_tokens || 0, headers: r.headers,
    truncated: choice.finish_reason === "length", prompt_tokens: r.data.usage?.prompt_tokens || 0 };
}

async function geminiCall(cfg, model, system, user, schema, temperature, effort, maxOut) {
  if (!cfg.keys.gemini) throw new LLMError("Chưa có GEMINI_API_KEY. Hãy thêm secret GEMINI_API_KEY cho dự án Cloudflare Pages.");
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig: { temperature, responseMimeType: "application/json", responseSchema: toGeminiSchema(schema),
      ...(maxOut ? { maxOutputTokens: maxOut } : {}) },
  };
  // Gemini 3.x: giam phan "suy nghi" cho buoc don gian (vd. nhom chu de) de khong an het phan duoc viet ra
  if (effort === "low" && /^gemini-[3-9]/.test(model)) body.generationConfig.thinkingConfig = { thinkingLevel: "low" };
  const url = `${cfg.geminiUrl}/models/${encodeURIComponent(model)}:generateContent`;
  // Flash Lite tra loi trong vai giay; treo qua 60 giay thi coi nhu qua tai (thu lai / chuyen model)
  const call = () => httpJson(url, { body, headers: { "x-goog-api-key": cfg.keys.gemini }, name: "Gemini", timeoutMs: 60000 });
  let r;
  try {
    r = await call();
  } catch (e) {
    // Model khong nhan tham so "suy nghi" -> goi lai khong co tham so nay
    if (!body.generationConfig.thinkingConfig || e instanceof Misconfigured || e instanceof RegionBlocked || !String(e.message).includes("lỗi 400")) throw e;
    delete body.generationConfig.thinkingConfig;
    r = await call();
  }
  const cand = r.data.candidates?.[0];
  if (!cand) throw new LLMError(`Gemini không trả kết quả (có thể bị chặn bởi bộ lọc): ${JSON.stringify(r.data.promptFeedback || "")}`);
  const text = (cand.content?.parts || []).filter(p => !p.thought).map(p => p.text || "").join("");
  if (!text && cand.finishReason === "MAX_TOKENS") throw new Truncated("Gemini viết chạm trần token nên bị cắt ngang.");
  if (!text) throw new LLMError(`Gemini trả về rỗng (finishReason: ${cand.finishReason})`);
  return { content: text, tokens: r.data.usageMetadata?.totalTokenCount || 0, headers: null,
    truncated: cand.finishReason === "MAX_TOKENS", prompt_tokens: r.data.usageMetadata?.promptTokenCount || 0 };
}

const CALLS = { groq: groqCall, gemini: geminiCall };
const llmLabel = (llm) => (llm.provider === "gemini" ? `Gemini (${llm.model.replace(/^gemini-/, "")})` : PROVIDERS[llm.provider]);

// ---------------------------------------------------------- dieu tiet ----
async function getRate(db, key) {
  const row = await db.prepare("SELECT value FROM kv WHERE key = ?").bind(key).first();
  return row ? JSON.parse(row.value) : null;
}

async function setRate(db, key, value) {
  await db.prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(key, JSON.stringify(value)).run();
}

function rateFromHeaders(headers) {
  const rem = headers?.get("x-ratelimit-remaining-tokens");
  if (!rem || !/^\d+$/.test(rem)) return null;
  const now = Date.now() / 1000;
  const limit = headers.get("x-ratelimit-limit-tokens");
  const reqRem = headers.get("x-ratelimit-remaining-requests"), reqLimit = headers.get("x-ratelimit-limit-requests");
  return {
    remaining: parseInt(rem, 10), at: now,
    reset_at: now + (parseDuration(headers.get("x-ratelimit-reset-tokens")) || 0),
    limit: limit && /^\d+$/.test(limit) ? parseInt(limit, 10) : null,
    // Groq: so lan goi con lai trong ngay (RPD) cua ca khoa API
    req_remaining: reqRem && /^\d+$/.test(reqRem) ? parseInt(reqRem, 10) : null,
    req_limit: reqLimit && /^\d+$/.test(reqLimit) ? parseInt(reqLimit, 10) : null,
    req_reset_at: now + (parseDuration(headers.get("x-ratelimit-reset-requests")) || 0),
  };
}

// So giay can cho de han muc token (hoi dan theo thoi gian) du cho request sap gui
export function neededWait(st, need, now = Date.now() / 1000) {
  if (!st) return 0;
  const fullWait = st.reset_at - now;
  if (fullWait <= 0) return 0;
  const rate = st.limit ? st.limit / 60 : null; // token hoi lai moi giay
  const have = st.remaining + (rate ? rate * (now - st.at) : 0);
  if (have >= need) return 0;
  return (rate ? Math.min(fullWait, (need - have) / rate) : fullWait) + 1;
}

// ---------------------------------------------------- han muc trong ngay ----
// Dem token / so lan goi cua tung model theo ngay (gio VN). Groq tinh theo 24 gio troi, nen day la uoc luong.
const dayKey = (day, llm) => `llmday:${day}:${llm.provider}:${llm.model}`;

async function addDayUsage(db, llm, tokens) {
  const day = vnDay(), key = dayKey(day, llm);
  const cur = (await getRate(db, key)) || { tokens: 0, calls: 0 };
  await setRate(db, key, { tokens: cur.tokens + (tokens || 0), calls: cur.calls + 1 });
  if (Math.random() < 0.05) { // don dep thinh thoang: chi giu 3 ngay gan nhat
    const old = new Date(Date.now() + 7 * 3600e3 - 3 * 86400e3).toISOString().slice(0, 10);
    await db.prepare("DELETE FROM kv WHERE key LIKE 'llmday:%' AND key < ?").bind(`llmday:${old}`).run();
  }
}

// Con lai trong ngay cua model dang dung: { tokens, calls } (null = khong gioi han / khong biet)
export async function dailyLeft(db, cfg, llm) {
  const lim = cfg.daily?.[llm.provider] || {};
  const used = (await getRate(db, dayKey(vnDay(), llm))) || { tokens: 0, calls: 0 };
  const st = await getRate(db, `rate:${llm.provider}:${llm.model}`);
  let calls = lim.calls ? Math.max(0, lim.calls - used.calls) : null;
  // So lieu Groq gui ve la chinh xac nhat (tinh ca cac ung dung khac dung chung khoa) -> lay muc thap hon
  if (st?.req_remaining != null && st.req_reset_at > Date.now() / 1000) calls = calls === null ? st.req_remaining : Math.min(calls, st.req_remaining);
  return { tokens: lim.tokens ? Math.max(0, lim.tokens - used.tokens) : null, calls };
}

// Tran token cua mot lan goi: cau hinh cua nha cung cap (Groq 8.000, Gemini 30.000) hoac gioi han/phut ho bao ve neu thap hon,
// chi dung toi 95% (SAFETY)
export async function tokenCap(db, cfg, llm) {
  const st = await getRate(db, `rate:${llm.provider}:${llm.model}`);
  return Math.floor(Math.min(cfg.tokenCaps?.[llm.provider] || cfg.tokenCap || 8000, st?.limit || Infinity) * SAFETY);
}

// ------------------------------------------------- chuyen model khi loi ----
// Model mac dinh -> chuoi du phong: Gemini chinh -> Gemini du phong -> Groq (chi cac model co khoa API).
// Model chon rieng (khong phai mac dinh) -> chi model do.
export function chainOf(cfg, llm) {
  const isDefault = llm.provider === cfg.defaultProvider && llm.model === cfg.models[llm.provider];
  if (!isDefault) return [llm];
  const list = [llm];
  if (llm.provider === "gemini") {
    if (cfg.geminiFallback && cfg.geminiFallback !== llm.model) list.push({ provider: "gemini", model: cfg.geminiFallback });
    list.push({ provider: "groq", model: cfg.models.groq });
  }
  const ok = list.filter(m => cfg.keys[m.provider]);
  return ok.length ? ok : [llm];
}
const downKey = (m) => `down:${m.provider}:${m.model}`, failKey = (m) => `fail:${m.provider}:${m.model}`;
const nowS = () => Date.now() / 1000;

// Gemini bi chan theo vi tri o mot khu vuc may chu Cloudflare (cfg.rq.colo, vd. "HKG"): luu theo khu vuc, bo qua Gemini
// o khu vuc do GEO_MINUTES phut (nguoi dung vao qua khu vuc khac van dung Gemini). Gia tri giu lai de trang quan tri thong ke.
const GEO_MINUTES = 60;
export const geoKey = (cfg) => `geo:${cfg.rq?.colo || "?"}`;
async function geoBlocked(db, cfg) {
  const g = await getRate(db, geoKey(cfg));
  return !!(g && g.until > nowS());
}

// Ly do phai dung model du phong -> cau bao cho nguoi dung (cfg.rq.note -> header X-AI-Note -> trinh duyet hien thong bao)
const WHY_TEXT = {
  vi_tri: (colo) => `không hỗ trợ khu vực máy chủ đang phục vụ bạn${colo ? ` (${colo})` : ""}`,
  het_han_muc: () => "đã hết hạn mức miễn phí hôm nay",
  qua_tai: () => "đang quá tải",
  loi_cau_hinh: () => "đang lỗi khóa API / quyền truy cập",
};
function noteFallback(cfg, from, to, why) {
  if (!cfg.rq) return;
  const r = (WHY_TEXT[why] || (() => "tạm thời không dùng được"))(cfg.rq.colo);
  cfg.rq.note = `Lần này AI chạy bằng ${PROVIDERS[to.provider]} (dự phòng) vì ${PROVIDERS[from.provider]} ${r}.` +
    (to.provider === "groq" ? " Groq chậm hơn nên có thể phải chờ lâu hơn bình thường (phân tích file lớn có thể mất vài phút)." : "");
}

// Model dang dung duoc: model dau tien trong chuoi chua bi tam bo (qua tai 5 lan / het han muc ngay / bi chan theo vi tri)
export async function activeLlm(ctx, llm) {
  const chain = chainOf(ctx.cfg, llm);
  if (chain.length === 1) return chain[0];
  if (ctx.active && ctx.active.of === llm) return ctx.active.llm;
  const geo = await geoBlocked(ctx.db, ctx.cfg);
  let pick = null, why = null;
  for (const m of chain) {
    if (geo && m.provider === "gemini") { why = why || "vi_tri"; continue; }
    const down = await getRate(ctx.db, downKey(m));
    if (down && down.until > nowS()) { why = why || down.why; continue; }
    const left = await dailyLeft(ctx.db, ctx.cfg, m);
    if (left.calls === 0 || left.tokens === 0) { why = why || "het_han_muc"; continue; }
    pick = m; break;
  }
  if (!pick) throw new LLMError("Hiện cả Gemini và Groq đều đang quá tải hoặc đã hết hạn mức AI trong ngày. Hãy thử lại sau ít phút.");
  // Chi bao khi phai doi nha cung cap (vd. Groq thay Gemini); Gemini du phong cung toc do nen khong can bao
  if (pick.provider !== chain[0].provider) noteFallback(ctx.cfg, chain[0], pick, why);
  ctx.active = { of: llm, llm: pick };
  return pick;
}

// Con lai trong ngay cua ca chuoi model (cong cac model chua bi tam bo); null = khong gioi han
export async function chainLeft(db, cfg, llm) {
  let calls = 0, tokens = 0, any = false;
  const geo = await geoBlocked(db, cfg);
  for (const m of chainOf(cfg, llm)) {
    if (geo && m.provider === "gemini") continue;
    const down = await getRate(db, downKey(m));
    if (down && down.until > nowS()) continue;
    const left = await dailyLeft(db, cfg, m);
    any = true;
    calls = calls === null || left.calls === null ? null : calls + left.calls;
    tokens = tokens === null || left.tokens === null ? null : tokens + left.tokens;
  }
  return any ? { calls, tokens } : { calls: 0, tokens: 0 };
}

// Model loi tam thoi: dem so lan loi lien tiep. Chua du (so khoang cho + 1) lan -> cho roi thu lai;
// du -> tam bo model nay `downMinutes` phut va chuyen sang model tiep theo (trinh duyet goi lai buoc, du lieu duoc chia lai theo tran moi).
async function onUnavailable(ctx, llm, m, e) {
  const chain = chainOf(ctx.cfg, llm), i = chain.findIndex(x => x.provider === m.provider && x.model === m.model);
  const waits = ctx.cfg.retryWaits?.length ? ctx.cfg.retryWaits : [5, 10, 15, 20];
  const cur = await getRate(ctx.db, failKey(m));
  const n = (cur && cur.at > nowS() - 600 ? cur.n : 0) + 1;   // loi cach nhau qua 10 phut thi dem lai tu dau
  const label = llmLabel(m), max = waits.length + 1;
  if (n < max) {
    await setRate(ctx.db, failKey(m), { n, at: nowS() });
    throw new WaitSignal(waits[n - 1], label, `${label} đang quá tải, thử lại lần ${n + 1}/${max}`);
  }
  await ctx.db.prepare("DELETE FROM kv WHERE key = ?").bind(failKey(m)).run();
  const next = chain[i + 1];
  if (!next) throw new LLMError(`${label} đang quá tải hoặc gặp sự cố (đã thử ${max} lần). Hãy thử lại sau ít phút. Chi tiết: ${e.message}`);
  await setRate(ctx.db, downKey(m), { until: nowS() + (ctx.cfg.downMinutes || 15) * 60, why: "qua_tai" });
  ctx.active = null;
  throw new WaitSignal(1, label, `${label} quá tải ${max} lần liên tiếp, chuyển sang ${llmLabel(next)}`);
}

// Loi cau hinh (khoa sai, project bi chan, model khong con) -> tam bo 60 phut, chuyen ngay sang model tiep theo
async function onMisconfigured(ctx, llm, m, e) {
  const chain = chainOf(ctx.cfg, llm), i = chain.findIndex(x => x.provider === m.provider && x.model === m.model);
  const next = chain[i + 1];
  if (!next) throw e;
  await setRate(ctx.db, downKey(m), { until: nowS() + 3600, why: "loi_cau_hinh", msg: String(e.message).slice(0, 200) });
  ctx.active = null;
  throw new WaitSignal(1, llmLabel(m), `${llmLabel(m)} bị từ chối (khóa API / quyền / model), chuyển sang ${llmLabel(next)}`);
}

// Gemini chan theo vi tri: moi model Gemini deu bi (cung mot khoa, cung khu vuc) -> chuyen ngay sang nha cung cap khac (Groq)
// cho khu vuc may chu nay; KHONG tam bo Gemini cho ca web. Dem so lan + thoi diem de trang quan tri thay.
async function onRegionBlocked(ctx, llm, m, e) {
  const colo = ctx.cfg.rq?.colo || "", key = geoKey(ctx.cfg);
  const prev = await getRate(ctx.db, key);
  await setRate(ctx.db, key, { until: nowS() + GEO_MINUTES * 60, n: (prev?.n || 0) + 1, first: prev?.first || nowS(), last: nowS(),
    msg: String(e.message).slice(0, 200) });
  const where = `khu vực máy chủ đang phục vụ bạn${colo ? ` (${colo})` : ""}`;
  const next = chainOf(ctx.cfg, llm).find(x => x.provider !== m.provider);
  if (!next) throw new LLMError(`${PROVIDERS[m.provider]} không hỗ trợ ${where} và chưa có AI dự phòng (Groq). Hãy thử lại sau ít phút hoặc đổi mạng (Wi-Fi / 4G).`);
  ctx.active = null;
  throw new WaitSignal(1, llmLabel(m), `${PROVIDERS[m.provider]} không hỗ trợ ${where}, chuyển sang ${llmLabel(next)} (chậm hơn)`);
}

// Het han muc trong ngay cua mot model trong chuoi -> tam bo toi khi duoc cap lai, chuyen sang model tiep theo
async function onDaily(ctx, llm, m, e) {
  const chain = chainOf(ctx.cfg, llm), i = chain.findIndex(x => x.provider === m.provider && x.model === m.model);
  const next = chain[i + 1];
  if (!next) throw e;
  await setRate(ctx.db, downKey(m), { until: nowS() + Math.min(Math.max(e.wait || 0, 300), 86400), why: "het_han_muc" });
  ctx.active = null;
  throw new WaitSignal(1, llmLabel(m), `${llmLabel(m)} đã hết hạn mức hôm nay, chuyển sang ${llmLabel(next)}`);
}

// So ky tu toi da cho phan noi dung (user prompt) de: system + schema + noi dung + out <= tran
export async function promptRoom(ctx, llm, system, schema, out) {
  const cap = await tokenCap(ctx.db, ctx.cfg, await activeLlm(ctx, llm));
  return Math.floor((cap - out - estTokens(system) - estTokens(JSON.stringify(strictSchema(schema))) - 40) * CHARS_PER_TOKEN);
}

// ---------------------------------------------- luu tam ket qua tung lan goi ----
// Mot buoc co the goi AI nhieu lan (nhieu lo y kien, nhieu phan file). Khi phai cho gioi han toc do, trinh duyet goi lai
// ca buoc: cac lan goi da xong lay lai tu day (khong goi AI lai, khong ton luot). ctx.cache = tien to (vd. ma phien).
const CACHE_TTL = 3600;
async function cacheKey(ctx, llm, parts) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([llm.provider, llm.model, ...parts])));
  return `aic:${ctx.cache}:` + [...new Uint8Array(buf)].slice(0, 16).map(b => b.toString(16).padStart(2, "0")).join("");
}

// ctx = { db, cfg, usage: {tokens, calls}, cache? }
// Moi lan goi deu co tran token: phan gui di (uoc luong) + phan model viet ra <= tran (cfg.tokenCap, mac dinh 8.000).
//   Model duoc viet toi da min(maxOut, tran - phan gui di); con it hon minOut thi bao TooLarge (khong goi API).
export const DEFAULT_OUT = 3000;
export async function llmJson(ctx, llm0, system, user, schema, { temperature = 0.3, effort, maxOut = DEFAULT_OUT, minOut = 1000 } = {}) {
  const llm = await activeLlm(ctx, llm0);   // model dang dung duoc trong chuoi du phong
  const label = PROVIDERS[llm.provider];
  const key = `rate:${llm.provider}:${llm.model}`;
  const ck = ctx.cache ? await cacheKey(ctx, llm, [system, user, schema, temperature, effort || ""]) : null;
  if (ck) {
    const hit = await getRate(ctx.db, ck);
    if (hit && hit.at > Date.now() / 1000 - CACHE_TTL) return hit.v;
  }
  const cap = await tokenCap(ctx.db, ctx.cfg, llm), est = estRequest(system, user, schema);
  const out = Math.min(maxOut, cap - est);
  if (out < minOut) throw new TooLarge(`Dữ liệu gửi cho AI quá lớn: khoảng ${est} token, vượt trần ${cap} token mỗi lần gọi AI (gói miễn phí).`);
  const need = est + out;
  if (ctx.usage) ctx.usage.max_request = Math.max(ctx.usage.max_request || 0, need);
  const st = await getRate(ctx.db, key);
  const wait = neededWait(st, need);
  if (wait > 0) throw new WaitSignal(wait, label);

  for (let attempt = 1; ; attempt++) {
    let r;
    try {
      r = await CALLS[llm.provider](ctx.cfg, llm.model, system, user, schema, temperature, effort, out);
    } catch (e) {
      if (e instanceof RateLimited && !e.daily) {
        const now = Date.now() / 1000;
        await setRate(ctx.db, key, { ...(st || {}), remaining: 0, at: now, reset_at: now + e.wait, limit: st?.limit ?? null });
        throw new WaitSignal(e.wait + 1, label);
      }
      if (e instanceof RateLimited && e.daily) await onDaily(ctx, llm0, llm, e);
      if (e instanceof Unavailable) await onUnavailable(ctx, llm0, llm, e);
      if (e instanceof Misconfigured) await onMisconfigured(ctx, llm0, llm, e);
      if (e instanceof RegionBlocked) await onRegionBlocked(ctx, llm0, llm, e);
      throw e;
    }
    if (ctx.usage) { ctx.usage.provider = llm.provider; ctx.usage.model = llm.model; }
    const fk = await getRate(ctx.db, failKey(llm));
    if (fk) await ctx.db.prepare("DELETE FROM kv WHERE key = ?").bind(failKey(llm)).run();   // goi duoc -> xoa dem loi
    const rate = rateFromHeaders(r.headers);
    if (rate) await setRate(ctx.db, key, rate);
    ctx.usage.tokens += r.tokens;
    ctx.usage.calls += 1;
    if (ctx.usage.log) ctx.usage.log.push({ tokens: r.tokens, prompt: r.prompt_tokens, limit: need });
    await addDayUsage(ctx.db, llm, r.tokens);
    // Viet cham tran thi ket qua co the thieu (vd. bo sot thu cuoi lo) -> bao de goi lai voi yeu cau nho hon
    if (r.truncated) throw new Truncated(`${label} viết chạm trần token nên bị cắt ngang.`);
    let v;
    try {
      v = JSON.parse(r.content);
    } catch (e) {
      if (attempt >= 2) throw new LLMError(`Model trả về JSON không hợp lệ, hãy thử lại: ${e.message}`);
      // goi lai: cho them thoi gian hoi token
      const w = neededWait(rateFromHeaders(r.headers), need);
      if (w > 0) throw new WaitSignal(w, label);
      continue;
    }
    if (ck) {
      await setRate(ctx.db, ck, { at: Date.now() / 1000, v });
      if (Math.random() < 0.05) await ctx.db.prepare("DELETE FROM kv WHERE key LIKE 'aic:%' AND json_extract(value, '$.at') < ?").bind(Date.now() / 1000 - CACHE_TTL).run();
    }
    return v;
  }
}

const GROQ_SKIP = ["whisper", "tts", "guard", "orpheus", "playai", "distil", "compound"];
const GEMINI_SKIP = ["tts", "image", "embedding", "live", "audio", "robotics", "computer-use", "native"];

export async function listModels(cfg, provider) {
  try {
    if (provider === "groq") {
      if (!cfg.keys.groq) return { ok: false, models: [], error: "Chưa có GROQ_API_KEY" };
      const r = await httpJson(cfg.groqUrl + "/models", { headers: { Authorization: `Bearer ${cfg.keys.groq}` }, name: "Groq", timeoutMs: 10000 });
      const models = (r.data.data || []).filter(m => m.active !== false && !GROQ_SKIP.some(x => m.id.toLowerCase().includes(x)))
        .map(m => m.id).sort();
      return { ok: true, models, error: null };
    }
    if (!cfg.keys.gemini) return { ok: false, models: [], error: "Chưa có GEMINI_API_KEY" };
    const r = await httpJson(`${cfg.geminiUrl}/models?pageSize=1000`, { headers: { "x-goog-api-key": cfg.keys.gemini }, name: "Gemini", timeoutMs: 10000 });
    const models = (r.data.models || []).filter(m => (m.supportedGenerationMethods || []).includes("generateContent")
      && m.name.startsWith("models/gemini") && !GEMINI_SKIP.some(x => m.name.includes(x)))
      .map(m => m.name.replace(/^models\//, "")).sort();
    return { ok: true, models, error: null };
  } catch (e) {
    return { ok: false, models: [], error: e.message };
  }
}

export function pickLlm(cfg, body, fallback = {}) {
  const provider = body.provider || fallback.provider || cfg.defaultProvider;
  if (!PROVIDERS[provider]) throw Object.assign(new Error(`Nhà cung cấp không hợp lệ: ${provider}`), { status: 400 });
  const model = String(body.model || (fallback.provider === provider ? fallback.model : "") || cfg.models[provider])
    .trim().replace(/^models\//, "");
  if (!/^[\w.:\-/]{1,100}$/.test(model)) throw Object.assign(new Error("Tên model không hợp lệ"), { status: 400 });
  return { provider, model };
}
