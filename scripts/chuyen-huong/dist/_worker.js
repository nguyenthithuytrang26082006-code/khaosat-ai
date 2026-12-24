// Dia chi cu khaosat-ai-490.pages.dev -> fptsurvey.pages.dev, giu nguyen duong dan va tham so.
// GET/HEAD: 301 (chuyen han; trinh duyet, ma QR, cong cu tim kiem nho dia chi moi).
// Cac phuong thuc khac (POST...): 308 de giu nguyen phuong thuc va noi dung gui len.
// Khong export them gi ngoai default: Cloudflare coi moi export la mot entrypoint.
const TARGET = "https://fptsurvey.pages.dev";

export default {
  async fetch(request) {
    const u = new URL(request.url);
    const status = request.method === "GET" || request.method === "HEAD" ? 301 : 308;
    return new Response(null, { status, headers: { Location: TARGET + u.pathname + u.search, "Cache-Control": "public, max-age=3600" } });
  },
};
