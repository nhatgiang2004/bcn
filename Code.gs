const CONFIG = {
  USER_SHEET: 'NGUOI_DUNG',
  PROGRAM_SHEET: 'CHUONG_TRINH',
  SERVICE_SHEET: 'DICH_VU',
  TARGET_SHEET: 'CHI_TIEU',
  REPORT_SHEET: 'BAO_CAO',
  TONGHOP_SHEET: 'TONGHOP',
  MENU_SHEET: 'MENU',
  COMMISSION_SHEET: 'CO_CHE',
  SESSION_PREFIX: 'SESSION_',
  SESSION_TTL: 21600,
  MASTER_CACHE_TTL: 600
};

/** Phiên bản máy chủ – tăng mỗi lần cập nhật Code.gs (hiển thị trên app để so với giao diện). */
const APP_VERSION = 'V461';
function getAppVersion() { return APP_VERSION; }

const GITHUB_APP_URL = 'https://nhatgiang2004.github.io/bcn/index.html';
const GITHUB_RAW_INDEX = 'https://raw.githubusercontent.com/nhatgiang2004/bcn/main/index.html';

function doGet(e) {
  // V442: mở link /exec hiện NGAY giao diện (không còn màn "Đang chuyển…").
  // Giao diện lấy trực tiếp từ index.html trên GitHub => luôn giống link GitHub.
  // Nếu không tải được GitHub thì dùng file Index trong dự án Apps Script.
  let html = '';
  try {
    const res = UrlFetchApp.fetch(GITHUB_RAW_INDEX + '?t=' + Date.now(), { muteHttpExceptions: true });
    if (res.getResponseCode() === 200) html = res.getContentText('UTF-8');
  } catch (err) {}

  let output = null;
  if (html) {
    output = HtmlService.createHtmlOutput(html);
  } else {
    const names = ['Index', 'index', 'Index.html', 'index.html'];
    for (let i = 0; i < names.length && !output; i++) {
      try { output = HtmlService.createHtmlOutputFromFile(names[i]); } catch (err) {}
    }
  }
  if (!output) {
    return HtmlService.createHtmlOutput('Không tải được giao diện. Mở trực tiếp: ' + GITHUB_APP_URL)
      .setTitle('Báo cáo số liệu bán hàng');
  }
  return output
    .setTitle('Báo cáo số liệu bán hàng')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/* ================= AUTH ================= */

function login(username, password) {
  username = String(username || '').trim();
  password = String(password || '');
  if (!username || !password) return {success:false, message:'Vui lòng nhập Tên đăng nhập và Mật khẩu.'};

  const values = getSheetOrThrow(CONFIG.USER_SHEET).getDataRange().getValues();
  if (values.length < 2) return {success:false, message:'Danh sách người dùng chưa có dữ liệu.'};

  const map = headerMap(values[0]);
  ['Tên đơn vị','Bộ phận','Mã Bưu cục','Tên đăng nhập','Mật khẩu','Cấp quyền','Trạng thái','Họ tên']
    .forEach(h => { if (map[normalize(h)] === undefined) throw new Error(`Thiếu cột "${h}" trong NGUOI_DUNG.`); });

  const hash = sha256(password);
  let user = null;

  for (let r=1; r<values.length; r++) {
    const row = values[r];
    const u = String(row[map[normalize('Tên đăng nhập')]] || '').trim();
    const status = normalize(row[map[normalize('Trạng thái')]] || '');
    if (u !== username || ['khoa','inactive'].includes(status)) continue;

    const stored = String(row[map[normalize('Mật khẩu')]] || '').trim();
    if (stored.toLowerCase() !== hash.toLowerCase() && stored !== password) continue;

    user = {
      donVi: String(row[map[normalize('Tên đơn vị')]] || ''),
      boPhan: String(row[map[normalize('Bộ phận')]] || ''),
      maBC: String(row[map[normalize('Mã Bưu cục')]] || ''),
      username: u,
      role: String(row[map[normalize('Cấp quyền')]] || 'NHANVIEN').toUpperCase(),
      status: String(row[map[normalize('Trạng thái')]] || ''),
      hoTen: String(row[map[normalize('Họ tên')]] || ''),
      soDienThoai: map[normalize('Số điện thoại')] !== undefined ? String(row[map[normalize('Số điện thoại')]] || '') : ''
    };
    break;
  }

  if (!user) return {success:false, message:'Tên đăng nhập hoặc mật khẩu không đúng, hoặc tài khoản đang bị khóa.'};

  const token = Utilities.getUuid();
  const sessionData = JSON.stringify({user: user, expiresAt: Date.now() + CONFIG.SESSION_TTL * 1000});
  // CacheService có thể tự loại mục trước thời hạn; lưu thêm vào Script Properties
  // để phiên không bị mất ngay sau khi đăng nhập.
  CacheService.getScriptCache().put(CONFIG.SESSION_PREFIX + token, sessionData, CONFIG.SESSION_TTL);
  PropertiesService.getScriptProperties().setProperty(CONFIG.SESSION_PREFIX + token, sessionData);
  return {
    success: true,
    token: token,
    user: user,
    programs: getPrograms(),
    services: getServices(),
    targets: getTargets(user)
  };
}

function logout(token) {
  if (token) {
    CacheService.getScriptCache().remove(CONFIG.SESSION_PREFIX + token);
    PropertiesService.getScriptProperties().deleteProperty(CONFIG.SESSION_PREFIX + token);
  }
  return true;
}

function getSession(token) {
  if (!token) throw new Error('Phiên đăng nhập không hợp lệ.');

  const key = CONFIG.SESSION_PREFIX + token;
  let raw = CacheService.getScriptCache().get(key);

  // CacheService có thể bị evict sớm, nên lấy dự phòng từ Script Properties.
  if (!raw) {
    raw = PropertiesService.getScriptProperties().getProperty(key);
  }

  if (!raw) {
    throw new Error('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
  }

  let session;
  try {
    session = JSON.parse(raw);
  } catch (e) {
    PropertiesService.getScriptProperties().deleteProperty(key);
    throw new Error('Phiên đăng nhập không hợp lệ. Vui lòng đăng nhập lại.');
  }

  if (!session || !session.user || !session.expiresAt || Date.now() >= Number(session.expiresAt)) {
    CacheService.getScriptCache().remove(key);
    PropertiesService.getScriptProperties().deleteProperty(key);
    throw new Error('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
  }

  // Làm mới cache nếu lần này phải đọc từ Properties.
  CacheService.getScriptCache().put(key, raw, CONFIG.SESSION_TTL);
  return session.user;
}

function sha256(text) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
  return digest.map(b => {
    const v = (b < 0 ? b + 256 : b).toString(16);
    return v.length === 1 ? '0' + v : v;
  }).join('');
}

function createPasswordHash() {
  const plain = '123456'; // ĐỔI trước khi chạy
  Logger.log(sha256(plain));
}

/* ================= MASTER ================= */

function getDashboardData(token) {
  const user = getSession(token);
  return {
    user,
    programs: getPrograms(),
    services: getServices(),
    targets: getTargets(user)
  };
}

function getPrograms() {
  const cache = CacheService.getScriptCache();
  const cacheKey = 'MASTER_PROGRAMS_V1';
  const cached = cache.get(cacheKey);
  if (cached) {
    try { return JSON.parse(cached); } catch (e) {}
  }
  const values = getSheetOrThrow(CONFIG.PROGRAM_SHEET).getDataRange().getValues();
  if (values.length < 2) return [];
  const map = headerMap(values[0]);
  const nameIdx = findFirst(map, ['Tên chương trình','Chương trình']);
  const codeIdx = findFirst(map, ['Mã chương trình']);
  const statusIdx = findFirst(map, ['Trạng thái']);
  if (nameIdx < 0) throw new Error('CHUONG_TRINH phải có cột Tên chương trình.');

  const result = uniqueBy(values.slice(1).map(row => ({
    maCT: codeIdx >= 0 ? String(row[codeIdx] || '').trim() : '',
    tenCT: String(row[nameIdx] || '').trim(),
    status: statusIdx >= 0 ? normalizeMasterStatus_(row[statusIdx]) : 'Hoạt động'
  })).filter(x => x.tenCT && !['khoa','inactive'].includes(normalize(x.status))), x => x.tenCT);
  try { cache.put(cacheKey, JSON.stringify(result), CONFIG.MASTER_CACHE_TTL); } catch (e) {}
  return result;
}

function getServices() {
  const cache = CacheService.getScriptCache();
  const cacheKey = 'MASTER_SERVICES_V1';
  const cached = cache.get(cacheKey);
  if (cached) {
    try { return JSON.parse(cached); } catch (e) {}
  }
  const values = getSheetOrThrow(CONFIG.SERVICE_SHEET).getDataRange().getValues();
  if (values.length < 2) return [];
  const map = headerMap(values[0]);
  const maIdx = findFirst(map, ['Mã dịch vụ','Mã DV']);
  const tenIdx = findFirst(map, ['Tên dịch vụ','Dịch vụ']);
  const nhomIdx = findFirst(map, ['Nhóm dịch vụ']);
  const statusIdx = findFirst(map, ['Trạng thái']);
  const priceIdx = findFirst(map, ['Đơn giá', 'Gia', 'Giá dịch vụ']);
  if (tenIdx < 0) throw new Error('DICH_VU phải có cột Tên dịch vụ.');
  if (statusIdx < 0) throw new Error('DICH_VU phải có cột Trạng thái.');
  if (priceIdx < 0) throw new Error('DICH_VU phải có cột Đơn giá.');

  const result = values.slice(1).map(row => {
    const rawPrice = priceIdx >= 0 ? row[priceIdx] : '';
    const hasPrice =
      rawPrice !== '' &&
      rawPrice !== null &&
      rawPrice !== undefined &&
      String(rawPrice).trim() !== '';

    return {
      maDV: maIdx >= 0 ? String(row[maIdx] || '').trim() : '',
      tenDV: String(row[tenIdx] || '').trim(),
      nhomDV: nhomIdx >= 0 ? String(row[nhomIdx] || '').trim() : '',
      // null = Đơn giá đang để trống, cho phép nhập Doanh số thủ công.
      donGia: hasPrice ? numberOrZero_(rawPrice) : null,
      status: statusIdx >= 0 ? normalizeMasterStatus_(row[statusIdx]) : 'Hoạt động'
    };
  }).filter(x => x.tenDV && normalize(x.status) === normalize('Hoạt động'));
  try { cache.put(cacheKey, JSON.stringify(result), CONFIG.MASTER_CACHE_TTL); } catch (e) {}
  return result;
}

function clearMasterCache_() {
  const cache = CacheService.getScriptCache();
  cache.remove('MASTER_PROGRAMS_V1');
  cache.remove('MASTER_SERVICES_V1');
}

function getTargets(user) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.TARGET_SHEET);
  if (!sh) return {};
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return {};

  const map = headerMap(values[0]);
  const unitIdx = findFirst(map, ['Tên đơn vị']);
  const dateIdx = findFirst(map, ['Ngày','Ngày áp dụng']);
  const revenueIdx = findFirst(map, ['Chỉ tiêu doanh số','Doanh số chỉ tiêu']);
  const qtyIdx = findFirst(map, ['Chỉ tiêu sản lượng','Sản lượng chỉ tiêu']);

  const out = {};
  values.slice(1).forEach(row => {
    const unit = unitIdx >= 0 ? String(row[unitIdx] || '').trim() : '';
    if (unit && user.role !== 'ADMIN' && unit !== user.donVi) return;
    const date = dateIdx >= 0 ? normalizeDateKey_(row[dateIdx]) : '';
    out[`${unit}|${date}`] = {
      revenue: revenueIdx >= 0 ? numberOrZero_(row[revenueIdx]) : 0,
      qty: qtyIdx >= 0 ? numberOrZero_(row[qtyIdx]) : 0
    };
  });
  return out;
}

/* ================= REPORT CRUD ================= */

/**
 * Danh sách đối tượng để ADMIN/ADMIN1 nhập thay thế.
 * ADMIN: được chọn mọi đơn vị.
 * ADMIN1: chỉ được chọn các điểm bán thuộc Tên đơn vị của chính tài khoản.
 * Mỗi điểm bán phải ánh xạ được tới đúng một tài khoản NHANVIEN đang hoạt động.
 */
function getReplacementTargets(token) {
  const user = getSession(token);
  const role = String(user.role || '').trim().toUpperCase();
  if (role !== 'ADMIN' && role !== 'ADMIN1') {
    throw new Error('Chỉ ADMIN và ADMIN1 được sử dụng chức năng Nhập thay thế.');
  }

  const sh = getSheetOrThrow(CONFIG.USER_SHEET);
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return [];

  const map = headerMap(values[0]);
  ['Tên đơn vị','Bộ phận','Mã Bưu cục','Tên đăng nhập','Cấp quyền','Trạng thái','Họ tên']
    .forEach(h => {
      if (map[normalize(h)] === undefined) {
        throw new Error(`Thiếu cột "${h}" trong NGUOI_DUNG.`);
      }
    });

  const idx = name => map[normalize(name)];
  const myUnit = String(user.donVi || '').trim();
  const seen = {};
  const out = [];

  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    const roleRow = String(row[idx('Cấp quyền')] || '').trim().toUpperCase();
    const statusRow = String(row[idx('Trạng thái')] || '').trim();
    const unit = String(row[idx('Tên đơn vị')] || '').trim();
    const point = String(row[idx('Bộ phận')] || '').trim();
    const username = String(row[idx('Tên đăng nhập')] || '').trim();
    const hoTen = String(row[idx('Họ tên')] || '').trim();
    const maBC = String(row[idx('Mã Bưu cục')] || '').trim();

    if (roleRow !== 'NHANVIEN') continue;
    if (!username || !unit || !point) continue;
    if (normalize(statusRow) && normalize(statusRow) !== normalize('Hoạt động')) continue;
    if (role === 'ADMIN1' && normalize(unit) !== normalize(myUnit)) continue;

    // Chống trùng điểm bán trong danh mục chọn.
    const key = normalize(unit) + '|' + normalize(point);
    if (seen[key]) continue;
    seen[key] = true;

    out.push({
      donVi: unit,
      boPhan: point,
      maBC: maBC,
      username: username,
      hoTen: hoTen
    });
  }

  out.sort((a,b) => {
    const u = a.donVi.localeCompare(b.donVi, 'vi', {sensitivity:'base'});
    if (u) return u;
    return a.boPhan.localeCompare(b.boPhan, 'vi', {sensitivity:'base'});
  });
  return out;
}

/**
 * Nhập thay thế: ADMIN/ADMIN1 chọn đơn vị + điểm bán.
 * Hệ thống xác định tài khoản NHANVIEN sở hữu điểm bán rồi thay thế toàn bộ
 * báo cáo cùng ngày + chương trình của điểm bán đó.
 */
function saveReplacementReport(token, reportDate, program, details, targetUnit, targetPoint) {
  const user = getSession(token);
  const role = String(user.role || '').trim().toUpperCase();
  if (role !== 'ADMIN' && role !== 'ADMIN1') {
    throw new Error('Chỉ ADMIN và ADMIN1 được sử dụng chức năng Nhập thay thế.');
  }

  const unit = String(targetUnit || '').trim();
  const point = String(targetPoint || '').trim();
  if (!unit) throw new Error('Vui lòng chọn Tên đơn vị.');
  if (!point) throw new Error('Vui lòng chọn Tên điểm bán.');
  if (role === 'ADMIN1' && normalize(unit) !== normalize(String(user.donVi || '').trim())) {
    throw new Error('ADMIN1 chỉ được nhập thay thế cho Tên đơn vị của mình.');
  }

  validateReportInputs_(reportDate, program, details);

  const targets = getReplacementTargets(token).filter(x =>
    normalize(x.donVi) === normalize(unit) && normalize(x.boPhan) === normalize(point)
  );
  if (!targets.length) {
    throw new Error(`Không tìm thấy tài khoản NHANVIEN đang hoạt động cho điểm bán "${point}" thuộc đơn vị "${unit}".`);
  }
  if (targets.length > 1) {
    throw new Error(`Điểm bán "${point}" thuộc đơn vị "${unit}" đang có nhiều tài khoản. Vui lòng kiểm tra lại NGUOI_DUNG.`);
  }

  const targetUser = getUserByUsername_(targets[0].username);
  if (!targetUser) throw new Error('Không tìm thấy tài khoản sở hữu điểm bán được chọn.');

  const sh = getOrCreateReportSheet_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const found = findReplacementReportRows_(sh, reportDate, program, targetUser.donVi, targetUser.boPhan);

    found.rows.forEach(x => {
      if (x.trangThai === 'Đã duyệt') {
        throw new Error('Báo cáo của điểm bán đã được duyệt, không thể nhập thay thế.');
      }
    });

    // Xóa bản ghi cũ của đúng đơn vị + điểm bán + ngày + chương trình.
    found.sheetRows.sort((a,b) => b-a).forEach(r => sh.deleteRow(r));
    markTongHopDirty_();

    const result = appendReportRows_(sh, targetUser, reportDate, program, details, 'Đã nhập');
    result.message = found.sheetRows.length
      ? 'Đã nhập thay thế và cập nhật báo cáo cho điểm bán được chọn.'
      : 'Đã nhập báo cáo thay thế cho điểm bán được chọn.';
    return result;
  } finally {
    lock.releaseLock();
  }
}

function findReplacementReportRows_(sh, reportDate, program, unit, point) {
  const data = sh.getDataRange().getValues();
  if (data.length < 2) return {rows: [], sheetRows: []};

  const map = headerMap(data[0]);
  const dateIdx = map[normalize('Ngày báo cáo')];
  const unitIdx = map[normalize('Tên đơn vị')];
  const pointIdx = map[normalize('Bộ phận')];
  const ctIdx = map[normalize('Tên chương trình')];
  const statusIdx = map[normalize('Trạng thái')];
  if ([dateIdx, unitIdx, pointIdx, ctIdx, statusIdx].some(x => x === undefined)) {
    throw new Error('BAO_CAO thiếu một trong các cột cần thiết cho Nhập thay thế.');
  }

  const keyDate = normalizeDateKey_(reportDate);
  const rows = [];
  const sheetRows = [];
  for (let r = 1; r < data.length; r++) {
    const same = normalizeDateKey_(data[r][dateIdx]) === keyDate
      && String(data[r][ctIdx] || '') === program
      && normalize(String(data[r][unitIdx] || '')) === normalize(unit)
      && normalize(String(data[r][pointIdx] || '')) === normalize(point);
    if (!same) continue;
    rows.push({trangThai: String(data[r][statusIdx] || ''), sheetRow: r + 1});
    sheetRows.push(r + 1);
  }
  return {rows, sheetRows};
}

function saveReport(token, reportDate, program, details) {
  const user = getSession(token);
  validateReportInputs_(reportDate, program, details);

  const sh = getOrCreateReportSheet_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    // V408: bỏ kiểm tra trùng Ngày báo cáo + Chương trình khi NHẬP MỚI.
    // Người dùng có thể tiếp tục nhập bổ sung nhiều lần trong cùng một ngày,
    // kể cả khi chương trình đó đã có kết quả trước đó. Mỗi lần lưu sẽ nối
    // thêm các dòng mới vào BAO_CAO, không xóa hoặc ghi đè dữ liệu cũ.
    return appendReportRows_(sh, user, reportDate, program, details, 'Đã nhập');
  } finally {
    lock.releaseLock();
  }
}

