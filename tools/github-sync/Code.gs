/**
 * BCN – ĐỒNG BỘ CODE WEB APP LÊN GITHUB (ghi đè)
 * ------------------------------------------------------------------
 * Dự án Apps Script RIÊNG (không đụng vào web app bán hàng).
 * Đọc toàn bộ file (Code.gs, Index.html, appsscript.json, ...) của web app
 * qua Apps Script API, rồi ghi đè vào thư mục apps-script/ của repo GitHub
 * bằng MỘT commit. Không có gì thay đổi thì không tạo commit.
 *
 * Script properties cần khai báo (Cài đặt dự án → Thuộc tính tập lệnh):
 *   GITHUB_TOKEN   : token GitHub (quyền Contents: Read and write trên repo bcn)
 *   APP_SCRIPT_ID  : Mã tập lệnh (Script ID) của web app bán hàng
 */
const SYNC = {
  REPO: 'nhatgiang2004/bcn',
  BRANCH: 'main',
  DIR: 'apps-script',
  KEEP: ['CHANGELOG.md', 'README.md']   // không xóa các file này trong apps-script/
};

/**
 * CÁCH KHAI BÁO NHANH (làm 1 lần):
 * 1. Dán token GitHub và Mã tập lệnh của web app vào 2 dòng bên dưới.
 * 2. Chọn hàm khaiBao ở thanh trên → bấm Chạy.
 * 3. Xóa token khỏi 2 dòng này (đưa về '') rồi bấm Lưu – token đã được cất trong Thuộc tính tập lệnh.
 */
function khaiBao() {
  const GITHUB_TOKEN = '';   // ví dụ: 'github_pat_11AB...'
  const APP_SCRIPT_ID = '';  // ví dụ: '1AbCdEf...' (Cài đặt dự án của web app → Mã tập lệnh)
  const props = PropertiesService.getScriptProperties();
  if (GITHUB_TOKEN) props.setProperty('GITHUB_TOKEN', GITHUB_TOKEN.trim());
  if (APP_SCRIPT_ID) props.setProperty('APP_SCRIPT_ID', APP_SCRIPT_ID.trim());
  const t = props.getProperty('GITHUB_TOKEN'), id = props.getProperty('APP_SCRIPT_ID');
  Logger.log('GITHUB_TOKEN: ' + (t ? 'ĐÃ CÓ (' + t.slice(0, 11) + '…)' : 'CHƯA CÓ'));
  Logger.log('APP_SCRIPT_ID: ' + (id || 'CHƯA CÓ'));
  if (t && id) Logger.log('Xong. Hãy xóa token khỏi code, Lưu, rồi chạy pushToGitHub.');
}

