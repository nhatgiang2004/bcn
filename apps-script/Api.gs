/**
 * Api.gs – CHO PHÉP WEB APP CHẠY TRÊN GITHUB PAGES
 * ------------------------------------------------------------------
 * Thêm file này vào dự án Apps Script (bấm + → Tập lệnh → đặt tên Api).
 * KHÔNG cần sửa Code.gs hay Index.html.
 *
 * Trang https://nhatgiang2004.github.io/bcn/ gửi yêu cầu POST tới link /exec:
 *   {fn:'__html'}                 → trả về nội dung giao diện Index
 *   {fn:'tenHam', args:[...]}     → gọi hàm tenHam(...args) giống google.script.run
 * Hàm có tên kết thúc bằng "_" (hàm nội bộ) không gọi được từ ngoài,
 * giống quy tắc của google.script.run.
 */
function doPost(e) {
  let req = {};
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return apiJson_({ ok: false, error: 'Yêu cầu không hợp lệ.' });
  }
  const fn = String(req.fn || '');
  try {
    if (fn === '__html') return apiJson_({ ok: true, result: apiReadIndex_() });
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(fn) || /^(doGet|doPost)$/.test(fn)) {
      throw new Error('Không được phép gọi hàm "' + fn + '".');
    }
    let target = (typeof globalThis !== 'undefined') ? globalThis[fn] : undefined;
    if (typeof target !== 'function') {
      try { target = eval(fn); } catch (ignore) { target = undefined; } // fn đã kiểm tra chỉ gồm chữ/số
    }
    if (typeof target !== 'function') {
      let hasMain = false;
      try { hasMain = typeof eval('getSession') === 'function'; } catch (ignore) {}
      throw new Error(hasMain
        ? 'Không tìm thấy hàm "' + fn + '" trên máy chủ. Code.gs đang triển khai là bản cũ, hãy dán Code.gs mới nhất và triển khai Phiên bản mới.'
        : 'Máy chủ chưa có code chính (Code.gs). Dán Code.gs vào CÙNG dự án Apps Script của Google Sheet báo cáo, Lưu, rồi Triển khai → Phiên bản mới.');
    }
    const args = Array.isArray(req.args) ? req.args : [];
    return apiJson_({ ok: true, result: target.apply(null, args) });
  } catch (err) {
    return apiJson_({ ok: false, error: (err && err.message) ? err.message : String(err) });
  }
}

function apiReadIndex_() {
  const names = ['Index', 'index', 'Index.html', 'index.html'];
  for (let i = 0; i < names.length; i++) {
    try { return HtmlService.createHtmlOutputFromFile(names[i]).getContent(); } catch (e) {}
  }
  throw new Error('Dự án Apps Script chưa có file giao diện tên Index.');
}

function apiJson_(obj) {
  const text = JSON.stringify(obj, function (k, v) {
    // google.script.run không trả được Date; đổi sang chuỗi ISO cho an toàn
    if (this[k] instanceof Date) return this[k].toISOString();
    return v;
  });
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.JSON);
}
