# Đồng bộ code web app bán hàng lên GitHub (ghi đè, không cần copy/paste)

Công cụ là một dự án Apps Script **riêng**, không sửa gì vào web app.
Mỗi lần chạy `pushToGitHub`, toàn bộ file của web app (Code.gs, Index.html, appsscript.json, …)
được **ghi đè** vào thư mục `apps-script/` của repo `nhatgiang2004/bcn` bằng 1 commit.

## Cài đặt (làm 1 lần, khoảng 5 phút)

1. **Bật Apps Script API**: mở https://script.google.com/home/usersettings → bật *Google Apps Script API*.
2. **Lấy Mã tập lệnh của web app**: mở dự án web app bán hàng → ⚙️ *Cài đặt dự án* → mục *Mã nhận dạng* → sao chép **Mã tập lệnh (Script ID)**.
3. **Tạo token GitHub**: https://github.com/settings/personal-access-tokens/new
   - Repository access: *Only select repositories* → chọn `bcn`
   - Permissions → Repository → **Contents: Read and write**
   - Bấm *Generate token*, sao chép token.
4. **Tạo dự án đồng bộ**: https://script.google.com → *Dự án mới*, đặt tên "BCN GitHub Sync".
   - Dán nội dung `Code.gs` (thư mục này) vào file Code.
   - ⚙️ *Cài đặt dự án* → tích *Hiển thị tệp kê khai "appsscript.json"* → mở file `appsscript.json`, dán nội dung file `appsscript.json` (thư mục này).
   - ⚙️ *Cài đặt dự án* → *Thuộc tính tập lệnh* → thêm 2 dòng:
     - `GITHUB_TOKEN` = token ở bước 3
     - `APP_SCRIPT_ID` = mã ở bước 2
5. Chọn hàm **pushToGitHub** → **Chạy** → cấp quyền khi được hỏi. Xem *Nhật ký thực thi* để biết kết quả.

## Dùng hằng ngày
- Sửa web app xong → chạy `pushToGitHub` (1 cú bấm).
- Hoặc chạy **batTuDongDongBo** một lần: cứ 30 phút tự đẩy nếu code có thay đổi. Tắt bằng `tatTuDongDongBo`.

## Ghi chú
- File `apps-script/CHANGELOG.md` và `README.md` được giữ nguyên; các file cũ khác trong `apps-script/`
  không còn trong web app sẽ bị xóa để repo khớp đúng với web app.
- Các file ngoài `apps-script/` (index.html, manifest, icon, tools) không bị đụng tới.