function updateReport(token, reportDate, program, details, targetUsername, originalReportId, originalServiceCode, originalServiceName) {
  const user = getSession(token);
  const targetUsername_ = String(targetUsername || user.username || '').trim();
  if (!targetUsername_) {
    throw new Error('Không xác định được tài khoản của báo cáo cần sửa.');
  }

  const currentRole = String(user.role || '').toUpperCase();

  if (currentRole === 'ADMIN1') {
    throw new Error('ADMIN1 chỉ có quyền xem số liệu của đơn vị mình quản lý, không có quyền sửa báo cáo.');
  }

  if (currentRole !== 'ADMIN' &&
      loginKey_(targetUsername_) !== loginKey_(user.username)) {
    throw new Error('Bạn không có quyền sửa báo cáo của tài khoản khác.');
  }

  validateReportInputs_(reportDate, program, details);

  // Chế độ Sửa hiện tại chỉ sửa MỘT dòng dịch vụ.
  // Không được xóa toàn bộ báo cáo cùng ngày/chương trình như phiên bản cũ.
  if (!Array.isArray(details) || details.length !== 1) {
    throw new Error('Chế độ sửa từng dòng chỉ chấp nhận đúng 1 dịch vụ.');
  }

  const targetUser = getUserByUsername_(targetUsername_);
  if (!targetUser) {
    throw new Error('Không tìm thấy tài khoản sở hữu báo cáo cần sửa: ' + targetUsername_);
  }

  const sh = getOrCreateReportSheet_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);

  try {
    const lastRow = sh.getLastRow();
    const lastCol = sh.getLastColumn();
    if (lastRow < 2) throw new Error('Không tìm thấy báo cáo cần sửa.');

    const data = sh.getRange(1, 1, lastRow, lastCol).getValues();
    const map = headerMap(data[0]);

    const required = [
      'Ngày báo cáo','Tên đăng nhập','Tên chương trình',
      'Mã dịch vụ','Tên dịch vụ','Đơn giá','Số lượng','Doanh số','Trạng thái'
    ];
    required.forEach(function(name) {
      if (map[normalize(name)] === undefined) {
        throw new Error('BAO_CAO thiếu cột "' + name + '".');
      }
    });

    const idx = function(name) { return map[normalize(name)]; };
    const idIdx = map[normalize('ID')];
    const dateKey = normalizeDateKey_(reportDate);
    const wantedUser = loginKey_(targetUsername_);
    const wantedProgram = normalize(program);
    const wantedId = String(originalReportId || '').trim();
    const wantedServiceCode = String(originalServiceCode || '').trim();
    const wantedServiceName = String(originalServiceName || '').trim();

    let targetRowIndex = -1;

    // Ưu tiên ID vì đây là khóa chính xác nhất cho đúng dòng người dùng đã bấm Sửa.
    if (wantedId && idIdx !== undefined) {
      for (let r = 1; r < data.length; r++) {
        if (String(data[r][idIdx] || '').trim() === wantedId) {
          const sameUser = loginKey_(data[r][idx('Tên đăng nhập')]) === wantedUser || (currentRole === 'NHANVIEN' && canReadOwnReportRowV431_(user, normalize(data[r][idx('Tên đăng nhập')]), normalize(data[r][idx('Tên đơn vị')]), normalize(data[r][idx('Bộ phận')]), normalize(data[r][idx('Họ tên')])));
          if (!sameUser && currentRole !== 'ADMIN') continue;
          targetRowIndex = r;
          break;
        }
      }
    }

    // Tương thích dữ liệu cũ chưa có/không truyền ID:
    // tìm theo ngày + chương trình + tài khoản + dịch vụ gốc.
    if (targetRowIndex < 0) {
      for (let r = 1; r < data.length; r++) {
        const sameDate = normalizeDateKey_(data[r][idx('Ngày báo cáo')]) === dateKey;
        const sameUser = loginKey_(data[r][idx('Tên đăng nhập')]) === wantedUser || (currentRole === 'NHANVIEN' && canReadOwnReportRowV431_(user, normalize(data[r][idx('Tên đăng nhập')]), normalize(data[r][idx('Tên đơn vị')]), normalize(data[r][idx('Bộ phận')]), normalize(data[r][idx('Họ tên')])));
        const sameProgram = normalize(String(data[r][idx('Tên chương trình')] || '').trim()) === wantedProgram;
        if (!sameDate || !sameUser || !sameProgram) continue;

        const rowCode = String(data[r][idx('Mã dịch vụ')] || '').trim();
        const rowName = String(data[r][idx('Tên dịch vụ')] || '').trim();

        let sameService = false;
        if (wantedServiceCode) {
          sameService = normalize(rowCode) === normalize(wantedServiceCode);
        } else if (wantedServiceName) {
          sameService = normalize(rowName) === normalize(wantedServiceName);
        }

        if (sameService) {
          targetRowIndex = r;
          break;
        }
      }
    }

    if (targetRowIndex < 0) {
      throw new Error('Không tìm thấy đúng dòng dữ liệu cần sửa.');
    }

    const existing = data[targetRowIndex];

    if (normalize(String(existing[idx('Trạng thái')] || '')) === normalize('Đã duyệt')) {
      throw new Error('Báo cáo đã được duyệt, không thể sửa.');
    }

    // Với tài khoản thường, chỉ được sửa đúng dòng của chính mình.
    const existingUsername = normalize(String(existing[idx('Tên đăng nhập')] || '').trim());
    if (currentRole !== 'ADMIN' && loginKey_(existingUsername) !== loginKey_(user.username) && !canReadOwnReportRowV431_(user, existingUsername, normalize(existing[idx('Tên đơn vị')]), normalize(existing[idx('Bộ phận')]), normalize(existing[idx('Họ tên')])) ) {
      throw new Error('Bạn không có quyền sửa báo cáo của tài khoản khác.');
    }

    const item = details[0] || {};
    const services = getServices();
    const service = services.find(function(x) {
      return (item.maDV && String(x.maDV || '').trim() === String(item.maDV || '').trim()) ||
             String(x.tenDV || '').trim() === String(item.tenDV || '').trim();
    });

    if (!service) {
      throw new Error('Không tìm thấy dịch vụ cần cập nhật trong danh mục DICH_VU.');
    }

    const qty = numberOrZero_(item.quantity);
    const hasUnitPrice = service.donGia !== null &&
                         service.donGia !== '' &&
                         service.donGia !== undefined;
    const donGia = hasUnitPrice ? numberOrZero_(service.donGia) : '';
    const revenue = hasUnitPrice
      ? donGia * qty
      : numberOrZero_(item.revenue);

    // CẬP NHẬT TẠI CHỖ - KHÔNG deleteRow().
    markTongHopDirty_();
    // Nhờ vậy mọi dòng khác giữ nguyên và số dòng của sheet không bị co lại.
    const rowNumber = targetRowIndex + 1;

    sh.getRange(rowNumber, idx('Mã dịch vụ') + 1).setValue(String(service.maDV || item.maDV || '').trim());
    sh.getRange(rowNumber, idx('Tên dịch vụ') + 1).setValue(String(service.tenDV || item.tenDV || '').trim());
    sh.getRange(rowNumber, idx('Đơn giá') + 1).setValue(donGia);
    sh.getRange(rowNumber, idx('Số lượng') + 1).setValue(qty);
    sh.getRange(rowNumber, idx('Doanh số') + 1).setValue(revenue);

    // Nếu có Nhóm dịch vụ trong BAO_CAO thì đồng bộ luôn.
    const groupIdx = map[normalize('Nhóm dịch vụ')];
    if (groupIdx !== undefined) {
      sh.getRange(rowNumber, groupIdx + 1).setValue(String(service.nhomDV || '').trim());
    }

    SpreadsheetApp.flush();

    return {
      success: true,
      count: 1,
      message: 'Đã cập nhật đúng dòng dữ liệu. Các dòng khác được giữ nguyên.'
    };
  } finally {
    lock.releaseLock();
  }
}

function getUserByUsername_(username) {
  const wanted = normalize(username);
  if (!wanted) return null;

  const values = getSheetOrThrow(CONFIG.USER_SHEET).getDataRange().getValues();
  if (values.length < 2) return null;

  const map = headerMap(values[0]);
  const required = [
    'Tên đơn vị','Bộ phận','Mã Bưu cục',
    'Tên đăng nhập','Cấp quyền','Trạng thái','Họ tên'
  ];

  required.forEach(h => {
    if (map[normalize(h)] === undefined) {
      throw new Error(`Thiếu cột "${h}" trong NGUOI_DUNG.`);
    }
  });

  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    const u = String(row[map[normalize('Tên đăng nhập')]] || '').trim();
    if (normalize(u) !== wanted) continue;

    return {
      donVi: String(row[map[normalize('Tên đơn vị')]] || ''),
      boPhan: String(row[map[normalize('Bộ phận')]] || ''),
      maBC: String(row[map[normalize('Mã Bưu cục')]] || ''),
      username: u,
      role: String(row[map[normalize('Cấp quyền')]] || 'NHANVIEN').toUpperCase(),
      status: String(row[map[normalize('Trạng thái')]] || ''),
      hoTen: String(row[map[normalize('Họ tên')]] || ''),
      soDienThoai: map[normalize('Số điện thoại')] !== undefined
        ? String(row[map[normalize('Số điện thoại')]] || '')
        : ''
    };
  }

  return null;
}

function approveReport(token, reportDate, program, unit) {
  const user = getSession(token);
  if (!['ADMIN','DONVI'].includes(user.role)) throw new Error('Bạn không có quyền duyệt báo cáo.');
  const sh = getOrCreateReportSheet_();
  const data = sh.getDataRange().getValues();
  if (data.length < 2) throw new Error('Chưa có dữ liệu báo cáo.');
  const map = headerMap(data[0]);

  const idxDate = map[normalize('Ngày báo cáo')];
  const idxCt = map[normalize('Tên chương trình')];
  const idxUnit = map[normalize('Tên đơn vị')];
  const idxStatus = map[normalize('Trạng thái')];
  const keyDate = normalizeDateKey_(reportDate);

  let count = 0;
  for (let r=1; r<data.length; r++) {
    const same = normalizeDateKey_(data[r][idxDate])===keyDate
      && String(data[r][idxCt]||'')===program
      && (!unit || String(data[r][idxUnit]||'')===unit)
      && (user.role==='ADMIN' || String(data[r][idxUnit]||'')===user.donVi);
    if (same) {
      sh.getRange(r+1, idxStatus+1).setValue('Đã duyệt');
      sh.getRange(r+1, map[normalize('Thời gian duyệt')]+1).setValue(new Date());
      sh.getRange(r+1, map[normalize('Người duyệt')]+1).setValue(user.username);
      count++;
    }
  }
  if (!count) throw new Error('Không tìm thấy báo cáo để duyệt.');
  return {success:true, count, message:'Đã duyệt báo cáo.'};
}


/* ================= GỬI BÁO CÁO ================= */
/**
 * NHANVIEN: chỉ lấy dữ liệu của chính tài khoản.
 * ADMIN1: tổng hợp toàn bộ dữ liệu thuộc Tên đơn vị của tài khoản.
 * ADMIN: tổng hợp toàn hệ thống.
 */
function getSendReportData(token, reportDate) {
  const user = getSession(token);
  const role = String(user.role || '').trim().toUpperCase();
  if (!['NHANVIEN','ADMIN1','ADMIN'].includes(role)) {
    throw new Error('Tài khoản không có quyền sử dụng chức năng Gửi báo cáo.');
  }

  const dateKey = normalizeDateKey_(reportDate || '');
  if (!dateKey) throw new Error('Ngày báo cáo không hợp lệ.');

  const sh = getOrCreateReportSheet_();
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return {success:true,title:'Không có số liệu',text:''};

  const map = headerMap(values[0]);
  const idxDate = map[normalize('Ngày báo cáo')];
  const idxUnit = map[normalize('Tên đơn vị')];
  const idxUser = map[normalize('Tên đăng nhập')];
  const idxHoTen = map[normalize('Họ tên')];
  const idxBoPhan = map[normalize('Bộ phận')];
  const idxCt = map[normalize('Tên chương trình')];
  const idxDv = map[normalize('Tên dịch vụ')];
  const idxQty = map[normalize('Số lượng')];
  const idxRevenue = map[normalize('Doanh số')];

  [['Ngày báo cáo',idxDate],['Tên đơn vị',idxUnit],['Tên đăng nhập',idxUser],
   ['Tên dịch vụ',idxDv],['Số lượng',idxQty],['Doanh số',idxRevenue]].forEach(x=>{
    if(x[1]===undefined) throw new Error('BAO_CAO thiếu cột "'+x[0]+'".');
  });

  const userUnit = normalize(user.donVi);
  const userName = normalize(user.username);
  const rows = [];

  for(let r=1;r<values.length;r++){
    const row=values[r];
    if(normalizeDateKey_(row[idxDate])!==dateKey) continue;
    const rowUnit=normalize(String(row[idxUnit] == null ? '' : row[idxUnit]).trim());
    const rowUser=normalize(String(row[idxUser] == null ? '' : row[idxUser]).trim());

    let allowed=false;
    if(role==='ADMIN') allowed=true;
    else if(role==='ADMIN1') allowed=!!userUnit && rowUnit===userUnit;
    else allowed=canReadOwnReportRowV431_(user, rowUser, rowUnit, idxBoPhan === undefined ? '' : normalize(row[idxBoPhan]), idxHoTen === undefined ? '' : normalize(row[idxHoTen]));

    if(allowed) rows.push(row);
  }

  if(!rows.length){
    return {success:true,title:'Không có số liệu thuộc quyền xem ngày '+formatDateDisplay_(dateKey),text:''};
  }

  const totalQty=rows.reduce((s,r)=>s+numberOrZero_(r[idxQty]),0);
  const totalRevenue=rows.reduce((s,r)=>s+numberOrZero_(r[idxRevenue]),0);
  const byService={}, byProgram={};

  rows.forEach(r=>{
    const dv=String(r[idxDv]||'').trim()||'(Không xác định)';
    if(!byService[dv]) byService[dv]={qty:0,revenue:0};
    byService[dv].qty+=numberOrZero_(r[idxQty]);
    byService[dv].revenue+=numberOrZero_(r[idxRevenue]);

    if(idxCt!==undefined){
      const ct=String(r[idxCt]||'').trim()||'(Không xác định)';
      if(!byProgram[ct]) byProgram[ct]={qty:0,revenue:0};
      byProgram[ct].qty+=numberOrZero_(r[idxQty]);
      byProgram[ct].revenue+=numberOrZero_(r[idxRevenue]);
    }
  });

  const money=n=>Number(n||0).toLocaleString('vi-VN')+' đ';
  const qty=n=>Number(n||0).toLocaleString('vi-VN');
  let text='📊 BÁO CÁO KẾT QUẢ BÁN HÀNG\n';
  text+='📅 Ngày: '+formatDateDisplay_(dateKey)+'\n';

  if(role==='NHANVIEN'){
    const hoTen=idxHoTen!==undefined && String(rows[0][idxHoTen]||'').trim()
      ? String(rows[0][idxHoTen]).trim() : (user.hoTen||user.username);
    const boPhan=idxBoPhan!==undefined ? String(rows[0][idxBoPhan]||'').trim() : user.boPhan;
    text+='👤 Nhân viên: '+hoTen+'\n';
    text+='🏢 Đơn vị: '+user.donVi+(boPhan?' - '+boPhan:'')+'\n';
  }else if(role==='ADMIN1'){
    text+='🏢 Đơn vị: '+user.donVi+'\n';
    const employeeSet={};
    rows.forEach(r=>{employeeSet[normalize(String(r[idxUser]||'').trim())]=true;});
    text+='👥 Nhân viên có số liệu: '+Object.keys(employeeSet).filter(Boolean).length+'\n';
  }else{
    text+='🌐 Phạm vi: Toàn hệ thống\n';
  }

  text+='\n📌 TỔNG HỢP\n';
  text+='• Tổng sản lượng: '+qty(totalQty)+'\n';
  text+='• Tổng doanh số: '+money(totalRevenue)+'\n';

  Object.keys(byService).sort((a,b)=>byService[b].revenue-byService[a].revenue).forEach(name=>{
    if(name==='__start__') return;
  });
  text+='\n📦 THEO DỊCH VỤ\n';
  Object.keys(byService).sort((a,b)=>byService[b].revenue-byService[a].revenue).forEach(name=>{
    const x=byService[name];
    text+='• '+name+': '+qty(x.qty)+' - '+money(x.revenue)+'\n';
  });

  const programs=Object.keys(byProgram).sort((a,b)=>byProgram[b].revenue-byProgram[a].revenue);
  if(programs.length){
    text+='\n🗂️ THEO CHƯƠNG TRÌNH\n';
    programs.forEach(name=>{
      const x=byProgram[name];
      text+='• '+name+': '+qty(x.qty)+' - '+money(x.revenue)+'\n';
    });
  }
  text+='\n⏱️ Thời gian tạo: '+Utilities.formatDate(new Date(),Session.getScriptTimeZone()||'Asia/Ho_Chi_Minh','dd/MM/yyyy HH:mm:ss');
  return {success:true,title:'📤 Gửi báo cáo - '+formatDateDisplay_(dateKey),text:text};
}
function getReports(token, filters) {
  const user = getSession(token);
  const sh = getOrCreateReportSheet_();
  const values = sh.getDataRange().getValues();

  if (values.length < 2) return { user: user, rows: [] };

  const map = headerMap(values[0]);
  const f = filters || {};

  // Chuẩn hóa bộ lọc. Trống hoặc "Tất cả" = không lọc.
  const from = normalizeDateKey_(f.fromDate || '');
  const to = normalizeDateKey_(f.toDate || '');

  const unit = cleanFilter_(f.unit);
  const program = cleanFilter_(f.program);
  const service = cleanFilter_(f.service);
  const status = cleanFilter_(f.status);
  const targetUsername = cleanFilter_(f.username);

  const idxDate = map[normalize('Ngày báo cáo')];
  const idxUnit = map[normalize('Tên đơn vị')];
  const idxUser = map[normalize('Tên đăng nhập')];
  const idxProgram = map[normalize('Tên chương trình')];
  const idxService = map[normalize('Tên dịch vụ')];
  const idxStatus = map[normalize('Trạng thái')];

  // CHỈ đọc Số lượng từ đúng cột "Số lượng" trong BAO_CAO.
  // Tuyệt đối không dùng Đơn giá hoặc cột SL cũ để thay thế.
  const idxQty = map[normalize('Số lượng')];
  const idxRevenue = map[normalize('Doanh số')];

  const required = [
    ['Ngày báo cáo', idxDate],
    ['Tên đơn vị', idxUnit],
    ['Tên đăng nhập', idxUser],
    ['Tên chương trình', idxProgram],
    ['Tên dịch vụ', idxService],
    ['Số lượng', idxQty],
    ['Doanh số', idxRevenue],
    ['Trạng thái', idxStatus]
  ];

  required.forEach(function(x) {
    if (x[1] === undefined) {
      throw new Error('Sheet BAO_CAO thiếu cột "' + x[0] + '".');
    }
  });

  const userUnit = normalize(user.donVi);
  const userName = normalize(user.username);
  const role = normalize(user.role).toUpperCase();

  const rows = [];

  for (let r = 1; r < values.length; r++) {
    const row = values[r];

    const date = normalizeDateKey_(row[idxDate]);
    const rowUnitRaw = String(row[idxUnit] == null ? '' : row[idxUnit]).trim();
    const rowUserRaw = String(row[idxUser] == null ? '' : row[idxUser]).trim();
    const rowProgramRaw = String(row[idxProgram] == null ? '' : row[idxProgram]).trim();
    const rowServiceRaw = String(row[idxService] == null ? '' : row[idxService]).trim();
    const rowStatusRaw = String(row[idxStatus] == null ? '' : row[idxStatus]).trim();

    const rowUnit = normalize(rowUnitRaw);
    const rowUser = normalize(rowUserRaw);
    const rowProgram = normalize(rowProgramRaw);
    const rowService = normalize(rowServiceRaw);
    const rowStatus = normalize(rowStatusRaw);

    // PHÂN QUYỀN XEM DỮ LIỆU:
    // ADMIN : xem toàn bộ dữ liệu của tất cả đơn vị.
    // ADMIN1: chỉ xem toàn bộ dữ liệu thuộc đúng Tên đơn vị của tài khoản.
    // DONVI/NHANVIEN: chỉ xem dữ liệu của chính tài khoản đăng nhập.
    // Việc xác định đơn vị dùng cột Tên đơn vị; nhân viên dùng Tên đăng nhập.
    let allowed = false;

    if (role === 'ADMIN') {
      allowed = true;
    } else if (role === 'ADMIN1') {
      allowed = !!userUnit && rowUnit === userUnit;
    } else {
      allowed = canReadOwnReportRowV431_(user, rowUser, rowUnit, map[normalize('Bộ phận')] === undefined ? '' : normalize(row[map[normalize('Bộ phận')]]), map[normalize('Họ tên')] === undefined ? '' : normalize(row[map[normalize('Họ tên')]]));
    }

    if (!allowed) continue;

    // Lọc ngày chỉ khi người dùng thực sự nhập ngày.
    if (from && (!date || date < from)) continue;
    if (to && (!date || date > to)) continue;

    // "Tất cả", "-- Chọn --" hoặc giá trị rỗng đều không lọc.
    if (unit && rowUnit !== normalize(unit)) continue;
    if (program && rowProgram !== normalize(program)) continue;
    if (service && rowService !== normalize(service)) continue;
    if (status && rowStatus !== normalize(status)) continue;
    if (targetUsername && loginKey_(rowUser) !== loginKey_(targetUsername)) continue;

    const item = rowToObject_(row, map);
    if (role === 'NHANVIEN') item.username = user.username;
    rows.push(item);
  }

  return { user: user, rows: rows };
}

function cleanFilter_(value) {
  const s = String(value == null ? '' : value).trim();
  const n = normalize(s);

  if (!s) return '';
  if (['tat ca', 'all', '-- chon --', 'chon tat ca'].includes(n)) return '';

  return s;
}


