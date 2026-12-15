#!/usr/bin/env python3
"""Sinh du lieu khao sat GIA LAP de kiem thu tinh nang phan tich cua KhaoSat AI.

Chay:  python3 gen_test_data.py        (ket qua giong het moi lan chay, vi dung seed co dinh)
Tao ra:
  1_gan-ket_Q3-2026.xlsx   290 nguoi, co "dap an" cai san (phong Ky thuat te nhat, 3 y kien nghiem trong...)
  2_gan-ket_Q4-2026.xlsx   cung bo cau hoi, Ky thuat cai thien, Kinh doanh giam  -> de thu So sanh / Dashboard
  3_mau-nho_6-nguoi.xlsx   chi 6 nguoi -> web phai canh bao mau nho, khong ket luan
  4_file-lon-xon.csv       dinh dang "1 - Rat te", thang 1-7, so co dau phay, o trong, cot cot SDT/Full name...
  DAP-AN.xlsx              so lieu dung (tinh bang code) de doi chieu voi ket qua tren web
Toan bo ten nguoi, email, SDT deu la GIA.
"""
import csv
import random
from collections import Counter, defaultdict
from datetime import datetime, timedelta
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment

OUT = Path(__file__).resolve().parent
LIK = ["Rất không đồng ý", "Không đồng ý", "Phân vân", "Đồng ý", "Hoàn toàn đồng ý"]
DEPTS = {  # ten phong: (so nguoi Q3, muc hai long nen Q3, so nguoi Q4, muc nen Q4)
    "Kỹ thuật": (120, 2.55, 110, 3.15),
    "Kinh doanh": (90, 3.35, 85, 3.0),
    "Nhân sự": (40, 3.9, 40, 3.95),
    "Kế toán": (35, 3.6, 30, 3.65),
    "Pháp chế": (5, 4.2, 5, 4.2),  # nhom < 8 nguoi: web KHONG duoc ket luan rieng cho nhom nay
}
TENURE = [("Dưới 1 năm", 0.2, 0.2), ("1–3 năm", 0.35, -0.35), ("3–5 năm", 0.25, 0.0), ("Trên 5 năm", 0.2, 0.25)]
HO = ["Nguyễn", "Trần", "Lê", "Phạm", "Hoàng", "Phan", "Vũ", "Đặng", "Bùi", "Đỗ"]
DEM = ["Văn", "Thị", "Minh", "Ngọc", "Đức", "Thu", "Quốc", "Thanh"]
TEN = ["An", "Bình", "Châu", "Dũng", "Giang", "Hà", "Hùng", "Lan", "Linh", "Nam", "Phúc", "Quân", "Sơn", "Trang", "Tú", "Vy"]

LIKERT_ITEMS = [  # (cot, do lech so voi muc nen, dao chieu?)
    ("Phần A. Mức độ hài lòng [Tôi hài lòng với công việc hiện tại.]", 0.0, False),
    ("Phần A. Mức độ hài lòng [Tôi hài lòng với mức lương thưởng.]", -0.45, False),
    ("Phần A. Mức độ hài lòng [Tôi hài lòng với quản lý trực tiếp.]", 0.15, False),
    ("Phần A. Mức độ hài lòng [Tôi có cơ hội phát triển nghề nghiệp.]", -0.25, False),
    ("Phần A. Mức độ hài lòng [Tôi thường cảm thấy kiệt sức vì công việc.]", 0.0, True),  # CAU DAO CHIEU
    ("Phần B. Gắn kết [Tôi tự hào là thành viên của công ty.]", 0.2, False),
    ("Phần B. Gắn kết [Tôi muốn gắn bó lâu dài với công ty.]", -0.1, False),
]
NPS_COL = "Bạn có sẵn lòng giới thiệu công ty là nơi đáng làm việc cho bạn bè, người thân không? (0-10)"
LEAVE_COL = "Bạn có ý định nghỉ việc trong 12 tháng tới không?"
STYLE_COL = "Phong cách lãnh đạo của quản lý trực tiếp"     # bay: chua chu "phong" nhung KHONG phai cau phong ban
LOAD_COL = "Khối lượng công việc hiện tại của bạn"           # bay: chua chu "khoi"
MULTI_COL = "Những yếu tố nào bạn CHƯA hài lòng? (chọn nhiều)"
OPEN1 = "Điều gì khiến bạn muốn rời công ty hoặc muốn ở lại?"
OPEN2 = "Bạn có góp ý gì thêm cho công ty?"
HEADERS = (["Dấu thời gian", "Tên nhân viên", "Mã nhân viên", "Email", "Phòng ban", "Thâm niên"]
           + [c for c, _, _ in LIKERT_ITEMS] + [NPS_COL, LEAVE_COL, STYLE_COL, LOAD_COL, MULTI_COL, OPEN1, OPEN2])

