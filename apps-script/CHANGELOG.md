# Nhật ký thay đổi – Apps Script (Code.gs, Index.html)

Cách cập nhật: dán nội dung `Code.gs` và `Index.html` vào dự án Apps Script
(file Index tương ứng `Index.html`), sau đó **Deploy → Manage deployments → Edit → New version**.

## V435 – Bảng tổng hợp kết quả ra quân
- Menu mới **📋 BC Ra quân** (ADMIN, ADMIN1).
- Mỗi dòng 1 nhân viên (Họ tên - Bộ phận), cột theo Nhóm dịch vụ, mỗi nhóm tách
  Tăng mới / Tái tục (Số lg, Số tiền), cột Tổng cộng và Địa bàn; có dòng cộng theo đơn vị và Tổng cộng.
- Phân loại Tái tục: cột `Phân loại` / `Loại phát triển` / `Hình thức` trong DICH_VU nếu có;
  nếu không, tên/mã dịch vụ chứa "tái tục" hoặc "gia hạn". Còn lại là Tăng mới.
- In khổ A4 ngang, xuất Excel (.xls), chọn nhóm dịch vụ cần hiển thị, sửa được tiêu đề.
- Server: `getRaQuanReport(token, filters)`.

## V434 – Đánh giá kinh doanh tháng
- Menu **🏆 Đánh giá tháng**: tổng quan, nhận xét tự động, xếp loại điểm bán, đánh giá nhóm dịch vụ.
- Server: `getMonthlyEvaluation(token, filters)`.

## PRINT VIEW
- Nút PRINT VIEW (desktop) chỉ còn ở menu Chưa báo cáo.

## V433 – Sửa lỗi NHANVIEN không thấy số liệu
- Tên đăng nhập là số điện thoại bị Google Sheets mất số 0 đầu ở BAO_CAO.
- Thêm `loginKey_()` so sánh bỏ số 0 đầu; ghi mới định dạng Text.
- Hàm chạy 1 lần `repairReportUsernamesV433()` để sửa dữ liệu cũ.

## Trang mở app (index.html ở gốc repo)
- Sửa link manifest sai (`manifest-bdth.json` → `manifest-bcn.json`), nhờ đó "Thêm vào màn hình chính" nhận đúng tên, icon, chế độ standalone.
- Bỏ thẻ meta Apple bị lặp, bỏ favicon trùng, thống nhất phiên bản icon `?v=7`.
- Đổi tên app trong manifest từ "cccd" thành "Báo cáo Bán hàng - Bưu điện Thanh Hóa".

## Trang mở app – vào thẳng web app (theo file mẫu)
- `index.html` viết lại theo mẫu: web app nhúng toàn màn hình ngay khi mở, có màn hình chờ;
  sau 12 giây chưa tải xong thì hiện nút "Mở trực tiếp".

## V436 – Sửa lỗi "Không tìm thấy tệp HTML có tên index"
- `doGet()` tự tìm file giao diện theo các tên `Index`, `index`, `Index.html`, `index.html`;
  nếu không có file nào thì hiện hướng dẫn thay vì báo lỗi.
- Thêm thẻ viewport cho giao diện trên điện thoại.

## V437 – Trang mở app không bị "script.google.com đã từ chối kết nối"
- `apps-script/Index.html`: web app gửi tín hiệu `postMessage({bcn:'ready'})` cho trang mở app.
- `index.html`: chỉ ẩn màn hình chờ khi nhận tín hiệu; nếu 8 giây sau khi khung tải xong vẫn không có
  (Google từ chối nhúng) thì tự chuyển sang mở trực tiếp link Apps Script.

## V438 – Web app chạy trực tiếp trên GitHub Pages
- `index.html` (gốc repo) = nguyên giao diện `apps-script/Index.html` + khối `BCN-GITHUB` ở đầu `<head>`:
  link Apps Script (`BCN_APP_URL`), icon/manifest và lớp thay thế `google.script.run` gửi lệnh qua `fetch`.
- `apps-script/Api.gs` (file mới, thêm vào dự án Apps Script): `doPost` nhận lệnh từ GitHub và gọi đúng hàm trong Code.gs.
  Không sửa Code.gs / Index.html.
- Tạo lại `index.html` sau khi sửa giao diện: `python3 tools/build-github-index.py <APP_URL>`.