/* ================= DANH SÁCH CHƯA BÁO CÁO ================= */
function getUnreportedEmployees(token, fromDate, toDate) {
  const user = getSession(token);
  const role = normalize(user.role).toUpperCase();
  if (role !== 'ADMIN1' && role !== 'ADMIN') {
    throw new Error('Chức năng này dành cho ADMIN & ADMIN1.');
  }

  const userUnit = String(user.donVi || '').trim();
  const fromKey = normalizeDateKey_(fromDate || '');
  const toKey = normalizeDateKey_(toDate || fromDate || '');
  if (!fromKey || !toKey) throw new Error('Vui lòng chọn đầy đủ Từ ngày và Đến ngày.');
  if (fromKey > toKey) throw new Error('Từ ngày phải nhỏ hơn hoặc bằng Đến ngày.');
  if (role === 'ADMIN1' && !userUnit) {
    throw new Error('Tài khoản ADMIN1 chưa được khai báo Tên đơn vị.');
  }

  const userSh = getSheetOrThrow(CONFIG.USER_SHEET);
  const userValues = userSh.getDataRange().getValues();
  if (userValues.length < 2) {
    return {
      user, fromDate: fromKey,
      toDate: toKey,
      totalEmployees: 0, reportedCount: 0, unreportedCount: 0,
      employees: []
    };
  }

  const um = headerMap(userValues[0]);
  ['Tên đơn vị','Bộ phận','Tên đăng nhập','Cấp quyền','Trạng thái','Họ tên','Ghi chú'].forEach(h => {
    if (um[normalize(h)] === undefined) {
      throw new Error(`Thiếu cột "${h}" trong NGUOI_DUNG.`);
    }
  });

  // ADMIN: xem TOÀN BỘ nhân viên của tất cả đơn vị.
  // ADMIN1: chỉ xem nhân viên NHANVIEN của đơn vị mình.
  const employees = [];
  const seen = {};
  const unitNorm = normalize(userUnit);

  for (let r = 1; r < userValues.length; r++) {
    const row = userValues[r];
    const rowUnit = String(row[um[normalize('Tên đơn vị')]] || '').trim();
    const username = String(row[um[normalize('Tên đăng nhập')]] || '').trim();
    const boPhan = String(row[um[normalize('Bộ phận')]] || '').trim();
    const roleRow = normalize(row[um[normalize('Cấp quyền')]] || '').toUpperCase();
    const status = normalize(row[um[normalize('Trạng thái')]] || '');
    const hoTen = String(row[um[normalize('Họ tên')]] || '').trim();
    const ghiChu = String(row[um[normalize('Ghi chú')]] || '').trim();

    if (!rowUnit || !username || roleRow !== 'NHANVIEN' ||
        isExcludedNote_(ghiChu) || ['khoa','inactive'].includes(status)) continue;

    if (role === 'ADMIN1' && normalize(rowUnit) !== unitNorm) continue;

    const key = normalize(username) + '|' + normalize(rowUnit);
    if (seen[key]) continue;
    seen[key] = true;

    employees.push({
      hoTen: hoTen || username,
      username,
      donVi: rowUnit,
      boPhan: boPhan,
      daBaoCao: false
    });
  }

  // Xác định ĐÃ BÁO CÁO trong toàn bộ khoảng ngày đã chọn.
  // Một nhân viên chỉ được tính là ĐÃ BÁO CÁO khi có báo cáo cho TẤT CẢ
  // các ngày từ Từ ngày đến Đến ngày. Vì vậy khi mở rộng khoảng ngày,
  // số người Chưa báo cáo không thể giảm do có thêm ngày cần kiểm tra.
  const reportSh = getOrCreateReportSheet_();
  const reportValues = reportSh.getDataRange().getValues();
  const reportedDates = {};

  if (reportValues.length >= 2) {
    const rm = headerMap(reportValues[0]);
    const idxDate = rm[normalize('Ngày báo cáo')];
    const idxUnit = rm[normalize('Tên đơn vị')];
    const idxUser = rm[normalize('Tên đăng nhập')];

    if (idxDate === undefined || idxUnit === undefined || idxUser === undefined) {
      throw new Error('Sheet BAO_CAO thiếu cột Ngày báo cáo, Tên đơn vị hoặc Tên đăng nhập.');
    }

    for (let r = 1; r < reportValues.length; r++) {
      const row = reportValues[r];
      const rDate = normalizeDateKey_(row[idxDate]);
      const rUnit = normalize(String(row[idxUnit] || '').trim());
      const rUser = loginKey_(row[idxUser]);
      if (rDate >= fromKey && rDate <= toKey && rUnit && rUser) {
        const key = rUnit + '|' + rUser;
        if (!reportedDates[key]) reportedDates[key] = {};
        reportedDates[key][rDate] = true;
      }
    }
  }

  const fromParts = fromKey.split('-').map(Number);
  const toParts = toKey.split('-').map(Number);
  const fromObj = new Date(fromParts[0], fromParts[1] - 1, fromParts[2]);
  const toObj = new Date(toParts[0], toParts[1] - 1, toParts[2]);
  const requiredDates = [];
  for (let d = new Date(fromObj); d <= toObj; d.setDate(d.getDate() + 1)) {
    requiredDates.push(Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd'));
  }

  employees.forEach(e => {
    const key = normalize(e.donVi) + '|' + loginKey_(e.username);
    const dates = reportedDates[key] || {};
    e.daBaoCao = requiredDates.every(function(dateKey) { return !!dates[dateKey]; });
    e.soNgayDaBaoCao = requiredDates.reduce(function(n, dateKey) { return n + (dates[dateKey] ? 1 : 0); }, 0);
    e.trangThai = e.daBaoCao ? 'Đã báo cáo' : 'Chưa báo cáo';
  });

  const reportedCount = employees.filter(e => e.daBaoCao).length;
  const unreportedCount = employees.length - reportedCount;

  // ADMIN:
  // - employees vẫn chứa toàn bộ nhân viên để giữ số liệu tổng.
  // - unitGroups chứa CHỈ các đơn vị còn nhân viên chưa báo cáo.
  // - mỗi unitGroups[].employees chứa đúng danh sách nhân viên chưa báo cáo
  //   của đơn vị đó để giao diện có thể mở rộng bằng nút +/-.
  //
  // ADMIN1:
  // - giữ nguyên hành vi cũ: chỉ trả về nhân viên chưa báo cáo
  //   thuộc đơn vị của tài khoản ADMIN1.
  const displayEmployees = role === 'ADMIN'
    ? employees.slice().sort((a, b) =>
        a.donVi.localeCompare(b.donVi, 'vi') ||
        a.hoTen.localeCompare(b.hoTen, 'vi'))
    : employees.filter(e => !e.daBaoCao).sort((a, b) =>
        a.hoTen.localeCompare(b.hoTen, 'vi'));

  const unitGroups = [];
  if (role === 'ADMIN') {
    const groups = {};

    employees.forEach(e => {
      const unitName = String(e.donVi || '').trim();
      if (!unitName) return;

      const key = normalize(unitName);
      if (!groups[key]) {
        groups[key] = {
          name: unitName,
          totalEmployees: 0,
          unreportedCount: 0,
          employees: []
        };
      }

      groups[key].totalEmployees++;

      if (!e.daBaoCao) {
        groups[key].unreportedCount++;
        groups[key].employees.push({
          hoTen: e.hoTen || e.username,
          username: e.username,
          donVi: e.donVi,
          boPhan: e.boPhan || ''
        });
      }
    });

    Object.keys(groups).forEach(key => {
      const group = groups[key];

      // Chỉ hiển thị đơn vị còn ít nhất 1 nhân viên chưa báo cáo.
      if (group.unreportedCount <= 0) return;

      group.employees.sort((a, b) =>
        String(a.hoTen || '').localeCompare(
          String(b.hoTen || ''), 'vi', {sensitivity: 'base'}
        )
      );

      unitGroups.push(group);
    });

    unitGroups.sort((a, b) =>
      String(a.name || '').localeCompare(
        String(b.name || ''), 'vi', {sensitivity: 'base'}
      )
    );
  }

  return {
    user,
    fromDate: fromKey,
    toDate: toKey,
    totalEmployees: employees.length,
    reportedCount,
    unreportedCount,
    employees: displayEmployees,
    unitGroups: unitGroups
  };
}

/* ADMIN: danh sách ĐƠN VỊ chưa báo cáo theo ngày ra quân.
   Nguồn danh sách đơn vị: NGUOI_DUNG (các đơn vị có nhân viên NHANVIEN hoạt động).
   Nguồn xác nhận đã báo cáo: BAO_CAO có ít nhất một dòng của đơn vị trong đúng ngày. */
function getUnreportedUnits(token, reportDate) {
  const user = getSession(token);
  const role = normalize(user.role).toUpperCase();
  if (role !== 'ADMIN') throw new Error('Chỉ tài khoản ADMIN mới được sử dụng chức năng Danh sách đơn vị chưa báo cáo.');
  const dateKey = normalizeDateKey_(reportDate || '');
  if (!dateKey) throw new Error('Vui lòng chọn Ngày ra quân cần xem.');

  const userSh=getSheetOrThrow(CONFIG.USER_SHEET), userValues=userSh.getDataRange().getValues();
  if(userValues.length<2) return {user,reportDate:dateKey,totalUnits:0,reportedUnitCount:0,unreportedUnitCount:0,units:[]};
  const um=headerMap(userValues[0]);
  ['Tên đơn vị','Cấp quyền','Trạng thái'].forEach(h=>{if(um[normalize(h)]===undefined) throw new Error(`Thiếu cột "${h}" trong NGUOI_DUNG.`);});
  const units={}, order=[];
  for(let r=1;r<userValues.length;r++){
    const row=userValues[r];
    const donVi=String(row[um[normalize('Tên đơn vị')]]||'').trim();
    const roleRow=normalize(row[um[normalize('Cấp quyền')]]||'').toUpperCase();
    const status=normalize(row[um[normalize('Trạng thái')]]||'');
    if(!donVi || roleRow!=='NHANVIEN' || ['khoa','inactive'].includes(status)) continue;
    const key=normalize(donVi);
    if(!units[key]) { units[key]={name:donVi,reported:false,employeeCount:0}; order.push(key); }
    units[key].employeeCount++;
  }
  const reportSh=getOrCreateReportSheet_(), reportValues=reportSh.getDataRange().getValues();
  if(reportValues.length>=2){
    const rm=headerMap(reportValues[0]);
    const idxDate=rm[normalize('Ngày báo cáo')], idxUnit=rm[normalize('Tên đơn vị')];
    if(idxDate===undefined||idxUnit===undefined) throw new Error('Sheet BAO_CAO thiếu cột Ngày báo cáo hoặc Tên đơn vị.');
    for(let r=1;r<reportValues.length;r++){
      const row=reportValues[r];
      const rDate=normalizeDateKey_(row[idxDate]);
      const rUnit=normalize(String(row[idxUnit]||'').trim());
      if(rDate===dateKey && units[rUnit]) units[rUnit].reported=true;
    }
  }
  const unitsList=order.map(k=>units[k]).sort((a,b)=>a.name.localeCompare(b.name,'vi'));
  const unreported=unitsList.filter(x=>!x.reported), reported=unitsList.filter(x=>x.reported);
  return {user,reportDate:dateKey,totalUnits:unitsList.length,reportedUnitCount:reported.length,unreportedUnitCount:unreported.length,reportedUnits:reported,units:unreported};
}

/* ================= DASHBOARD ================= */

function buildDashboardServiceMap_() {
  const map = {};
  getAdminServices_().forEach(function (s) {
    const item = {
      maDV: String(s.maDV || '').trim(),
      tenDV: String(s.tenDV || '').trim(),
      nhomDV: String(s.nhomDV || '').trim()
    };
    if (item.tenDV) map[normalize(item.tenDV)] = item;
    if (item.maDV) map[normalize(item.maDV)] = item;
  });
  return map;
}

function aggregateDashboardGroup_(rows, serviceMap) {
  const m = {};
  (rows || []).forEach(function (r) {
    const directGroup = String(r.nhomDV || '').trim();
    const service =
      serviceMap[normalize(r.tenDV || '')] ||
      serviceMap[normalize(r.maDV || '')];

    const group =
      directGroup ||
      (service && service.nhomDV ? String(service.nhomDV).trim() : '') ||
      '(Chưa phân loại)';

    if (!m[group]) m[group] = {name:group, qty:0, revenue:0};
    m[group].qty += numberOrZero_(r.soLuong);
    m[group].revenue += numberOrZero_(r.doanhSo);
  });

  return Object.values(m).sort(function(a,b){
    return b.revenue-a.revenue || b.qty-a.qty ||
      String(a.name).localeCompare(String(b.name),'vi');
  });
}

function getDashboard(token, filters) {
  const user = getSession(token);
  const role = normalize(user.role).toUpperCase();
  if (role !== 'ADMIN' && role !== 'ADMIN1') {
    throw new Error('Chức năng Dashboard dành cho ADMIN và ADMIN1.');
  }

  filters = filters || {};
  const from = normalizeDateKey_(filters.fromDate || '');
  const to = normalizeDateKey_(filters.toDate || '');
  const requestedUnit = cleanFilter_(filters.unit || '');
  const unitNorm = normalize(requestedUnit);
  const ownUnitNorm = normalize(user.donVi || '');

  const sh = getOrCreateReportSheet_();
  const values = sh.getDataRange().getValues();

  if (values.length < 2) {
    return {
      user:user, rows:[], totalQty:0, totalRevenue:0,
      byUnit:[], byEmployee:[], byProgram:[], byGroup:[],
      byService:[], byDate:[]
    };
  }

  const map = headerMap(values[0]);
  const idxDate = map[normalize('Ngày báo cáo')];
  const idxUnit = map[normalize('Tên đơn vị')];
  const idxUser = map[normalize('Tên đăng nhập')];
  const idxProgram = map[normalize('Tên chương trình')];
  const idxService = map[normalize('Tên dịch vụ')];
  const idxQty = map[normalize('Số lượng')];
  const idxRevenue = map[normalize('Doanh số')];
  const idxStatus = map[normalize('Trạng thái')];

  [['Ngày báo cáo',idxDate],['Tên đơn vị',idxUnit],['Tên đăng nhập',idxUser],
   ['Tên chương trình',idxProgram],['Tên dịch vụ',idxService],['Số lượng',idxQty],
   ['Doanh số',idxRevenue],['Trạng thái',idxStatus]].forEach(function(x){
    if (x[1] === undefined) {
      throw new Error('Sheet BAO_CAO thiếu cột "' + x[0] + '".');
    }
  });

  const serviceMap = buildDashboardServiceMap_();
  const rows = [];

  for (let r=1; r<values.length; r++) {
    const row = values[r];
    const date = normalizeDateKey_(row[idxDate]);

    if (from && (!date || date < from)) continue;
    if (to && (!date || date > to)) continue;

    const rowUnit = normalize(String(row[idxUnit] == null ? '' : row[idxUnit]).trim());

    if (role === 'ADMIN1' && (!ownUnitNorm || rowUnit !== ownUnitNorm)) continue;
    if (requestedUnit && rowUnit !== unitNorm) continue;

    const obj = rowToObject_(row,map);

    // Lấy Nhóm dịch vụ từ BAO_CAO nếu có;
    // nếu không có thì ánh xạ từ DICH_VU theo Mã DV/Tên DV.
    if (!String(obj.nhomDV || '').trim()) {
      const service =
        serviceMap[normalize(obj.tenDV || '')] ||
        serviceMap[normalize(obj.maDV || '')];

      obj.nhomDV = service && service.nhomDV
        ? String(service.nhomDV).trim()
        : '';
    }

    rows.push(obj);
  }

  const totalQty = rows.reduce(
    (sum,row) => sum + numberOrZero_(row.soLuong), 0
  );

  const totalRevenue = rows.reduce(
    (sum,row) => sum + numberOrZero_(row.doanhSo), 0
  );

  return {
    user:user,
    rows:rows,
    totalQty:totalQty,
    totalRevenue:totalRevenue,

    // Các nhóm Dashboard độc lập.
    byUnit:aggregate_(rows,'donVi'),
    byEmployee:aggregate_(rows,'hoTen'),
    byProgram:aggregate_(rows,'chuongTrinh'),
    byGroup:aggregateDashboardGroup_(rows,serviceMap),
    byService:aggregate_(rows,'tenDV'),
    byDate:aggregate_(rows,'ngayBaoCao')
  };
}

/* ================= BÁO CÁO THEO ĐƠN VỊ ================= */
function getUnitReport(token, filters) {
  const user = getSession(token);
  filters = filters || {};

  const from = cleanFilter_(filters.fromDate || '');
  const to = cleanFilter_(filters.toDate || '');
  const program = cleanFilter_(filters.program || '');
  const requestedUnit = cleanFilter_(filters.unit || '');
  const role = normalize(user.role).toUpperCase();
  const userUnit = String(user.donVi || '').trim();

  const sh = getOrCreateReportSheet_();
  const values = sh.getDataRange().getValues();
  if (values.length <= 1) {
    return { user: user, rows: [], totalQty: 0, totalRevenue: 0,
      byUnit: [], byProgram: [], byService: [] };
  }

  const map = headerMap(values[0]);
  const idxDate = map[normalize('Ngày báo cáo')];
  const idxUnit = map[normalize('Tên đơn vị')];
  const idxUser = map[normalize('Tên đăng nhập')];
  const idxProgram = map[normalize('Tên chương trình')];
  const idxStatus = map[normalize('Trạng thái')];
  const idxQty = map[normalize('Số lượng')];
  const idxRevenue = map[normalize('Doanh số')];

  const required = [
    ['Ngày báo cáo', idxDate], ['Tên đơn vị', idxUnit],
    ['Tên đăng nhập', idxUser], ['Tên chương trình', idxProgram],
    ['Số lượng', idxQty], ['Doanh số', idxRevenue]
  ];
  required.forEach(function (x) {
    if (x[1] === undefined) throw new Error('Sheet BAO_CAO thiếu cột "' + x[0] + '".');
  });

  const rows = [];
  const ownUnitNorm = normalize(userUnit);

  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    const rowUnit = String(row[idxUnit] == null ? '' : row[idxUnit]).trim();
    const rowUnitNorm = normalize(rowUnit);
    const rowDate = normalizeDateKey_(row[idxDate]);
    const rowProgram = String(row[idxProgram] == null ? '' : row[idxProgram]).trim();

    // ADMIN: xem tất cả, có thể lọc theo đơn vị.
    // ADMIN1: CHỈ được xem đúng Tên đơn vị của tài khoản, tuyệt đối
    // không tin giá trị unit do trình duyệt gửi lên.
    // DONVI/NHANVIEN: luôn khóa cứng về đơn vị của tài khoản.
    if (role === 'ADMIN') {
      if (requestedUnit && rowUnitNorm !== normalize(requestedUnit)) continue;
    } else if (role === 'ADMIN1') {
      if (!ownUnitNorm || rowUnitNorm !== ownUnitNorm) continue;
    } else {
      if (!ownUnitNorm || rowUnitNorm !== ownUnitNorm) continue;
    }

    if (from && (!rowDate || rowDate < from)) continue;
    if (to && (!rowDate || rowDate > to)) continue;
    if (program && normalize(rowProgram) !== normalize(program)) continue;

    if (idxStatus !== undefined) {
      const status = normalize(String(row[idxStatus] == null ? '' : row[idxStatus]));
      // Báo cáo tổng hợp theo đơn vị chỉ lấy dữ liệu đã ghi nhận; không tự loại
      // trạng thái để giữ tương thích với Dashboard hiện tại.
    }

    rows.push(rowToObject_(row, map));
  }

  const totalQty = rows.reduce(function (s, r) { return s + numberOrZero_(r.soLuong); }, 0);
  const totalRevenue = rows.reduce(function (s, r) { return s + numberOrZero_(r.doanhSo); }, 0);

  return {
    user: user,
    rows: rows,
    totalQty: totalQty,
    totalRevenue: totalRevenue,
    byUnit: aggregate_(rows, 'donVi'),
    byProgram: aggregate_(rows, 'chuongTrinh'),
    byService: aggregate_(rows, 'tenDV')
  };
}

/* ================= SHEET ================= */

function getOrCreateReportSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(CONFIG.REPORT_SHEET);
  if (!sh) {
    sh = ss.insertSheet(CONFIG.REPORT_SHEET);
    sh.appendRow([
      'ID','Thời gian nhập','Ngày báo cáo','Tên đơn vị','Bộ phận','Mã Bưu cục',
      'Tên đăng nhập','Họ tên','Mã chương trình','Tên chương trình',
      'Mã dịch vụ','Tên dịch vụ','Đơn giá','Số lượng','Doanh số',
      'Trạng thái','Thời gian duyệt','Người duyệt'
    ]);
    sh.setFrozenRows(1);
    sh.getRange('A:A').setNumberFormat('@');
    sh.getRange('B:B').setNumberFormat('dd/MM/yyyy HH:mm:ss');
    sh.getRange('C:C').setNumberFormat('dd/MM/yyyy');
    sh.getRange('M:O').setNumberFormat('#,##0');
    sh.getRange('Q:Q').setNumberFormat('dd/MM/yyyy HH:mm:ss');
  }
  return sh;
}

function appendReportRows_(sh,user,reportDate,program,details,status) {
  const now = new Date();
  const programs = getPrograms();
  const services = getServices();
  const programObj = programs.find(x=>x.tenCT===program) || {};
  const serviceByCode = {};
  const serviceByName = {};
  services.forEach(function(svc) {
    if (svc.maDV) serviceByCode[String(svc.maDV).trim()] = svc;
    if (svc.tenDV) serviceByName[String(svc.tenDV).trim()] = svc;
  });
  const lastCol = sh.getLastColumn();
  const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  const map = headerMap(headers);

  // Ghi dữ liệu THEO TÊN CỘT, tuyệt đối không dựa vào vị trí cố định.
  // Điều này tránh trường hợp sheet BAO_CAO đang có thứ tự:
  // Số lượng | Đơn giá hoặc Đơn giá | Số lượng.
  const required = [
    'Ngày báo cáo','Tên đơn vị','Bộ phận','Mã Bưu cục','Tên đăng nhập',
    'Họ tên','Tên chương trình','Mã dịch vụ','Tên dịch vụ','Đơn giá',
    'Số lượng','Doanh số','Trạng thái'
  ];
  required.forEach(name => {
    if (map[normalize(name)] === undefined) {
      throw new Error(`BAO_CAO thiếu cột "${name}".`);
    }
  });

  const idx = name => map[normalize(name)];
  const rows = [];

  details.forEach(item => {
    const qty = numberOrZero_(item.quantity);
    const service =
      (item.maDV ? serviceByCode[String(item.maDV).trim()] : null) ||
      serviceByName[String(item.tenDV || '').trim()] || null;

    // Đơn giá chỉ lấy từ DICH_VU. Không bao giờ lấy từ quantity.
    const hasUnitPrice = service
      ? service.donGia !== null && service.donGia !== undefined
      : item.donGia !== '' && item.donGia !== null && item.donGia !== undefined;

    const donGia = hasUnitPrice
      ? numberOrZero_(service ? service.donGia : item.donGia)
      : '';

    // Có Đơn giá: Doanh số = Đơn giá × Số lượng.
    // Không có Đơn giá: dùng Doanh số người dùng nhập.
    const revenue = hasUnitPrice
      ? qty * donGia
      : numberOrZero_(item.revenue);

    if (qty === 0 && revenue === 0) return;

    const row = Array(lastCol).fill('');
    if (map[normalize('ID')] !== undefined) row[idx('ID')] = Utilities.getUuid();
    if (map[normalize('Thời gian nhập')] !== undefined) row[idx('Thời gian nhập')] = now;
    row[idx('Ngày báo cáo')] = reportDate;
    row[idx('Tên đơn vị')] = user.donVi;
    row[idx('Bộ phận')] = user.boPhan;
    row[idx('Mã Bưu cục')] = user.maBC;
    row[idx('Tên đăng nhập')] = user.username;
    row[idx('Họ tên')] = user.hoTen;
    if (map[normalize('Mã chương trình')] !== undefined) {
      row[idx('Mã chương trình')] = programObj.maCT || item.maCT || '';
    }
    row[idx('Tên chương trình')] = program;
    row[idx('Mã dịch vụ')] = item.maDV || '';
    row[idx('Tên dịch vụ')] = item.tenDV || '';

    // QUAN TRỌNG: ghi đúng vào cột theo tiêu đề.
    row[idx('Đơn giá')] = donGia;
    row[idx('Số lượng')] = qty;
    row[idx('Doanh số')] = revenue;
    row[idx('Trạng thái')] = status;
    if (map[normalize('Thời gian duyệt')] !== undefined) row[idx('Thời gian duyệt')] = '';
    if (map[normalize('Người duyệt')] !== undefined) row[idx('Người duyệt')] = '';

    rows.push(row);
  });

  if (!rows.length) throw new Error('Không có số liệu để lưu.');
  const startRow = sh.getLastRow()+1;
  // V433: giữ số 0 đầu của Tên đăng nhập (số điện thoại).
  sh.getRange(startRow, idx('Tên đăng nhập')+1, rows.length, 1).setNumberFormat('@');
  sh.getRange(startRow, 1, rows.length, lastCol).setValues(rows);
  try { tongHopAppend_(rows, sh.getRange(1, 1, 1, lastCol).getValues()[0]); } catch (e) { markTongHopDirty_(); }
  return {success:true,count:rows.length,message:'Đã lưu báo cáo thành công.'};
}

