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

// Bao cho trinh duyet: "hay cho `wait` giay roi goi lai buoc nay"
export class WaitSignal extends Error {
  constructor(wait, label) {
    super("wait");
    this.wait = wait;
    this.label = label;
  }
}

export function config(env) {
  return {
    defaultProvider: PROVIDERS[env.LLM_PROVIDER] ? env.LLM_PROVIDER : "groq",
    groqUrl: (env.GROQ_URL || "https://api.groq.com/openai/v1").replace(/\/$/, ""),
    geminiUrl: "https://generativelanguage.googleapis.com/v1beta",
    models: { groq: env.GROQ_MODEL || "openai/gpt-oss-120b", gemini: env.GEMINI_MODEL || "gemini-flash-latest" },
    keys: { groq: env.GROQ_API_KEY || "", gemini: env.GEMINI_API_KEY || "" },
    // Tran token cho MOT lan goi (phan gui di uoc luong + phan model viet ra). Groq goi mien phi: 8.000 token/phut.
    tokenCap: posInt(env.LLM_TOKEN_CAP) || 8000,
    // Han muc trong ngay (Groq goi mien phi, gpt-oss-120b: 200.000 token, 100 lan goi). Gemini: chi kiem khi dat bien moi truong.
    daily: {
      groq: { tokens: posInt(env.GROQ_DAILY_TOKENS) || 200000, calls: posInt(env.GROQ_DAILY_CALLS) || 100 },
      gemini: { tokens: posInt(env.GEMINI_DAILY_TOKENS) || null, calls: posInt(env.GEMINI_DAILY_CALLS) || null },
    },
  };
}

const posInt = (v) => (/^\d+$/.test(String(v ?? "")) && +v > 0 ? +v : null);

// Uoc luong token phia an toan: tieng Viet + JSON do thuc te ~3,4-3,7 ky tu/token; tinh 2,5 ky tu/token de luon du.
export const CHARS_PER_TOKEN = 2.5;
export const estTokens = (text) => Math.ceil(String(text || "").length / CHARS_PER_TOKEN);
export const estRequest = (system, user, schema) => estTokens(system) + estTokens(user) + estTokens(JSON.stringify(strictSchema(schema))) + 40;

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
export function cleanDetail(text) {
  return String(text || "").replace(/\s*in organization `?org_[\w-]+`?/gi, "").replace(/`?org_[\w-]{6,}`?/g, "")
    .replace(/\s*service tier `?[\w-]+`?/gi, "").replace(/\s*Need more tokens\?.*$/is, "").replace(/\s*Upgrade to [^.]*\.?/gi, "")
    .replace(/https?:\/\/console\.\S+/g, "").trim();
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
    throw new LLMError(`Không kết nối được ${name} (${e.message}).`);
  }
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* xu ly ben duoi */ }
  if (!res.ok) {
    const raw = String(data?.error?.message || text).slice(0, 600), detail = cleanDetail(raw).slice(0, 400);
    if (res.status === 429) throw new RateLimited(name, detail, retryAfter(res.headers, raw));
    if (res.status === 413) throw new TooLarge(`Dữ liệu gửi cho AI quá lớn so với giới hạn của gói AI miễn phí (${name} báo lỗi 413).`);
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

// Gemini responseSchema dung kieu viet hoa (STRING, OBJECT, ...)
export function toGeminiSchema(schema) {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (schema && typeof schema === "object") {
    return Object.fromEntries(Object.entries(schema).map(([k, v]) =>
      [k, k === "type" && typeof v === "string" ? v.toUpperCase() : toGeminiSchema(v)]));
  }
  return schema;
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
  const url = `${cfg.geminiUrl}/models/${encodeURIComponent(model)}:generateContent`;
  const r = await httpJson(url, { body, headers: { "x-goog-api-key": cfg.keys.gemini }, name: "Gemini" });
  const cand = r.data.candidates?.[0];
  if (!cand) throw new LLMError(`Gemini không trả kết quả (có thể bị chặn bởi bộ lọc): ${JSON.stringify(r.data.promptFeedback || "")}`);
  const text = (cand.content?.parts || []).filter(p => !p.thought).map(p => p.text || "").join("");
  if (!text && cand.finishReason === "MAX_TOKENS") throw new Truncated("Gemini viết chạm trần token nên bị cắt ngang.");
  if (!text) throw new LLMError(`Gemini trả về rỗng (finishReason: ${cand.finishReason})`);
  return { content: text, tokens: r.data.usageMetadata?.totalTokenCount || 0, headers: null,
    truncated: cand.finishReason === "MAX_TOKENS", prompt_tokens: r.data.usageMetadata?.promptTokenCount || 0 };
}

const CALLS = { groq: groqCall, gemini: geminiCall };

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

// Tran token cua mot lan goi: cau hinh (8.000) hoac gioi han/phut Groq bao ve neu thap hon
export async function tokenCap(db, cfg, llm) {
  const st = await getRate(db, `rate:${llm.provider}:${llm.model}`);
  return Math.min(cfg.tokenCap || 8000, st?.limit || Infinity);
}

// So ky tu toi da cho phan noi dung (user prompt) de: system + schema + noi dung + out <= tran
export async function promptRoom(ctx, llm, system, schema, out) {
  const cap = await tokenCap(ctx.db, ctx.cfg, llm);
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
export async function llmJson(ctx, llm, system, user, schema, { temperature = 0.3, effort, maxOut = DEFAULT_OUT, minOut = 1000 } = {}) {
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
      throw e;
    }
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