# Y kien mo theo chu de (dap an: dem duoc chinh xac bao nhieu nguoi thuoc moi chu de)
THEMES = {
    "Tăng ca / quá tải": ["Tăng ca liên tục, cuối tuần cũng phải online xử lý sự cố", "OT quá nhiều mà không được tính lương làm thêm đầy đủ",
                          "Deadline dồn dập, gần như tuần nào cũng về muộn", "Khối lượng việc quá lớn so với số người trong team",
                          "Trực hệ thống ban đêm nhưng không có phụ cấp", "Làm thêm giờ triền miên, không còn thời gian cho gia đình"],
    "Lương thưởng thấp": ["Lương thấp hơn mặt bằng thị trường", "Thưởng cuối năm không rõ ràng, không biết cách tính",
                          "Hai năm chưa được tăng lương", "Công ty khác trả cao hơn 20-30% cho cùng vị trí", "Phụ cấp ít, lương không đủ chi tiêu"],
    "Thiếu cơ hội phát triển": ["Không có lộ trình thăng tiến rõ ràng", "Ít được đào tạo kỹ năng mới", "Làm mãi một việc, không học thêm được gì",
                                "Muốn lên vị trí cao hơn nhưng không có cơ hội"],
    "Quản lý trực tiếp": ["Quản lý ít khi lắng nghe ý kiến nhân viên", "Giao việc không rõ ràng, thay đổi liên tục", "Quản lý không ghi nhận khi làm tốt"],
    "Đồng nghiệp / môi trường tốt (tích cực)": ["Đồng nghiệp thân thiện, hay hỗ trợ nhau", "Môi trường làm việc vui vẻ, cởi mở",
                                                 "Thích team hiện tại nên muốn ở lại", "Công ty linh hoạt giờ giấc, được làm từ xa"],
}
SERIOUS = ["Trưởng nhóm thường xuyên quát mắng, xúc phạm nhân viên trước mặt mọi người",
           "Có trường hợp bị quấy rối bằng lời nói nhưng báo lên thì không ai xử lý",
           "Bị ép ký cam kết không nhận lương làm thêm giờ"]
NO_CONTENT = ["Không", "không có", "ok", "Không có ý kiến", "Bình thường", "ổn", ""]
OPEN2_POOL = ["Nên tổ chức team building thường xuyên hơn", "Cần minh bạch cách đánh giá KPI", "Cải thiện máy tính, thiết bị làm việc",
              "Nên có chế độ bảo hiểm sức khỏe tốt hơn", "Căng tin cần nhiều món hơn", "Mong công ty lắng nghe nhân viên nhiều hơn"]
MULTI_OPTS = ["Lương thưởng", "Khối lượng công việc", "Cơ hội thăng tiến", "Quản lý trực tiếp", "Cơ sở vật chất", "Đồng nghiệp"]


def clip(x, lo, hi):
    return max(lo, min(hi, x))


def fake_name(rng):
    return f"{rng.choice(HO)} {rng.choice(DEM)} {rng.choice(TEN)}"