function findReportKeys_(sh,user,reportDate,program,targetUsername) {
  const data = sh.getDataRange().getValues();
  const map = headerMap(data[0]);
  const dateIdx = map[normalize('Ngày báo cáo')];
  const unitIdx = map[normalize('Tên đơn vị')];
  const userIdx = map[normalize('Tên đăng nhập')];
  const ctIdx = map[normalize('Tên chương trình')];
  const statusIdx = map[normalize('Trạng thái')];
  const key = normalizeDateKey_(reportDate);
  const rows = [];
  const sheetRows = [];

  for(let r=1;r<data.length;r++){
    const sameDate = normalizeDateKey_(data[r][dateIdx])===key;
    const sameCt = String(data[r][ctIdx]||'')===program;
    const sameUnit = normalize(String(data[r][unitIdx]||''))===normalize(user.donVi);
    const sameUser = normalize(String(data[r][userIdx]||''))===normalize(targetUsername || user.username);
    if(!sameDate || !sameCt) continue;

    // ADMIN được sửa mọi báo cáo.
    // ADMIN1 không được sửa báo cáo.
    // DONVI/NHANVIEN chỉ được sửa báo cáo do chính tài khoản đăng nhập tạo.
    const role = String(user.role || '').toUpperCase();
    const allowed = role === 'ADMIN' ? true : (role === 'ADMIN1' ? false : sameUser);

    if(allowed){
      rows.push({
        trangThai:String(data[r][statusIdx]||''),
        sheetRow:r+1
      });
      sheetRows.push(r+1);
    }
  }
  return {rows,sheetRows};
}

function rowToObject_(row,map){
  // Đọc ĐÚNG từng cột của BAO_CAO. Không suy diễn Số lượng từ Đơn giá.
  // Hỗ trợ thêm tên cột cũ (SL) nếu file BAO_CAO trước đây dùng tên này.
  const idxId = map[normalize('ID')];
  const idxDate = map[normalize('Ngày báo cáo')];
  const idxUnit = map[normalize('Tên đơn vị')];
  const idxBoPhan = map[normalize('Bộ phận')];
  const idxMaBC = map[normalize('Mã Bưu cục')];
  const idxUser = map[normalize('Tên đăng nhập')];
  const idxHoTen = map[normalize('Họ tên')];
  const idxCt = map[normalize('Tên chương trình')];
  const idxMaDV = map[normalize('Mã dịch vụ')];
  const idxTenDV = map[normalize('Tên dịch vụ')];
  const idxNhomDV = map[normalize('Nhóm dịch vụ')];
  const idxDonGia = map[normalize('Đơn giá')];
  // CHỈ đọc Số lượng từ đúng cột "Số lượng".
  // Không có bất kỳ fallback nào sang Đơn giá.
  const idxSoLuong = map[normalize('Số lượng')];
  const idxDoanhSo = map[normalize('Doanh số')];
  const idxStatus = map[normalize('Trạng thái')];

  return {
    id: idxId === undefined ? '' : String(row[idxId] || ''),
    ngayBaoCao: idxDate === undefined ? '' : normalizeDateKey_(row[idxDate]),
    donVi: idxUnit === undefined ? '' : String(row[idxUnit] || ''),
    boPhan: idxBoPhan === undefined ? '' : String(row[idxBoPhan] || ''),
    maBC: idxMaBC === undefined ? '' : String(row[idxMaBC] || ''),
    username: idxUser === undefined ? '' : String(row[idxUser] || ''),
    hoTen: idxHoTen === undefined ? '' : String(row[idxHoTen] || ''),
    chuongTrinh: idxCt === undefined ? '' : String(row[idxCt] || ''),
    maDV: idxMaDV === undefined ? '' : String(row[idxMaDV] || ''),
    tenDV: idxTenDV === undefined ? '' : String(row[idxTenDV] || ''),
    nhomDV: idxNhomDV === undefined ? '' : String(row[idxNhomDV] || ''),
    donGia: idxDonGia === undefined ? 0 : numberOrZero_(row[idxDonGia]),
    // Tuyệt đối không lấy Đơn giá làm Số lượng.
    soLuong: idxSoLuong === undefined ? 0 : numberOrZero_(row[idxSoLuong]),
    // Tuyệt đối không tính lại Doanh số từ Đơn giá khi đọc báo cáo.
    doanhSo: idxDoanhSo === undefined ? 0 : numberOrZero_(row[idxDoanhSo]),
    trangThai: idxStatus === undefined ? '' : String(row[idxStatus] || '')
  };
}

function aggregate_(rows,key){
  const m={};
  rows.forEach(r=>{
    const k=r[key]||'(Trống)';
    if(!m[k])m[k]={name:k,qty:0,revenue:0};
    m[k].qty+=numberOrZero_(r.soLuong);
    m[k].revenue+=numberOrZero_(r.doanhSo);
  });
  return Object.values(m).sort((a,b)=>b.revenue-a.revenue);
}



/* ================= ĐĂNG KÝ TÀI KHOẢN NHÂN VIÊN ================= */

/**
 * Lấy danh mục đơn vị từ sheet DON_VI để hiển thị trên màn hình đăng ký.
 * Tự nhận diện các tên cột thường dùng: Tên đơn vị / Đơn vị.
 * Nếu DON_VI có cột Trạng thái thì chỉ lấy các đơn vị đang Hoạt động.
 */
function getRegistrationUnits() {
  const sh = getSheetOrThrow('DON_VI');
  const values = sh.getDataRange().getValues();

  if (!values.length) {
    throw new Error('Sheet DON_VI chưa có dữ liệu.');
  }

  const map = headerMap(values[0]);
  const unitIdx = findFirst(map, ['Tên đơn vị', 'Đơn vị', 'Tên ĐV', 'Tên đơn vị quản lý']);

  if (unitIdx < 0) {
    throw new Error('Sheet DON_VI phải có cột "Tên đơn vị" hoặc "Đơn vị".');
  }

  const statusIdx = findFirst(map, ['Trạng thái', 'Tình trạng', 'Status']);
  const seen = {};
  const units = [];

  for (let r = 1; r < values.length; r++) {
    const unit = String(values[r][unitIdx] || '').trim();
    if (!unit) continue;

    if (statusIdx >= 0) {
      const status = normalizeMasterStatus_(values[r][statusIdx]);
      if (status && status !== 'Hoạt động') continue;
    }

    const key = normalize(unit);
    if (seen[key]) continue;
    seen[key] = true;
    units.push(unit);
  }

  units.sort((a, b) => a.localeCompare(b, 'vi'));
  return units;
}

/**
 * Nhân viên tự đăng ký tài khoản.
 * Không nhận role/status/ghiChu từ giao diện để tránh tự cấp quyền.
 * Mặc định:
 *   Cấp quyền = NHANVIEN
 *   Trạng thái = Hoạt động
 *   Ghi chú = X
 */
function registerUser(data) {
  data = data || {};

  const hoTen = String(data.hoTen || '').trim();
  const username = String(data.username || '').trim();
  const soDienThoai = String(data.soDienThoai || '').trim();
  const password = String(data.password || '');
  const donVi = String(data.donVi || '').trim();
  const boPhan = String(data.boPhan || '').trim();
  const maBC = String(data.maBC || '').trim();

  if (!hoTen) throw new Error('Vui lòng nhập Họ tên.');
  if (!username) throw new Error('Tên đăng nhập không được để trống.');
  if (!soDienThoai) throw new Error('Vui lòng nhập Số điện thoại.');
  if (!password || password.length < 6) throw new Error('Mật khẩu phải có ít nhất 6 ký tự.');
  if (!donVi) throw new Error('Vui lòng chọn Tên đơn vị.');

  // Chỉ cho phép đăng ký đơn vị có trong DON_VI.
  const units = getRegistrationUnits();
  const unitKey = normalize(donVi);
  const validUnit = units.some(x => normalize(x) === unitKey);
  if (!validUnit) throw new Error('Đơn vị không hợp lệ hoặc không còn hoạt động. Vui lòng chọn lại.');

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);

  try {
    const sh = getSheetOrThrow(CONFIG.USER_SHEET);
    const values = sh.getDataRange().getValues();

    if (!values.length) {
      throw new Error('NGUOI_DUNG chưa có dòng tiêu đề.');
    }

    const map = headerMap(values[0]);
    const required = [
      'Tên đơn vị',
      'Bộ phận',
      'Mã Bưu cục',
      'Tên đăng nhập',
      'Mật khẩu',
      'Cấp quyền',
      'Trạng thái',
      'Họ tên',
      'Ghi chú'
    ];

    required.forEach(h => {
      if (map[normalize(h)] === undefined) {
        throw new Error(`Thiếu cột "${h}" trong NGUOI_DUNG.`);
      }
    });

    const usernameIdx = map[normalize('Tên đăng nhập')];
    const phoneIdx = map[normalize('Số điện thoại')];

    // Ép 2 cột này về TEXT để giữ nguyên số 0 đầu.
    setUserTextColumns_(sh, map);

    // Kiểm tra trùng Tên đăng nhập.
    for (let r = 1; r < values.length; r++) {
      const oldUsername = String(values[r][usernameIdx] || '').trim();
      if (oldUsername && normalize(oldUsername) === normalize(username)) {
        throw new Error('Tên đăng nhập đã tồn tại. Vui lòng chọn tên đăng nhập khác.');
      }
    }

    // Nếu có cột Số điện thoại thì không cho đăng ký trùng số điện thoại.
    if (phoneIdx !== undefined) {
      for (let r = 1; r < values.length; r++) {
        const oldPhone = String(values[r][phoneIdx] || '').trim();
        if (oldPhone && normalize(oldPhone) === normalize(soDienThoai)) {
          throw new Error('Số điện thoại đã được đăng ký cho một tài khoản khác.');
        }
      }
    }

    const row = new Array(sh.getLastColumn()).fill('');
    const put = (name, value) => {
      const idx = map[normalize(name)];
      if (idx !== undefined) row[idx] = value;
    };

    put('Tên đơn vị', donVi);
    put('Bộ phận', boPhan);
    put('Mã Bưu cục', maBC);
    put('Tên đăng nhập', username);
    put('Mật khẩu', sha256(password));
    put('Cấp quyền', 'NHANVIEN');
    put('Trạng thái', 'Hoạt động');
    put('Họ tên', hoTen);
    put('Ghi chú', '');

    if (phoneIdx !== undefined) {
      row[phoneIdx] = soDienThoai;
    }

    // QUAN TRỌNG: Tên đăng nhập và Số điện thoại là dữ liệu dạng TEXT.
    // Không để Google Sheets tự chuyển sang Number làm mất số 0 đầu.
    const newRow = sh.getLastRow() + 1;
    if (usernameIdx !== undefined) {
      sh.getRange(newRow, usernameIdx + 1).setNumberFormat('@');
    }
    if (phoneIdx !== undefined) {
      sh.getRange(newRow, phoneIdx + 1).setNumberFormat('@');
    }
    sh.getRange(newRow, 1, 1, row.length).setValues([row]);
    SpreadsheetApp.flush();

    return {
      success: true,
      message: 'Đăng ký tài khoản thành công. Vui lòng đăng nhập bằng tài khoản vừa tạo.',
      username: username
    };
  } finally {
    lock.releaseLock();
  }
}

function setUserTextColumns_(sh, map) {
  const lastRow = Math.max(sh.getLastRow(), 2);
  const usernameIdx = map[normalize('Tên đăng nhập')];
  const phoneIdx = map[normalize('Số điện thoại')];
  if (usernameIdx !== undefined) {
    sh.getRange(1, usernameIdx + 1, lastRow, 1).setNumberFormat('@');
  }
  if (phoneIdx !== undefined) {
    sh.getRange(1, phoneIdx + 1, lastRow, 1).setNumberFormat('@');
  }
}

/* ================= ADMIN MASTER MANAGEMENT ================= */

function requireAdmin_(token) {
  const user = getSession(token);
  if (String(user.role || '').toUpperCase() !== 'ADMIN') {
    throw new Error('Chỉ tài khoản ADMIN mới được sử dụng chức năng quản trị danh mục.');
  }
  return user;
}

function getAdminMasterData(token) {
  const user = getSession(token);
  const role = String(user.role || '').trim().toUpperCase();

  // ADMIN: xem toàn bộ dữ liệu quản trị.
  if (role === 'ADMIN') {
    return {
      users: getAdminUsers_(),
      programs: getAdminPrograms_(),
      services: getAdminServices_()
    };
  }

  // Chỉ ADMIN được phép truy cập dữ liệu quản trị danh mục.
  // ADMIN1 chỉ xem số liệu theo đơn vị, không có quyền truy cập
  // Người dùng / Chương trình / Dịch vụ.
  throw new Error('Chỉ tài khoản được cấp quyền ADMIN mới được sử dụng chức năng quản trị.');
}

function getAdminUsers_() {
  const sh = getSheetOrThrow(CONFIG.USER_SHEET);
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  const map = headerMap(values[0]);
  const fields = ['Tên đơn vị','Bộ phận','Mã Bưu cục','Tên đăng nhập','Mật khẩu','Cấp quyền','Trạng thái','Họ tên','Ghi chú'];
  fields.forEach(h => { if (map[normalize(h)] === undefined) throw new Error(`Thiếu cột "${h}" trong NGUOI_DUNG.`); });
  const phoneIdx = map[normalize('Số điện thoại')];
  const noteIdx = map[normalize('Ghi chú')];
  return values.slice(1).map((row, i) => ({
    rowNumber: i + 2,
    donVi: String(row[map[normalize('Tên đơn vị')]] || '').trim(),
    boPhan: String(row[map[normalize('Bộ phận')]] || '').trim(),
    diaBan: map[normalize('Địa bàn')] === undefined ? '' : String(row[map[normalize('Địa bàn')]] || '').trim(),
    maBC: String(row[map[normalize('Mã Bưu cục')]] || '').trim(),
    username: String(row[map[normalize('Tên đăng nhập')]] || '').trim(),
    role: String(row[map[normalize('Cấp quyền')]] || '').trim().toUpperCase(),
    status: String(row[map[normalize('Trạng thái')]] || '').trim(),
    hoTen: String(row[map[normalize('Họ tên')]] || '').trim(),
    soDienThoai: phoneIdx !== undefined ? String(row[phoneIdx] || '').trim() : '',
    ghiChu: noteIdx !== undefined ? String(row[noteIdx] || '').trim() : ''
  })).filter(x => x.username);
}

function getAdminPrograms_() {
  const sh = getSheetOrThrow(CONFIG.PROGRAM_SHEET);
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  const map = headerMap(values[0]);
  const nameIdx = findFirst(map, ['Tên chương trình','Chương trình']);
  const codeIdx = findFirst(map, ['Mã chương trình']);
  const statusIdx = findFirst(map, ['Trạng thái']);
  if (nameIdx < 0) throw new Error('CHUONG_TRINH phải có cột Tên chương trình.');
  return values.slice(1).map((row, i) => ({
    rowNumber: i + 2,
    maCT: codeIdx >= 0 ? String(row[codeIdx] || '').trim() : '',
    tenCT: String(row[nameIdx] || '').trim(),
    status: statusIdx >= 0 ? normalizeMasterStatus_(row[statusIdx]) : 'Hoạt động'
  })).filter(x => x.tenCT);
}

function getAdminServices_() {
  const sh = getSheetOrThrow(CONFIG.SERVICE_SHEET);
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  const map = headerMap(values[0]);
  const maIdx = findFirst(map, ['Mã dịch vụ','Mã DV']);
  const tenIdx = findFirst(map, ['Tên dịch vụ','Dịch vụ']);
  const nhomIdx = findFirst(map, ['Nhóm dịch vụ']);
  const statusIdx = findFirst(map, ['Trạng thái']);
  const priceIdx = findFirst(map, ['Đơn giá','Gia','Giá dịch vụ']);
  if (tenIdx < 0) throw new Error('DICH_VU phải có cột Tên dịch vụ.');
  if (statusIdx < 0) throw new Error('DICH_VU phải có cột Trạng thái.');
  if (priceIdx < 0) throw new Error('DICH_VU phải có cột Đơn giá.');
  return values.slice(1).map((row, i) => ({
    rowNumber: i + 2,
    maDV: maIdx >= 0 ? String(row[maIdx] || '').trim() : '',
    tenDV: String(row[tenIdx] || '').trim(),
    nhomDV: nhomIdx >= 0 ? String(row[nhomIdx] || '').trim() : '',
    donGia: row[priceIdx] === '' || row[priceIdx] === null || row[priceIdx] === undefined ? '' : numberOrZero_(row[priceIdx]),
    status: normalizeMasterStatus_(row[statusIdx])
  })).filter(x => x.tenDV);
}

function adminSaveUser(token, data) {
  requireAdmin_(token);
  data = data || {};
  const sh = getSheetOrThrow(CONFIG.USER_SHEET);
  const values = sh.getDataRange().getValues();
  if (!values.length) throw new Error('NGUOI_DUNG chưa có dòng tiêu đề.');
  const map = headerMap(values[0]);
  const required = ['Tên đơn vị','Bộ phận','Mã Bưu cục','Tên đăng nhập','Mật khẩu','Cấp quyền','Trạng thái','Họ tên','Ghi chú'];
  required.forEach(h => { if (map[normalize(h)] === undefined) throw new Error(`Thiếu cột "${h}" trong NGUOI_DUNG.`); });
  const username = String(data.username || '').trim();
  if (!username) throw new Error('Tên đăng nhập không được để trống.');
  const rowNumber = Number(data.rowNumber || 0);
  const usernameIdx = map[normalize('Tên đăng nhập')];
  const phoneIdx = map[normalize('Số điện thoại')];

  // Ép 2 cột này về TEXT để giữ nguyên số 0 đầu.
  setUserTextColumns_(sh, map);

  for (let r = 1; r < values.length; r++) {
    if (r + 1 === rowNumber) continue;
    if (normalize(values[r][usernameIdx]) === normalize(username)) throw new Error('Tên đăng nhập đã tồn tại.');
  }
  let targetRow = rowNumber >= 2 && rowNumber <= values.length ? rowNumber : sh.getLastRow() + 1;
  const row = targetRow <= values.length ? sh.getRange(targetRow, 1, 1, sh.getLastColumn()).getValues()[0] : new Array(sh.getLastColumn()).fill('');
  const put = (name, value) => { const idx = map[normalize(name)]; if (idx !== undefined) row[idx] = value; };
  put('Tên đơn vị', String(data.donVi || '').trim());
  put('Bộ phận', String(data.boPhan || '').trim());
  put('Mã Bưu cục', String(data.maBC || '').trim());
  put('Tên đăng nhập', username);
  if (String(data.password || '') !== '') put('Mật khẩu', sha256(String(data.password)));
  else if (targetRow > values.length) throw new Error('Tài khoản mới phải có mật khẩu.');
  put('Cấp quyền', String(data.role || 'NHANVIEN').trim().toUpperCase());
  put('Trạng thái', String(data.status || 'Hoạt động').trim());
  put('Họ tên', String(data.hoTen || '').trim());
  if (data.diaBan !== undefined) put('Địa bàn', String(data.diaBan || '').trim());
  if (phoneIdx !== undefined) row[phoneIdx] = String(data.soDienThoai || '').trim();
  // QUAN TRỌNG: giữ nguyên Tên đăng nhập và Số điện thoại dưới dạng TEXT.
  // Đặt định dạng Text TRƯỚC khi ghi để không mất số 0 đầu.
  if (usernameIdx !== undefined) {
    sh.getRange(targetRow, usernameIdx + 1).setNumberFormat('@');
  }
  if (phoneIdx !== undefined) {
    sh.getRange(targetRow, phoneIdx + 1).setNumberFormat('@');
  }

  sh.getRange(targetRow, 1, 1, row.length).setValues([row]);

  // Ghi chú nằm ngay trong NGUOI_DUNG và được lưu cùng tài khoản.
  put('Ghi chú', String(data.ghiChu || '').trim());

  SpreadsheetApp.flush();
  return { success:true, message:'Đã lưu thông tin người dùng.', data:getAdminMasterData(token) };
}

function adminDeleteUser(token, rowNumber) {
  const admin = requireAdmin_(token);
  const sh = getSheetOrThrow(CONFIG.USER_SHEET);
  const row = Number(rowNumber);
  if (row < 2 || row > sh.getLastRow()) throw new Error('Dòng người dùng không hợp lệ.');
  const map = headerMap(sh.getRange(1,1,1,sh.getLastColumn()).getValues()[0]);
  const usernameIdx = map[normalize('Tên đăng nhập')];
  const username = usernameIdx !== undefined ? String(sh.getRange(row, usernameIdx + 1).getValue() || '').trim() : '';
  if (normalize(username) === normalize(admin.username)) throw new Error('Không được xóa chính tài khoản ADMIN đang đăng nhập.');
  sh.deleteRow(row);
  return { success:true, message:'Đã xóa người dùng.', data:getAdminMasterData(token) };
}

