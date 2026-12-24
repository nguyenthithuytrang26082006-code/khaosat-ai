// Chi so nhan su tu ket qua khao sat: diem gan ket theo tieu chi, cam xuc, tu khoa, canh bao, van de uu tien,
// so sanh cac ky, chinh sua ket qua AI, xuat Excel. Dung chung cho trang Ket qua (results) va Phan tich file (analyze).
// Tat ca tinh bang code tren trinh duyet (khong goi AI). Gan vao globalThis.Insights de kiem thu duoc bang Node.
(function () {
  "use strict";
  const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const r2 = (x) => Math.round(x * 100) / 100;
  const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const nrm = (t) => String(t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().replace(/\s+/g, " ").trim();
  const SENT = { tich_cuc: "Tích cực", trung_lap: "Trung lập", tieu_cuc: "Tiêu cực" };
  const SEV = { cao: "Cao", trung_binh: "Trung bình", thap: "Thấp" };
  const SEV_W = { cao: 3, trung_binh: 2, thap: 1 };
  const TH = { index_low: 3, index_bad: 2.5, low_pct: 30, neg_theme: 0.25, neg_theme_hi: 0.4, seg_gap: 0.5, drop: 0.3, drop_hi: 0.5, small_n: 10, mid_n: 30 };

  // ------------------------------------------------------------ chuan hoa ----
  // Moi cau hoi -> { id, question, group, kind: "scale"|"choice"|"text", answered, mean5, high_pct, low_pct, pos, neu, neg, dist, texts, themes, nps }
  function adaptSurveyStat(st, rev = false) {
    const it = { id: st.id, question: st.question, group: "", kind: "choice", type: st.type, answered: st.answered || 0, mean5: null,
      high_pct: null, low_pct: null, pos: 0, neu: 0, neg: 0, dist: [], texts: [], themes: st.themes || null, nps: null, no_content: st.no_content || 0 };
    if (st.counts) it.dist = Object.entries(st.counts).map(([l, c]) => [l, c]);
    else if (st.type === "nps") {
      const g = st.groups || { promoters: 0, passives: 0, detractors: 0 };
      it.kind = "scale"; it.pos = g.promoters; it.neu = g.passives; it.neg = g.detractors; it.nps = st.nps;
      it.mean5 = st.mean === null || st.mean === undefined ? null : r2(1 + st.mean * 0.4);
      it.dist = Object.entries(st.distribution || {}).map(([l, c]) => [l, c]);
    } else if (st.distribution) {
      const d = st.distribution;
      it.kind = "scale"; it.pos = (d[4] || 0) + (d[5] || 0); it.neu = d[3] || 0; it.neg = (d[1] || 0) + (d[2] || 0);
      it.mean5 = st.mean ?? null; it.dist = Object.entries(d).map(([l, c]) => [l, c]);
      if (rev) { // cau dao chieu: diem cao = te -> dao diem va doi cho tich cuc / tieu cuc
        it.reverse = true; [it.pos, it.neg] = [it.neg, it.pos];
        if (it.mean5 !== null) it.mean5 = r2(6 - it.mean5);
      }
    } else { it.kind = "text"; it.texts = st.texts || []; }
    if (it.kind === "scale" && it.answered) { it.high_pct = Math.round(100 * it.pos / it.answered); it.low_pct = Math.round(100 * it.neg / it.answered); }
    return it;
  }
  function adaptFileStat(st) {
    const it = { id: st.id, question: st.question, group: st.group || "", kind: st.kind === "text" ? "text" : "choice", type: st.kind, answered: st.answered || 0,
      mean5: null, high_pct: null, low_pct: null, pos: 0, neu: 0, neg: 0, dist: (st.dist || []).map(d => [d[0], d[1]]), texts: st.texts || [],
      themes: st.themes || null, nps: null, no_content: st.no_content || 0, reverse: !!st.reverse, alone: !!st.alone, serious: st.serious || null };
    if (st.kind === "nps" && st.groups) {
      const g = st.groups;
      it.kind = "scale"; it.mean5 = st.mean5 ?? null; it.nps = st.nps ?? null;
      it.pos = g.promoters || 0; it.neu = g.passives || 0; it.neg = g.detractors || 0;
      const t = it.pos + it.neu + it.neg;
      if (t) { it.high_pct = Math.round(100 * it.pos / t); it.low_pct = Math.round(100 * it.neg / t); }
    } else if (st.mean5 !== undefined && st.mean5 !== null) {
      it.kind = "scale"; it.mean5 = st.mean5;
      for (const [, c, s5] of st.dist || []) { if (s5 === null || s5 === undefined) continue; if (s5 >= 4) it.pos += c; else if (s5 <= 2) it.neg += c; else it.neu += c; }
      const t = it.pos + it.neu + it.neg;
      if (t) { it.high_pct = Math.round(100 * it.pos / t); it.low_pct = Math.round(100 * it.neg / t); }
    }
    return it;
  }
  const flatThemes = (items, base) => items.flatMap(it => (it.themes || []).map(t => ({ ...t, qid: it.id, question: it.question, share: base ? t.count / base : 0 })));

  // res = ket qua /results {n, stats}; analysis = ban phan tich AI da luu (co the null)
  // questions (tuy chon): cau hoi cua khao sat, de biet cau nao "dao chieu"
  function viewFromSurvey(res, analysis, questions) {
    const revIds = new Set((questions || []).filter(q => q.reverse).map(q => q.id));
    const items = res.stats.map(st => adaptSurveyStat(st, revIds.has(st.id)));
    const tm = {}; for (const st of analysis?.stats || []) if (st.themes || st.serious) tm[st.id] = st;
    for (const it of items) if (tm[it.id]) { it.themes = tm[it.id].themes; it.no_content = tm[it.id].no_content || 0; it.serious = tm[it.id].serious || null; }
    const themeBase = analysis?.n || res.n;
    return { n: res.n, items, themes: flatThemes(items, themeBase), summary: analysis?.summary || null, segments: segIndexes(analysis?.segments), themeBase };
  }
  function viewFromFile(a) {
    const items = a.stats.map(adaptFileStat);
    return { n: a.n, items, themes: flatThemes(items, a.n), summary: a.summary || null, segments: segIndexes(a.segments), themeBase: a.n, sections: a.sections || [] };
  }
  // Nhom nguoi tra loi -> diem chung moi nhom (khao sat: TB cac cau thang diem; file: da co "index")
  function segIndexes(seg) {
    if (!seg || !Array.isArray(seg.groups)) return null;
    const groups = seg.groups.map(g => {
      let index = g.index ?? null;
      if (index === null && g.means) { const v = Object.values(g.means).filter(x => x !== null && x !== undefined); index = v.length ? r2(avg(v)) : null; }
      return { group: g.group, n: g.n, enough: !!g.enough, index };
    });
    return { question: seg.question, groups };
  }

  // ----------------------------------------------- 38. diem gan ket / tieu chi ----
  const CRITERIA = [
    ["luong", "Lương thưởng & phúc lợi", ["lương", "thưởng", "thu nhập", "phúc lợi", "đãi ngộ", "phụ cấp", "chế độ", "bảo hiểm"]],
    ["quanly", "Quản lý & lãnh đạo", ["quản lý", "trưởng phòng", "lãnh đạo", "cấp trên", "sếp", "giám sát", "ban giám đốc", "định hướng"]],
    ["moitruong", "Môi trường & đồng nghiệp", ["môi trường", "đồng nghiệp", "văn hóa", "văn hoá", "không khí", "phối hợp", "hỗ trợ", "cơ sở vật chất", "an toàn", "tôn trọng", "công bằng"]],
    ["phattrien", "Phát triển nghề nghiệp", ["phát triển", "đào tạo", "thăng tiến", "học hỏi", "cơ hội", "lộ trình", "kỹ năng", "nghề nghiệp", "sự nghiệp"]],
    ["ganket", "Gắn bó & hài lòng chung", ["gắn bó", "giới thiệu", "ở lại", "nghỉ việc", "tự hào", "hài lòng", "động lực", "cam kết", "enps", "tiếp tục làm"]],
  ];
  const levelOf = (m) => (m >= 4.2 ? "Rất tốt" : m >= 3.8 ? "Tốt" : m >= 3.3 ? "Khá" : m >= 3 ? "Trung bình" : "Thấp");
  function classify(question) {
    const q = String(question || "").toLowerCase();
    let best = null, bestHits = 0;
    for (const [key, label, words] of CRITERIA) {
      const hits = words.filter(w => q.includes(w)).length;
      if (hits > bestHits) { best = [key, label]; bestHits = hits; }
    }
    return best || ["khac", "Tiêu chí khác"];
  }
  function criteria(items) {
    // Cau "tinh rieng" (vd. eNPS tu file) khong gop vao diem gan ket chung
    const scored = items.filter(it => it.kind === "scale" && it.mean5 !== null && !it.alone);
    if (!scored.length) return null;
    const useGroups = scored.some(it => it.group);
    const map = new Map();
    for (const it of scored) {
      const [key, label] = useGroups && it.group ? ["g:" + it.group, it.group] : classify(it.question);
      if (!map.has(key)) map.set(key, { key, label, items: [] });
      map.get(key).items.push({ id: it.id, question: it.question, mean5: it.mean5 });
    }
    const groups = [...map.values()].map(g => ({ ...g, mean5: r2(avg(g.items.map(i => i.mean5))), level: levelOf(avg(g.items.map(i => i.mean5))) }))
      .sort((a, b) => a.mean5 - b.mean5);
    const index = r2(avg(scored.map(it => it.mean5)));
    return { index, level: levelOf(index), items: scored.length, basis: useGroups ? "group" : "keyword", groups };
  }

  // ------------------------------------------------ 34/47. bieu do cam xuc ----
  function sentiment(items, themes) {
    const sc = { pos: 0, neu: 0, neg: 0 };
    for (const it of items) if (it.kind === "scale") { sc.pos += it.pos; sc.neu += it.neu; sc.neg += it.neg; }
    const op = { pos: 0, neu: 0, neg: 0 };
    for (const t of themes) { if (t.sentiment === "tich_cuc") op.pos += t.count; else if (t.sentiment === "tieu_cuc") op.neg += t.count; else op.neu += t.count; }
    const fin = (o) => ({ ...o, total: o.pos + o.neu + o.neg });
    return { scale: fin(sc), open: fin(op) };
  }

  // ------------------------------------------------------ 36. tu khoa ----
  // Tu noi / tu khong mang nghia (viet co dau, khop dung tung am tiet de khong nham "do" voi "dở", "ca" voi "cả")
  const STOP = new Set(("và của là có không được cho một những các này khi với để trong thì mà cũng đã rất hơn nên còn như tôi mình em anh chị bị ở lại ra vào đến từ nhiều ít hay hoặc " +
    "nhưng vì nếu do bởi sẽ đang vẫn chưa quá lắm cần muốn nhất thêm về trên dưới theo việc người đi hết luôn cả tất mọi gì nào đây kia thế vậy sao ạ nhé ơi bạn thấy " +
    "cái nữa rồi tuy mặc dù tại sau trước nhau từng làm ok khác vào lúc cách mong thích").split(" "));
  // Cum 2 tieng qua chung chung: khong hien, va 2 tieng cua cum cung khong duoc dem le (tranh "ty", "viên" con sot)
  const STOP_BI = new Set(["công ty", "nhân viên", "công việc", "thường xuyên", "rõ ràng", "hiện tại", "nhiều hơn", "tốt hơn", "hơn nữa",
    "ở lại", "không có", "có thể", "mong muốn", "đề xuất", "góp ý", "ý kiến", "cảm thấy", "mọi người", "chúng tôi", "bản thân",
    "làm việc", "liên tục", "cải thiện", "tăng cường", "nâng cao", "hơn nữa", "rất nhiều"]);
  // Tieng Viet viet tach tung tieng: ghep cap 2 tieng (tu ghep) truoc, tieng con le moi dem rieng.
  // Tach cau theo dau cau de khong ghep qua ranh gioi; ghep tham lam khong chong lan, uu tien cap xuat hien nhieu hon
  // ("cong ty linh hoat gio giac" -> "linh hoạt", "giờ giấc" chu khong phai "ty linh", "hoạt giờ").
  // Tu ghep hay gap trong khao sat nhan su: uu tien ghep (ke ca khi co tieng nam trong STOP, vd. "thiết bị", "từ xa")
  const DICT = new Set(("đánh giá|thiết bị|từ xa|làm việc|làm thêm|tăng ca|quản lý|lãnh đạo|môi trường|đồng nghiệp|thăng tiến|lộ trình|đào tạo|phát triển|" +
    "lương thưởng|phúc lợi|chế độ|bảo hiểm|phụ cấp|áp lực|kiệt sức|căng thẳng|quá tải|khối lượng|ghi nhận|lắng nghe|minh bạch|công bằng|cơ hội|" +
    "kỹ năng|văn hóa|văn hoá|gắn kết|gắn bó|hỗ trợ|giờ giấc|linh hoạt|cơ sở|vật chất|căng tin|nhà ăn|đưa đón|ca đêm|cuối tuần|thu nhập|nghỉ phép|" +
    "sức khỏe|sức khoẻ|an toàn|tiến độ|chi phí|giá cả|chất lượng|dịch vụ|sản phẩm|khách hàng|giao hàng|thái độ|phục vụ|thủ tục|quy trình|" +
    "nghỉ việc|tuyển dụng|nhân sự|thời gian|team building|máy tính|đồng phục|bãi xe|thăng chức|tăng lương").split("|"));
  function keywords(texts, max = 20) {
    const phrases =(raw) => String(raw).toLowerCase().split(/[.,;:!?()\[\]"“”\n\/–-]+/).map(p => p.match(/[\p{L}\p{N}]+/gu) || []).filter(p => p.length);
    const okTok = (t) => !/^\d+$/.test(t) && t.length >= 2 && !STOP.has(t);
    const df = new Map(), inc = (m, k) => m.set(k, (m.get(k) || 0) + 1);
    const docs = (texts || []).map(phrases);
    for (const ps of docs) {                                   // lan 1: so nguoi nhac moi cap
      const seen = new Set();
      for (const p of ps) for (let i = 0; i + 1 < p.length; i++) {
        const k = p[i] + " " + p[i + 1];
        if (DICT.has(k) || (okTok(p[i]) && okTok(p[i + 1]))) seen.add(k);
      }
      seen.forEach(k => inc(df, k));
    }
    const f = (k) => df.get(k) || 0, min = 2;
    const bi = new Map(), uni = new Map();
    for (const ps of docs) {                                   // lan 2: tach tu tham lam
      const b = new Set(), u = new Set();
      for (const p of ps) {
        for (let i = 0; i < p.length;) {
          const pair = i + 1 < p.length ? p[i] + " " + p[i + 1] : null, next = i + 2 < p.length ? p[i + 1] + " " + p[i + 2] : null;
          if (pair && STOP_BI.has(pair)) { i += 2; continue; }                       // bo ca cum chung chung
          const dictP = pair && DICT.has(pair), dictN = next && DICT.has(next);
          const usable = pair && f(pair) >= min && (dictP || (okTok(p[i]) && okTok(p[i + 1])));
          // tu dien thang tan suat: "cach | danh gia | kpi" chu khong phai "cach danh | gia kpi"
          const better = !next || (!STOP_BI.has(next) && ((dictP && !dictN) || (dictP === dictN && f(pair) >= f(next))));
          if (usable && better) { b.add(pair); i += 2; continue; }
          if (okTok(p[i])) u.add(p[i]);
          i += 1;
        }
      }
      b.forEach(k => inc(bi, k)); u.forEach(k => inc(uni, k));
    }
    const out = [...[...bi].map(([w, c]) => ({ word: w, count: c, bigram: true })), ...[...uni].map(([w, c]) => ({ word: w, count: c, bigram: false }))];
    return out.filter(k => k.count >= min).sort((a, b) => b.count - a.count || (b.bigram - a.bigram)).slice(0, max);
  }

  // --------------------------------------------------------- 52. canh bao ----
  // prev = ky truoc (tu so sanh ky): { n, index, items: [{question, mean5}] } hoac null
  function alerts(view, crit, prev) {
    const out = [], add = (level, text, ev) => out.push({ level, text, evidence: ev || [] });
    const n = view.n;
    for (const it of view.items) if (it.serious) add("cao", `${it.serious.count} ý kiến nghiêm trọng (xúc phạm, quấy rối, ép buộc, an toàn…) ở câu “${String(it.question).slice(0, 60)}”: cần xác minh, xử lý riêng.`, [it.serious.code]);
    if (n < TH.small_n) add("cao", `Chỉ có ${n} câu trả lời, số liệu chưa đủ tin cậy để kết luận.`);
    else if (n < TH.mid_n) add("thap", `Mẫu nhỏ (${n} người): tỷ lệ phản hồi thấp, không nên khái quát cho toàn bộ đối tượng.`);
    for (const it of view.items) {
      if (it.kind !== "scale" || it.mean5 === null) continue;
      const lbl = `Câu “${it.question.slice(0, 80)}”`, rv = it.reverse ? " (điểm đã đảo chiều, cao = tốt)" : "";
      if (it.mean5 < TH.index_bad) add("cao", `${lbl} chỉ đạt ${it.mean5}/5${rv}.`, [it.id]);
      else if (it.mean5 < TH.index_low) add("trung_binh", `${lbl} dưới mức trung bình: ${it.mean5}/5${rv}.`, [it.id]);
      else if (it.low_pct !== null && it.low_pct >= TH.low_pct) add("trung_binh", `${lbl}: ${it.low_pct}% ${it.reverse ? "trả lời theo hướng tiêu cực (câu đảo chiều)" : "người chọn mức thấp"}.`, [it.id]);
      if (it.nps !== null && it.nps < 0) add("cao", `Chỉ số NPS/eNPS âm (${it.nps}) ở câu “${it.question.slice(0, 80)}”: người phản đối nhiều hơn người ủng hộ.`, [it.id]);
    }
    for (const t of view.themes) {
      if (t.sentiment !== "tieu_cuc" || !view.themeBase) continue;
      if (t.share >= TH.neg_theme_hi) add("cao", `Chủ đề tiêu cực “${t.name}” được ${t.count} người (${Math.round(100 * t.share)}%) nêu.`, [t.code]);
      else if (t.share >= TH.neg_theme) add("trung_binh", `Chủ đề tiêu cực “${t.name}” được ${t.count} người (${Math.round(100 * t.share)}%) nêu.`, [t.code]);
    }
    if (crit) for (const g of crit.groups) if (g.mean5 < TH.index_low && g.items.length >= 1 && g.key !== "khac")
      add("cao", `Tiêu chí “${g.label}” chỉ đạt ${g.mean5}/5.`, g.items.map(i => i.id).slice(0, 3));
    const seg = view.segments;
    if (seg && crit) {
      for (const g of seg.groups) if (g.enough && g.index !== null && g.index <= crit.index - TH.seg_gap)
        add("trung_binh", `Nhóm “${g.group}” (${g.n} người) có điểm chung ${g.index}/5, thấp hơn mức chung ${crit.index}/5.`);
    }
    if (prev) {
      if (prev.n >= 10 && n <= prev.n * 0.5) add("trung_binh", `Số phản hồi giảm bất thường: ${n} so với ${prev.n} ở kỳ trước.`);
      if (crit && prev.index !== null && prev.index !== undefined) {
        const d = r2(crit.index - prev.index);
        if (d <= -TH.drop_hi) add("cao", `Điểm gắn kết giảm mạnh so với kỳ trước (${prev.index} → ${crit.index}).`);
        else if (d <= -TH.drop) add("trung_binh", `Điểm gắn kết giảm so với kỳ trước (${prev.index} → ${crit.index}).`);
      }
      const pm = new Map((prev.items || []).map(i => [nrm(i.question), i.mean5]));
      for (const it of view.items) {
        const p = pm.get(nrm(it.question));
        if (it.kind !== "scale" || it.mean5 === null || p === undefined) continue;
        const d = r2(it.mean5 - p);
        if (d <= -TH.drop_hi) add("cao", `Câu “${it.question.slice(0, 80)}” giảm ${Math.abs(d)} điểm so với kỳ trước (${p} → ${it.mean5}).`, [it.id]);
        else if (d <= -TH.drop) add("trung_binh", `Câu “${it.question.slice(0, 80)}” giảm ${Math.abs(d)} điểm so với kỳ trước (${p} → ${it.mean5}).`, [it.id]);
      }
    }
    const order = { cao: 0, trung_binh: 1, thap: 2 };
    return out.sort((a, b) => order[a.level] - order[b.level]);
  }

  // ----------------------------------------------- 54. van de uu tien ----
  // diem = muc nghiem trong (cao 3 / trung binh 2 / thap 1) x (0,3 + ty le nguoi bi anh huong)
  function priority(view) {
    const byCode = new Map(view.themes.map(t => [t.code, t.share]));
    for (const it of view.items) if (it.serious && view.n) byCode.set(it.serious.code, it.serious.count / view.n);   // y kien nghiem trong
    const byQ = new Map(view.items.map(it => [it.id, it]));
    const reachOf = (codes) => {
      const r = codes.map(c => (byCode.has(c) ? byCode.get(c) : byQ.get(c)?.kind === "scale" && byQ.get(c).low_pct !== null ? byQ.get(c).low_pct / 100 : null)).filter(x => x !== null && x !== undefined);
      return r.length ? Math.max(...r) : null;
    };
    const rows = [], covered = new Set();
    for (const it of view.summary?.issues || []) {
      (it.evidence || []).forEach(c => covered.add(c));
      const reach = reachOf(it.evidence || []);
      rows.push({ text: it.text, severity: SEV_W[it.severity] ? it.severity : "trung_binh", reach, evidence: it.evidence || [], source: it.auto ? "Hệ thống" : "AI",
        ...(it.unverified ? { unverified: it.unverified } : {}) });
    }
    // Y kien nghiem trong luon co mat (muc cao), ke ca khi chua chay AI hoac AI khong nhac
    for (const it of view.items) if (it.serious && !covered.has(it.serious.code)) {
      covered.add(it.serious.code);
      rows.push({ text: `${it.serious.count} ý kiến nghiêm trọng (xúc phạm, quấy rối, ép buộc, an toàn…): cần xác minh, xử lý riêng`, severity: "cao",
        reach: view.n ? it.serious.count / view.n : null, evidence: [it.serious.code], source: "Hệ thống" });
    }
    for (const t of view.themes) if (t.sentiment === "tieu_cuc" && !covered.has(t.code) && t.share >= 0.1) {
      rows.push({ text: `${t.name}: ${t.description || "chủ đề tiêu cực được nhiều người nêu"}`, severity: t.share >= TH.neg_theme_hi ? "cao" : t.share >= TH.neg_theme ? "trung_binh" : "thap",
        reach: t.share, evidence: [t.code], source: "Số liệu" });
    }
    for (const it of view.items) if (it.kind === "scale" && it.mean5 !== null && it.mean5 < 3.5 && !covered.has(it.id)) {
      rows.push({ text: `Câu “${it.question}” chỉ đạt ${it.mean5}/5`, severity: it.mean5 < TH.index_bad ? "cao" : it.mean5 < TH.index_low ? "trung_binh" : "thap",
        reach: it.low_pct !== null ? it.low_pct / 100 : null, evidence: [it.id], source: "Số liệu" });
    }
    for (const r of rows) r.score = r2(SEV_W[r.severity] * (0.3 + (r.reach ?? 0.2)));
    // y kien nghiem trong (ma K) luon dung dau, du it nguoi neu
    const isK = (r) => (r.evidence.some(c => /^K\d+$/.test(c)) ? 1 : 0);
    rows.sort((a, b) => isK(b) - isK(a) || b.score - a.score);
    return rows.slice(0, 10).map((r, i) => ({ ...r, rank: i + 1 }));
  }

  // ---------------------------------------------- 41/50. so sanh cac ky ----
  // rounds: [{label, n, index, nps, items:[{question, mean5}]}] theo thu tu thoi gian
  function trend(rounds) {
    if (!rounds || rounds.length < 2) return null;
    const keys = new Map();
    for (const r of rounds) for (const it of r.items || []) { const k = nrm(it.question); if (!keys.has(k)) keys.set(k, it.question); }
    const rows = [...keys].map(([k, question]) => {
      const vals = rounds.map(r => { const f = (r.items || []).find(i => nrm(i.question) === k); return f ? f.mean5 : null; });
      const present = vals.filter(v => v !== null);
      const last = vals[vals.length - 1], first = vals.find(v => v !== null);
      return { question, vals, delta: present.length >= 2 && last !== null ? r2(last - first) : null, count: present.length };
    }).filter(r => r.count >= 1).sort((a, b) => (a.delta ?? 99) - (b.delta ?? 99));
    return { rounds, rows, index: rounds.map(r => r.index ?? null), n: rounds.map(r => r.n), nps: rounds.map(r => r.nps ?? null) };
  }

  // -------------------------------------------------- 42. chinh sua ket qua AI ----
  const LISTS = [["highlights", "Điểm nổi bật"], ["issues", "Vấn đề"], ["positives", "Điểm tích cực"], ["notable", "Ý kiến đáng chú ý"], ["recommendations", "Đề xuất"], ["quick_actions", "Việc nên làm ngay"]];
  // Phai giong src/insights.js (applyAnalysisEdit): cung ket qua tren cung dau vao (co test doi chieu)
  function applyEdit(analysis, edit, who) {
    const str = (v, m) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, m);
    const a = JSON.parse(JSON.stringify(analysis)), e = edit && typeof edit === "object" ? edit : {};
    const te = e.themes && typeof e.themes === "object" ? e.themes : {};
    for (const st of a.stats || []) {
      if (!Array.isArray(st.themes)) continue;
      st.themes = st.themes.filter(t => {
        const ed = te[t.code];
        if (ed?.deleted === true) return false;
        if (ed && typeof ed === "object") {
          const name = str(ed.name, 80); if (name) t.name = name;
          if ("description" in ed) t.description = str(ed.description, 300);
          if (SENT[ed.sentiment]) t.sentiment = ed.sentiment;
        }
        return true;
      });
    }
    const valid = new Map([...(a.stats || []).map(st => st.id), ...(a.sections || []).map(s => s.id), ...(a.stats || []).flatMap(st => (st.themes || []).map(t => t.code)),
    ...(a.stats || []).filter(st => st.serious).map(st => st.serious.code)].map(c => [String(c).toLowerCase(), c]));
    const ev = (l) => [...new Set((Array.isArray(l) ? l : []).map(c => valid.get(String(c).trim().toLowerCase())).filter(Boolean))];
    a.summary = a.summary || {};
    const s = a.summary, es = e.summary && typeof e.summary === "object" ? e.summary : {};
    if (typeof es.summary === "string") { if (es.summary.trim() !== String(s.summary || "").trim()) delete s.summary_unverified; s.summary = str(es.summary, 2000); }
    if (typeof es.limitations === "string") s.limitations = str(es.limitations, 1000);
    for (const [key] of LISTS) {
      if (!Array.isArray(es[key])) { if (Array.isArray(s[key])) s[key] = s[key].map(it => ({ ...it, evidence: ev(it.evidence) })); continue; }
      s[key] = es[key].slice(0, 12).map(it => {
        const text = str(it?.text, 600); if (!text) return null;
        const o = { text, evidence: ev(it.evidence) };
        if (key === "issues") o.severity = SEV_W[it.severity] ? it.severity : "trung_binh";
        return o;
      }).filter(Boolean);
    }
    const so = ["cao", "trung_binh", "thap"];
    if (Array.isArray(s.issues)) s.issues.sort((x, y) => so.indexOf(x.severity) - so.indexOf(y.severity));
    if (s.retention_risk && es.retention_risk && typeof es.retention_risk === "object") {
      if (["cao", "trung_binh", "thap", "khong_ro"].includes(es.retention_risk.level)) s.retention_risk.level = es.retention_risk.level;
      if (typeof es.retention_risk.reason === "string") s.retention_risk.reason = str(es.retention_risk.reason, 600);
    }
    if (s.retention_risk) s.retention_risk.evidence = ev(s.retention_risk.evidence);
    a.edited = { by: str(who, 100), at: Math.floor(Date.now() / 1000) };
    return a;
  }

  // Form chinh sua: tra ve HTML + ham doc form -> payload cho applyEdit / may chu
  function editorHtml(a) {
    const s = a.summary || {};
    const row = (key, it, i) => `<div class="ie-row" data-list="${key}" data-ev="${esc(JSON.stringify(it.evidence || []))}">
      <textarea rows="2" maxlength="600" aria-label="Nội dung">${esc(it.text)}</textarea>
      ${key === "issues" ? `<select aria-label="Mức nghiêm trọng">${Object.entries(SEV).map(([k, v]) => `<option value="${k}" ${it.severity === k ? "selected" : ""}>${v}</option>`).join("")}</select>` : ""}
      <button type="button" class="icon" data-ie="del" aria-label="Xóa mục này">✕</button></div>`;
    let h = `<div class="ie"><p class="muted">Bạn chỉ sửa được phần <b>chữ</b> do AI viết. Số liệu, số người và trích dẫn gốc được giữ nguyên.</p>
      <label>Tóm tắt</label><textarea id="ieSummary" rows="4" maxlength="2000">${esc(s.summary || "")}</textarea>`;
    for (const [key, label] of LISTS) {
      if (!Array.isArray(s[key]) && key !== "highlights" && key !== "issues" && key !== "recommendations") continue;
      h += `<label>${label}</label><div class="ie-list" data-list="${key}">${(s[key] || []).map((it, i) => row(key, it, i)).join("")}</div>
        <button type="button" class="ghost small" data-ie="add" data-list="${key}">＋ Thêm mục</button>`;
    }
    if (s.retention_risk) h += `<label>Nguy cơ nghỉ việc</label><div class="ie-row"><select id="ieRisk">${[["cao", "Cao"], ["trung_binh", "Trung bình"], ["thap", "Thấp"], ["khong_ro", "Không rõ"]]
      .map(([k, v]) => `<option value="${k}" ${s.retention_risk.level === k ? "selected" : ""}>${v}</option>`).join("")}</select><textarea id="ieRiskReason" rows="2" maxlength="600">${esc(s.retention_risk.reason || "")}</textarea></div>`;
    const ths = (a.stats || []).flatMap(st => (st.themes || []).map(t => ({ ...t, q: st.question })));
    if (ths.length) {
      h += `<label>Chủ đề (đổi tên, mô tả, cảm xúc hoặc xóa chủ đề AI nhóm sai)</label>`;
      h += ths.map(t => `<div class="ie-theme" data-code="${esc(t.code)}"><span class="code">${esc(t.code)}</span>
        <input class="ie-name" maxlength="80" value="${esc(t.name)}" aria-label="Tên chủ đề ${esc(t.code)}">
        <select class="ie-sent" aria-label="Cảm xúc">${Object.entries(SENT).map(([k, v]) => `<option value="${k}" ${t.sentiment === k ? "selected" : ""}>${v}</option>`).join("")}</select>
        <input class="ie-desc" maxlength="300" value="${esc(t.description || "")}" placeholder="Mô tả" aria-label="Mô tả chủ đề ${esc(t.code)}">
        <label class="ie-del"><input type="checkbox"> Xóa</label><small class="muted">${t.count} người · ${esc(t.q.slice(0, 50))}</small></div>`).join("");
    }
    return h + `</div>`;
  }
  function readEditor(root) {
    const out = { summary: { summary: root.querySelector("#ieSummary").value }, themes: {} };
    for (const list of root.querySelectorAll(".ie-list")) {
      const key = list.dataset.list;
      out.summary[key] = [...list.querySelectorAll(".ie-row")].map(r => ({ text: r.querySelector("textarea").value, evidence: JSON.parse(r.dataset.ev || "[]"),
        ...(key === "issues" ? { severity: r.querySelector("select").value } : {}) })).filter(x => x.text.trim());
    }
    const risk = root.querySelector("#ieRisk");
    if (risk) out.summary.retention_risk = { level: risk.value, reason: root.querySelector("#ieRiskReason").value };
    for (const t of root.querySelectorAll(".ie-theme")) out.themes[t.dataset.code] = { name: t.querySelector(".ie-name").value, description: t.querySelector(".ie-desc").value,
      sentiment: t.querySelector(".ie-sent").value, deleted: t.querySelector(".ie-del input").checked };
    return out;
  }
  // Gan hanh vi them / xoa muc trong form
  function wireEditor(root) {
    root.addEventListener("click", (e) => {
      const b = e.target.closest("[data-ie]"); if (!b) return;
      if (b.dataset.ie === "del") b.closest(".ie-row").remove();
      if (b.dataset.ie === "add") {
        const key = b.dataset.list, list = root.querySelector(`.ie-list[data-list="${key}"]`);
        const d = document.createElement("div"); d.className = "ie-row"; d.dataset.list = key; d.dataset.ev = "[]";
        d.innerHTML = `<textarea rows="2" maxlength="600" aria-label="Nội dung"></textarea>${key === "issues" ? `<select aria-label="Mức nghiêm trọng">${Object.entries(SEV).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>` : ""}<button type="button" class="icon" data-ie="del" aria-label="Xóa mục này">✕</button>`;
        list.append(d); d.querySelector("textarea").focus();
      }
    });
  }

  // ------------------------------------------------------- giao dien khoi ----
  const CSS = `.ix-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:1rem}
.ix-idx{font-size:2.3rem;font-weight:800;color:var(--bd);line-height:1}.ix-lvl{display:inline-block;margin-left:.5rem;padding:.1rem .6rem;border-radius:99px;background:var(--bl);color:var(--b);font-size:.85rem;font-weight:600}
.ix-bar{display:flex;height:22px;border-radius:6px;overflow:hidden;background:#eef2f7;margin:.3rem 0}.ix-bar i{display:block;height:100%}
.ix-leg{display:flex;gap:.9rem;flex-wrap:wrap;font-size:.85rem;color:var(--mut)}.ix-leg b{color:var(--ink)}.ix-leg s{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:4px;text-decoration:none}
.ix-crit{display:grid;grid-template-columns:minmax(120px,1.4fr) 3fr 7.5rem;gap:.6rem;align-items:center;margin:.35rem 0;font-size:.92rem}.ix-crit>b{white-space:nowrap}
.ix-crit .hb{height:10px;background:#eef2f7;border-radius:5px;overflow:hidden}.ix-crit .hb i{display:block;height:100%}
.ix-kw{display:flex;flex-wrap:wrap;gap:.4rem}.ix-kw span{background:var(--bl);color:var(--bd);border-radius:99px;padding:.15rem .7rem;font-size:.88rem}.ix-kw b{color:var(--o)}
.ix-al{list-style:none;margin:0;padding:0}.ix-al li{padding:.5rem .7rem;border-left:4px solid var(--line);background:#fff;margin:.35rem 0;border-radius:0 8px 8px 0}
.ix-al .cao{border-color:var(--bad);background:var(--bad-soft)}.ix-al .trung_binh{border-color:#e69a00;background:var(--warn-soft)}.ix-al .thap{border-color:var(--b)}
.ix-up{color:var(--ok);font-weight:700}.ix-down{color:var(--bad);font-weight:700}
.ie label{display:block;margin-top:.9rem;font-weight:600}.ie textarea,.ie input[type=text],.ie input:not([type]),.ie select{width:100%}
.ie-row{display:flex;gap:.4rem;align-items:flex-start;margin:.3rem 0}.ie-row textarea{flex:1}.ie-row select{width:auto}
.ie-theme{display:grid;grid-template-columns:auto 1.2fr auto 2fr auto;gap:.4rem;align-items:center;margin:.4rem 0}.ie-theme small{grid-column:2/-1}
.ie-theme .ie-del{display:inline;font-weight:400;margin:0}.ie-theme .ie-del input{width:auto}
.ix-hero{border-top:4px solid var(--o)}
.ix-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:.7rem;margin:.4rem 0 .9rem}
.ix-kpi{background:var(--bl);border-radius:12px;padding:.7rem .9rem}.ix-kpi .l{font-size:.82rem;color:var(--mut)}.ix-kpi .v{font-size:1.7rem;font-weight:800;color:var(--bd);line-height:1.2}
.ix-kpi .v small{font-size:.9rem;font-weight:600;color:var(--mut)}.ix-kpi .s{font-size:.8rem;color:var(--mut)}
.ix-kpi.risk-cao{background:var(--bad-soft)}.ix-kpi.risk-cao .v{color:var(--bad)}.ix-kpi.risk-trung_binh{background:var(--warn-soft)}
.ix-chip{display:inline-block;padding:.05rem .55rem;border-radius:99px;font-size:.8rem;font-weight:600;white-space:nowrap}
.ix-chip.pos{background:#e3f8ec;color:#137a43}.ix-chip.neu{background:#eef1f5;color:#5b6775}.ix-chip.neg{background:#fdecea;color:#b3261e}
.ix-th{padding:.6rem 0;border-bottom:1px solid var(--line)}.ix-th:last-of-type{border-bottom:0}
.ix-th.serious{background:#fff6f5;border-left:4px solid #b3261e;padding-left:.7rem;border-radius:0 8px 8px 0}
.ix-th-head{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem}.ix-th-head b{font-weight:700}.ix-th-n{margin-left:auto;font-size:.9rem;color:var(--mut)}.ix-th-n b{color:var(--ink)}
.ix-th .hb{height:8px;background:#eef2f7;border-radius:4px;overflow:hidden;margin:.35rem 0}.ix-th .hb i{display:block;height:100%}
.ix-th-desc{font-size:.9rem}.ix-th-bg{font-size:.85rem;color:var(--mut);margin-top:.15rem}.ix-th-q{font-size:.88rem;color:var(--mut);font-style:italic;margin-top:.15rem}
.ix-th-qn{font-size:.85rem;color:var(--mut);margin:.9rem 0 .2rem;font-weight:600}.ix-th-qn:first-child{margin-top:0}
.ix-sec{margin:1.6rem 0 .6rem;color:var(--mut);font-size:1rem;text-transform:uppercase;letter-spacing:.04em}
.ix-rec{margin:.3rem 0 .6rem;padding-left:1.2rem}.ix-rec li{margin:.35rem 0}
@media(max-width:700px){.ie-theme{grid-template-columns:1fr}.ix-crit{grid-template-columns:1fr}}`;
  function injectCss() {
    if (typeof document === "undefined" || document.getElementById("ix-css")) return;
    const s = document.createElement("style"); s.id = "ix-css"; s.textContent = CSS; document.head.append(s);
  }
  const COL = { pos: "#1fc16b", neu: "#9aa7b5", neg: "#d9534f" };
  const stack = (o) => {
    if (!o.total) return `<p class="muted">Chưa có dữ liệu.</p>`;
    const p = (k) => Math.round(1000 * o[k] / o.total) / 10;
    return `<div class="ix-bar" role="img" aria-label="Tích cực ${p("pos")}%, trung lập ${p("neu")}%, tiêu cực ${p("neg")}%">${["pos", "neu", "neg"].map(k => `<i style="width:${p(k)}%;background:${COL[k]}" title="${SENT[{ pos: "tich_cuc", neu: "trung_lap", neg: "tieu_cuc" }[k]]}: ${o[k]} (${p(k)}%)"></i>`).join("")}</div>
      <div class="ix-leg">${[["pos", "Tích cực"], ["neu", "Trung lập"], ["neg", "Tiêu cực"]].map(([k, l]) => `<span><s style="background:${COL[k]}"></s>${l}: <b>${p(k)}%</b> (${o[k]})</span>`).join("")}</div>`;
  };
  const evLinks = (codes) => (codes || []).map(c => `<a class="code" href="#ev-${esc(c)}" data-ev="${esc(c)}">${esc(c)}</a>`).join(" ");
  const scoreColor = (m) => (m >= 4 ? "#1fc16b" : m >= 3.3 ? "#7cc96b" : m >= 3 ? "#e6a700" : "#d9534f");

  // ------------------------------------- dashboard: phan tich trong tam ----
  const unv = (l) => (l && l.length ? ` <span class="unv" title="Con số không khớp số liệu đã tính">⚠ chưa khớp số liệu: ${esc(l.join(", "))}</span>` : "");
  const SENT_CLS = { tich_cuc: "pos", trung_lap: "neu", tieu_cuc: "neg" };
  const chip = (s, extra = "") => (s ? `<span class="ix-chip ${SENT_CLS[s]}">${SENT[s]}${extra}</span>` : `<span class="muted">–</span>`);
  const pct1 = (x) => (x === null || x === undefined ? "–" : `${Math.round(x * 1000) / 10}%`.replace(".", ","));
  const RISK = { cao: "Cao", trung_binh: "Trung bình", thap: "Thấp", khong_ro: "Chưa rõ" };

  // Cam xuc cua mot van de: theo chu de duoc trich (da so), y kien nghiem trong = tieu cuc, cau thang diem = % muc thap
  function issueSentiment(row, view) {
    const th = new Map(view.themes.map(t => [t.code, t])), q = new Map(view.items.map(it => [it.id, it]));
    const cnt = { tich_cuc: 0, trung_lap: 0, tieu_cuc: 0 };
    for (const c of row.evidence) {
      if (th.has(c)) cnt[th.get(c).sentiment] = (cnt[th.get(c).sentiment] || 0) + th.get(c).count;
      else if (/^K\d+$/.test(c)) cnt.tieu_cuc += 1000;
    }
    const best = Object.entries(cnt).sort((a, b) => b[1] - a[1])[0];
    if (best[1] > 0) return { s: best[0] };
    const sc = row.evidence.map(c => q.get(c)).find(it => it && it.kind === "scale" && it.low_pct !== null);
    return sc ? { s: "tieu_cuc", pct: sc.low_pct } : null;
  }

  // Tat ca chu de y kien mo (+ y kien nghiem trong), xep theo so luot
  function themesHtml(view) {
    const serious = view.items.filter(it => it.serious);
    const qs = view.items.filter(it => (it.themes || []).length);
    if (!qs.length && !serious.length) return `<p class="muted">Chưa có nhóm chủ đề. Chạy “✨ Phân tích bằng AI” để AI nhóm các ý kiến mở thành chủ đề.</p>`;
    const base = view.themeBase || view.n;
    const row = (t) => `<div class="ix-th${t.serious ? " serious" : ""}">
      <div class="ix-th-head"><a class="code" href="#ev-${esc(t.code)}" data-ev="${esc(t.code)}">${esc(t.code)}</a><b>${esc(t.name)}</b>${chip(t.sentiment)}
        <span class="ix-th-n"><b>${t.count}</b> lượt · <b>${pct1(base ? t.count / base : null)}</b></span></div>
      <div class="hb"><i style="width:${Math.min(100, Math.round(100 * (base ? t.count / base : 0)))}%;background:${COL[SENT_CLS[t.sentiment]] || COL.neu}"></i></div>
      ${t.description ? `<div class="ix-th-desc">${esc(t.description)}</div>` : ""}
      ${t.by_group ? `<div class="ix-th-bg">Theo nhóm: ${Object.entries(t.by_group).sort((a, b) => b[1] - a[1]).map(([g, c]) => `${esc(g)} <b>${c}</b>`).join(" · ")}</div>` : ""}
      ${(t.examples || []).slice(0, 2).map(e => `<div class="ix-th-q">“${esc(e)}”</div>`).join("")}</div>`;
    let h = "";
    for (const it of view.items) {
      const ts = [...(it.themes || [])].sort((a, b) => b.count - a.count);
      if (!ts.length && !it.serious) continue;
      if (qs.length + serious.length > 1 || it.serious) h += `<div class="ix-th-qn">Câu <span class="code">${esc(it.id)}</span> ${esc(it.question)}</div>`;
      if (it.serious) h += row({ code: it.serious.code, name: "Ý kiến nghiêm trọng (xúc phạm, quấy rối, ép buộc, an toàn…)", sentiment: "tieu_cuc",
        count: it.serious.count, description: "Hệ thống tự phát hiện theo từ khóa. Cần xác minh và xử lý riêng, bảo vệ người phản ánh.",
        by_group: it.serious.by_group, examples: [], serious: true });
      h += ts.map(row).join("");
      if (it.no_content) h += `<p class="muted" style="margin:.3rem 0 0">${it.no_content} người trả lời không có nội dung cụ thể.</p>`;
    }
    return h + `<p class="muted" style="margin-bottom:0">% tính trên ${base} người trả lời khảo sát. Một ý kiến có thể thuộc nhiều chủ đề. Bấm mã để xem chi tiết.</p>`;
  }

  // ----------------------------------------------- bieu do duong co bo loc ----
  // Ve bang lineChartHtml / pickNorm cua app.js (trang web). Chay trong Node (test) khong co app.js -> bo qua bieu do.
  // Bo loc (chon nhom tieu chi / cau hoi, tim kiem, chon chi so) xu ly bang uy quyen su kien tren document:
  // khung bieu do ve lai bang innerHTML van chay, khong can goi ham gan su kien sau khi ve.
  const CHARTS = {}; let chartSeq = 0;
  const canChart = () => typeof globalThis.lineChartHtml === "function";
  const MAX_LINES = 8;
  const short = (t, n = 48) => (t.length > n ? t.slice(0, n - 1) + "…" : t);
  const qCode = (it, i) => `C${i + 1}`;

  // 1 ky: truc X = nhom tieu chi (hoac cau hoi), chi so = diem TB /5 hoac % dong thuan (muc 4-5)
  function critData(view, crit) {
    const scored = view.items.filter(it => it.kind === "scale" && it.mean5 !== null && !it.alone);
    const order = new Map(scored.map((it, i) => [it.id, i]));
    const byId = new Map(scored.map(it => [it.id, it]));
    const agreeOf = (list) => { const t = list.reduce((a, it) => a + it.pos + it.neu + it.neg, 0); return t ? Math.round(100 * list.reduce((a, it) => a + it.pos, 0) / t) : null; };
    const groups = [...crit.groups].sort((a, b) => Math.min(...a.items.map(i => order.get(i.id))) - Math.min(...b.items.map(i => order.get(i.id))))
      .map(g => ({ key: g.key, label: g.label, mean5: g.mean5, agree: agreeOf(g.items.map(i => byId.get(i.id))), n: g.items.length }));
    const questions = view.items.map((it, i) => ({ it, i })).filter(({ it }) => byId.has(it.id))
      .map(({ it, i }) => ({ key: it.id, code: qCode(it, i), label: it.question, mean5: it.mean5, agree: agreeOf([it]), answered: it.answered, group: groupOf(crit, it.id) }));
    return { groups, questions };
  }
  const groupOf = (crit, id) => crit.groups.find(g => g.items.some(i => i.id === id))?.label || "";
  function critChart(c) {
    const list = c.mode === "q" ? c.data.questions : c.data.groups;
    const rows = list.filter(r => c.sel[c.mode].includes(r.key));
    if (!rows.length) return `<p class="muted">Chọn ít nhất một ${c.mode === "q" ? "câu hỏi" : "nhóm tiêu chí"} để vẽ biểu đồ.</p>`;
    const agree = c.metric === "agree";
    return globalThis.lineChartHtml({ title: "Điểm theo tiêu chí", unit: agree ? "%" : "/5", min: agree ? 0 : 1, max: agree ? 100 : 5, decimals: agree ? 0 : 2,
      yTitle: agree ? "% đồng thuận" : "Điểm /5", gapNote: false,
      x: rows.map(r => (c.mode === "q" ? `${r.code} ${short(r.label, 28)}` : r.label)),
      series: [{ name: agree ? "% đồng thuận (chọn mức 4–5)" : "Điểm trung bình (thang 5)", values: rows.map(r => (agree ? r.agree : r.mean5)),
        notes: rows.map(r => (c.mode === "q" ? `${r.code}: ${r.label}${r.group ? ` · nhóm ${r.group}` : ""} · ${r.answered} trả lời` : `${r.n} câu hỏi trong nhóm`)) }] });
  }
  // Nhieu ky: truc X = cac ky, moi cau hoi mot duong (+ diem gan ket chung)
  function trendChart(c) {
    const tr = c.tr, rows = tr.rows.filter(r => c.sel.q.includes(r.key));
    const series = [];
    if (c.sel.q.includes("__index")) series.push({ name: "Điểm gắn kết chung", values: tr.index, notes: tr.rounds.map((r, i) => `${tr.n[i]} người trả lời`) });
    for (const r of rows) series.push({ name: short(r.question, 60), code: r.code, values: r.vals,
      notes: r.vals.map((v, i) => (v === null ? "" : `${r.question} · ${tr.rounds[i].label}`)) });
    if (!series.length) return `<p class="muted">Chọn ít nhất một câu hỏi để vẽ biểu đồ.</p>`;
    return globalThis.lineChartHtml({ title: "So sánh các kỳ", unit: "/5", min: 1, max: 5, yTitle: "Điểm /5", x: tr.rounds.map(r => `${r.label} (${r.n} người)`), series });
  }
  const pickHtml = (items, sel, label) => `<div class="pk ix-pk"><div class="pk-head"><input type="search" class="pk-q" data-ixq placeholder="Tìm ${label} theo nội dung hoặc mã…" aria-label="Tìm ${label}">
      <span class="pk-n muted">Đã chọn ${sel.length}/${Math.min(MAX_LINES, items.length)}</span><button type="button" class="ghost small" data-ixall>Chọn lại mặc định</button></div>
    <div class="pk-list">${items.map(i => `<label class="pk-it" data-s="${esc(nrm(`${i.code || ""} ${i.label} ${i.hint || ""}`))}"><input type="checkbox" value="${esc(i.key)}" ${sel.includes(i.key) ? "checked" : ""}>${i.code ? `<span class="code">${esc(i.code)}</span>` : ""}<span>${esc(i.label)}</span>${i.hint ? `<small class="muted">${esc(i.hint)}</small>` : ""}</label>`).join("")}</div>
    <div class="pk-err err"></div></div>`;
  function chartBlock(c) {
    let ctl = "", items;
    if (c.kind === "crit") {
      items = c.mode === "q" ? c.data.questions.map(q => ({ key: q.key, code: q.code, label: q.label, hint: q.group }))
        : c.data.groups.map(g => ({ key: g.key, label: g.label, hint: `${g.n} câu` }));
      ctl = `<div class="row" style="margin-bottom:.4rem"><label class="muted" style="margin:0">Trục ngang <select data-ixm="mode" style="width:auto">
          <option value="g" ${c.mode === "g" ? "selected" : ""}>Nhóm tiêu chí</option><option value="q" ${c.mode === "q" ? "selected" : ""}>Từng câu hỏi</option></select></label>
        <label class="muted" style="margin:0">Chỉ số <select data-ixm="metric" style="width:auto">
          <option value="mean" ${c.metric === "mean" ? "selected" : ""}>Điểm trung bình (/5)</option><option value="agree" ${c.metric === "agree" ? "selected" : ""}>Mức độ đồng thuận (% chọn 4–5)</option></select></label></div>`;
    } else {
      items = [{ key: "__index", label: "Điểm gắn kết chung", hint: "trung bình mọi câu" },
        ...c.tr.rows.map(r => ({ key: r.key, code: r.code, label: r.question, hint: `${r.count}/${c.tr.rounds.length} kỳ${r.delta === null ? "" : ` · ${r.delta > 0 ? "+" : ""}${String(r.delta).replace(".", ",")}`}` }))];
    }
    const sel = c.kind === "crit" ? c.sel[c.mode] : c.sel.q;
    return ctl + pickHtml(items, sel, c.kind === "crit" && c.mode === "g" ? "nhóm tiêu chí" : "câu hỏi") + `<div class="ix-lcbox">${c.kind === "crit" ? critChart(c) : trendChart(c)}</div>`;
  }
  function newChart(c) { const id = `ixc${++chartSeq}`; CHARTS[id] = c; return `<div class="ix-lcw" data-ixc="${id}">${chartBlock(c)}</div>`; }
  function critChartHtml(view, crit) {
    if (!canChart() || !crit) return "";
    const data = critData(view, crit);
    if (data.questions.length < 2) return "";
    const c = { kind: "crit", data, mode: "g", metric: "mean", sel: { g: data.groups.slice(0, MAX_LINES * 3).map(g => g.key), q: data.questions.slice(0, 12).map(q => q.key) } };
    c.def = { g: [...c.sel.g], q: [...c.sel.q] };
    return `<h4 style="margin:1rem 0 .3rem">Biểu đồ đường theo tiêu chí</h4>` + newChart(c);
  }
  function trendChartHtml(tr) {
    if (!canChart()) return "";
    tr.rows.forEach((r, i) => { r.key = `t${i}`; r.code = `C${i + 1}`; });
    const moved = [...tr.rows].filter(r => r.delta !== null).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 4).map(r => r.key);
    const c = { kind: "trend", tr, sel: { q: ["__index", ...moved] } };
    c.def = { q: [...c.sel.q] };
    return `<h4 style="margin:.2rem 0 .3rem">Biểu đồ đường theo kỳ</h4><p class="muted" style="margin:0 0 .4rem">Mặc định hiện điểm gắn kết chung và 4 câu thay đổi nhiều nhất; chọn thêm hoặc bỏ bớt câu hỏi ở dưới (tối đa ${MAX_LINES} đường).</p>` + newChart(c);
  }
  if (typeof document !== "undefined") {
    const redraw = (box, full) => {
      const c = CHARTS[box.dataset.ixc]; if (!c) return;
      if (full) { const q = box.querySelector("[data-ixq]")?.value || ""; box.innerHTML = chartBlock(c); if (q) { const inp = box.querySelector("[data-ixq]"); inp.value = q; filter(box, q); } }
      else box.querySelector(".ix-lcbox").innerHTML = c.kind === "crit" ? critChart(c) : trendChart(c);
    };
    const filter = (box, v) => { const q = nrm(v); box.querySelectorAll(".pk-it").forEach(r => r.classList.toggle("hidden", !!q && !q.split(" ").every(w => r.dataset.s.includes(w)))); };
    document.addEventListener("change", (e) => {
      const box = e.target.closest?.("[data-ixc]"); if (!box) return;
      const c = CHARTS[box.dataset.ixc]; if (!c) return;
      if (e.target.matches("select[data-ixm]")) { c[e.target.dataset.ixm] = e.target.value; redraw(box, e.target.dataset.ixm === "mode"); return; }
      if (!e.target.matches(".pk-it input")) return;
      const key = c.kind === "crit" ? c.mode : "q", sel = c.sel[key], err = box.querySelector(".pk-err");
      err.textContent = "";
      if (e.target.checked && sel.length >= MAX_LINES && (c.kind !== "crit" || c.mode === "q")) {
        e.target.checked = false; err.textContent = `Chọn tối đa ${MAX_LINES} ${c.kind === "crit" ? "câu hỏi" : "đường"} để biểu đồ không bị rối.`; return;
      }
      c.sel[key] = e.target.checked ? [...sel, e.target.value] : sel.filter(k => k !== e.target.value);
      box.querySelector(".pk-n").textContent = `Đã chọn ${c.sel[key].length}/${Math.min(MAX_LINES, box.querySelectorAll(".pk-it").length)}`;
      redraw(box, false);
    });
    document.addEventListener("input", (e) => { const box = e.target.closest?.("[data-ixc]"); if (box && e.target.matches("[data-ixq]")) filter(box, e.target.value); });
    document.addEventListener("click", (e) => {
      const b = e.target.closest?.("[data-ixall]"); if (!b) return;
      const box = b.closest("[data-ixc]"), c = CHARTS[box.dataset.ixc];
      if (c) { c.sel = { ...c.sel, ...JSON.parse(JSON.stringify(c.def)) }; redraw(box, true); }
    });
  }

  function panelHtml(view, o = {}) {
    injectCss();
    const crit = criteria(view.items), sent = sentiment(view.items, view.themes);
    const texts = o.texts || view.items.flatMap(it => it.texts || []);
    const kw = keywords(texts), prev = o.prev || null, al = alerts(view, crit, prev), pr = priority(view), tr = trend(o.rounds);
    const s = view.summary, withAi = o.summary !== false;
    let h = "";

    // ===== 1. Tom tat
    if (withAi) {
      const nps = view.items.find(it => it.nps !== null && it.nps !== undefined), risk = s?.retention_risk;
      const openNeg = sent.open.total ? sent.open.neg / sent.open.total : null;
      const tiles = [["Người trả lời", `${view.n}`, ""],
        crit ? ["Điểm gắn kết", `${crit.index}<small>/5</small>`, crit.level] : null,
        nps ? ["eNPS", `${nps.nps > 0 ? "+" : ""}${nps.nps}`, nps.nps < 0 ? "Âm: phản đối nhiều hơn ủng hộ" : "Dương"] : null,
        risk ? ["Nguy cơ nghỉ việc", RISK[risk.level] || "Chưa rõ", "", `risk-${risk.level}`] : null,
        openNeg !== null ? ["Ý kiến mở tiêu cực", pct1(openNeg), `${sent.open.neg}/${sent.open.total} lượt nhắc`] : null].filter(Boolean);
      h += `<div class="card ix-hero"><h3 style="margin-top:0">1. Tóm tắt kết quả</h3>
        <div class="ix-kpis">${tiles.map(([l, v, sub, cls]) => `<div class="ix-kpi ${cls || ""}"><div class="l">${l}</div><div class="v">${v}</div>${sub ? `<div class="s">${esc(sub)}</div>` : ""}</div>`).join("")}</div>`;
      if (s?.note) h += `<div class="notice warn" style="margin-top:.8rem">${esc(s.note)}</div>`;
      h += s?.summary ? `<p class="summary" style="margin-bottom:0">${esc(s.summary)}${unv(s.summary_unverified)}</p>`
        : `<p class="muted" style="margin-bottom:0">Chạy “✨ Phân tích bằng AI” để có bản tóm tắt, nhóm chủ đề ý kiến mở và đề xuất giữ chân.</p>`;
      h += `</div>`;
    }

    // ===== 2. Van de noi bat (xep hang + cam xuc)
    h += `<div class="card"><h3 style="margin-top:0">${withAi ? "2. " : ""}Vấn đề nổi bật</h3>` + (pr.length ? `<div class="tbl-wrap"><table><thead><tr><th>#</th><th>Vấn đề</th><th>Mức</th><th>Cảm xúc</th><th class="n">Ảnh hưởng</th><th class="n">Điểm</th><th>Nguồn</th></tr></thead><tbody>${pr.map(r => {
        const se = issueSentiment(r, view);
        return `<tr><td>${r.rank}</td><td>${esc(r.text)} ${evLinks(r.evidence)}${unv(r.unverified)}</td><td><span class="sev sev-${r.severity}">${SEV[r.severity]}</span></td>
          <td>${se ? chip(se.s, se.pct !== undefined ? ` ${se.pct}%` : "") : chip(null)}</td><td class="n">${r.reach === null ? "–" : Math.round(r.reach * 100) + "%"}</td><td class="n">${r.score}</td><td>${r.source}</td></tr>`;
      }).join("")}</tbody></table></div>
      <p class="muted" style="margin-bottom:0">Xếp theo điểm ưu tiên = mức nghiêm trọng (cao 3, trung bình 2, thấp 1) × (0,3 + tỷ lệ người bị ảnh hưởng). Cảm xúc lấy từ chủ đề ý kiến mở được trích; với câu thang điểm là % chọn mức thấp.</p>` : `<p class="muted">Chưa có vấn đề nào cần ưu tiên.</p>`) + `</div>`;

    // ===== 3. Nhom chu de y kien mo (so luot, %)
    h += `<div class="card"><h3 style="margin-top:0">${withAi ? "3. " : ""}Nhóm chủ đề ý kiến mở</h3>${themesHtml(view)}</div>`;

    // ===== 4. De xuat giu chan
    if (withAi) {
      const hrLike = !!s?.retention_risk || view.items.some(it => /nghỉ việc|gắn bó|giữ chân|enps|giới thiệu công ty|nơi đáng làm việc/i.test(it.question));
      h += `<div class="card"><h3 style="margin-top:0">4. ${hrLike ? "Đề xuất giữ chân nhân viên" : "Đề xuất hành động"}</h3>`;
      if (!s) h += `<p class="muted" style="margin-bottom:0">Chạy “✨ Phân tích bằng AI” để có đề xuất.</p>`;
      else {
        const r = s.retention_risk;
        if (r) h += `<div class="risk ${esc(r.level)}"><b>Mức nguy cơ nghỉ việc:</b><span class="lvl">${RISK[r.level] || "Chưa rõ"}</span><p>${esc(r.reason || "")} ${evLinks(r.evidence)}${unv(r.unverified)}</p></div>`;
        else if (hrLike) h += `<div class="risk khong_ro"><b>Mức nguy cơ nghỉ việc:</b><span class="lvl">Chưa đủ dữ liệu</span><p>Bản phân tích chưa có kết luận nguy cơ nghỉ việc. Hãy kiểm tra dữ liệu đầu vào trước khi đưa ra nhận định.</p></div>`;
        const list = (arr) => `<ul class="ix-rec">${arr.map(it => `<li>${esc(it.text)} ${evLinks(it.evidence)}${unv(it.unverified)}</li>`).join("")}</ul>`;
        if (s.quick_actions?.length) h += `<h4>Việc nên làm ngay <small class="muted">(30 ngày tới)</small></h4>${list(s.quick_actions)}`;
        if (s.recommendations?.length) h += `<h4>${s.quick_actions?.length ? "Đề xuất dài hạn" : "Đề xuất"}</h4>${list(s.recommendations)}`;
        if (!r && !s.quick_actions?.length && !s.recommendations?.length) h += `<p class="muted">AI chưa đưa ra đề xuất.</p>`;
      }
      h += `</div>`;
    }

    h += `<h3 class="ix-sec">Chỉ số chi tiết</h3>`;
    // 38
    h += `<div class="card"><h3 style="margin-top:0">Điểm gắn kết &amp; tiêu chí</h3>`;
    if (crit) {
      h += `<div><span class="ix-idx">${crit.index}</span><span class="muted"> / 5</span><span class="ix-lvl">${crit.level}</span></div>
        <p class="muted">Trung bình ${crit.items} câu thang điểm / sao / NPS (NPS quy về thang 5). ${crit.basis === "group" ? "Nhóm theo tiêu đề cột trong file." : "Nhóm tiêu chí tự nhận theo nội dung câu hỏi; câu không thuộc tiêu chí nào xếp vào “Tiêu chí khác”."}</p>`;
      h += crit.groups.map(g => `<div class="ix-crit" title="${esc(g.items.map(i => i.question).join("\n"))}"><span>${esc(g.label)} <small class="muted">(${g.items.length} câu)</small></span>
        <div class="hb"><i style="width:${Math.round(g.mean5 * 20)}%;background:${scoreColor(g.mean5)}"></i></div><b>${g.mean5} <small class="muted">${g.level}</small></b></div>`).join("");
      h += critChartHtml(view, crit);
    } else h += `<p class="muted">Chưa có câu thang điểm / sao / NPS nào để tính điểm gắn kết.</p>`;
    h += `</div>`;
    // 52
    h += `<div class="card"><h3 style="margin-top:0">Cảnh báo</h3>` + (al.length ? `<ul class="ix-al">${al.map(a => `<li class="${a.level}"><span class="sev sev-${a.level}">${SEV[a.level]}</span> ${esc(a.text)} ${evLinks(a.evidence)}</li>`).join("")}</ul>`
      : `<p class="muted">Không phát hiện chỉ số thấp hay xu hướng xấu nào.</p>`) +
      `<p class="muted" style="margin-bottom:0">Quy tắc: câu dưới 3/5, từ 30% chọn mức thấp, NPS âm, chủ đề tiêu cực từ 25% người nhắc, nhóm thấp hơn mức chung 0,5 điểm${prev ? ", giảm từ 0,3 điểm so với kỳ trước" : ""}, mẫu dưới ${TH.mid_n} người.</p></div>`;
    // 54
    // 34 + 47
    h += `<div class="card"><h3 style="margin-top:0">Biểu đồ cảm xúc</h3><div class="ix-grid"><div><b>Từ câu thang điểm</b><p class="muted" style="margin:.1rem 0">Mức 4–5 là tích cực, 3 trung lập, 1–2 tiêu cực (NPS: 9–10 / 7–8 / 0–6).</p>${stack(sent.scale)}</div>
      <div><b>Từ ý kiến mở</b><p class="muted" style="margin:.1rem 0">Tính theo lượt nhắc của các chủ đề AI đã nhóm.</p>${view.themes.length ? stack(sent.open) : `<p class="muted">Cần chạy “✨ Phân tích bằng AI” để có cảm xúc của ý kiến mở.</p>`}</div></div></div>`;
    // 36
    h += `<div class="card"><h3 style="margin-top:0">Từ khóa nổi bật</h3>` + (kw.length ? `<div class="ix-kw">${kw.map(k => `<span>${esc(k.word)} <b>${k.count}</b></span>`).join("")}</div>
      <p class="muted" style="margin-bottom:0">Số bên cạnh là số người nhắc tới. Chỉ hiện từ có từ 2 người nhắc trở lên, đã bỏ từ nối thông dụng.</p>` : `<p class="muted">Chưa đủ ý kiến mở (cần ít nhất 2 người nhắc cùng một từ).</p>`) + `</div>`;
    // 41 + 50
    h += `<div class="card"><h3 style="margin-top:0">So sánh các kỳ khảo sát</h3>` + (tr ? trendChartHtml(tr) + trendHtml(tr) : (o.compareHint || `<p class="muted">Cần ít nhất 2 kỳ có câu trả lời. Dùng “Tạo phiên bản mới” của khảo sát để khảo sát lại, rồi quay lại đây.</p>`)) + `</div>`;
    return h;
  }
  function trendHtml(tr) {
    const head = tr.rounds.map((r, i) => `<th class="n">${esc(r.label)}<br><small class="muted">${r.n} người</small></th>`).join("");
    const max = 5, w = 100 / tr.rounds.length;
    let h = `<div class="ix-grid"><div><b>Điểm gắn kết chung theo kỳ</b>` + tr.rounds.map((r, i) => `<div class="ix-crit"><span>${esc(r.label)}</span><div class="hb"><i style="width:${(tr.index[i] ?? 0) * 20}%;background:${scoreColor(tr.index[i] ?? 0)}"></i></div><b>${tr.index[i] ?? "–"}</b></div>`).join("") + `</div>`;
    const dI = tr.index[tr.index.length - 1] !== null && tr.index[0] !== null ? r2(tr.index[tr.index.length - 1] - tr.index[0]) : null;
    h += `<div><b>Xu hướng</b><p style="margin:.3rem 0">${dI === null ? "Chưa đủ dữ liệu." : dI > 0.05 ? `<span class="ix-up">▲ Tăng ${dI} điểm</span> từ kỳ đầu đến kỳ gần nhất.` : dI < -0.05 ? `<span class="ix-down">▼ Giảm ${Math.abs(dI)} điểm</span> từ kỳ đầu đến kỳ gần nhất.` : "Gần như không đổi."}</p>
      <p class="muted">Số người trả lời: ${tr.n.join(" → ")}${tr.nps.some(x => x !== null) ? `<br>NPS: ${tr.nps.map(x => x ?? "–").join(" → ")}` : ""}</p></div></div>`;
    h += `<div class="tbl-wrap" style="margin-top:.8rem"><table><thead><tr><th>Câu hỏi (thang 5)</th>${head}<th class="n">Thay đổi</th></tr></thead><tbody>` + tr.rows.map(r => `<tr><td>${r.code ? `<span class="code">${esc(r.code)}</span> ` : ""}${esc(r.question)}</td>` +
      r.vals.map(v => `<td class="n">${v ?? "–"}</td>`).join("") + `<td class="n">${r.delta === null ? "–" : r.delta > 0.05 ? `<span class="ix-up">▲ ${r.delta}</span>` : r.delta < -0.05 ? `<span class="ix-down">▼ ${Math.abs(r.delta)}</span>` : "＝"}</td></tr>`).join("") + `</tbody></table></div>
      <p class="muted" style="margin-bottom:0">Các câu hỏi được ghép giữa các kỳ theo nội dung câu hỏi giống nhau. Sắp xếp từ giảm nhiều nhất đến tăng nhiều nhất.</p>`;
    return h;
  }

  // -------------------------------------------------------- 60. xuat Excel ----
  const safe = (v) => (typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? "'" + v : v);
  const aoa = (rows) => rows.map(r => r.map(safe));
  function workbookRows(view, o = {}) {
    const crit = criteria(view.items), sent = sentiment(view.items, view.themes);
    const texts = o.texts || view.items.flatMap(it => it.texts || []);
    const al = alerts(view, crit, o.prev || null), pr = priority(view), kw = keywords(texts), tr = trend(o.rounds);
    const pct = (a, t) => (t ? Math.round(1000 * a / t) / 10 : 0);
    const sheets = [];
    sheets.push(["Tổng quan", [["Tiêu đề", o.title || ""], ["Số người trả lời", view.n], ["Điểm gắn kết (thang 5)", crit?.index ?? ""], ["Mức", crit?.level ?? ""],
      ["Cảm xúc từ thang điểm: tích cực %", pct(sent.scale.pos, sent.scale.total)], ["trung lập %", pct(sent.scale.neu, sent.scale.total)], ["tiêu cực %", pct(sent.scale.neg, sent.scale.total)],
      ["Cảm xúc từ ý kiến mở: tích cực %", pct(sent.open.pos, sent.open.total)], ["trung lập %", pct(sent.open.neu, sent.open.total)], ["tiêu cực %", pct(sent.open.neg, sent.open.total)],
      [], ["Tiêu chí", "Điểm TB (thang 5)", "Mức", "Số câu"], ...(crit?.groups || []).map(g => [g.label, g.mean5, g.level, g.items.length])]]);
    sheets.push(["Từng câu hỏi", [["Mã", "Câu hỏi", "Loại", "Số trả lời", "TB (thang 5)", "% mức cao", "% mức thấp", "NPS"],
      ...view.items.map(it => [it.id, it.question, it.kind === "scale" ? "Thang điểm" : it.kind === "text" ? "Câu mở" : "Lựa chọn", it.answered, it.mean5 ?? "", it.high_pct ?? "", it.low_pct ?? "", it.nps ?? ""])]]);
    const dist = [["Mã", "Câu hỏi", "Lựa chọn / mức", "Số lượng", "Tỷ lệ %"]];
    for (const it of view.items) { const t = it.dist.reduce((s, d) => s + d[1], 0); for (const d of it.dist) dist.push([it.id, it.question, d[0], d[1], pct(d[1], it.kind === "choice" ? it.answered || t : t)]); }
    sheets.push(["Phân bố", dist]);
    sheets.push(["Chủ đề", [["Mã", "Câu hỏi", "Chủ đề", "Cảm xúc", "Số người", "Tỷ lệ %", "Mô tả", "Trích dẫn"],
      ...view.themes.map(t => [t.code, t.question, t.name, SENT[t.sentiment] || "", t.count, Math.round(1000 * t.share) / 10, t.description || "", (t.examples || []).join(" | ")])]]);
    sheets.push(["Từ khóa", [["Từ khóa", "Số người nhắc"], ...kw.map(k => [k.word, k.count])]]);
    sheets.push(["Cảnh báo", [["Mức", "Nội dung", "Mã bằng chứng"], ...al.map(a => [SEV[a.level], a.text, a.evidence.join(", ")])]]);
    sheets.push(["Ưu tiên", [["Thứ tự", "Vấn đề", "Mức", "Ảnh hưởng %", "Điểm ưu tiên", "Nguồn", "Mã bằng chứng"],
      ...pr.map(r => [r.rank, r.text, SEV[r.severity], r.reach === null ? "" : Math.round(r.reach * 100), r.score, r.source, r.evidence.join(", ")])]]);
    const s = view.summary;
    if (s) {
      const ai = [["Mục", "Nội dung", "Mức", "Mã bằng chứng"], ["Tóm tắt", s.summary || ""]];
      for (const [k, label] of LISTS) for (const it of s[k] || []) ai.push([label, it.text, it.severity ? SEV[it.severity] : "", (it.evidence || []).join(", ")]);
      if (s.limitations) ai.push(["Hạn chế dữ liệu", s.limitations]);
      sheets.push(["Nhận xét AI", ai]);
    }
    if (view.segments) sheets.push(["So sánh nhóm", [[view.segments.question || "Nhóm", "Số người", "Điểm chung (thang 5)", "Đủ mẫu"], ...view.segments.groups.map(g => [g.group, g.n, g.index ?? "", g.enough ? "Có" : "Không (<8)"])]]);
    if (tr) sheets.push(["So sánh kỳ", [["Câu hỏi", ...tr.rounds.map(r => `${r.label} (${r.n} người)`), "Thay đổi"], ["Điểm gắn kết chung", ...tr.index.map(x => x ?? ""), ""],
      ...tr.rows.map(r => [r.question, ...r.vals.map(v => v ?? ""), r.delta ?? ""])]]);
    return sheets.map(([n, rows]) => [n, aoa(rows)]);
  }
  async function exportXlsx(view, o = {}) {
    const XLSX = await globalThis.FileImport.loadSheetJS();
    const wb = XLSX.utils.book_new();
    for (const [name, rows] of workbookRows(view, o)) {
      const ws = XLSX.utils.aoa_to_sheet(rows);
      ws["!cols"] = rows.reduce((w, r) => { r.forEach((c, i) => { w[i] = Math.min(60, Math.max(w[i] || 8, String(c ?? "").length + 2)); }); return w; }, []).map(wch => ({ wch }));
      XLSX.utils.book_append_sheet(wb, ws, name);
    }
    const slug = nrm(o.title || "ket-qua").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "ket-qua";
    XLSX.writeFile(wb, `phan-tich-${slug}-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  globalThis.Insights = { TH, nrm, viewFromSurvey, viewFromFile, adaptSurveyStat, adaptFileStat, criteria, sentiment, keywords, alerts, priority, trend,
    applyEdit, editorHtml, readEditor, wireEditor, panelHtml, workbookRows, exportXlsx, injectCss };
})();