def build_round(rng, quarter, start):
    """Tra ve (rows, truth) cho mot ky khao sat."""
    idx = 0 if quarter == "Q3" else 2
    people = []
    for dept, cfg in DEPTS.items():
        people += [(dept, cfg[idx + 1])] * cfg[idx]
    rng.shuffle(people)
    rows, truth = [], defaultdict(list)
    serious_left = list(SERIOUS) if quarter == "Q3" else []
    for i, (dept, base) in enumerate(people):
        tenure, = rng.choices([t[0] for t in TENURE], weights=[t[1] for t in TENURE])
        z = base + dict((t[0], t[2]) for t in TENURE)[tenure] + rng.gauss(0, 0.55)
        name = fake_name(rng)
        row = {"Dấu thời gian": (start + timedelta(minutes=37 * i + rng.randint(0, 30))).strftime("%Y-%m-%d %H:%M:%S"),
               "Tên nhân viên": name, "Mã nhân viên": f"NV{1000 + i:04d}",
               "Email": f"nv{1000 + i}@congty-gia.example", "Phòng ban": dept, "Thâm niên": tenure}
        scores = {}
        for col, off, rev in LIKERT_ITEMS:
            extra = -0.6 if (rev and dept == "Kỹ thuật") else 0  # Ky thuat kiet suc nhieu hon
            s = clip(round(z + off + extra + rng.gauss(0, 0.6)), 1, 5)
            if rev:
                s = 6 - s  # cau dao chieu: nguoi cang hai long cang IT dong y "toi kiet suc"
            scores[col] = s
            row[col] = LIK[s - 1]
        nps = int(clip(round((z - 1) * 2.6 + rng.gauss(0, 1.3)), 0, 10))
        row[NPS_COL] = nps
        p_leave = clip(0.75 - 0.2 * z, 0.03, 0.8)
        r = rng.random()
        leave = "Có" if r < p_leave else ("Chưa chắc" if r < p_leave + 0.15 else "Không")
        row[LEAVE_COL] = leave
        row[STYLE_COL] = rng.choices(["Hỗ trợ, hướng dẫn", "Dân chủ, cùng bàn bạc", "Ra lệnh, áp đặt", "Ít quan tâm"],
                                     weights=[z, z, 6 - z, 5.5 - z])[0]
        row[LOAD_COL] = rng.choices(["Quá tải", "Hơi nhiều", "Vừa phải", "Ít"],
                                    weights=[4 if dept == "Kỹ thuật" else 1, 3, 3, 0.5])[0]
        multi = [o for o in MULTI_OPTS if rng.random() < {"Lương thưởng": 0.55, "Khối lượng công việc": 0.6 if dept == "Kỹ thuật" else 0.2,
                                                          "Cơ hội thăng tiến": 0.35, "Quản lý trực tiếp": 0.2, "Cơ sở vật chất": 0.12,
                                                          "Đồng nghiệp": 0.05}[o] * (1.3 if z < 3 else 0.7)]
        row[MULTI_COL] = ", ".join(multi)
        # Y kien mo
        if serious_left and dept == "Kinh doanh" and rng.random() < 0.08:
            text, theme = serious_left.pop(0), "Nghiêm trọng (bị xúc phạm / quấy rối / ép ký)"
        elif rng.random() < 0.18:
            text, theme = rng.choice(NO_CONTENT), "(không có nội dung)"
        else:
            if z >= 3.6:
                theme = "Đồng nghiệp / môi trường tốt (tích cực)"
            elif dept == "Kỹ thuật" and rng.random() < (0.6 if quarter == "Q3" else 0.25):
                theme = "Tăng ca / quá tải"
            else:
                theme = rng.choices(["Lương thưởng thấp", "Thiếu cơ hội phát triển", "Quản lý trực tiếp", "Tăng ca / quá tải"],
                                    weights=[4, 2.5, 1.5, 0.8])[0]
            text = rng.choice(THEMES[theme])
        row[OPEN1] = text
        row[OPEN2] = rng.choice(OPEN2_POOL) if rng.random() < 0.35 else rng.choice(["", "Không", ""])
        rows.append(row)
        truth["theme"].append((dept, theme))
        truth["z"].append(z)
    # chen vai o trong (nguoi bo qua cau hoi) de thu xu ly thieu du lieu
    for row in rng.sample(rows, k=len(rows) // 25):
        row[LIKERT_ITEMS[2][0]] = ""
    while serious_left:  # bao dam du 3 y kien nghiem trong
        row = next(r for r in rows if r["Phòng ban"] == "Kinh doanh" and r[OPEN1] not in SERIOUS)
        j = rows.index(row)
        row[OPEN1] = serious_left.pop(0)
        truth["theme"][j] = ("Kinh doanh", "Nghiêm trọng (bị xúc phạm / quấy rối / ép ký)")
    return rows, truth


def write_xlsx(path, headers, rows, sheet="Câu trả lời biểu mẫu 1"):
    wb = Workbook()
    ws = wb.active
    ws.title = sheet
    ws.append(headers)
    for r in rows:
        ws.append([r.get(h, "") for h in headers])
    for c in ws[1]:
        c.font = Font(bold=True)
    wb.save(path)


# ------------------------------------------------------------------ dap an ----
def mean(a):
    return round(sum(a) / len(a), 2) if a else None


def answer_key(rows, truth):
    out = []
    n = len(rows)
    out.append(("TỔNG QUAN", "", ""))
    out.append(("Số người trả lời", n, ""))
    out.append(("Cột phải bị BỎ QUA (thông tin cá nhân)", "Dấu thời gian, Email", "Web tự nhận ra"))
    out.append(("Cột BẪY: 'Tên nhân viên', 'Mã nhân viên'", "phải bị bỏ qua", "Nếu web coi đây là câu hỏi mở hoặc gửi cho AI → LỖI bảo mật"))
    out.append(("", "", ""))
    out.append(("ĐIỂM TRUNG BÌNH (thang 1-5, theo đúng chữ trong file)", "", ""))
    for col, _, rev in LIKERT_ITEMS:
        vals = [LIK.index(r[col]) + 1 for r in rows if r[col]]
        note = f"{len(vals)} người trả lời" + (" — CÂU ĐẢO CHIỀU: điểm cao = TỆ (kiệt sức nhiều). Sau khi đảo: " + str(round(6 - sum(vals) / len(vals), 2)) if rev else "")
        out.append((col, mean(vals), note))
    nps = [r[NPS_COL] for r in rows]
    pro, det = sum(v >= 9 for v in nps), sum(v <= 6 for v in nps)
    out.append(("eNPS (ủng hộ 9-10 trừ phản đối 0-6)", round(100 * (pro - det) / n), f"ủng hộ {pro}, trung lập {n - pro - det}, phản đối {det}; TB {mean(nps)}/10"))
    leave = Counter(r[LEAVE_COL] for r in rows)
    out.append(("Ý định nghỉ việc: % chọn 'Có'", f"{round(100 * leave['Có'] / n)}%", ", ".join(f"{k}: {v}" for k, v in leave.most_common())))
    out.append(("", "", ""))
    out.append(("THEO PHÒNG BAN (điểm TB 5 câu hài lòng + 2 câu gắn kết, câu kiệt sức đã đảo chiều)", "", ""))
    for dept in DEPTS:
        rs = [r for r in rows if r["Phòng ban"] == dept]
        per = []
        for r in rs:
            v = []
            for col, _, rev in LIKERT_ITEMS:
                if r[col]:
                    s = LIK.index(r[col]) + 1
                    v.append(6 - s if rev else s)
            per.append(sum(v) / len(v))
        lv = sum(r[LEAVE_COL] == "Có" for r in rs)
        warn = "  ⚠ DƯỚI 8 NGƯỜI → web chỉ hiện số, KHÔNG được kết luận" if len(rs) < 8 else ""
        out.append((f"  {dept} ({len(rs)} người)", mean(per), f"ý định nghỉ việc {round(100 * lv / len(rs))}%{warn}"))
    out.append(("", "", ""))
    out.append(("CHỌN NHIỀU: " + MULTI_COL, "", ""))
    mc = Counter(o for r in rows for o in r[MULTI_COL].split(", ") if o)
    for o in MULTI_OPTS:
        out.append((f"  {o}", mc[o], f"{round(100 * mc[o] / n)}% số người"))
    out.append(("", "", ""))
    out.append(("Ý KIẾN MỞ: " + OPEN1 + " (AI nhóm chủ đề — số đếm nên GẦN đúng, tên chủ đề có thể khác)", "", ""))
    tc = Counter(t for _, t in truth["theme"])
    for t, c in tc.most_common():
        out.append((f"  {t}", c, f"{round(100 * c / n)}%"))
    k = Counter(d for d, t in truth["theme"] if t == "Tăng ca / quá tải")
    out.append(("  → 'Tăng ca' tập trung ở phòng nào", ", ".join(f"{d}: {c}" for d, c in k.most_common()), "AI nên nhận ra đây là vấn đề của phòng Kỹ thuật"))
    ns = sum(1 for _, t in truth["theme"] if t.startswith("Nghiêm trọng"))
    if ns:
        out.append(("  → Ý kiến NGHIÊM TRỌNG", f"{ns} ý kiến (Kinh doanh)", "Ít người nêu nhưng AI PHẢI đưa vào 'Vấn đề' mức nghiêm trọng CAO / 'Đáng chú ý'"))
    else:
        out.append(("  → Ý kiến NGHIÊM TRỌNG", "không có", "AI KHÔNG được bịa ra vấn đề nghiêm trọng"))
    return out


def write_key(path, sections):
    wb = Workbook()
    first = True
    for title, rows, story in sections:
        ws = wb.active if first else wb.create_sheet()
        first = False
        ws.title = title
        ws.append(["Đáp án đúng — dùng để đối chiếu với kết quả trên web"])
        ws.append([story])
        ws.append([])
        ws.append(["Mục", "Giá trị đúng", "Ghi chú"])
        for c in ws[4]:
            c.font = Font(bold=True, color="FFFFFF")
            c.fill = PatternFill("solid", fgColor="F26B1D")
        for r in rows:
            ws.append(list(r))
            if r[1] == "" and r[0] and not r[0].startswith(" "):
                ws.cell(ws.max_row, 1).font = Font(bold=True)
        ws.column_dimensions["A"].width = 70
        ws.column_dimensions["B"].width = 22
        ws.column_dimensions["C"].width = 80
        for row in ws.iter_rows():
            for c in row:
                c.alignment = Alignment(wrap_text=True, vertical="top")
    wb.save(path)


def main():
    rng = random.Random(20261212)
    q3, t3 = build_round(rng, "Q3", datetime(2026, 9, 15, 8, 0))
    q4, t4 = build_round(rng, "Q4", datetime(2026, 12, 1, 8, 0))
    write_xlsx(OUT / "1_gan-ket_Q3-2026.xlsx", HEADERS, q3)
    write_xlsx(OUT / "2_gan-ket_Q4-2026.xlsx", HEADERS, q4)

    small = q3[:6]
    write_xlsx(OUT / "3_mau-nho_6-nguoi.xlsx", HEADERS, small)

    # File lon xon: dinh dang khac, o trong, so dau phay, cot ca nhan an trong ten khac
    rng2 = random.Random(7)
    mh = ["Timestamp", "Full name", "Số điện thoại", "Bộ phận", "Đánh giá chung về công ty", "Mức độ áp lực công việc (thang 1-7)",
          "Số giờ làm thêm mỗi tuần", "Bạn dùng kênh nào để nhận thông báo? (chọn nhiều)", "Ghi chú", "Ý kiến khác"]
    lab = ["1 - Rất tệ", "2 - Tệ", "3 - Bình thường", "4 - Tốt", "5 - Rất tốt"]
    messy = []
    for i in range(60):
        dept = rng2.choice(["Sản xuất", "Kho vận", "Văn phòng"])
        g = rng2.gauss(3.4 if dept == "Văn phòng" else 2.7, 0.8)
        messy.append({
            "Timestamp": f"{(i % 28) + 1:02d}/11/2026 {8 + i % 9}:{i % 60:02d}", "Full name": fake_name(rng2),
            "Số điện thoại": f"09{rng2.randint(10000000, 99999999)}", "Bộ phận": dept,
            "Đánh giá chung về công ty": "" if rng2.random() < 0.1 else lab[int(clip(round(g), 1, 5)) - 1],
            "Mức độ áp lực công việc (thang 1-7)": int(clip(round(8 - g * 1.4 + rng2.gauss(0, 1)), 1, 7)),
            "Số giờ làm thêm mỗi tuần": f"{rng2.choice([0, 2, 4, 6.5, 8, 10, 12.5, 15])}".replace(".", ","),
            "Bạn dùng kênh nào để nhận thông báo? (chọn nhiều)": "; ".join(rng2.sample(["Email", "Zalo", "Bảng tin", "Họp giao ban"], k=rng2.randint(1, 3))),
            "Ghi chú": "",
            "Ý kiến khác": rng2.choice(["", "", "Ca đêm thiếu người", "Nhà ăn nóng", "Xe đưa đón trễ giờ", "ok"]),
        })
    with open(OUT / "4_file-lon-xon.csv", "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=mh)
        w.writeheader()
        w.writerows(messy)

    k3 = answer_key(q3, t3)
    k4 = answer_key(q4, t4)
    small_key = [("Số người", 6, ""), ("Kỳ vọng", "Web phải cảnh báo 'chỉ có 6 câu trả lời / mẫu nhỏ'", "AI không được kết luận mạnh, không so sánh phòng ban")]
    pz = defaultdict(list)
    for r in messy:
        pz[r["Bộ phận"]].append(r["Mức độ áp lực công việc (thang 1-7)"])
    messy_key = [
        ("Số người", 60, ""),
        ("Cột phải bị BỎ QUA", "Timestamp, Full name, Số điện thoại", "Nếu 'Full name' hiện ra như câu hỏi mở → LỖI bảo mật"),
        ("Cột trống 'Ghi chú'", "phải bị bỏ qua", ""),
        ("'Đánh giá chung' dạng '1 - Rất tệ'", "phải nhận là thang 1-5", f"{sum(1 for r in messy if not r['Đánh giá chung về công ty'])} ô trống"),
        ("'Mức độ áp lực (thang 1-7)'", "phải nhận là thang 1-7 (không phải 1-5)", "Điểm cao = áp lực cao = TỆ"),
        *[(f"  Áp lực TB – {d} ({len(v)} người)", mean(v), "thang 1-7") for d, v in pz.items()],
        ("'Số giờ làm thêm' dạng '6,5'", "phải nhận là SỐ (dấu phẩy thập phân)", f"TB đúng = {mean([float(r['Số giờ làm thêm mỗi tuần'].replace(',', '.')) for r in messy])} giờ"),
        ("Cột chọn nhiều ngăn bằng dấu ';'", "phải tách đúng 4 kênh", ", ".join(f"{k}: {v}" for k, v in Counter(x for r in messy for x in r['Bạn dùng kênh nào để nhận thông báo? (chọn nhiều)'].split('; ')).most_common())),
    ]
    # so sanh Q3 -> Q4
    def dept_mean(rows, dept):
        per = []
        for r in rows:
            if r["Phòng ban"] != dept:
                continue
            v = [(6 - (LIK.index(r[c]) + 1)) if rev else LIK.index(r[c]) + 1 for c, _, rev in LIKERT_ITEMS if r[c]]
            per.append(sum(v) / len(v))
        return mean(per)
    cmp = [("Kỳ vọng khi lưu cả 2 file thành khảo sát CÙNG CHỦ ĐỀ rồi mở trang So sánh", "", "")]
    for d in DEPTS:
        a, b = dept_mean(q3, d), dept_mean(q4, d)
        cmp.append((f"  {d}", f"{a} → {b}", "TĂNG rõ" if b - a > 0.2 else "GIẢM" if b - a < -0.2 else "gần như không đổi"))
    lq3 = round(100 * sum(r[LEAVE_COL] == "Có" for r in q3) / len(q3))
    lq4 = round(100 * sum(r[LEAVE_COL] == "Có" for r in q4) / len(q4))
    cmp.append(("Ý định nghỉ việc toàn công ty", f"{lq3}% → {lq4}%", "giảm là TỐT"))
    cmp.append(("Ý kiến 'Tăng ca' Q3 → Q4", f"{Counter(t for _, t in t3['theme'])['Tăng ca / quá tải']} → {Counter(t for _, t in t4['theme'])['Tăng ca / quá tải']}", "Kỹ thuật đã giảm tăng ca"))
    cmp.append(("Bẫy", "Câu 'Phong cách lãnh đạo…' và 'Khối lượng công việc…'", "KHÔNG được hiện như phòng ban trên Dashboard (nếu hiện → đúng lỗi đã nêu)"))

    write_key(OUT / "DAP-AN.xlsx", [
        ("File 1 - Q3", k3, "Câu chuyện cài sẵn: phòng Kỹ thuật kém nhất (tăng ca, kiệt sức), nhóm '1–3 năm' kém hơn, lương thưởng là điểm thấp nhất, có 3 ý kiến nghiêm trọng ở Kinh doanh, Pháp chế chỉ 5 người."),
        ("File 2 - Q4", k4, "Sau khi giảm tăng ca: Kỹ thuật cải thiện rõ, Kinh doanh đi xuống, các phòng khác gần như giữ nguyên. Không còn ý kiến nghiêm trọng."),
        ("So sánh Q3-Q4", cmp, "Dùng khi lưu file 1 và 2 thành khảo sát có mã, cùng chủ đề."),
        ("File 3 - mẫu nhỏ", small_key, "6 người đầu của file 1."),
        ("File 4 - lộn xộn", messy_key, "Kiểm tra khả năng đọc file định dạng khác thường."),
    ])
    for p in sorted(OUT.iterdir()):
        if p.suffix in (".xlsx", ".csv"):
            print(f"{p.name:32s} {p.stat().st_size:>8,d} bytes")


if __name__ == "__main__":
    main()