function adminSaveProgram(token, data) {
  requireAdmin_(token);
  data = data || {};
  const sh = getSheetOrThrow(CONFIG.PROGRAM_SHEET);
  const values = sh.getDataRange().getValues();
  if (!values.length) throw new Error('CHUONG_TRINH chưa có dòng tiêu đề.');
  const map = headerMap(values[0]);
  const nameIdx = findFirst(map, ['Tên chương trình','Chương trình']);
  const codeIdx = findFirst(map, ['Mã chương trình']);
  const statusIdx = findFirst(map, ['Trạng thái']);
  if (nameIdx < 0) throw new Error('Thiếu cột Tên chương trình.');
  const name = String(data.tenCT || '').trim();
  if (!name) throw new Error('Tên chương trình không được để trống.');
  const rowNumber = Number(data.rowNumber || 0);
  for (let r=1;r<values.length;r++) {
    if (r+1 === rowNumber) continue;
    if (normalize(values[r][nameIdx]) === normalize(name)) throw new Error('Tên chương trình đã tồn tại.');
  }
  const target = rowNumber >= 2 && rowNumber <= values.length ? rowNumber : sh.getLastRow()+1;
  const row = target <= values.length ? sh.getRange(target,1,1,sh.getLastColumn()).getValues()[0] : new Array(sh.getLastColumn()).fill('');
  if (codeIdx >= 0) row[codeIdx] = String(data.maCT || '').trim();
  row[nameIdx] = name;
  if (statusIdx >= 0) {
    const status = normalizeMasterStatus_(data.status);
    row[statusIdx] = status;
  }
  sh.getRange(target,1,1,row.length).setValues([row]);
  SpreadsheetApp.flush();
  clearMasterCache_();
  return { success:true, message:'Đã lưu chương trình.', data:getAdminMasterData(token) };
}

function adminDeleteProgram(token, rowNumber) {
  requireAdmin_(token);
  const sh = getSheetOrThrow(CONFIG.PROGRAM_SHEET);
  const row = Number(rowNumber);
  if (row < 2 || row > sh.getLastRow()) throw new Error('Dòng chương trình không hợp lệ.');
  sh.deleteRow(row);
  clearMasterCache_();
  return { success:true, message:'Đã xóa chương trình.', data:getAdminMasterData(token) };
}

function adminSaveService(token, data) {
  markTongHopDirty_();
  requireAdmin_(token);
  data = data || {};
  const sh = getSheetOrThrow(CONFIG.SERVICE_SHEET);
  const values = sh.getDataRange().getValues();
  if (!values.length) throw new Error('DICH_VU chưa có dòng tiêu đề.');
  const map = headerMap(values[0]);
  const maIdx = findFirst(map, ['Mã dịch vụ','Mã DV']);
  const tenIdx = findFirst(map, ['Tên dịch vụ','Dịch vụ']);
  const nhomIdx = findFirst(map, ['Nhóm dịch vụ']);
  const statusIdx = findFirst(map, ['Trạng thái']);
  const priceIdx = findFirst(map, ['Đơn giá','Gia','Giá dịch vụ']);
  if (tenIdx < 0 || statusIdx < 0 || priceIdx < 0) throw new Error('DICH_VU phải có Tên dịch vụ, Trạng thái và Đơn giá.');
  const name = String(data.tenDV || '').trim();
  if (!name) throw new Error('Tên dịch vụ không được để trống.');
  const rowNumber = Number(data.rowNumber || 0);
  for (let r=1;r<values.length;r++) {
    if (r+1 === rowNumber) continue;
    if (normalize(values[r][tenIdx]) === normalize(name)) throw new Error('Tên dịch vụ đã tồn tại.');
  }
  const target = rowNumber >= 2 && rowNumber <= values.length ? rowNumber : sh.getLastRow()+1;
  const row = target <= values.length ? sh.getRange(target,1,1,sh.getLastColumn()).getValues()[0] : new Array(sh.getLastColumn()).fill('');
  if (maIdx >= 0) row[maIdx] = String(data.maDV || '').trim();
  row[tenIdx] = name;
  if (nhomIdx >= 0) row[nhomIdx] = String(data.nhomDV || '').trim();
  if (statusIdx >= 0) {
    const status = normalizeMasterStatus_(data.status);
    row[statusIdx] = status;
  }
  const price = String(data.donGia == null ? '' : data.donGia).trim();
  row[priceIdx] = price === '' ? '' : numberOrZero_(price);
  sh.getRange(target,1,1,row.length).setValues([row]);
  SpreadsheetApp.flush();
  clearMasterCache_();
  return { success:true, message:'Đã lưu dịch vụ.', data:getAdminMasterData(token) };
}

function adminDeleteService(token, rowNumber) {
  markTongHopDirty_();
  requireAdmin_(token);
  const sh = getSheetOrThrow(CONFIG.SERVICE_SHEET);
  const row = Number(rowNumber);
  if (row < 2 || row > sh.getLastRow()) throw new Error('Dòng dịch vụ không hợp lệ.');
  sh.deleteRow(row);
  clearMasterCache_();
  return { success:true, message:'Đã xóa dịch vụ.', data:getAdminMasterData(token) };
}


/* ================= CƠ CHẾ / HOA HỒNG ================= */

function getOrCreateCommissionSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(CONFIG.COMMISSION_SHEET);
  if (!sh) {
    sh = ss.insertSheet(CONFIG.COMMISSION_SHEET);
    sh.appendRow(['Mã dịch vụ','Tên dịch vụ','Tỉ lệ chi','Thời điểm từ','Thời điểm đến']);
    sh.setFrozenRows(1);
    sh.getRange('A:B').setNumberFormat('@');
    sh.getRange('C:C').setNumberFormat('0.00');
    sh.getRange('D:E').setNumberFormat('dd/MM/yyyy HH:mm:ss');
  }
  return sh;
}

function parseDateTime_(value) {
  if (value === '' || value === null || value === undefined) return null;
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
  const s = String(value).trim();
  if (!s) return null;
  const d = new Date(s.replace(' ', 'T'));
  if (!isNaN(d.getTime())) return d;
  const m = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (m) {
    const d2 = new Date(Number(m[3]), Number(m[2])-1, Number(m[1]), Number(m[4]||0), Number(m[5]||0), Number(m[6]||0));
    return isNaN(d2.getTime()) ? null : d2;
  }
  return null;
}

function formatDateTime_(value) {
  const d = parseDateTime_(value);
  return d ? Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm') : '';
}

function commissionRateFromSheet_(rawValue, sheet, rowNumber, colNumber) {
    // Nếu ô Tỉ lệ chi đang được định dạng Percentage, Google Sheets trả về
    // giá trị dạng 0.05 cho 5%. Quy đổi về đơn vị % để hiển thị/tính hoa hồng
    // đúng với số liệu người dùng nhìn thấy trên trang tính.
    const n=numberOrZero_(rawValue);
    try {
      const fmt=String(sheet.getRange(rowNumber,colNumber).getNumberFormat()||'');
      if(fmt.indexOf('%')!==-1) return n*100;
    } catch(e) {}
    return n;
  }

function getCoCheData(token) {
  requireAdmin_(token);
  const sh = getOrCreateCommissionSheet_();
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  const map = headerMap(values[0]);
  ['Mã dịch vụ','Tên dịch vụ','Tỉ lệ chi','Thời điểm từ','Thời điểm đến'].forEach(function(h){
    if (map[normalize(h)] === undefined) throw new Error(`CO_CHE thiếu cột "${h}".`);
  });
  return values.slice(1).map(function(row, i){
    return {
      rowNumber: i + 2,
      maDV: String(row[map[normalize('Mã dịch vụ')]] || '').trim(),
      tenDV: String(row[map[normalize('Tên dịch vụ')]] || '').trim(),
      tyLeChi: commissionRateFromSheet_(row[map[normalize('Tỉ lệ chi')]], sh, i + 2, map[normalize('Tỉ lệ chi')] + 1),
      thoiDiemTu: formatDateTime_(row[map[normalize('Thời điểm từ')]]),
      thoiDiemDen: formatDateTime_(row[map[normalize('Thời điểm đến')]])
    };
  }).filter(function(x){ return x.maDV || x.tenDV || x.tyLeChi || x.thoiDiemTu || x.thoiDiemDen; });
}

function saveCoChe(token, data) {
  requireAdmin_(token);
  data = data || {};
  const maDV = String(data.maDV || '').trim();
  const tenDV = String(data.tenDV || '').trim();
  const rate = Number(data.tyLeChi);
  if (!maDV && !tenDV) throw new Error('Vui lòng nhập Mã dịch vụ hoặc Tên dịch vụ.');
  if (!isFinite(rate) || rate < 0) throw new Error('Tỉ lệ chi không hợp lệ.');

  const from = parseDateTime_(data.thoiDiemTu);
  const to = parseDateTime_(data.thoiDiemDen);
  if (data.thoiDiemTu && !from) throw new Error('Thời điểm từ không hợp lệ.');
  if (data.thoiDiemDen && !to) throw new Error('Thời điểm đến không hợp lệ.');
  if (from && to && from.getTime() > to.getTime()) throw new Error('Thời điểm từ phải nhỏ hơn hoặc bằng Thời điểm đến.');

  const sh = getOrCreateCommissionSheet_();
  const lastCol = Math.max(5, sh.getLastColumn());
  const headers = sh.getRange(1,1,1,lastCol).getValues()[0];
  const map = headerMap(headers);
  ['Mã dịch vụ','Tên dịch vụ','Tỉ lệ chi','Thời điểm từ','Thời điểm đến'].forEach(function(h){
    if (map[normalize(h)] === undefined) throw new Error(`CO_CHE thiếu cột "${h}".`);
  });
  const rowNumber = Number(data.rowNumber || 0);
  const target = rowNumber >= 2 && rowNumber <= sh.getLastRow() ? rowNumber : sh.getLastRow() + 1;
  const row = Array(lastCol).fill('');
  row[map[normalize('Mã dịch vụ')]] = maDV;
  row[map[normalize('Tên dịch vụ')]] = tenDV;
  row[map[normalize('Tỉ lệ chi')]] = rate;
  row[map[normalize('Thời điểm từ')]] = from || '';
  row[map[normalize('Thời điểm đến')]] = to || '';
  sh.getRange(target,1,1,lastCol).setValues([row]);
  return {success:true,message:rowNumber >= 2 ? 'Đã cập nhật cơ chế.' : 'Đã thêm cơ chế.'};
}

function deleteCoChe(token, rowNumber) {
  requireAdmin_(token);
  const sh = getOrCreateCommissionSheet_();
  const row = Number(rowNumber);
  if (!row || row < 2 || row > sh.getLastRow()) throw new Error('Dòng cơ chế không hợp lệ.');
  sh.deleteRow(row);
  return {success:true,message:'Đã xóa cơ chế.'};
}

function getHoaHongData(token, filters) {
  const user = getSession(token);
  const role = normalize(user.role).toUpperCase();
  filters = filters || {};
  const fromKey = normalizeDateKey_(filters.fromDate || '');
  const toKey = normalizeDateKey_(filters.toDate || '');
  const requestedUnit = normalize(String(filters.unit || '').trim());
  const requestedEmployee = loginKey_(String(filters.employee || '').trim());
  const ownUnit = normalize(user.donVi || '');
  const ownUsername = loginKey_(user.username || '');

  const reportSh = getOrCreateReportSheet_();
  const reportValues = reportSh.getDataRange().getValues();
  const commissionSh = getOrCreateCommissionSheet_();
  const commissionValues = commissionSh.getDataRange().getValues();
  const commissions = [];

  if (commissionValues.length >= 2) {
    const cm = headerMap(commissionValues[0]);
    ['Mã dịch vụ','Tên dịch vụ','Tỉ lệ chi','Thời điểm từ','Thời điểm đến'].forEach(function(h){
      if (cm[normalize(h)] === undefined) throw new Error(`CO_CHE thiếu cột "${h}".`);
    });
    for (let i=1;i<commissionValues.length;i++) {
      const r=commissionValues[i];
      const maDV=String(r[cm[normalize('Mã dịch vụ')]]||'').trim();
      const tenDV=String(r[cm[normalize('Tên dịch vụ')]]||'').trim();
      if(!maDV && !tenDV) continue;
      commissions.push({
        maDV, tenDV,
        maNorm:normalize(maDV), tenNorm:normalize(tenDV),
        rate:commissionRateFromSheet_(r[cm[normalize('Tỉ lệ chi')]], commissionSh, i+1, cm[normalize('Tỉ lệ chi')]+1),
        from:parseDateTime_(r[cm[normalize('Thời điểm từ')]]),
        to:parseDateTime_(r[cm[normalize('Thời điểm đến')]]),
        rowNumber:i+1
      });
    }
  }

  function findMechanism_(maDV, tenDV, saleDate) {
    const maNorm=normalize(maDV||'');
    const tenNorm=normalize(tenDV||'');
    const candidates=commissions.filter(function(c){
      const serviceMatch = (maNorm && c.maNorm===maNorm) || (!maNorm && tenNorm && c.tenNorm===tenNorm) || (tenNorm && c.tenNorm===tenNorm);
      if(!serviceMatch) return false;
      if(c.from && saleDate < c.from) return false;
      if(c.to && saleDate > c.to) return false;
      return true;
    });
    candidates.sort(function(a,b){
      const at=a.from ? a.from.getTime() : -Infinity;
      const bt=b.from ? b.from.getTime() : -Infinity;
      return bt-at || a.rowNumber-b.rowNumber;
    });
    return candidates[0] || null;
  }

  if (reportValues.length < 2) return {user:user,totals:{totalQty:0,totalRevenue:0,totalCommission:0},byEmployee:[],byUnit:[],byService:[],units:[],employees:[]};
  const rm=headerMap(reportValues[0]);
  ['Ngày báo cáo','Tên đơn vị','Bộ phận','Tên đăng nhập','Họ tên','Mã dịch vụ','Tên dịch vụ','Số lượng','Doanh số'].forEach(function(h){
    if(rm[normalize(h)]===undefined) throw new Error(`BAO_CAO thiếu cột "${h}".`);
  });
  const idx=n=>rm[normalize(n)];
  const emp={}, unit={}, service={}, unitSet={}, employeeSet={};
  let totalQty=0,totalRevenue=0,totalCommission=0;

  for(let i=1;i<reportValues.length;i++){
    const r=reportValues[i];
    const dateObj=parseDateTime_(r[idx('Ngày báo cáo')]);
    if(!dateObj) continue;
    const dateKey=normalizeDateKey_(dateObj);
    if(fromKey && dateKey < fromKey) continue;
    if(toKey && dateKey > toKey) continue;

    const rowUnit=String(r[idx('Tên đơn vị')]||'').trim();
    const rowBoPhan=String(r[idx('Bộ phận')]||'').trim();
    const rowUser=String(r[idx('Tên đăng nhập')]||'').trim();
    const rowUnitNorm=normalize(rowUnit), rowUserNorm=loginKey_(rowUser);
    let allowed=false;
    if(role==='ADMIN') allowed=true;
    else if(role==='ADMIN1') allowed=!!ownUnit && rowUnitNorm===ownUnit;
    else allowed=rowUserNorm===ownUsername;
    if(!allowed) continue;
    if(requestedUnit && rowUnitNorm!==requestedUnit) continue;
    if(requestedEmployee && rowUserNorm!==requestedEmployee) continue;

    const qty=numberOrZero_(r[idx('Số lượng')]);
    const revenue=numberOrZero_(r[idx('Doanh số')]);
    const maDV=String(r[idx('Mã dịch vụ')]||'').trim();
    const tenDV=String(r[idx('Tên dịch vụ')]||'').trim();
    const mechanism=findMechanism_(maDV,tenDV,dateObj);
    const rate=mechanism ? mechanism.rate : 0;
    const commission=revenue*rate/100;
    const hoTen=String(r[idx('Họ tên')]||'').trim() || rowUser || '(Không xác định)';

    totalQty+=qty; totalRevenue+=revenue; totalCommission+=commission;
    if(rowUserNorm) employeeSet[rowUserNorm]=rowUser;
    if(rowUnitNorm) unitSet[rowUnitNorm]=rowUnit;

    const ek=(rowUserNorm||rowUnitNorm||hoTen)+'|'+rowUnitNorm;
    if(!emp[ek]) emp[ek]={name:hoTen,username:rowUser,donVi:rowUnit,boPhan:rowBoPhan,qty:0,revenue:0,commission:0};
    else if(!emp[ek].boPhan && rowBoPhan) emp[ek].boPhan=rowBoPhan;
    emp[ek].qty+=qty; emp[ek].revenue+=revenue; emp[ek].commission+=commission;

    const uk=rowUnitNorm||'(khong xac dinh)';
    if(!unit[uk]) unit[uk]={name:rowUnit||'(Không xác định)',qty:0,revenue:0,commission:0};
    unit[uk].qty+=qty; unit[uk].revenue+=revenue; unit[uk].commission+=commission;

    const sk=normalize(maDV)+'|'+normalize(tenDV)+'|'+rate;
    if(!service[sk]) service[sk]={name:tenDV||maDV||'(Không xác định)',maDV:maDV,qty:0,revenue:0,rate:rate,commission:0};
    service[sk].qty+=qty; service[sk].revenue+=revenue; service[sk].commission+=commission;
  }

  const sortRows=function(a,b){return b.commission-a.commission || b.revenue-a.revenue || b.qty-a.qty || String(a.name||'').localeCompare(String(b.name||''),'vi');};
  return {
    user:user,
    totals:{totalQty:totalQty,totalRevenue:totalRevenue,totalCommission:totalCommission},
    byEmployee:Object.values(emp).sort(sortRows),
    byUnit:Object.values(unit).sort(sortRows),
    byService:Object.values(service).sort(sortRows),
    units:Object.keys(unitSet).map(k=>unitSet[k]).sort((a,b)=>a.localeCompare(b,'vi')),
    employees:Object.keys(employeeSet).map(k=>employeeSet[k]).sort((a,b)=>a.localeCompare(b,'vi'))
  };
}

/* ================= HELPERS ================= */
/* Chuẩn hóa trạng thái danh mục: chỉ chấp nhận 2 giá trị */
function normalizeMasterStatus_(value) {
  const n = normalize(value);
  if (n === 'khoa' || n === 'inactive') return 'Khóa';
  return 'Hoạt động';
}



function validateReportInputs_(date,program,details){
  if(!date) throw new Error('Chưa chọn ngày báo cáo.');
  if(!program) throw new Error('Chưa chọn chương trình.');
  if(!Array.isArray(details)||!details.length) throw new Error('Chưa có dữ liệu.');
}

function numberOrZero_(v){
  if(v===''||v===null||v===undefined)return 0;
  if(typeof v==='number')return v;
  const n=Number(String(v).replace(/[^\d.-]/g,''));
  return isFinite(n)?n:0;
}

function normalizeDateKey_(v){
  if(v instanceof Date&&!isNaN(v)) return Utilities.formatDate(v,Session.getScriptTimeZone(),'yyyy-MM-dd');
  const s=String(v||'').trim();
  if(/^\d{4}-\d{2}-\d{2}$/.test(s))return s;
  const m=s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if(m)return `${m[3]}-${String(m[2]).padStart(2,'0')}-${String(m[1]).padStart(2,'0')}`;
  return s;
}

function formatDateDisplay_(v){
  const k=normalizeDateKey_(v);
  if(/^\d{4}-\d{2}-\d{2}$/.test(k)){
    const [y,m,d]=k.split('-'); return `${d}/${m}/${y}`;
  }
  return v;
}

function normalize(text){
  return String(text||'').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d').replace(/\s+/g,' ').trim();
}

function headerMap(headers){
  const m={}; headers.forEach((h,i)=>m[normalize(h)]=i); return m;
}

function findFirst(map,names){
  for(const n of names){const k=normalize(n); if(map[k]!==undefined)return map[k];}
  return -1;
}

function getSheetOrThrow(name){
  const sh=SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if(!sh)throw new Error(`Không tìm thấy trang "${name}".`);
  return sh;
}

function uniqueBy(arr,keyFn){
  const seen=new Set(); return arr.filter(x=>{const k=keyFn(x);if(seen.has(k))return false;seen.add(k);return true;});
}

/* ============================================================
   V180 - CẬP NHẬT THÔNG TIN TÀI KHOẢN ĐANG ĐĂNG NHẬP
   Dán hàm này vào Code.gs hiện tại.
   Chỉ cho phép sửa: Họ tên, Số điện thoại, Bộ phận, Mã Bưu cục.
   Không cho tự đổi: Tên đăng nhập, Tên đơn vị, Cấp quyền, Trạng thái.
   ============================================================ */