/** Chạy hàm này để đẩy code lên GitHub ngay. */
function pushToGitHub() {
  const props = PropertiesService.getScriptProperties();
  const token = String(props.getProperty('GITHUB_TOKEN') || '').trim();
  const scriptId = String(props.getProperty('APP_SCRIPT_ID') || '').trim();
  if (!token) throw new Error('Chưa khai báo GITHUB_TOKEN. Điền token vào hàm khaiBao rồi chạy khaiBao trước.');
  if (!scriptId) throw new Error('Chưa khai báo APP_SCRIPT_ID. Điền Mã tập lệnh của web app vào hàm khaiBao rồi chạy khaiBao trước.');

  // 1. Đọc toàn bộ file của web app
  const files = readAppFiles_(scriptId);
  if (!files.length) throw new Error('Không đọc được file nào từ web app.');

  // 2. Lấy commit mới nhất của nhánh
  const ref = gh_(token, 'GET', '/git/ref/heads/' + SYNC.BRANCH);
  const headSha = ref.object.sha;
  const headCommit = gh_(token, 'GET', '/git/commits/' + headSha);
  const baseTree = headCommit.tree.sha;

  // 3. Các file hiện có trong apps-script/ (để xóa file không còn trong web app)
  const existing = gh_(token, 'GET', '/git/trees/' + baseTree + '?recursive=1').tree
    .filter(function (t) { return t.type === 'blob' && t.path.indexOf(SYNC.DIR + '/') === 0; })
    .map(function (t) { return t.path; });

  // 4. Tạo blob cho từng file và cây thư mục mới
  const entries = [];
  const newPaths = {};
  files.forEach(function (f) {
    const path = SYNC.DIR + '/' + f.path;
    newPaths[path] = true;
    const blob = gh_(token, 'POST', '/git/blobs', { content: f.content, encoding: 'utf-8' });
    entries.push({ path: path, mode: '100644', type: 'blob', sha: blob.sha });
  });
  existing.forEach(function (p) {
    const name = p.slice(SYNC.DIR.length + 1);
    if (!newPaths[p] && SYNC.KEEP.indexOf(name) < 0 && name.indexOf('/') < 0) {
      entries.push({ path: p, mode: '100644', type: 'blob', sha: null }); // xóa
    }
  });
  const tree = gh_(token, 'POST', '/git/trees', { base_tree: baseTree, tree: entries });
  if (tree.sha === baseTree) {
    Logger.log('Code trên GitHub đã giống web app, không cần đẩy.');
    return 'Không có thay đổi.';
  }

  // 5. Tạo commit và cập nhật nhánh (ghi đè)
  const tz = Session.getScriptTimeZone() || 'Asia/Ho_Chi_Minh';
  const msg = 'Đồng bộ web app từ Apps Script – ' +
    Utilities.formatDate(new Date(), tz, 'dd/MM/yyyy HH:mm') +
    '\n\nFiles: ' + files.map(function (f) { return f.path; }).join(', ');
  const commit = gh_(token, 'POST', '/git/commits', { message: msg, tree: tree.sha, parents: [headSha] });
  gh_(token, 'PATCH', '/git/refs/heads/' + SYNC.BRANCH, { sha: commit.sha, force: true });

  Logger.log('Đã đẩy ' + files.length + ' file lên ' + SYNC.REPO + ' (commit ' + commit.sha.slice(0, 7) + ').');
  return 'OK ' + commit.sha.slice(0, 7);
}

/** Bật tự động đồng bộ mỗi 30 phút (chỉ tạo commit khi code có thay đổi). */
function batTuDongDongBo() {
  tatTuDongDongBo();
  ScriptApp.newTrigger('pushToGitHub').timeBased().everyMinutes(30).create();
  Logger.log('Đã bật tự động đồng bộ 30 phút/lần.');
}

/** Tắt tự động đồng bộ. */
function tatTuDongDongBo() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'pushToGitHub') ScriptApp.deleteTrigger(t);
  });
}

/* ================= nội bộ ================= */
function readAppFiles_(scriptId) {
  const res = UrlFetchApp.fetch('https://script.googleapis.com/v1/projects/' + encodeURIComponent(scriptId) + '/content', {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  if (code !== 200) {
    let hint = '';
    if (code === 403) hint = ' Hãy bật "Google Apps Script API" tại https://script.google.com/home/usersettings rồi chạy lại.';
    if (code === 404) hint = ' Kiểm tra lại APP_SCRIPT_ID (Mã tập lệnh của web app).';
    throw new Error('Không đọc được code web app (HTTP ' + code + ').' + hint + '\n' + res.getContentText().slice(0, 300));
  }
  const ext = { SERVER_JS: '.gs', HTML: '.html', JSON: '.json' };
  return (JSON.parse(res.getContentText()).files || []).map(function (f) {
    return { path: f.name + (ext[f.type] || '.txt'), content: f.source || '' };
  });
}

function gh_(token, method, path, body) {
  const opt = {
    method: method.toLowerCase(),
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    },
    muteHttpExceptions: true
  };
  if (body) { opt.contentType = 'application/json'; opt.payload = JSON.stringify(body); }
  const res = UrlFetchApp.fetch('https://api.github.com/repos/' + SYNC.REPO + path, opt);
  const code = res.getResponseCode();
  if (code < 200 || code >= 300) {
    let hint = '';
    if (code === 401) hint = ' GITHUB_TOKEN sai hoặc đã hết hạn.';
    if (code === 403 || code === 404) hint = ' Token chưa có quyền "Contents: Read and write" trên repo ' + SYNC.REPO + '.';
    throw new Error('GitHub báo lỗi HTTP ' + code + ' (' + method + ' ' + path + ').' + hint + '\n' + res.getContentText().slice(0, 300));
  }
  return JSON.parse(res.getContentText() || '{}');
}