function updateMyAccountInfo(token, data) {
  // V182: ưu tiên nhận MỘT object duy nhất từ client.
  // Cách này tránh lỗi truyền tham số rỗng giữa google.script.run và Apps Script.
  // Vẫn tương thích kiểu cũ updateMyAccountInfo(token, data).
  if (token && typeof token === 'object') {
    data = token;
    token = data.sessionToken || data.token || '';
  }
  data = data || {};
  token = String(token || data.sessionToken || data.token || '').trim();

  // Khi bấm Run trực tiếp trong Apps Script Editor sẽ không có session token.
  // Trả về kết quả có cấu trúc thay vì ném exception gây màn hình lỗi đỏ.
  if (!token) {
    return {
      success: false,
      sessionInvalid: true,
      message: 'Phiên đăng nhập không hợp lệ. Vui lòng mở Web App và đăng nhập lại.'
    };
  }

  let user;
  try {
    user = getSession(token);
  } catch (e) {
    return {
      success: false,
      sessionInvalid: true,
      message: e && e.message ? e.message : 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'
    };
  }

  const sh = getSheetOrThrow(CONFIG.USER_SHEET);
  const values = sh.getDataRange().getValues();
  if (values.length < 2) throw new Error('Danh sách người dùng chưa có dữ liệu.');

  const map = headerMap(values[0]);
  ['Tên đăng nhập','Họ tên','Bộ phận','Mã Bưu cục'].forEach(function(h) {
    if (map[normalize(h)] === undefined) {
      throw new Error('Thiếu cột "' + h + '" trong NGUOI_DUNG.');
    }
  });

  const usernameIdx = map[normalize('Tên đăng nhập')];
  const hoTenIdx = map[normalize('Họ tên')];
  const boPhanIdx = map[normalize('Bộ phận')];
  const maBCIdx = map[normalize('Mã Bưu cục')];
  const phoneIdx = map[normalize('Số điện thoại')];

  const hoTen = String(data.hoTen || '').trim();
  const boPhan = String(data.boPhan || '').trim();
  const maBC = String(data.maBC || '').trim();
  const soDienThoai = String(data.soDienThoai || '').trim();

  if (!hoTen) throw new Error('Họ tên không được để trống.');

  let targetRow = -1;
  for (let r = 1; r < values.length; r++) {
    const username = String(values[r][usernameIdx] || '').trim();
    if (normalize(username) === normalize(user.username)) {
      targetRow = r + 1;
      break;
    }
  }
  if (targetRow < 2) throw new Error('Không tìm thấy tài khoản đang đăng nhập trong NGUOI_DUNG.');

  // V184: Khi người dùng tự sửa trong menu Tham số, cho phép trùng số điện thoại.
  // Không kiểm tra số điện thoại với các tài khoản khác; chỉ lưu giá trị người dùng nhập.

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    sh.getRange(targetRow, hoTenIdx + 1).setValue(hoTen);
    sh.getRange(targetRow, boPhanIdx + 1).setValue(boPhan);
    sh.getRange(targetRow, maBCIdx + 1).setValue(maBC);

    if (phoneIdx !== undefined) {
      sh.getRange(targetRow, phoneIdx + 1).setNumberFormat('@');
      sh.getRange(targetRow, phoneIdx + 1).setValue(soDienThoai);
    }
    SpreadsheetApp.flush();

    // Đọc lại đúng dữ liệu đã lưu.
    const updatedUser = getUserByUsername_(user.username);
    if (!updatedUser) throw new Error('Không thể đọc lại thông tin tài khoản sau khi cập nhật.');

    // Đồng bộ user mới vào session hiện tại để các hàm sau đó dùng dữ liệu mới ngay.
    const key = CONFIG.SESSION_PREFIX + token;
    let raw = CacheService.getScriptCache().get(key);
    if (!raw) raw = PropertiesService.getScriptProperties().getProperty(key);
    if (raw) {
      try {
        const session = JSON.parse(raw);
        if (session && session.expiresAt) {
          session.user = updatedUser;
          const updatedRaw = JSON.stringify(session);
          CacheService.getScriptCache().put(key, updatedRaw, CONFIG.SESSION_TTL);
          PropertiesService.getScriptProperties().setProperty(key, updatedRaw);
        }
      } catch (e) {
        // Không làm hỏng thao tác cập nhật nếu session cũ không parse được.
      }
    }

    return {
      success: true,
      message: 'Đã cập nhật thông tin tài khoản.',
      user: updatedUser
    };
  } finally {
    lock.releaseLock();
  }
}


/** V433: Khóa so sánh Tên đăng nhập.
 * Google Sheets tự đổi "0912345678" thành số 912345678 khi ghi vào BAO_CAO
 * (cột chưa định dạng Text) nên mất số 0 đầu. Bỏ số 0 đầu khi so sánh
 * tên đăng nhập toàn chữ số để "0912345678" == "912345678". */
function loginKey_(v) {
  const s = normalize(v);
  if (/^\d+$/.test(s)) return s.replace(/^0+/, '') || '0';
  return s;
}

/** V431: Chỉ khôi phục dòng thiếu tên đăng nhập khi điểm bán có DUY NHẤT
 * một tài khoản nhân viên đang hoạt động. Không cấp quyền với dòng có
 * tên đăng nhập khác, kể cả cùng đơn vị/bộ phận. */
function canReadOwnReportRowV431_(user, rowUser, rowUnit, rowDepartment, rowFullName) {
  const login = loginKey_(user.username);
  if (!login) return false;
  if (loginKey_(rowUser) === login) return true;
  // Never treat an explicitly different account name as the current employee.
  if (rowUser && rowUser !== normalize(user.hoTen)) return false;
  if (!rowUnit || rowUnit !== normalize(user.donVi)) return false;
  const fullName = normalize(rowFullName);
  const ownFullName = normalize(user.hoTen);
  const dept = normalize(rowDepartment);
  const ownDept = normalize(user.boPhan);
  // Legacy reports can only be attributed if the person AND department match.
  if (!fullName || !ownFullName || fullName !== ownFullName || !dept || dept !== ownDept) return false;
  const values = getSheetOrThrow(CONFIG.USER_SHEET).getDataRange().getValues();
  if (values.length < 2) return false;
  const map = headerMap(values[0]);
  const ix = n => map[normalize(n)];
  if (['Tên đăng nhập','Tên đơn vị','Bộ phận','Họ tên','Cấp quyền'].some(n => ix(n) === undefined)) return false;
  let matches = 0;
  let ownerIsSelf = false;
  for (let i=1; i<values.length; i++) {
    const r=values[i];
    if (normalize(r[ix('Tên đơn vị')]) !== rowUnit ||
        normalize(r[ix('Bộ phận')]) !== dept ||
        normalize(r[ix('Họ tên')]) !== fullName ||
        normalize(r[ix('Cấp quyền')]).toUpperCase() !== 'NHANVIEN') continue;
    const statusIx=ix('Trạng thái');
    if (statusIx !== undefined && ['khoa','inactive'].includes(normalize(r[statusIx]))) continue;
    matches++;
    if (loginKey_(r[ix('Tên đăng nhập')]) === login) ownerIsSelf = true;
  }
  return matches === 1 && ownerIsSelf;
}

/** V432 - ADMIN-only read-only diagnostic. Run from Apps Script editor as admin
 * by calling diagnoseEmployeeReportV432('actual_employee_username','2026-11-06').
 * No report rows or private data are returned. */
function diagnoseEmployeeReportV432(employeeUsername, dateString) {
  const employee = getUserByUsername_(employeeUsername);
  if (!employee || normalize(employee.role).toUpperCase() !== 'NHANVIEN') {
    throw new Error('Không tìm thấy tài khoản NHANVIEN.');
  }
  const sh = getOrCreateReportSheet_();
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return {totalRows:0, ownRows:0, legacyRows:0, otherOwnerRows:0};
  const map=headerMap(values[0]);
  const ix=n=>map[normalize(n)];
  const needed=['Ngày báo cáo','Tên đăng nhập','Tên đơn vị','Bộ phận','Họ tên'];
  needed.forEach(n=>{if(ix(n)===undefined)throw new Error('BAO_CAO thiếu cột '+n);});
  const date=normalizeDateKey_(dateString);
  const result={date:date, totalRows:0, ownRows:0, legacyRows:0, otherOwnerRows:0, mismatchedNameRows:0};
  for(let i=1;i<values.length;i++) {
    const r=values[i];
    if(normalizeDateKey_(r[ix('Ngày báo cáo')])!==date)continue;
    if(normalize(r[ix('Tên đơn vị')])!==normalize(employee.donVi))continue;
    if(normalize(r[ix('Bộ phận')])!==normalize(employee.boPhan))continue;
    result.totalRows++;
    const ru=normalize(r[ix('Tên đăng nhập')]);
    if(ru===normalize(employee.username))result.ownRows++;
    else if(!ru)result.legacyRows++;
    else result.otherOwnerRows++;
    if(normalize(r[ix('Họ tên')])!==normalize(employee.hoTen))result.mismatchedNameRows++;
  }
  return result;
}


/** V433 - CHẠY 1 LẦN trong Apps Script Editor:
 * Khôi phục số 0 đầu cho cột Tên đăng nhập của BAO_CAO bằng cách đối chiếu
 * với NGUOI_DUNG, rồi định dạng cả cột là Text. */
function repairReportUsernamesV433() {
  const users = getSheetOrThrow(CONFIG.USER_SHEET).getDataRange().getValues();
  const um = headerMap(users[0]);
  const uIx = um[normalize('Tên đăng nhập')];
  const byKey = {};
  for (let i = 1; i < users.length; i++) {
    const u = String(users[i][uIx] || '').trim();
    if (u) byKey[loginKey_(u)] = u;
  }
  const sh = getOrCreateReportSheet_();
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return 'BAO_CAO chưa có dữ liệu.';
  const rm = headerMap(sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0]);
  const col = rm[normalize('Tên đăng nhập')] + 1;
  const rng = sh.getRange(2, col, lastRow - 1, 1);
  const vals = rng.getValues();
  let fixed = 0;
  const out = vals.map(function(r) {
    const cur = String(r[0] == null ? '' : r[0]).trim();
    const correct = byKey[loginKey_(cur)];
    if (correct && correct !== cur) { fixed++; return [correct]; }
    return [cur];
  });
  sh.getRange(1, col, lastRow, 1).setNumberFormat('@');
  rng.setValues(out);
  markTongHopDirty_();
  SpreadsheetApp.flush();
  Logger.log('Đã sửa ' + fixed + ' dòng.');
  return 'Đã sửa ' + fixed + ' dòng.';
}


/* ================= V434 - ĐÁNH GIÁ KINH DOANH THÁNG =================
 * Tổng kết theo tháng: đơn vị, điểm bán (Bộ phận) và nhóm dịch vụ,
 * so sánh với tháng trước, xếp hạng và tự động sinh nhận xét.
 * ADMIN: toàn hệ thống (có thể lọc đơn vị). ADMIN1: chỉ đơn vị của mình.
 */
function getMonthlyEvaluation(token, filters) {
  const user = getSession(token);
  const role = normalize(user.role).toUpperCase();
  if (role !== 'ADMIN' && role !== 'ADMIN1') {
    throw new Error('Chức năng Đánh giá tháng dành cho ADMIN và ADMIN1.');
  }
  filters = filters || {};
  const month = String(filters.month || '').trim();
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('Tháng đánh giá không hợp lệ.');

  const y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7));
  const prevDate = new Date(y, m - 2, 1);
  const prevMonth = prevDate.getFullYear() + '-' + String(prevDate.getMonth() + 1).padStart(2, '0');
  const tz = Session.getScriptTimeZone() || 'Asia/Ho_Chi_Minh';
  const todayKey = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const daysInMonth = new Date(y, m, 0).getDate();
  let elapsedDays = daysInMonth;
  if (todayKey.slice(0, 7) === month) elapsedDays = Number(todayKey.slice(8, 10));
  if (todayKey.slice(0, 7) < month) elapsedDays = 0;

  const ownUnit = normalize(user.donVi || '');
  if (role === 'ADMIN1' && !ownUnit) throw new Error('Tài khoản ADMIN1 chưa được khai báo Tên đơn vị.');
  const reqUnit = role === 'ADMIN' ? normalize(cleanFilter_(filters.unit || '')) : ownUnit;
  const inScope = function (unitNorm) { return !reqUnit || unitNorm === reqUnit; };

  // Danh mục điểm bán từ NGUOI_DUNG (để thấy cả điểm chưa phát sinh doanh số).
  const points = {};
  const unitNames = {};
  const pointKey = function (u, p) { return normalize(u) + '|' + normalize(p); };
  const ensurePoint = function (unit, point) {
    const k = pointKey(unit, point);
    if (!points[k]) {
      points[k] = {
        name: point || '(Chưa khai báo bộ phận)', donVi: unit,
        qty: 0, revenue: 0, prevRevenue: 0,
        days: {}, employees: {}, services: {}
      };
    }
    return points[k];
  };

  const uv = getSheetOrThrow(CONFIG.USER_SHEET).getDataRange().getValues();
  if (uv.length >= 2) {
    const um = headerMap(uv[0]);
    const ix = function (n) { return um[normalize(n)]; };
    for (let i = 1; i < uv.length; i++) {
      const r = uv[i];
      const unit = String(r[ix('Tên đơn vị')] || '').trim();
      const point = String(r[ix('Bộ phận')] || '').trim();
      const roleRow = normalize(r[ix('Cấp quyền')]).toUpperCase();
      const status = normalize(r[ix('Trạng thái')]);
      if (!unit || !point || roleRow !== 'NHANVIEN' || ['khoa', 'inactive'].includes(status)) continue;
      unitNames[normalize(unit)] = unit;
      if (!inScope(normalize(unit))) continue;
      if (ix('Ghi chú') !== undefined && isExcludedNote_(r[ix('Ghi chú')])) continue; // V460
      ensurePoint(unit, point);
    }
  }

  const serviceMap = buildDashboardServiceMap_();
  const excludedPeople = getExcludedPeople_();
  const svcAgg = {};
  const weekCur = [0, 0, 0, 0, 0], weekPrev = [0, 0, 0, 0, 0];
  const groups = {};
  const units = {};
  const ensureGroup = function (g) {
    if (!groups[g]) groups[g] = { name: g, qty: 0, revenue: 0, prevRevenue: 0, points: {}, services: {} };
    return groups[g];
  };
  const ensureUnit = function (u) {
    const k = normalize(u);
    if (!units[k]) units[k] = { name: u, revenue: 0, prevRevenue: 0, qty: 0, points: {} };
    return units[k];
  };

  const sh = getOrCreateReportSheet_();
  const values = sh.getDataRange().getValues();
  let totalQty = 0, totalRevenue = 0, prevRevenueTotal = 0;
  const reportDays = {};

  if (values.length >= 2) {
    const map = headerMap(values[0]);
    const ix = function (n) { return map[normalize(n)]; };
    ['Ngày báo cáo', 'Tên đơn vị', 'Bộ phận', 'Tên đăng nhập', 'Tên dịch vụ', 'Số lượng', 'Doanh số'].forEach(function (h) {
      if (ix(h) === undefined) throw new Error('BAO_CAO thiếu cột "' + h + '".');
    });
    const idxMaDV = ix('Mã dịch vụ');
    const idxNhom = ix('Nhóm dịch vụ');

    for (let r = 1; r < values.length; r++) {
      const row = values[r];
      const dateKey = normalizeDateKey_(row[ix('Ngày báo cáo')]);
      const mk = String(dateKey || '').slice(0, 7);
      if (mk !== month && mk !== prevMonth) continue;

      const unit = String(row[ix('Tên đơn vị')] || '').trim();
      const unitNorm = normalize(unit);
      if (!inScope(unitNorm)) continue;
      if (unit) unitNames[unitNorm] = unit;
      // V460: bỏ số liệu của nhân viên có Ghi chú "x"
      if (isExcludedRow_(excludedPeople, row[ix('Tên đăng nhập')], unit,
          ix('Họ tên') === undefined ? '' : row[ix('Họ tên')])) continue;

      const point = String(row[ix('Bộ phận')] || '').trim();
      const tenDV = String(row[ix('Tên dịch vụ')] || '').trim();
      const maDV = idxMaDV === undefined ? '' : String(row[idxMaDV] || '').trim();
      const svc = serviceMap[normalize(tenDV)] || serviceMap[normalize(maDV)];
      // V461: nhóm lấy theo DICH_VU trước (đồng bộ với BC Ra quân)
      const group = (svc && svc.nhomDV) || (idxNhom !== undefined && String(row[idxNhom] || '').trim()) || '(Chưa phân loại)';
      const qty = numberOrZero_(row[ix('Số lượng')]);
      const revenue = numberOrZero_(row[ix('Doanh số')]);
      // V461: theo dịch vụ và theo tuần trong tháng (ngày 1-7, 8-14, 15-21, 22-28, 29-cuối)
      const svcName = (svc && svc.tenDV) || tenDV || '(Không xác định)';
      if (!svcAgg[svcName]) svcAgg[svcName] = { name: svcName, group: group, qty: 0, revenue: 0, prevRevenue: 0, points: {} };
      const wk = Math.min(4, Math.floor((Number(String(dateKey).slice(8, 10)) - 1) / 7));
      if (mk === prevMonth) { svcAgg[svcName].prevRevenue += revenue; weekPrev[wk] += revenue; }
      else {
        svcAgg[svcName].qty += qty; svcAgg[svcName].revenue += revenue;
        svcAgg[svcName].points[pointKey(unit, point)] = true; weekCur[wk] += revenue;
      }

      const p = ensurePoint(unit, point);
      if (mk !== prevMonth) { p.svcRev = p.svcRev || {}; p.svcRev[svcName] = (p.svcRev[svcName] || 0) + revenue; }
      const g = ensureGroup(group);
      const u = ensureUnit(unit || '(Không xác định)');

      if (mk === prevMonth) {
        p.prevRevenue += revenue; g.prevRevenue += revenue; u.prevRevenue += revenue;
        prevRevenueTotal += revenue;
        continue;
      }
      totalQty += qty; totalRevenue += revenue;
      p.qty += qty; p.revenue += revenue;
      p.days[dateKey] = true;
      p.employees[loginKey_(row[ix('Tên đăng nhập')])] = true;
      if (tenDV) p.services[tenDV] = true;
      g.qty += qty; g.revenue += revenue;
      g.points[pointKey(unit, point)] = true;
      g.services[tenDV || '(Không xác định)'] = (g.services[tenDV || '(Không xác định)'] || 0) + revenue;
      u.qty += qty; u.revenue += revenue;
      u.points[pointKey(unit, point)] = true;
      reportDays[dateKey] = true;
    }
  }

  const growth = function (cur, prev) {
    if (!prev) return cur ? null : 0; // null = mới phát sinh
    return (cur - prev) / prev * 100;
  };
  const share = function (v) { return totalRevenue ? v / totalRevenue * 100 : 0; };

  // ===== Điểm bán =====
  const pointList = Object.keys(points).map(function (k) {
    const p = points[k];
    return {
      name: p.name, donVi: p.donVi, qty: p.qty, revenue: p.revenue, prevRevenue: p.prevRevenue,
      growth: growth(p.revenue, p.prevRevenue), share: share(p.revenue),
      reportDays: Object.keys(p.days).length,
      employeeCount: Object.keys(p.employees).filter(Boolean).length,
      serviceCount: Object.keys(p.services).length,
      topService: (function () { const m = p.svcRev || {}; let b = ''; Object.keys(m).forEach(function (k) { if (!b || m[k] > m[b]) b = k; }); return b; })()
    };
  }).sort(function (a, b) {
    return b.revenue - a.revenue || b.qty - a.qty || a.name.localeCompare(b.name, 'vi');
  });

  const selling = pointList.filter(function (p) { return p.revenue > 0; });
  pointList.forEach(function (p, i) {
    p.rank = i + 1;
    p.coverage = elapsedDays ? Math.min(100, p.reportDays / elapsedDays * 100) : 0;
    if (p.revenue <= 0) { p.rating = 'Chưa phát sinh'; p.ratingCode = 'E'; return; }
    const pos = (selling.indexOf(p) + 1) / selling.length;
    if (pos <= 0.2) { p.rating = 'Xuất sắc'; p.ratingCode = 'A'; }
    else if (pos <= 0.5) { p.rating = 'Tốt'; p.ratingCode = 'B'; }
    else if (pos <= 0.8) { p.rating = 'Trung bình'; p.ratingCode = 'C'; }
    else { p.rating = 'Cần cải thiện'; p.ratingCode = 'D'; }
  });

  // ===== Nhóm dịch vụ =====
  const groupList = Object.keys(groups).map(function (k) {
    const g = groups[k];
    const svcNames = Object.keys(g.services).sort(function (a, b) { return g.services[b] - g.services[a]; });
    return {
      name: g.name, qty: g.qty, revenue: g.revenue, prevRevenue: g.prevRevenue,
      growth: growth(g.revenue, g.prevRevenue), share: share(g.revenue),
      pointCount: Object.keys(g.points).length,
      topService: svcNames.length ? svcNames[0] : '',
      topServiceRevenue: svcNames.length ? g.services[svcNames[0]] : 0
    };
  }).filter(function (g) { return g.revenue || g.prevRevenue; })
    .sort(function (a, b) { return b.revenue - a.revenue || b.qty - a.qty; });

  // ===== Đơn vị =====
  pointList.forEach(function (p) { ensureUnit(p.donVi || '(Không xác định)'); });
  const unitList = Object.keys(units).map(function (k) {
    const u = units[k];
    const totalPoints = pointList.filter(function (p) { return normalize(p.donVi) === k; }).length;
    return {
      name: u.name, qty: u.qty, revenue: u.revenue, prevRevenue: u.prevRevenue,
      growth: growth(u.revenue, u.prevRevenue), share: share(u.revenue),
      totalPoints: totalPoints, sellingPoints: Object.keys(u.points).length
    };
  }).filter(function (u) { return u.totalPoints || u.revenue || u.prevRevenue; })
    .sort(function (a, b) { return b.revenue - a.revenue; });

  // ===== Nhận xét tự động =====
  const fmt = function (n) { return Math.round(Number(n || 0)).toLocaleString('vi-VN'); };
  const pct = function (n) { return (Math.round(n * 10) / 10).toLocaleString('vi-VN'); };
  const comments = [];
  const g0 = growth(totalRevenue, prevRevenueTotal);
  comments.push('Tổng doanh số tháng ' + m + '/' + y + ' đạt ' + fmt(totalRevenue) + ' đ' +
    (g0 === null ? ' (tháng trước chưa phát sinh).' :
      ', ' + (g0 >= 0 ? 'tăng ' : 'giảm ') + pct(Math.abs(g0)) + '% so với tháng trước (' + fmt(prevRevenueTotal) + ' đ).'));
  comments.push('Có ' + selling.length + '/' + pointList.length + ' điểm bán phát sinh doanh số' +
    (pointList.length ? ' (' + pct(selling.length / pointList.length * 100) + '%).' : '.'));
  if (selling.length) {
    comments.push('Điểm bán dẫn đầu: ' + selling.slice(0, 3).map(function (p) {
      return p.name + (role === 'ADMIN' && !reqUnit ? ' (' + p.donVi + ')' : '') + ' – ' + fmt(p.revenue) + ' đ';
    }).join('; ') + '.');
  }
  const top3Share = selling.slice(0, 3).reduce(function (s, p) { return s + p.share; }, 0);
  if (selling.length > 5 && top3Share >= 50) {
    comments.push('Doanh số tập trung cao: 3 điểm bán dẫn đầu chiếm ' + pct(top3Share) + '% tổng doanh số.');
  }
  if (groupList.length && groupList[0].revenue > 0) {
    comments.push('Nhóm dịch vụ chủ lực: ' + groupList[0].name + ' (' + pct(groupList[0].share) + '% doanh số' +
      (groupList[0].topService ? ', dịch vụ nổi bật: ' + groupList[0].topService : '') + ').');
  }
  const rising = groupList.filter(function (g) { return g.growth !== null && g.prevRevenue > 0 && g.growth > 0; })
    .sort(function (a, b) { return b.growth - a.growth; });
  if (rising.length) comments.push('Nhóm tăng trưởng tốt nhất: ' + rising[0].name + ' (+' + pct(rising[0].growth) + '%).');
  const falling = groupList.filter(function (g) { return g.prevRevenue > 0 && g.growth !== null && g.growth < -10; })
    .sort(function (a, b) { return a.growth - b.growth; });
  if (falling.length) {
    comments.push('Nhóm sụt giảm cần chú ý: ' + falling.slice(0, 3).map(function (g) {
      return g.name + ' (' + pct(g.growth) + '%)';
    }).join(', ') + '.');
  }
  const dropPoints = pointList.filter(function (p) { return p.prevRevenue > 0 && p.growth !== null && p.growth <= -30; });
  if (dropPoints.length) comments.push('Có ' + dropPoints.length + ' điểm bán giảm từ 30% trở lên so với tháng trước.');
  const zero = pointList.length - selling.length;
  if (zero > 0) comments.push('Còn ' + zero + ' điểm bán chưa phát sinh doanh số trong tháng, cần đôn đốc.');
  const lowCover = pointList.filter(function (p) { return elapsedDays && p.coverage < 50; }).length;
  if (lowCover) comments.push(lowCover + ' điểm bán có số ngày báo cáo dưới 50% số ngày đã qua của tháng.');

  // ===== V461: theo dịch vụ, theo tuần và định hướng tuần tới =====
  const svcList = Object.keys(svcAgg).map(function (k) {
    const x = svcAgg[k];
    return { name: x.name, group: x.group, qty: x.qty, revenue: x.revenue, prevRevenue: x.prevRevenue,
      growth: growth(x.revenue, x.prevRevenue), share: share(x.revenue), pointCount: Object.keys(x.points).length };
  }).filter(function (x) { return x.revenue || x.prevRevenue; })
    .sort(function (a, b) { return b.revenue - a.revenue || b.prevRevenue - a.prevRevenue; });

  const weekLabels = ['Tuần 1 (1–7)', 'Tuần 2 (8–14)', 'Tuần 3 (15–21)', 'Tuần 4 (22–28)', 'Tuần 5 (29–' + daysInMonth + ')'];
  const nWeeks = daysInMonth > 28 ? 5 : 4;
  const weekInfo = [];
  for (let w = 0; w < nWeeks; w++) {
    const startDay = w * 7 + 1;
    weekInfo.push({ label: weekLabels[w], revenue: weekCur[w], prevRevenue: weekPrev[w], done: elapsedDays >= Math.min(daysInMonth, startDay + 6), started: elapsedDays >= startDay });
  }

  const plan = [];
  const remain = Math.max(0, daysInMonth - elapsedDays);
  const target = prevRevenueTotal > 0 ? prevRevenueTotal * 1.05 : (elapsedDays ? totalRevenue / elapsedDays * daysInMonth : 0);
  const pace = elapsedDays ? totalRevenue / elapsedDays * 7 : 0;           // tốc độ hiện tại / tuần
  if (remain > 0 && target > 0) {
    const need = Math.max(0, target - totalRevenue);
    const perWeek = need / remain * 7;
    plan.push({ level: 'goal', title: 'Mục tiêu tuần tới',
      text: need <= 0
        ? 'Đã vượt mục tiêu tháng (' + fmt(target) + ' đ = tháng trước +5%). Giữ tốc độ ≈ ' + fmt(pace) + ' đ/tuần để nới rộng khoảng cách.'
        : 'Để vượt tháng trước 5% (mục tiêu ' + fmt(target) + ' đ) còn thiếu ' + fmt(need) + ' đ trong ' + remain + ' ngày: cần ≈ ' + fmt(perWeek) +
          ' đ/tuần' + (pace ? ' (' + (perWeek > pace ? 'gấp ' + pct(perWeek / pace) + ' lần' : 'thấp hơn') + ' tốc độ hiện tại ' + fmt(pace) + ' đ/tuần)' : '') + '.' });
  } else if (elapsedDays && totalRevenue > 0) {
    plan.push({ level: 'goal', title: 'Mục tiêu tuần đầu tháng sau',
      text: 'Tốc độ bình quân tháng này ≈ ' + fmt(totalRevenue / daysInMonth * 7) + ' đ/tuần. Đặt mục tiêu tuần đầu tháng sau ≥ ' + fmt(totalRevenue / daysInMonth * 7 * 1.05) + ' đ (+5%).' });
  }
  const doneWeeks = weekInfo.filter(function (w) { return w.done; });
  if (doneWeeks.length >= 2) {
    const a1 = doneWeeks[doneWeeks.length - 1], a0 = doneWeeks[doneWeeks.length - 2];
    const gw = growth(a1.revenue, a0.revenue);
    if (gw !== null) plan.push({ level: gw < 0 ? 'warn' : 'keep', title: 'Nhịp bán gần nhất',
      text: a1.label + ' đạt ' + fmt(a1.revenue) + ' đ, ' + (gw >= 0 ? 'tăng ' : 'giảm ') + pct(Math.abs(gw)) + '% so với ' + a0.label.toLowerCase() + '.' +
        (gw < 0 ? ' Cần tổ chức ra quân bù ngay đầu tuần.' : ' Duy trì cách làm hiện tại.') });
  }
  const weakPts = pointList.filter(function (p) { return p.revenue > 0 && (p.ratingCode === 'D' || (p.growth !== null && p.prevRevenue > 0 && p.growth <= -30)); })
    .sort(function (a, b) { return a.revenue - b.revenue; }).slice(0, 5);
  if (weakPts.length) {
    const weeklyAvg = selling.length && elapsedDays ? totalRevenue / selling.length / elapsedDays * 7 : 0;
    plan.push({ level: 'focus', title: 'Điểm bán cần hỗ trợ',
      text: weakPts.map(function (p) { return p.name + (role === 'ADMIN' && !reqUnit ? ' (' + p.donVi + ')' : ''); }).join(', ') +
        '. Kèm cặp trực tiếp, giao chỉ tiêu tuần ≥ ' + fmt(weeklyAvg * 0.7) + ' đ/điểm (70% bình quân điểm bán).' });
  }
  const zeroPts = pointList.filter(function (p) { return p.revenue <= 0; });
  if (zeroPts.length) plan.push({ level: 'warn', title: 'Điểm bán chưa phát sinh',
    text: zeroPts.length + ' điểm: ' + zeroPts.slice(0, 6).map(function (p) { return p.name; }).join(', ') + (zeroPts.length > 6 ? '…' : '') +
      '. Liên hệ ngay đầu tuần, xác định khó khăn và hỗ trợ bán dịch vụ chủ lực.' });
  // Nhóm dịch vụ: nhóm tăng tốt nhất / nhóm giảm mạnh nhất / nhóm có ít điểm bán
  const grpUp = groupList.filter(function (g) { return g.prevRevenue > 0 && g.growth !== null && g.growth > 0; }).sort(function (a, b) { return b.growth - a.growth; })[0];
  if (grpUp) plan.push({ level: 'keep', title: 'Nhóm giữ đà: ' + grpUp.name,
    text: 'Tăng ' + pct(grpUp.growth) + '%, chiếm ' + pct(grpUp.share) + '% doanh số' + (grpUp.topService ? ' (chủ lực: ' + grpUp.topService + ')' : '') +
      '. Giữ nguyên lực lượng, đặt chỉ tiêu tuần ≥ ' + fmt(elapsedDays ? grpUp.revenue / elapsedDays * 7 : 0) + ' đ.' });
  const grpDown = groupList.filter(function (g) { return g.prevRevenue > 0 && g.growth !== null && g.growth <= -10; }).sort(function (a, b) { return a.growth - b.growth; })[0];
  if (grpDown) plan.push({ level: 'warn', title: 'Nhóm cần khắc phục: ' + grpDown.name,
    text: 'Giảm ' + pct(Math.abs(grpDown.growth)) + '% so với tháng trước (' + fmt(grpDown.prevRevenue) + ' → ' + fmt(grpDown.revenue) + ' đ). ' +
      'Tổ chức 1 buổi ra quân riêng cho nhóm này trong tuần, ưu tiên các điểm bán đã từng bán tốt.' });
  const grpThin = groupList.filter(function (g) { return g.revenue > 0 && selling.length >= 4 && g.pointCount <= Math.max(1, Math.floor(selling.length / 4)); })
    .sort(function (a, b) { return b.revenue - a.revenue; })[0];
  if (grpThin) plan.push({ level: 'focus', title: 'Mở rộng nhóm: ' + grpThin.name,
    text: 'Mới có ' + grpThin.pointCount + '/' + selling.length + ' điểm bán phát sinh. Hướng dẫn thêm điểm bán triển khai nhóm dịch vụ này.' });
  const upSvc = svcList.filter(function (x) { return x.prevRevenue > 0 && x.growth !== null && x.growth > 0; }).sort(function (a, b) { return b.growth - a.growth; }).slice(0, 2);
  upSvc.forEach(function (x) {
    const notSelling = Math.max(0, selling.length - x.pointCount);
    plan.push({ level: 'keep', title: 'Đẩy mạnh: ' + x.name,
      text: 'Tăng ' + pct(x.growth) + '% so với tháng trước. ' + (notSelling ? 'Nhân rộng tới ' + notSelling + ' điểm bán chưa bán dịch vụ này.' : 'Tiếp tục duy trì ở tất cả điểm bán.') });
  });
  const downSvc = svcList.filter(function (x) { return x.prevRevenue > 0 && x.growth !== null && x.growth <= -10; }).sort(function (a, b) { return a.growth - b.growth; }).slice(0, 2);
  downSvc.forEach(function (x) {
    plan.push({ level: 'warn', title: 'Khắc phục: ' + x.name,
      text: 'Giảm ' + pct(Math.abs(x.growth)) + '% (' + fmt(x.prevRevenue) + ' → ' + fmt(x.revenue) + ' đ). Rà soát nguyên nhân, tổ chức ra quân theo nhóm dịch vụ này.' });
  });
  const lowCoverPts = pointList.filter(function (p) { return elapsedDays && p.coverage < 50; }).length;
  if (lowCoverPts) plan.push({ level: 'warn', title: 'Kỷ luật báo cáo',
    text: lowCoverPts + ' điểm bán báo cáo dưới 50% số ngày. Nhắc báo cáo hằng ngày trước 17h để số liệu đánh giá chính xác.' });

  return {
    month: month, prevMonth: prevMonth, elapsedDays: elapsedDays, daysInMonth: daysInMonth,
    scopeUnit: reqUnit ? (unitNames[reqUnit] || '') : '',
    summary: {
      totalQty: totalQty, totalRevenue: totalRevenue, prevRevenue: prevRevenueTotal,
      growth: g0, totalPoints: pointList.length, sellingPoints: selling.length,
      reportDays: Object.keys(reportDays).length,
      avgPerPoint: selling.length ? totalRevenue / selling.length : 0
    },
    comments: comments,
    byUnit: role === 'ADMIN' && !reqUnit ? unitList : [],
    byPoint: pointList,
    byGroup: groupList,
    byService: svcList,
    weeks: weekInfo,
    huongTuanToi: plan,
    units: Object.keys(unitNames).map(function (k) { return unitNames[k]; })
      .sort(function (a, b) { return a.localeCompare(b, 'vi'); })
  };
}


/* ================= V435 - BẢNG TỔNG HỢP KẾT QUẢ RA QUÂN =================
 * Mỗi dòng là 1 nhân viên (Họ tên - Bộ phận), cột theo Nhóm dịch vụ,
 * mỗi nhóm tách Tăng mới / Tái tục (Số lượng, Số tiền), cột Tổng cộng và Địa bàn.
 * Phân loại Tăng mới / Tái tục:
 *   1. Nếu sheet DICH_VU có cột "Phân loại" (hoặc "Loại phát triển", "Hình thức")
 *      thì dùng cột đó: giá trị chứa "tái tục"/"gia hạn" => Tái tục, còn lại => Tăng mới.
 *   2. Nếu không có cột đó, dịch vụ có tên/mã chứa "tái tục" hoặc "gia hạn" => Tái tục.
 *   3. Còn lại => Tăng mới.
 * ADMIN: toàn tỉnh (lọc được đơn vị). ADMIN1: đơn vị của mình.
 */
function isRenewalText_(v) {
  const s = normalize(v);
  // V454: thêm "đóng tiếp", "tục phí", "tái đóng"
  return /tai tuc|gia han|dong tiep|tuc phi|tai dong/.test(s);
}

function buildRaQuanServiceKind_() {
  const out = {};
  // V441: danh sách tất cả nhóm dịch vụ theo thứ tự trong sheet DICH_VU
  Object.defineProperty(out, '__groups', { value: [], enumerable: false });
  // V447: nhóm con theo từng nhóm, đúng thứ tự trong DICH_VU
  Object.defineProperty(out, '__subs', { value: {}, enumerable: false });
  const sh = getSheetOrThrow(CONFIG.SERVICE_SHEET);
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return out;
  const map = headerMap(values[0]);
  const maIdx = findFirst(map, ['Mã dịch vụ', 'Mã DV']);
  const tenIdx = findFirst(map, ['Tên dịch vụ', 'Dịch vụ']);
  const nhomIdx = findFirst(map, ['Nhóm dịch vụ']);
  const kindIdx = findFirst(map, ['Phân loại', 'Loại phát triển', 'Hình thức']);
  const subIdx = findFirst(map, ['Nhóm con', 'Nhóm dịch vụ con', 'Nhóm phụ']);
  const statusIdx = findFirst(map, ['Trạng thái']);
  // V449: chỉ nhóm / nhóm con có dịch vụ đang hoạt động mới được hiện trên báo cáo
  Object.defineProperty(out, '__activeSubs', { value: {}, enumerable: false });
  // V453: cột (nhóm||nhóm con) có tách Tăng mới / Tái tục khi có ít nhất 1 dịch vụ Tái tục
  // hoặc cột "Phân loại" của DICH_VU được điền cho dịch vụ thuộc cột đó.
  Object.defineProperty(out, '__split', { value: {}, enumerable: false });
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    const ten = tenIdx >= 0 ? String(r[tenIdx] || '').trim() : '';
    const ma = maIdx >= 0 ? String(r[maIdx] || '').trim() : '';
    if (!ten && !ma) continue;
    const kindText = kindIdx >= 0 ? String(r[kindIdx] || '').trim() : '';
    const renew = kindText ? isRenewalText_(kindText) : (isRenewalText_(ten) || isRenewalText_(ma));
    const item = { group: nhomIdx >= 0 ? String(r[nhomIdx] || '').trim() : '',
      sub: subIdx >= 0 ? String(r[subIdx] || '').trim() : '', renew: renew };
    const st = statusIdx >= 0 ? normalize(r[statusIdx]) : '';
    item.active = !/(khoa|inactive|ngung|tam dung|huy)/.test(st);
    if (!item.active) { if (ten) out[normalize(ten)] = item; if (ma) out[normalize(ma)] = item; continue; }
    out.__activeSubs[item.group + '||' + item.sub] = true;
    // V454: tách cột khi có dịch vụ Tái tục/Đóng tiếp, có ghi "tăng mới", hoặc có điền Phân loại
    if (renew || kindText || /tang moi/.test(normalize(ten + ' ' + ma))) out.__split[item.group + '||' + item.sub] = true;
    if (item.group && out.__groups.indexOf(item.group) < 0) out.__groups.push(item.group);
    if (item.group) {
      const list = out.__subs[item.group] || (out.__subs[item.group] = []);
      if (list.indexOf(item.sub) < 0) list.push(item.sub);
    }
    if (ten) out[normalize(ten)] = item;
    if (ma) out[normalize(ma)] = item;
  }
  return out;
}

/* ================= V446 - SHEET TONGHOP (dữ liệu tổng hợp cho báo cáo nhanh) =================
 * TONGHOP = BAO_CAO đã cộng sẵn theo: Ngày | Tên đơn vị | Tên đăng nhập | Họ tên | Bộ phận | Nhóm dịch vụ | Loại | Số lượng | Số tiền
 * - Nhập báo cáo mới  : cộng thêm vào TONGHOP ngay (không phải đọc lại BAO_CAO).
 * - Sửa / thay thế báo cáo, sửa DICH_VU, sửa tay trên sheet : đánh dấu "cần làm mới";
 *   lần xem báo cáo kế tiếp tự dựng lại TONGHOP một lần.
 * - Chạy tay: rebuildTongHop()  (VD sau khi dán dữ liệu hàng loạt vào BAO_CAO).
 */
const TONGHOP_LOGIC = 'V454'; // đổi khi thay cách tổng hợp => TONGHOP tự dựng lại
const TONGHOP_HEADERS = ['Ngày', 'Tên đơn vị', 'Tên đăng nhập', 'Họ tên', 'Bộ phận', 'Nhóm dịch vụ', 'Nhóm con', 'Loại', 'Số lượng', 'Số tiền'];

function markTongHopDirty_() {
  try { PropertiesService.getScriptProperties().setProperty('TONGHOP_DIRTY', '1'); } catch (e) {}
}

function isTongHopDirty_() {
  try {
    const p = PropertiesService.getScriptProperties();
    return p.getProperty('TONGHOP_DIRTY') !== '0' || p.getProperty('TONGHOP_LOGIC') !== TONGHOP_LOGIC;
  } catch (e) { return true; }
}

/** Trigger đơn giản: sửa tay trên BAO_CAO / DICH_VU thì đánh dấu cần làm mới TONGHOP. */
function onEdit(e) {
  try {
    const name = e && e.range ? e.range.getSheet().getName() : '';
    if (name === CONFIG.REPORT_SHEET || name === CONFIG.SERVICE_SHEET) markTongHopDirty_();
  } catch (err) {}
}

/** Gom các dòng BAO_CAO thành dòng TONGHOP. headers = dòng tiêu đề BAO_CAO. */
function tongHopAggregate_(rows, headers, kindMap) {
  const map = headerMap(headers);
  const ix = function (n) { return map[normalize(n)]; };
  const get = function (row, h) { const i = ix(h); return i === undefined ? '' : row[i]; };
  const agg = {};
  rows.forEach(function (row) {
    const d = normalizeDateKey_(get(row, 'Ngày báo cáo'));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
    const unit = String(get(row, 'Tên đơn vị') || '').trim();
    const login = String(get(row, 'Tên đăng nhập') || '').trim();
    const name = String(get(row, 'Họ tên') || '').trim();
    const point = String(get(row, 'Bộ phận') || '').trim();
    const tenDV = String(get(row, 'Tên dịch vụ') || '').trim();
    const maDV = String(get(row, 'Mã dịch vụ') || '').trim();
    const svc = kindMap[normalize(tenDV)] || kindMap[normalize(maDV)] || null;
    // V451: nhóm cha = cột "Nhóm dịch vụ", nhóm con = cột "Nhóm con" của DICH_VU (ưu tiên DICH_VU,
    // chỉ dùng "Nhóm dịch vụ" ghi trong BAO_CAO khi dịch vụ không còn trong DICH_VU).
    const group = (svc && svc.group) || String(get(row, 'Nhóm dịch vụ') || '').trim() || '(Chưa phân loại)';
    const renew = svc ? svc.renew : (isRenewalText_(tenDV) || isRenewalText_(maDV));
    const kind = renew ? 'Tái tục' : 'Tăng mới';
    const sub = (svc && svc.group) ? (svc.sub || '') : '';
    const key = [d, normalize(unit), loginKey_(login) || normalize(name), normalize(group), normalize(sub), kind].join('|');
    if (!agg[key]) agg[key] = [d, unit, login, name, point, group, sub, kind, 0, 0];
    agg[key][8] += numberOrZero_(get(row, 'Số lượng'));
    agg[key][9] += numberOrZero_(get(row, 'Doanh số'));
  });
  return Object.keys(agg).map(function (k) { return agg[k]; });
}

function getTongHopSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(CONFIG.TONGHOP_SHEET);
  if (!sh) {
    sh = ss.insertSheet(CONFIG.TONGHOP_SHEET);
    sh.getRange(1, 1, 1, TONGHOP_HEADERS.length).setValues([TONGHOP_HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
    markTongHopDirty_();
  }
  return sh;
}

/** Dựng lại toàn bộ TONGHOP từ BAO_CAO. Có thể chạy tay trong trình soạn thảo. */
function rebuildTongHop() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const rs = getOrCreateReportSheet_();
    const values = rs.getDataRange().getValues();
    const out = values.length > 1 ? tongHopAggregate_(values.slice(1), values[0], buildRaQuanServiceKind_()) : [];
    const sh = getTongHopSheet_();
    sh.clearContents();
    sh.getRange(1, 1, 1, TONGHOP_HEADERS.length).setValues([TONGHOP_HEADERS]).setFontWeight('bold');
    if (out.length) {
      sh.getRange(2, 3, out.length, 1).setNumberFormat('@');           // giữ số 0 đầu tên đăng nhập
      sh.getRange(2, 1, out.length, TONGHOP_HEADERS.length).setValues(out);
      sh.getRange(2, 9, out.length, 2).setNumberFormat('#,##0');
    }
    SpreadsheetApp.flush();
    const p = PropertiesService.getScriptProperties();
    p.setProperty('TONGHOP_DIRTY', '0');
    p.setProperty('TONGHOP_LOGIC', TONGHOP_LOGIC);
    p.setProperty('TONGHOP_BUILT', new Date().toISOString());
    return 'Đã dựng TONGHOP: ' + out.length + ' dòng (từ ' + Math.max(0, values.length - 1) + ' dòng BAO_CAO).';
  } finally {
    lock.releaseLock();
  }
}

/** Cộng thêm các dòng báo cáo mới vào TONGHOP (gọi sau khi nhập báo cáo). */
function tongHopAppend_(rows, headers) {
  if (!rows || !rows.length) return;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(CONFIG.TONGHOP_SHEET);
  if (!sh || isTongHopDirty_() ||
      sh.getRange(1, 1, 1, TONGHOP_HEADERS.length).getValues()[0].join('|') !== TONGHOP_HEADERS.join('|')) {
    markTongHopDirty_(); return;
  }
  const out = tongHopAggregate_(rows, headers, buildRaQuanServiceKind_());
  if (!out.length) return;
  const start = sh.getLastRow() + 1;
  sh.getRange(start, 3, out.length, 1).setNumberFormat('@');
  sh.getRange(start, 1, out.length, TONGHOP_HEADERS.length).setValues(out);
}

/** Đọc TONGHOP (tự dựng lại nếu đang đánh dấu cần làm mới). */
function readTongHop_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let th = ss.getSheetByName(CONFIG.TONGHOP_SHEET);
  const head = th ? th.getRange(1, 1, 1, TONGHOP_HEADERS.length).getValues()[0].join('|') : '';
  if (!th || isTongHopDirty_() || head !== TONGHOP_HEADERS.join('|')) rebuildTongHop(); // đổi cấu trúc => dựng lại
  const v = ss.getSheetByName(CONFIG.TONGHOP_SHEET).getDataRange().getValues();
  return v.length > 1 ? v.slice(1) : [];
}

/** V446: Admin bấm "Làm mới dữ liệu" trên app. */
function refreshTongHop(token) {
  const user = getSession(token);
  const role = normalize(user.role).toUpperCase();
  if (role !== 'ADMIN' && role !== 'ADMIN1') throw new Error('Chỉ ADMIN / ADMIN1 được làm mới dữ liệu tổng hợp.');
  return rebuildTongHop();
}

function getRaQuanReport(token, filters) {
  const user = getSession(token);
  const role = normalize(user.role).toUpperCase();
  if (role !== 'ADMIN' && role !== 'ADMIN1') {
    throw new Error('Báo cáo kết quả ra quân dành cho ADMIN và ADMIN1.');
  }
  filters = filters || {};
  const fromKey = normalizeDateKey_(filters.fromDate || '');
  const toKey = normalizeDateKey_(filters.toDate || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromKey) || !/^\d{4}-\d{2}-\d{2}$/.test(toKey)) {
    throw new Error('Vui lòng chọn Từ ngày và Đến ngày.');
  }
  if (fromKey > toKey) throw new Error('Từ ngày phải nhỏ hơn hoặc bằng Đến ngày.');

  const ownUnit = normalize(user.donVi || '');
  if (role === 'ADMIN1' && !ownUnit) throw new Error('Tài khoản ADMIN1 chưa được khai báo Tên đơn vị.');
  const reqUnit = role === 'ADMIN' ? normalize(cleanFilter_(filters.unit || '')) : ownUnit;
  const inScope = function (u) { return !reqUnit || normalize(u) === reqUnit; };
  const onlyActive = filters.onlyActive === true;

  // ---- 1. Danh bạ nhân viên từ NGUOI_DUNG (nguồn chuẩn của Họ tên, Bộ phận, Đơn vị, Địa bàn) ----
  const people = {};        // loginKey -> nhân viên
  const byName = {};        // đơn vị|họ tên -> loginKey (dòng báo cáo thiếu tên đăng nhập)
  const unitNames = {};
  let seq = 0;
  const uv = getSheetOrThrow(CONFIG.USER_SHEET).getDataRange().getValues();
  if (uv.length >= 2) {
    const um = headerMap(uv[0]);
    const ix = function (n) { return um[normalize(n)]; };
    for (let i = 1; i < uv.length; i++) {
      const r = uv[i];
      const unit = String(r[ix('Tên đơn vị')] || '').trim();
      if (unit) unitNames[normalize(unit)] = unit;
      const login = String(r[ix('Tên đăng nhập')] || '').trim();
      const lk = loginKey_(login);
      if (!lk || people[lk]) continue;
      const name = String(r[ix('Họ tên')] || '').trim();
      const excluded = ix('Ghi chú') !== undefined && isExcludedNote_(r[ix('Ghi chú')]);
      people[lk] = {
        excluded: excluded,
        login: login, hoTen: name, boPhan: String(r[ix('Bộ phận')] || '').trim(), donVi: unit,
        diaBan: ix('Địa bàn') === undefined ? '' : String(r[ix('Địa bàn')] || '').trim(),
        nhanVien: normalize(r[ix('Cấp quyền')]).toUpperCase() === 'NHANVIEN',
        active: !['khoa', 'inactive'].includes(normalize(r[ix('Trạng thái')])),
        seq: seq++
      };
      if (name) byName[normalize(unit) + '|' + normalize(name)] = lk;
    }
  }

  // ---- 2. Số liệu từ TONGHOP, đối chiếu từng dòng với NGUOI_DUNG ----
  const emps = {};
  const groupTotals = {};
  const seenSubs = {};
  const ensureEmp = function (key, base) {
    if (!emps[key]) emps[key] = Object.assign({ cells: {} }, base);
    return emps[key];
  };
  readTongHop_().forEach(function (r) {
    const d = normalizeDateKey_(r[0]);
    if (!d || d < fromKey || d > toKey) return;
    const rowUnit = String(r[1] || '').trim();
    const login = String(r[2] || '').trim();
    const name = String(r[3] || '').trim();
    let lk = loginKey_(login);
    if (!people[lk] && name) lk = byName[normalize(rowUnit) + '|' + normalize(name)] || lk;
    const p = people[lk];
    if (p && p.excluded) return;                       // V460: Ghi chú "x" => không đánh giá
    const unit = p ? (p.donVi || rowUnit) : rowUnit;
    if (!inScope(unit) && !inScope(rowUnit)) return;
    const key = p ? 'u:' + lk : 'x:' + normalize(rowUnit) + '|' + (lk || normalize(name));
    const e = ensureEmp(key, p
      ? { hoTen: p.hoTen || name || login, boPhan: p.boPhan, donVi: p.donVi || rowUnit, diaBan: p.diaBan || p.donVi || rowUnit, seq: p.seq }
      : { hoTen: name || login || '(Không rõ)', boPhan: String(r[4] || '').trim(), donVi: rowUnit, diaBan: rowUnit, seq: 1e9 + seq++ });
    const group = String(r[5] || '').trim() || '(Chưa phân loại)';
    const sub = String(r[6] || '').trim();
    const renew = String(r[7] || '') === 'Tái tục';
    const qty = numberOrZero_(r[8]), money = numberOrZero_(r[9]);
    const ck = group + '||' + sub;
    if (!e.cells[ck]) e.cells[ck] = { nq: 0, nm: 0, rq: 0, rm: 0 };
    if (renew) { e.cells[ck].rq += qty; e.cells[ck].rm += money; }
    else { e.cells[ck].nq += qty; e.cells[ck].nm += money; }
    groupTotals[group] = (groupTotals[group] || 0) + money;
    if (!seenSubs[group]) seenSubs[group] = [];
    if (seenSubs[group].indexOf(sub) < 0) seenSubs[group].push(sub);
  });

  // Nhân viên đang hoạt động chưa có số liệu vẫn hiện (trừ khi chọn "Chỉ nhân viên có phát sinh")
  Object.keys(people).forEach(function (lk) {
    const p = people[lk];
    if (!p.nhanVien || !p.active || p.excluded || !inScope(p.donVi)) return;
    ensureEmp('u:' + lk, { hoTen: p.hoTen || p.login, boPhan: p.boPhan, donVi: p.donVi, diaBan: p.diaBan || p.donVi, seq: p.seq });
  });

  // ---- 3. Nhóm dịch vụ: tất cả nhóm trong DICH_VU + nhóm chỉ có trong số liệu ----
  const kindMap = buildRaQuanServiceKind_();
  // V449: chỉ nhóm có dịch vụ đang hoạt động; số liệu của dịch vụ đã ngừng không hiện cột riêng.
  let groups = kindMap.__groups.slice();
  if (groupTotals['(Chưa phân loại)'] !== undefined) groups.push('(Chưa phân loại)');
  Object.keys(seenSubs).forEach(function (g) {
    seenSubs[g] = seenSubs[g].filter(function (x) {
      return g === '(Chưa phân loại)' || kindMap.__activeSubs[g + '||' + x] || (x === '' && groups.indexOf(g) >= 0);
    });
  });
  const allGroups = groups.slice();
  const wanted = Array.isArray(filters.groups) ? filters.groups.map(function (g) { return normalize(g); }).filter(Boolean) : [];
  if (wanted.length) groups = groups.filter(function (g) { return wanted.indexOf(normalize(g)) >= 0; });

  // Cột báo cáo = (Nhóm dịch vụ, Nhóm con) theo thứ tự DICH_VU, thêm nhóm con chỉ có trong số liệu.
  // V448: allCols = mọi cột có thể chọn; filters.cols = danh sách key cột được chọn (rỗng = tất cả).
  const allCols = [];
  allGroups.forEach(function (g) {
    const subs = (kindMap.__subs[g] || []).slice();
    (seenSubs[g] || []).forEach(function (x) { if (subs.indexOf(x) < 0) subs.push(x); });
    if (!subs.length) subs.push('');
    // Có nhóm con thì bỏ cột "trống nhóm con" nếu không có số liệu
    const named = subs.filter(function (x) { return x; });
    const useSubs = named.length ? subs.filter(function (x) { return x || (seenSubs[g] || []).indexOf('') >= 0; }) : [''];
    useSubs.forEach(function (x) {
      allCols.push({ key: g + '||' + x, group: g, sub: x || (named.length ? '(Khác)' : ''), split: !!kindMap.__split[g + '||' + x] });
    });
  });
  const wantedCols = Array.isArray(filters.cols) ? filters.cols.map(String) : [];
  const cols = allCols.filter(function (c) {
    if (wantedCols.length) return wantedCols.indexOf(c.key) >= 0;
    return groups.indexOf(c.group) >= 0;
  });

  // ---- 4. Dòng báo cáo, gom theo Địa bàn (thứ tự xuất hiện trong NGUOI_DUNG) ----
  const list = Object.keys(emps).map(function (k) { return emps[k]; }).sort(function (a, b) { return a.seq - b.seq; });
  const areaOrder = {};
  list.forEach(function (e) { const a = normalize(e.diaBan); if (areaOrder[a] === undefined) areaOrder[a] = Object.keys(areaOrder).length; });
  let rows = list.map(function (e, i) {
    const tot = { nq: 0, nm: 0, rq: 0, rm: 0 };
    const cells = {};
    cols.forEach(function (col) {
      const c = e.cells[col.key] || { nq: 0, nm: 0, rq: 0, rm: 0 };
      cells[col.key] = c;
      tot.nq += c.nq; tot.nm += c.nm; tot.rq += c.rq; tot.rm += c.rm;
    });
    return { hoTen: e.hoTen, boPhan: e.boPhan, donVi: e.donVi, diaBan: e.diaBan, cells: cells, total: tot,
      ord: i, unitOrd: areaOrder[normalize(e.diaBan)] };
  });
  if (onlyActive) rows = rows.filter(function (r) { return r.total.nq || r.total.nm || r.total.rq || r.total.rm; });
  rows.sort(function (a, b) { return a.unitOrd - b.unitOrd || a.ord - b.ord; });

  return {
    fromDate: fromKey, toDate: toKey,
    scopeUnit: reqUnit ? (unitNames[reqUnit] || user.donVi || '') : '',
    groups: groups, allGroups: allGroups, cols: cols, allCols: allCols, rows: rows,
    units: Object.keys(unitNames).map(function (k) { return unitNames[k]; })
      .sort(function (a, b) { return a.localeCompare(b, 'vi'); }),
    builtAt: PropertiesService.getScriptProperties().getProperty('TONGHOP_BUILT') || ''
  };
}


/* ================= V438 - API CHO GITHUB PAGES (giống Api.gs; có sẵn ở đây để chỉ cần 1 file Code) ================= */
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


/** V443 – CHẠY 1 LẦN: thêm cột "Địa bàn" vào cuối sheet NGUOI_DUNG (nếu chưa có)
 * và điền sẵn bằng Tên đơn vị cho các dòng đang trống. Sau đó sửa lại Địa bàn cho đúng. */
function themCotDiaBan() {
  const sh = getSheetOrThrow(CONFIG.USER_SHEET);
  const values = sh.getDataRange().getValues();
  const map = headerMap(values[0]);
  let col = map[normalize('Địa bàn')];
  if (col === undefined) {
    col = sh.getLastColumn();
    sh.getRange(1, col + 1).setValue('Địa bàn');
  }
  const unitIdx = map[normalize('Tên đơn vị')];
  let filled = 0;
  for (let r = 1; r < values.length; r++) {
    const cur = col < values[r].length ? String(values[r][col] || '').trim() : '';
    if (!cur && unitIdx !== undefined && values[r][unitIdx]) {
      sh.getRange(r + 1, col + 1).setValue(String(values[r][unitIdx]).trim());
      filled++;
    }
  }
  SpreadsheetApp.flush();
  Logger.log('Cột Địa bàn ở vị trí ' + (col + 1) + '. Đã điền sẵn ' + filled + ' dòng.');
  return 'OK';
}


/* ================= V452 - SHEET MENU: thứ tự / nhóm 2 cấp / ẩn hiện menu trái (desktop) =================
 * Cột: Thứ tự | Mã menu | Tên menu | Tên hiển thị | Menu cha | Hiển thị
 * - Thứ tự      : số nhỏ đứng trước. Đổi hàng chục (VD 5 -> 10) thì có khoảng cách tách nhóm.
 * - Mã menu     : mã nút trong app (KHÔNG sửa), VD btnRaQuan.
 * - Tên menu    : ghi chú cho dễ nhận biết (app không dùng).
 * - Tên hiển thị: để trống = giữ tên mặc định; điền để đổi tên trên menu.
 * - Menu cha    : các menu cùng tên Menu cha được gom vào 1 menu 2 cấp (để trống = menu cấp 1).
 * - Hiển thị    : Có / Không (Không = ẩn với mọi người; quyền ADMIN/ADMIN1/NHANVIEN vẫn áp dụng như cũ).
 * Nút Đăng xuất luôn nằm cuối, không cần khai báo.
 */
const MENU_HEADERS = ['Thứ tự', 'Mã menu', 'Tên menu', 'Tên hiển thị', 'Menu cha', 'Hiển thị'];
const MENU_DEFAULTS = [
  [1,  'btnNhap',          'Nhập báo cáo',           '', '',         'Có'],
  [2,  'btnXem',           'Xem / sửa báo cáo',      '', '',         'Có'],
  [3,  'btnGuiBaoCao',     'Gửi báo cáo',            '', '',         'Có'],
  [10, 'btnDash',          'Tổng quan',              '', '',         'Có'],
  [11, 'btnDashboardMenu', 'Dashboard',              '', '',         'Có'],
  [20, 'btnBaoCaoDV',      'Báo cáo dịch vụ',        '', 'Báo cáo',  'Có'],
  [21, 'btnBaoCaoDonVi',   'Báo cáo đơn vị',         '', 'Báo cáo',  'Có'],
  [22, 'btnRaQuan',        'BC Ra quân',             '', 'Báo cáo',  'Có'],
  [23, 'btnDanhGia',       'Đánh giá tháng',         '', 'Báo cáo',  'Có'],
  [24, 'btnChuaBaoCao',    'Chưa báo cáo',           '', 'Báo cáo',  'Có'],
  [25, 'btnHoaHong',       'Hoa hồng',               '', 'Báo cáo',  'Có'],
  [30, 'btnCoChe',         'Cơ chế hoa hồng',        '', 'Quản trị', 'Có'],
  [31, 'btnNguoiDung',     'Quản lý người dùng',     '', 'Quản trị', 'Có'],
  [32, 'btnChuongTrinh',   'Quản lý chương trình',   '', 'Quản trị', 'Có'],
  [33, 'btnDichVu',        'Quản lý dịch vụ',        '', 'Quản trị', 'Có'],
  [40, 'btnSetting',       'Tham số tài khoản',      '', '',         'Có']
];

/** Tạo sheet MENU với cấu hình mặc định (chạy tay hoặc tự chạy khi app đọc menu lần đầu). */
function taoSheetMenu() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(CONFIG.MENU_SHEET);
  if (sh && sh.getLastRow() > 1) return 'Sheet MENU đã có, không ghi đè.';
  if (!sh) sh = ss.insertSheet(CONFIG.MENU_SHEET);
  sh.clear();
  sh.getRange(1, 1, 1, MENU_HEADERS.length).setValues([MENU_HEADERS]).setFontWeight('bold').setBackground('#dbeafe');
  sh.getRange(2, 1, MENU_DEFAULTS.length, MENU_HEADERS.length).setValues(MENU_DEFAULTS);
  sh.setFrozenRows(1);
  sh.getRange(2, 6, MENU_DEFAULTS.length, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(['Có', 'Không'], true).build());
  sh.autoResizeColumns(1, MENU_HEADERS.length);
  return 'Đã tạo sheet MENU (' + MENU_DEFAULTS.length + ' menu).';
}

/** App gọi sau khi đăng nhập để sắp xếp menu trái. */
function getMenuConfig(token) {
  getSession(token);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(CONFIG.MENU_SHEET);
  if (!sh || sh.getLastRow() < 2) { taoSheetMenu(); sh = ss.getSheetByName(CONFIG.MENU_SHEET); }
  const v = sh.getDataRange().getValues();
  const m = headerMap(v[0]);
  const ix = function (n) { return m[normalize(n)]; };
  const out = [];
  for (let i = 1; i < v.length; i++) {
    const r = v[i];
    const id = String(r[ix('Mã menu')] || '').trim();
    if (!id) continue;
    const show = normalize(ix('Hiển thị') === undefined ? 'co' : r[ix('Hiển thị')]);
    out.push({
      order: Number(r[ix('Thứ tự')]) || (1000 + i),
      id: id,
      name: ix('Tên menu') === undefined ? '' : String(r[ix('Tên menu')] || '').trim(),
      label: ix('Tên hiển thị') === undefined ? '' : String(r[ix('Tên hiển thị')] || '').trim(),
      parent: ix('Menu cha') === undefined ? '' : String(r[ix('Menu cha')] || '').trim(),
      show: !(show === 'khong' || show === 'an' || show === 'false' || show === '0')
    });
  }
  out.sort(function (a, b) { return a.order - b.order; });
  return out;
}


/** V455: ADMIN lưu cấu hình menu từ tab "Khai báo menu" (Tham số). Ghi đè sheet MENU. */
function saveMenuConfig(token, list) {
  requireAdmin_(token);
  if (!Array.isArray(list) || !list.length) throw new Error('Danh sách menu trống.');
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(CONFIG.MENU_SHEET);
  if (!sh) { taoSheetMenu(); sh = ss.getSheetByName(CONFIG.MENU_SHEET); }
  const rows = list.map(function (it, i) {
    const id = String(it.id || '').trim();
    if (!/^[A-Za-z0-9_]+$/.test(id)) throw new Error('Mã menu không hợp lệ: ' + id);
    return [Number(it.order) || (i + 1), id, String(it.name || '').trim(), String(it.label || '').trim(),
      String(it.parent || '').trim(), it.show === false ? 'Không' : 'Có'];
  }).sort(function (a, b) { return a[0] - b[0]; });
  sh.clear();
  sh.getRange(1, 1, 1, MENU_HEADERS.length).setValues([MENU_HEADERS]).setFontWeight('bold').setBackground('#dbeafe');
  sh.getRange(2, 1, rows.length, MENU_HEADERS.length).setValues(rows);
  sh.setFrozenRows(1);
  sh.getRange(2, 6, rows.length, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(['Có', 'Không'], true).build());
  SpreadsheetApp.flush();
  return getMenuConfig(token);
}


/* ================= V460 - NHÂN VIÊN GHI CHÚ "x" =================
 * Ghi chú trong NGUOI_DUNG có "x" (VD: "x", "X", "x - nghỉ thai sản") => không đánh giá, không đưa vào
 * các danh sách theo dõi: BC Ra quân, Đánh giá tháng, Chưa báo cáo. Số liệu cũ trong BAO_CAO vẫn giữ nguyên.
 */
function isExcludedNote_(v) {
  const n = normalize(v);
  if (!n) return false;
  return n === 'x' || /(^|[\s,;:\-\(\)\/])x($|[\s,;:\-\.\(\)\/])/.test(n);
}

/** Tập Tên đăng nhập (loginKey_) và "đơn vị|họ tên" của nhân viên có Ghi chú "x". */
function getExcludedPeople_() {
  const out = { logins: {}, names: {} };
  const v = getSheetOrThrow(CONFIG.USER_SHEET).getDataRange().getValues();
  if (v.length < 2) return out;
  const m = headerMap(v[0]);
  const ix = function (n) { return m[normalize(n)]; };
  if (ix('Ghi chú') === undefined) return out;
  for (let i = 1; i < v.length; i++) {
    const r = v[i];
    if (!isExcludedNote_(r[ix('Ghi chú')])) continue;
    const lk = loginKey_(r[ix('Tên đăng nhập')]);
    if (lk) out.logins[lk] = true;
    const nm = normalize(r[ix('Họ tên')]);
    if (nm) out.names[normalize(r[ix('Tên đơn vị')]) + '|' + nm] = true;
  }
  return out;
}

function isExcludedRow_(ex, login, unit, name) {
  const lk = loginKey_(login);
  if (lk && ex.logins[lk]) return true;
  if (!lk && name && ex.names[normalize(unit) + '|' + normalize(name)]) return true;
  return false;
}
