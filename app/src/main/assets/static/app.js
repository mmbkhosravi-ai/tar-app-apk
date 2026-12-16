const listEl = document.getElementById('list');
const emptyEl = document.getElementById('empty');
const ap = document.getElementById('ap');
const vp = document.getElementById('vp');
const wrap = document.getElementById('player-wrap');
const npText = document.getElementById('np-text');
const statsEl = document.getElementById('stats');
const toastEl = document.getElementById('toast');
const logLines = document.getElementById('log-lines');
const logBox = document.getElementById('log-box');

const SRC_LABEL = {aparat:'آپارات', telegram:'تلگرام', whatsapp:'واتساپ',
  instagram:'اینستاگرام', youtube:'یوتیوب', soundcloud:'ساندکلاد',
  web:'وب', podcast:'پادکست', other:'سایر'};

let currentItem = null, currentMedia = null;
let markA = null, markB = null, loopActive = false;
let bookmarks = {}, tags = {}, renameTarget = null, tagEdit = null;
let starred = {};
let wfMode = 'simple';
let wfSegs = [];
let wfPendingStart = null;
let wfVideoPath = null;
let wfLastParts = { part1: '', part2: '', part3: '' };
let wfQuickState = { start: 0, end: 0, pending: false };
let wfPauseMs = 2500;
let wfCountdownTimer = null;
let prefs = { save_dir: '', ask_dir: true };
let itemsCache = [];
let currentFilters = {};
let scanPoll = null, lastLogCount = 0;

function addLog(msg, type='') {
  const d = new Date();
  const ts = d.toTimeString().slice(0, 8);
  const div = document.createElement('div');
  div.className = 'log-line ' + type;
  div.textContent = `[${ts}] ${msg}`;
  logLines.appendChild(div);
  logBox.scrollTop = logBox.scrollHeight;
  while (logLines.children.length > 300) logLines.removeChild(logLines.firstChild);
}
function clearLog() { logLines.innerHTML = ''; lastLogCount = 0; }
function toggleLog() { logBox.classList.toggle('hidden'); }
window.addEventListener('error', e => addLog('JS error: ' + e.message, 'err'));
window.addEventListener('unhandledrejection', e => addLog('Promise rejected: ' + ((e.reason && e.reason.message) || e.reason), 'err'));

function fmtSize(b) {
  if (b > 1e9) return (b/1e9).toFixed(2)+' GB';
  if (b > 1e6) return (b/1e6).toFixed(1)+' MB';
  if (b > 1e3) return (b/1e3).toFixed(0)+' KB';
  return b+' B';
}
function fmtTime(s) {
  s = Math.floor(s);
  const m = Math.floor(s/60);
  return m + ':' + String(s%60).padStart(2,'0');
}
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  setTimeout(() => toastEl.classList.remove('show'), 2000);
  addLog(msg, 'info');
}

async function fetchTO(url, opts={}, ms=8000) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, {...opts, signal: ctrl.signal});
    clearTimeout(id);
    return r;
  } catch(e) {
    clearTimeout(id);
    if (e.name === 'AbortError') throw new Error('timeout ' + ms + 'ms');
    throw e;
  }
}

async function pollLogs() {
  try {
    const r = await fetchTO('/logs', {}, 3000);
    const d = await r.json();
    if (d.logs.length !== lastLogCount) {
      const newLogs = d.logs.slice(lastLogCount);
      newLogs.forEach(l => addLog(l.msg, l.msg.includes('خطا') || l.msg.includes('Error') ? 'err' : ''));
      lastLogCount = d.logs.length;
    }
  } catch(e) { /* ساکت */ }
}

async function loadStats() {
  try {
    const r = await fetchTO('/stats', {}, 5000);
    const d = await r.json();
    if (d.scanning) {
      statsEl.className = '';
      statsEl.textContent = '⏳ ' + (d.scan_progress || 'در حال اسکن...');
      if (!scanPoll) {
        scanPoll = setInterval(async () => {
          await loadAllTags();
loadStats();
          await pollLogs();
        }, 3000);
      }
    } else if (scanPoll) {
      clearInterval(scanPoll); scanPoll = null;
      await doSearch();
    }
    if (d.scan_error) {
      statsEl.className = 'warn';
      statsEl.textContent = '⚠️ ' + d.scan_error;
      return;
    }
    statsEl.className = d.total === 0 ? 'warn' : '';
    let srcInfo = '';
    if (d.sources && Object.keys(d.sources).length) {
      srcInfo = ' • ' + Object.entries(d.sources).map(([k,v]) => `${SRC_LABEL[k]||k}: ${v}`).join('، ');
    }
    if (d.prefs) prefs = d.prefs;
    statsEl.textContent = d.total === 0
      ? '❌ هیچ فایلی نیست — ↻ رو بزن'
      : `${d.total} فایل • ${d.audio} صوتی • ${d.video} ویدیو • ${d.size_gb} GB${srcInfo}`;
  } catch(e) {
    statsEl.textContent = 'خطای اتصال: ' + e.message;
    statsEl.className = 'warn';
    addLog('loadStats: ' + e.message, 'err');
  }
}
async function doSearch() {
  const q = document.getElementById('q').value.trim();
  const kind = document.getElementById('kind').value;
  const source = document.getElementById('source').value;
  const params = new URLSearchParams();
  var inTags = document.getElementById('search-in-tags');
  if (inTags && !inTags.checked) params.set('in_tags', '0');
  if (q) params.set('q', q);
  if (kind) params.set('kind', kind);
  if (source) params.set('source', source);
  try {
    const r = await fetchTO('/search?' + params.toString(), {}, 6000);
    const d = await r.json();
    listEl.innerHTML = '';
    itemsCache = d.items;
    if (!d.items.length) { emptyEl.style.display = 'block'; return; }
    emptyEl.style.display = 'none';
    d.items.forEach(item => {
      const div = document.createElement('div');
      div.className = 'item';
      const kb = item.kind === 'audio' ? 'صوتی' : 'ویدیو';
      const srcBadge = item.source ? `<span class="badge src ${item.source}">${SRC_LABEL[item.source]||item.source}</span>` : '';
      const manual = item.title_source === 'manual' ? '<span class="badge src" style="background:#f80">دستی</span>' : '';
      const escTitle = encodeURIComponent(item.title);
      const escPath = encodeURIComponent(item.path);
      const starBtn = `<button onclick="event.stopPropagation(); toggleStar('${escPath}')" title="نشان">${item.starred ? '⭐' : '☆'}</button>`;
      var tagBadge = item.tag_count ? `<span class="badge" style="background:#4a7c59;cursor:pointer" onclick="event.stopPropagation(); showQuickTags(decodeURIComponent('${escPath}'))">🏷 ${item.tag_count}</span>` : '';
      var matchBadges = '';
      if (item.matching_tags && item.matching_tags.length) {
        matchBadges = '<div style="font-size:11px;color:#8a5a2b;margin-top:2px;">';
        item.matching_tags.forEach(function(mt) {
          matchBadges += '<span style="display:inline-block;background:#f4f1ea;padding:1px 6px;border-radius:4px;margin-left:4px;">' + mt.label.substring(0, 40) + '</span>';
        });
        matchBadges += '</div>';
      }
      div.innerHTML = `<div class="actions">${starBtn}<button onclick="event.stopPropagation(); openRename('${escPath}','${escTitle}')">✏️</button></div>
        <div class="head">${item.title} <span class="badge ${item.kind}">${kb}</span> ${srcBadge}${manual}${tagBadge}</div>
        ${matchBadges}
        <div class="meta">📁 ${item.folder} • ${fmtSize(item.size)} • ${item.ext.replace('.','')}</div>`;
      div.addEventListener('click', () => play(item));
      listEl.appendChild(div);
    });
  } catch(e) {
    emptyEl.style.display = 'block';
    addLog('doSearch: ' + e.message, 'err');
  }
}
function closePlayer() {
  ap.pause(); vp.pause();
  ap.src = ''; vp.src = '';
  ap.style.display = 'none'; vp.style.display = 'none';
  wrap.style.display = 'none';
  currentItem = null; currentMedia = null;
  markA = markB = null; loopActive = false;
  document.getElementById('btnRec').classList.remove('on');
  updateLoopInfo();
}
async function play(item) {
  window.__lastItem = item;
  const url = '/media?path=' + encodeURIComponent(item.path);
  ap.pause(); vp.pause();
  ap.style.display = 'none'; vp.style.display = 'none';
  currentItem = item;
  markA = markB = null; loopActive = false;
  document.getElementById('btnRec').classList.remove('on');
  updateLoopInfo();
  npText.textContent = `🎵 ${item.title} — ${item.folder}`;
  wrap.style.display = 'block';
  if (item.kind === 'video') {
    vp.onerror = function(e){ addLog('video error: ' + (vp.error ? vp.error.code + ' - ' + vp.error.message : 'unknown'), 'err'); };
    vp.onloadeddata = function(){ addLog('video loaded: ' + vp.duration.toFixed(1) + 's', 'info'); };
    vp.oncanplay = function(){ addLog('video canplay', 'info'); };
    vp.src = url; vp.style.display = 'block';
    vp.load();
    vp.play().then(function(){ addLog('video playing', 'info'); }).catch(function(e){ addLog('video play() failed: ' + e.message, 'err'); });
    currentMedia = vp;
  } else {
    ap.onerror = function(e){ addLog('audio error: ' + (ap.error ? ap.error.code + ' - ' + ap.error.message : 'unknown'), 'err'); };
    ap.src = url; ap.style.display = 'block'; ap.play().catch(function(){});
    currentMedia = ap;
  }
  try {
    const r = await fetchTO('/bookmarks', {}, 4000);
    bookmarks = await r.json();
  } catch(e) { bookmarks = {}; addLog('bookmarks: ' + e.message, 'err'); }
  try {
    const r = await fetchTO('/tags', {}, 4000);
    tags = await r.json();
  } catch(e) { tags = {}; addLog('tags: ' + e.message, 'err'); }
  renderBookmarks();
  renderTags();
  currentMedia.ontimeupdate = () => {
    if (loopActive && markA !== null && markB !== null) {
      if (currentMedia.currentTime >= markB) currentMedia.currentTime = markA;
    }
  };
}
function setMarkA() { if (!currentMedia) return; markA = currentMedia.currentTime; updateLoopInfo(); toast('A: ' + fmtTime(markA)); }
function setMarkB() { if (!currentMedia) return; markB = currentMedia.currentTime; updateLoopInfo(); toast('B: ' + fmtTime(markB)); }
function toggleLoop() {
  if (markA === null || markB === null) { toast('اول A و B رو مشخص کن'); return; }
  if (markB <= markA) { toast('B باید بعد از A باشه'); return; }
  loopActive = !loopActive;
  document.getElementById('btnRec').classList.toggle('on', loopActive);
  updateLoopInfo();
  toast(loopActive ? 'تکرار روشن' : 'تکرار خاموش');
}
function updateLoopInfo() {
  const el = document.getElementById('loop-info');
  if (markA === null && markB === null) { el.textContent = ''; return; }
  const a = markA !== null ? fmtTime(markA) : '-';
  const b = markB !== null ? fmtTime(markB) : '-';
  el.textContent = `A: ${a}  B: ${b}` + (loopActive ? '  🔁' : '');
}
async function saveBookmark() {
  if (!currentItem || markA === null || markB === null) { toast('اول A و B'); return; }
  if (markB <= markA) { toast('B باید بعد از A'); return; }
  try {
    const r = await fetchTO('/bookmarks', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({path: currentItem.path, start: markA, end: markB, label: currentItem.title})
    }, 5000);
    const d = await r.json();
    if (d.ok) {
      bookmarks[currentItem.path] = d.bookmarks;
      renderBookmarks();
      toast('بازه ذخیره شد');
    }
  } catch(e) { toast('خطا در ذخیره'); addLog('saveBookmark: ' + e.message, 'err'); }
}
function renderBookmarks() {
  const el = document.getElementById('bm-list');
  el.innerHTML = '';
  if (!currentItem) return;
  const list = bookmarks[currentItem.path] || [];
  list.forEach(bm => {
    const div = document.createElement('div');
    div.className = 'bm-item';
    div.innerHTML = `<span>⏱ ${fmtTime(bm.start)} → ${fmtTime(bm.end)}</span>
      <span>
        <button onclick="seekToBm('${bm.id}')">▶</button>
        <button onclick="deleteBookmark('${bm.id}')">🗑</button>
      </span>`;
    el.appendChild(div);
  });
}
function seekToBm(id) {
  if (!currentMedia || !currentItem) return;
  const bm = (bookmarks[currentItem.path] || []).find(b => b.id === id);
  if (!bm) return;
  markA = bm.start; markB = bm.end; loopActive = true;
  document.getElementById('btnRec').classList.add('on');
  currentMedia.currentTime = bm.start;
  currentMedia.play().catch(()=>{});
  updateLoopInfo();
}
async function deleteBookmark(id) {
  if (!currentItem) return;
  try {
    const r = await fetchTO('/bookmarks/delete', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({path: currentItem.path, id: id})
    }, 4000);
    if ((await r.json()).ok) {
      bookmarks[currentItem.path] = (bookmarks[currentItem.path] || []).filter(b => b.id !== id);
      renderBookmarks();
      toast('حذف شد');
    }
  } catch(e) { addLog('deleteBookmark: ' + e.message, 'err'); }
}
function openRename(path, title) {
  renameTarget = { path: decodeURIComponent(path), title: decodeURIComponent(title) };
  document.getElementById('rename-input').value = renameTarget.title;
  document.getElementById('rename-modal').classList.add('open');
  document.getElementById('rename-input').focus();
}
function closeRename() {
  document.getElementById('rename-modal').classList.remove('open');
  renameTarget = null;
}
async function saveRename() {
  if (!renameTarget) return;
  const newTitle = document.getElementById('rename-input').value.trim();
  try {
    const r = await fetchTO('/rename', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({path: renameTarget.path, title: newTitle})
    }, 4000);
    if ((await r.json()).ok) {
      closeRename(); doSearch(); toast('نام عوض شد');
    }
  } catch(e) { toast('خطا'); addLog('saveRename: ' + e.message, 'err'); }
}
async function doRescan() {
  if (!confirm('اسکن دوباره؟')) return;
  try {
    const r = await fetchTO('/rescan', { method: 'POST' }, 4000);
    const d = await r.json();
    if (d.ok) { toast('اسکن شروع شد'); loadStats(); }
    else { toast(d.error); }
  } catch(e) { toast('خطا'); addLog('doRescan: ' + e.message, 'err'); }
}
async function doShutdown() {
  if (!confirm('سرور خاموش بشه؟')) return;
  try {
    await fetchTO('/shutdown', { method: 'POST' }, 3000);
    toast('سرور خاموش شد');
    addLog('سرور خاموش شد', 'info');
  } catch(e) { /* سرور قطع شده، طبیعیه */ }
}
document.getElementById('q').addEventListener('keydown', e => {
  if (e.key === 'Enter') doSearch();
});
document.getElementById('kind').addEventListener('change', doSearch);
document.getElementById('source').addEventListener('change', doSearch);


// ========== تگ‌های صفحه اصلی ==========

async function loadAllTags() {
  try {
    var r = await fetchTO('/tags', {}, 4000);
    tags = await r.json();
  } catch(e) { tags = {}; }
}

function showQuickTags(path) {
  var tagsList = tags[path] || [];
  if (!tagsList.length) {
    toast('این فایل تگ نداره');
    return;
  }
  var modal = document.getElementById('quick-tags-modal');
  var list = document.getElementById('quick-tags-list');
  if (!modal || !list) return;
  list.innerHTML = '';
  tagsList.sort(function(a,b){ return a.start - b.start; });
  tagsList.forEach(function(t){
    var row = document.createElement('div');
    row.className = 'quick-tag-row';
    row.style.borderRightColor = t.color || '#8a5a2b';
    row.innerHTML = '<span style="flex:1">' + t.label + '</span>' +
      '<span style="color:#666;font-size:11px;direction:ltr">' + fmtTime(t.start) + '→' + fmtTime(t.end) + '</span>' +
      '<button onclick="quickPlay(\'' + encodeURIComponent(path) + '\',\'' + encodeURIComponent(t.label) + '\',\'' + t.id + '\')">▶ پخش</button>';
    list.appendChild(row);
  });
  modal.classList.add('open');
}

function quickPlay(pathEnc, labelEnc, tagId) {
  var path = decodeURIComponent(pathEnc);
  var label = decodeURIComponent(labelEnc);
  var found = null;
  for (var i = 0; i < itemsCache.length; i++) {
    if (itemsCache[i].path === path) { found = itemsCache[i]; break; }
  }
  if (!found) {
    // جستجو در DOM
    toast('فایل پیدا نشد — دوباره جستجو کن');
    return;
  }
  closeQuickTags();
  play(found).then(function(){
    setTimeout(function(){
      var tl = tags[path] || [];
      var t = tl.find(function(x){ return x.id === tagId; });
      if (t && currentMedia) {
        currentMedia.currentTime = t.start;
        markA = t.start;
        markB = t.end;
        loopActive = true;
        document.getElementById('btnRec').classList.add('on');
        updateLoopInfo();
        currentMedia.play().catch(function(){});
        toast('در حال پخش: ' + t.label);
      }
    }, 500);
  });
}

function closeQuickTags() {
  var m = document.getElementById('quick-tags-modal');
  if (m) m.classList.remove('open');
}

// ========== ویرایش ویدیو ==========

function openEditModal() {
  if (!currentItem) { toast('اول ویدیو رو باز کن'); return; }
  var modal = document.getElementById('edit-modal');
  if (!modal) return;
  document.getElementById('edit-label').value = currentItem.title + ' (ویرایش)';
  document.getElementById('edit-start').value = '0';
  document.getElementById('edit-end').value = (currentMedia && currentMedia.duration ? currentMedia.duration : 0).toFixed(1);
  document.getElementById('edit-rotate').value = '0';
  document.getElementById('edit-scale-w').value = '';
  document.getElementById('edit-scale-h').value = '';
  document.getElementById('edit-crop-w').value = '0';
  document.getElementById('edit-crop-h').value = '0';
  document.getElementById('edit-crop-x').value = '0';
  document.getElementById('edit-crop-y').value = '0';
  document.getElementById('edit-brightness').value = '0';
  document.getElementById('edit-contrast').value = '0';
  document.getElementById('edit-saturation').value = '0';
  document.getElementById('edit-out-dir').value = prefs.save_dir || '';
  var preview = document.getElementById('edit-preview');
  if (preview && currentItem) {
    preview.src = '/media?path=' + encodeURIComponent(currentItem.path);
    preview.onloadedmetadata = function() {
      setTimeout(function() {
        initCropBox();
        updateEditPreview();
      }, 200);
    };
  }
  modal.classList.add('open');
}

function closeEditModal() {
  var m = document.getElementById('edit-modal');
  if (m) m.classList.remove('open');
}

async function applyEdit() {
  if (!currentItem) { toast('اول ویدیو رو باز کن'); return; }
  var label = document.getElementById('edit-label').value.trim() || 'edited';
  var start = parseFloat(document.getElementById('edit-start').value) || 0;
  var end = parseFloat(document.getElementById('edit-end').value) || 0;
  var scaleW = parseInt(document.getElementById('edit-scale-w').value) || 0;
  var scaleH = parseInt(document.getElementById('edit-scale-h').value) || 0;
  var brightness = parseFloat(document.getElementById('edit-brightness').value) || 0;
  var contrast = parseFloat(document.getElementById('edit-contrast').value) || 0;
  var saturation = parseFloat(document.getElementById('edit-saturation').value) || 0;
  var outDir = document.getElementById('edit-out-dir').value.trim();
  var cropW = Math.round(cropState.w);
  var cropH = Math.round(cropState.h);
  var cropX = Math.round(cropState.x);
  var cropY = Math.round(cropState.y);
  var rotate = cropState.rotate;
  if (cropW >= cropState.videoW - 2 && cropH >= cropState.videoH - 2) {
    cropW = 0; cropH = 0;
  }
  closeEditModal();
  toast('در حال اعمال ویرایش...');
  addLog('شروع edit: ' + label + ' — rotate=' + rotate + '° crop=' + cropW + 'x' + cropH, 'info');
  try {
    var r = await fetchTO('/edit', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        path: currentItem.path,
        out_dir: outDir,
        label: label,
        start: start,
        end: end,
        rotate: rotate,
        scale_w: scaleW,
        scale_h: scaleH,
        crop_x: cropX,
        crop_y: cropY,
        crop_w: cropW,
        crop_h: cropH,
        brightness: brightness,
        contrast: contrast,
        saturation: saturation
      })
    }, 600000);
    var d = await r.json();
    if (d.ok) {
      toast('✓ فایل ذخیره شد: ' + (d.size/1e6).toFixed(1) + ' MB');
      addLog('edit OK: ' + d.out_path, 'info');
    } else {
      toast('خطا: ' + (d.error || '?'));
      addLog('edit error: ' + (d.error || '?'), 'err');
    }
  } catch(e) {
    toast('خطا');
    addLog('edit: ' + e.message, 'err');
  }
}

// ========== انتخاب محل ذخیره ==========

function pickOutDir() {
  var v = document.getElementById('edit-out-dir').value.trim();
  if (v) prefs.save_dir = v;
  else prefs.save_dir = '';
  fetchTO('/prefs', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(prefs)
  }, 3000).catch(function(){});
}

function suggestOutDir() {
  if (!currentItem) return '';
  var base = currentItem.path.substring(0, currentItem.path.lastIndexOf('/'));
  return base + '/Extracted';
}



// ========== کنترل‌های گرافیکی روی ویدیو ==========

let cropState = {
  x: 0, y: 0, w: 0, h: 0,
  rotate: 0,
  scale: 1,
  dragging: null,
  startX: 0, startY: 0, startCropX: 0, startCropY: 0, startCropW: 0, startCropH: 0,
  startMouseX: 0, startMouseY: 0, startRotate: 0,
  videoW: 0, videoH: 0
};

function initCropBox() {
  var video = document.getElementById("edit-preview");
  var box = document.getElementById("crop-box");
  if (!video || !box) return;
  cropState.videoW = video.videoWidth || 1920;
  cropState.videoH = video.videoHeight || 1080;
  var rect = video.getBoundingClientRect();
  cropState.scale = rect.width / cropState.videoW;
  cropState.x = 0;
  cropState.y = 0;
  cropState.w = cropState.videoW;
  cropState.h = cropState.videoH;
  cropState.rotate = 0;
  box.style.display = "block";
  box.style.left = video.offsetLeft + "px";
  box.style.top = video.offsetTop + "px";
  box.style.width = rect.width + "px";
  box.style.height = rect.height + "px";
  syncSlidersFromCrop();
  setupCropEvents();
}

function setupCropEvents() {
  var box = document.getElementById("crop-box");
  if (!box || box.dataset.eventsBound === "1") return;
  box.dataset.eventsBound = "1";
  box.querySelectorAll(".handle").forEach(function(h) {
    h.addEventListener("mousedown", onHandleDown);
    h.addEventListener("touchstart", onHandleDown, {passive: false});
  });
  var rot = box.querySelector(".rotate-handle");
  if (rot) {
    rot.addEventListener("mousedown", onRotateDown);
    rot.addEventListener("touchstart", onRotateDown, {passive: false});
  }
  box.addEventListener("mousedown", onBoxDown);
  box.addEventListener("touchstart", onBoxDown, {passive: false});
  document.addEventListener("mousemove", onMouseMove);
  document.addEventListener("mouseup", onMouseUp);
  document.addEventListener("touchmove", onTouchMove, {passive: false});
  document.addEventListener("touchend", onMouseUp);
}

function onHandleDown(e) {
  if (e.target.classList.contains("rotate-handle")) return;
  e.preventDefault();
  e.stopPropagation();
  var h = e.target.dataset.handle;
  cropState.dragging = h;
  var p = getPoint(e);
  cropState.startMouseX = p.x;
  cropState.startMouseY = p.y;
  cropState.startCropX = cropState.x;
  cropState.startCropY = cropState.y;
  cropState.startCropW = cropState.w;
  cropState.startCropH = cropState.h;
}

function onBoxDown(e) {
  if (e.target.classList.contains("handle") || e.target.classList.contains("rotate-handle")) return;
  if (e.target.id === "crop-label") return;
  e.preventDefault();
  cropState.dragging = "move";
  var p = getPoint(e);
  cropState.startMouseX = p.x;
  cropState.startMouseY = p.y;
  cropState.startCropX = cropState.x;
  cropState.startCropY = cropState.y;
}

function onRotateDown(e) {
  e.preventDefault();
  e.stopPropagation();
  cropState.dragging = "rotate";
  var p = getPoint(e);
  cropState.startMouseX = p.x;
  cropState.startMouseY = p.y;
  cropState.startRotate = cropState.rotate;
}

function onMouseMove(e) {
  if (!cropState.dragging) return;
  processMove(e);
}

function onTouchMove(e) {
  if (!cropState.dragging) return;
  e.preventDefault();
  processMove(e);
}

function onMouseUp(e) {
  if (cropState.dragging) {
    cropState.dragging = null;
    syncSlidersFromCrop();
  }
}

function getPoint(e) {
  if (e.touches && e.touches.length > 0) {
    return { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }
  return { x: e.clientX, y: e.clientY };
}

function processMove(e) {
  var p = getPoint(e);
  var dx = p.x - cropState.startMouseX;
  var dy = p.y - cropState.startMouseY;
  var sc = cropState.scale;
  if (cropState.dragging === "rotate") {
    var video = document.getElementById("edit-preview");
    var rect = video.getBoundingClientRect();
    var cx = rect.left + rect.width / 2;
    var cy = rect.top + rect.height / 2;
    var angle = Math.atan2(p.y - cy, p.x - cx) * 180 / Math.PI;
    var rot = angle + 90;
    if (rot > 180) rot -= 360;
    if (rot < -180) rot += 360;
    cropState.rotate = Math.round(rot);
    updateCropBoxPosition();
    updateEditPreview();
    syncSlidersFromCrop();
    return;
  }
  var realDx = dx / sc;
  var realDy = dy / sc;
  if (cropState.dragging === "move") {
    cropState.x = Math.max(0, Math.min(cropState.videoW - cropState.w, cropState.startCropX + realDx));
    cropState.y = Math.max(0, Math.min(cropState.videoH - cropState.h, cropState.startCropY + realDy));
  } else if (cropState.dragging === "tl") {
    var newX = Math.max(0, cropState.startCropX + realDx);
    var newY = Math.max(0, cropState.startCropY + realDy);
    cropState.w = cropState.startCropW + (cropState.startCropX - newX);
    cropState.h = cropState.startCropH + (cropState.startCropY - newY);
    cropState.x = newX;
    cropState.y = newY;
  } else if (cropState.dragging === "tr") {
    cropState.w = Math.max(20, cropState.startCropW + realDx);
    var newY2 = Math.max(0, cropState.startCropY + realDy);
    cropState.h = cropState.startCropH + (cropState.startCropY - newY2);
    cropState.y = newY2;
  } else if (cropState.dragging === "bl") {
    var newX3 = Math.max(0, cropState.startCropX + realDx);
    cropState.w = cropState.startCropW + (cropState.startCropX - newX3);
    cropState.x = newX3;
    cropState.h = Math.max(20, cropState.startCropH + realDy);
  } else if (cropState.dragging === "br") {
    cropState.w = Math.max(20, cropState.startCropW + realDx);
    cropState.h = Math.max(20, cropState.startCropH + realDy);
  }
  if (cropState.x + cropState.w > cropState.videoW) cropState.w = cropState.videoW - cropState.x;
  if (cropState.y + cropState.h > cropState.videoH) cropState.h = cropState.videoH - cropState.y;
  if (cropState.w < 20) cropState.w = 20;
  if (cropState.h < 20) cropState.h = 20;
  updateCropBoxPosition();
  updateEditPreview();
}

function updateCropBoxPosition() {
  var box = document.getElementById("crop-box");
  var video = document.getElementById("edit-preview");
  if (!box || !video) return;
  var sc = cropState.scale;
  box.style.left = (video.offsetLeft + cropState.x * sc) + "px";
  box.style.top = (video.offsetTop + cropState.y * sc) + "px";
  box.style.width = (cropState.w * sc) + "px";
  box.style.height = (cropState.h * sc) + "px";
  box.style.transform = "rotate(" + cropState.rotate + "deg)";
  box.style.transformOrigin = "center center";
  var label = document.getElementById("crop-label");
  if (label) {
    label.textContent = Math.round(cropState.w) + "x" + Math.round(cropState.h) +
      (cropState.rotate ? " ↻" + cropState.rotate + "°" : "");
  }
}

function syncSlidersFromCrop() {
  var w = document.getElementById("edit-crop-w");
  var h = document.getElementById("edit-crop-h");
  var x = document.getElementById("edit-crop-x");
  var y = document.getElementById("edit-crop-y");
  var r = document.getElementById("edit-rotate");
  if (w) w.value = Math.round(cropState.w);
  if (h) h.value = Math.round(cropState.h);
  if (x) x.value = Math.round(cropState.x);
  if (y) y.value = Math.round(cropState.y);
  if (r) r.value = cropState.rotate;
  var vals = {
    "val-crop-w": Math.round(cropState.w),
    "val-crop-h": Math.round(cropState.h),
    "val-crop-x": Math.round(cropState.x),
    "val-crop-y": Math.round(cropState.y),
    "val-rotate": cropState.rotate + "°"
  };
  for (var k in vals) {
    var el = document.getElementById(k);
    if (el) el.textContent = vals[k];
  }
}

function setCropFromSlider(which, val) {
  val = parseFloat(val) || 0;
  if (which === "w") cropState.w = val;
  else if (which === "h") cropState.h = val;
  else if (which === "x") cropState.x = Math.min(val, cropState.videoW - cropState.w);
  else if (which === "y") cropState.y = Math.min(val, cropState.videoH - cropState.h);
  if (cropState.x + cropState.w > cropState.videoW) cropState.w = cropState.videoW - cropState.x;
  if (cropState.y + cropState.h > cropState.videoH) cropState.h = cropState.videoH - cropState.y;
  updateCropBoxPosition();
  updateEditPreview();
}

function setRotateFromSlider(val) {
  cropState.rotate = parseFloat(val) || 0;
  updateCropBoxPosition();
  updateEditPreview();
}



// ========== بک‌آپ و بازیابی تگ‌ها ==========

async function exportTags() {
  try {
    var r = await fetchTO('/tags/export', {}, 5000);
    var d = await r.json();
    if (d.ok) {
      var blob = new Blob([JSON.stringify(d.tags, null, 2)], {type: 'application/json'});
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'tags-export-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast('✓ خروجی گرفته شد — ' + Object.keys(d.tags).length + ' فایل');
    } else {
      toast('خطا: ' + (d.error || '?'));
    }
  } catch(e) { toast('خطا: ' + e.message); }
}

async function showBackupsModal() {
  try {
    var r = await fetchTO('/tags/backups', {}, 5000);
    var d = await r.json();
    if (!d.ok) { toast('خطا'); return; }
    var modal = document.getElementById('backups-modal');
    var list = document.getElementById('backups-list');
    if (!modal || !list) return;
    if (!d.backups.length) {
      list.innerHTML = '<div style="text-align:center;color:#888;padding:20px;">هیچ بک‌آپی نیست</div>';
    } else {
      var html = '';
      d.backups.forEach(function(b) {
        var dt = new Date(b.timestamp * 1000);
        var dateStr = dt.toLocaleString('fa-IR');
        html += '<div class="backup-row">' +
          '<div>' +
          '<b>' + b.name + '</b><br>' +
          '<span style="font-size:11px;color:#666;">' + dateStr + ' • ' + b.files + ' فایل • ' + (b.size/1024).toFixed(1) + ' KB</span>' +
          '</div>' +
          '<button onclick="restoreBackup(\'' + b.name + '\')" style="padding:6px 12px;background:#b8860b;">بازیابی</button>' +
          '</div>';
      });
      list.innerHTML = html;
    }
    modal.classList.add('open');
  } catch(e) { toast('خطا: ' + e.message); }
}

function closeBackupsModal() {
  var m = document.getElementById('backups-modal');
  if (m) m.classList.remove('open');
}

async function restoreBackup(name) {
  if (!confirm('بک‌آپ "' + name + '" بازیابی بشه؟ تگ‌های فعلی از دست می‌رن.')) return;
  try {
    var r = await fetchTO('/tags/restore', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({name: name})
    }, 10000);
    var d = await r.json();
    if (d.ok) {
      toast('✓ بازیابی شد');
      closeBackupsModal();
      loadAllTags();
      doSearch();
    } else {
      toast('خطا: ' + (d.error || '?'));
    }
  } catch(e) { toast('خطا: ' + e.message); }
}

// ========== جستجو در تگ‌ها ==========

function toggleTagSearch() {
  var el = document.getElementById('search-in-tags');
  if (el) {
    var checked = el.checked;
    localStorage.setItem('searchInTags', checked ? '1' : '0');
    toast(checked ? 'جستجو در تگ‌ها روشن' : 'جستجو در تگ‌ها خاموش');
    doSearch();
  }
}

// ========== ادامه‌ی برش ==========

async function resumeExtract(path, outDir) {
  if (!path) { toast('فایل مشخص نیست'); return; }
  if (!confirm('برش باقی‌مونده‌ها ادامه پیدا کنه؟')) return;
  toast('در حال ادامه‌ی برش...');
  addLog('شروع resume extract: ' + path, 'info');
  try {
    var r = await fetchTO('/extract/resume', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({path: path, out_dir: outDir || ''})
    }, 600000);
    var d = await r.json();
    if (d.ok) {
      toast('✓ ' + d.extracted + ' از ' + d.total + ' برش خورد');
      if (d.failed && d.failed.length) {
        addLog('خطاها: ' + d.failed.join('، '), 'err');
      }
      addLog('resume OK: ' + d.extracted + '/' + d.total, 'info');
    } else {
      toast('خطا: ' + (d.error || '?'));
    }
  } catch(e) { toast('خطا: ' + e.message); }
}

addLog('صفحه بارگذاری شد', 'info');
loadStats();
doSearch();
pollLogs();
// ========== تگ‌گذاری ==========

function showTagModal(edit) {
  tagEdit = edit || null;
  var labelEl = document.getElementById('tag-label');
  var colorEl = document.getElementById('tag-color');
  if (edit) {
    labelEl.value = edit.label;
    colorEl.value = edit.color || '#8a5a2b';
  } else {
    labelEl.value = '';
    colorEl.value = '#8a5a2b';
  }
  document.getElementById('tag-modal').classList.add('open');
  labelEl.focus();
}
function closeTagModal() {
  document.getElementById('tag-modal').classList.remove('open');
  tagEdit = null;
}
async function saveTag() {
  if (!currentItem) { toast('اول ویدیو رو باز کن'); return; }
  if (markA === null || markB === null) { toast('اول A و B رو مشخص کن'); return; }
  if (markB <= markA) { toast('B باید بعد از A باشه'); return; }
  var label = document.getElementById('tag-label').value.trim();
  if (!label) { toast('اسم تگ رو وارد کن'); return; }
  var color = document.getElementById('tag-color').value;
  var payload = { path: currentItem.path, label: label, start: markA, end: markB, color: color };
  if (tagEdit) { payload.id = tagEdit.id; payload.edit = true; }
  try {
    var r = await fetchTO('/tags', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload)
    }, 5000);
    var d = await r.json();
    if (d.ok) {
      tags[currentItem.path] = d.tags;
      renderTags();
      closeTagModal();
      toast(tagEdit ? 'تگ ویرایش شد' : 'تگ اضافه شد');
      doSearch();
    } else { toast(d.error || 'خطا'); }
  } catch(e) { toast('خطا'); addLog('saveTag: ' + e.message, 'err'); }
}
function renderTags() {
  var el = document.getElementById('tag-list');
  if (!el) return;
  el.innerHTML = '';
  if (!currentItem) return;
  var list = tags[currentItem.path] || [];
  if (!list.length) {
    el.innerHTML = '<div style="color:#888;font-size:11px;text-align:center;padding:4px;">هنوز تگی نیست — A و B رو مشخص کن و «+ تگ» رو بزن</div>';
    return;
  }
  list.sort(function(a,b){ return a.start - b.start; });
  list.forEach(function(t){
    var div = document.createElement('div');
    div.className = 'tag-item';
    div.style.borderRightColor = t.color || '#8a5a2b';
    div.innerHTML = '<span class="tag-label" style="color:' + (t.color || '#8a5a2b') + '">' + t.label + '</span>' +
      '<span class="tag-time">' + fmtTime(t.start) + ' → ' + fmtTime(t.end) + '</span>' +
      '<span class="tag-actions">' +
      '<button onclick="seekTag(\'' + t.id + '\')" title="پرش">▶</button>' +
      '<button onclick="loopTag(\'' + t.id + '\')" title="تکرار">🔁</button>' +
      '<button onclick="editTag(\'' + t.id + '\')" title="ویرایش">✏️</button>' +
      '<button onclick="extractTag(\'' + t.id + '\')" title="برش">✂️</button>' +
      '<button onclick="deleteTag(\'' + t.id + '\')" title="حذف">🗑</button>' +
      '</span>';
    el.appendChild(div);
  });
}
function seekTag(id) {
  if (!currentMedia || !currentItem) return;
  var t = (tags[currentItem.path] || []).find(function(x){ return x.id === id; });
  if (!t) return;
  markA = t.start; markB = t.end; loopActive = false;
  currentMedia.currentTime = t.start;
  currentMedia.play().catch(function(){});
  updateLoopInfo();
  toast('پرش: ' + t.label);
}
function loopTag(id) {
  if (!currentMedia || !currentItem) return;
  var t = (tags[currentItem.path] || []).find(function(x){ return x.id === id; });
  if (!t) return;
  markA = t.start; markB = t.end; loopActive = true;
  document.getElementById('btnRec').classList.add('on');
  currentMedia.currentTime = t.start;
  currentMedia.play().catch(function(){});
  updateLoopInfo();
  toast('تکرار: ' + t.label);
}
function editTag(id) {
  var t = (tags[currentItem.path] || []).find(function(x){ return x.id === id; });
  if (!t) return;
  showTagModal(t);
}
async function deleteTag(id) {
  if (!currentItem) return;
  if (!confirm('تگ حذف بشه؟')) return;
  try {
    var r = await fetchTO('/tags/delete', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({path: currentItem.path, id: id})
    }, 4000);
    if ((await r.json()).ok) {
      tags[currentItem.path] = (tags[currentItem.path] || []).filter(function(t){ return t.id !== id; });
      renderTags();
      toast('تگ حذف شد');
      doSearch();
    }
  } catch(e) { addLog('deleteTag: ' + e.message, 'err'); }
}
async function extractTag(id) {
  if (!currentItem) return;
  var t = (tags[currentItem.path] || []).find(function(x){ return x.id === id; });
  if (!t) return;
  if (!confirm('ویدیو برش داده بشه و توی پوشه Taged_Cuts ذخیره بشه؟')) return;
  toast('در حال برش...');
  try {
    var r = await fetchTO('/extract', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({path: currentItem.path, tag_id: id})
    }, 600000);
    var d = await r.json();
    if (d.ok) {
      toast('برش: ' + (d.size/1e6).toFixed(1) + ' MB');
      addLog('extract OK: ' + d.out_path, 'info');
    } else {
      toast('خطا: ' + (d.error || '?'));
      addLog('extract error: ' + (d.error || '?'), 'err');
    }
  } catch(e) { toast('خطا'); addLog('extract: ' + e.message, 'err'); }
}

async function toggleStar(path) {
  try {
    var r = await fetchTO('/star', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({path: path})
    }, 4000);
    var d = await r.json();
    if (d.ok) {
      toast(d.starred ? '⭐ نشان شد' : 'نشان برداشته شد');
      doSearch();
    }
  } catch(e) { addLog('toggleStar: ' + e.message, 'err'); }
}

function openRenameCurrent() {
  if (!currentItem) return;
  openRename(encodeURIComponent(currentItem.path), encodeURIComponent(currentItem.title));
}



// ========== WORKFLOW قطعه‌بندی ==========

function startWorkflow() {
  if (!currentItem) { toast('اول ویدیو رو باز کن'); return; }
  wfMode = 'workflow';
  wfSegs = [];
  wfPendingStart = null;
  wfVideoPath = currentItem.path;
  wfLastParts = { part1: '', part2: '', part3: '' };
  wfQuickState.pending = false;
  document.getElementById('wf-panel').style.display = 'block';
  wfRenderSegs();
  toast('حالت قطعه‌بندی فعال — A → B → اسم بده');
}

function wfHideUI() {
  var el = document.getElementById('wf-panel');
  if (el) el.style.display = 'none';
}

function wfMarkA() {
  if (!currentMedia) { toast('اول ویدیو رو باز کن'); return; }
  if (wfPendingStart !== null) { toast('B رو بزن یا قطعه‌ی قبلی رو لغو کن'); return; }
  wfPendingStart = currentMedia.currentTime;
  wfRenderSegs();
  toast('A: ' + fmtTime(wfPendingStart) + ' — پخش ادامه داره، هر وقت خواستی B بزن');
}

function wfMarkB() {
  if (!currentMedia) { toast('اول ویدیو رو باز کن'); return; }
  if (wfPendingStart === null) { toast('اول A بزن'); return; }
  var end = currentMedia.currentTime;
  if (end <= wfPendingStart + 0.3) { toast('B باید کمی بعد از A باشه'); return; }
  currentMedia.pause();
  wfQuickState.start = wfPendingStart;
  wfQuickState.end = end;
  wfQuickState.pending = true;
  wfRenderSegs();
  wfOpenQuickName();
}

function wfCancelPending() {
  if (wfPendingStart === null) { toast('قطعه‌ی در حال ثبتی نیست'); return; }
  wfPendingStart = null;
  wfRenderSegs();
  toast('قطعه‌ی در حال ثبت لغو شد');
}

function wfRenderSegs() {
  var el = document.getElementById('wf-segs');
  if (!el) return;
  var html = '';
  if (wfPendingStart !== null && !wfQuickState.pending) {
    html += '<div class="wf-seg wf-pending"><b>A:</b> ' + fmtTime(wfPendingStart) + ' → <b>B:</b> ...</div>';
  }
  wfSegs.forEach(function(s, i){
    html += '<div class="wf-seg"><b>#' + (i+1) + '</b> ' + fmtTime(s.start) + ' → ' + fmtTime(s.end) +
      ' (' + (s.end - s.start).toFixed(1) + 's)<br>' +
      '<span style="font-size:11px;color:#8a5a2b;">' + (s.label || '?') + '</span> ' +
      '<button onclick="wfSeek(' + i + ')">▶</button>' +
      '<button onclick="wfDelete(' + i + ')">🗑</button></div>';
  });
  if (!wfSegs.length && wfPendingStart === null && !wfQuickState.pending) {
    html = '<div style="color:#888;font-size:12px;text-align:center;padding:6px;">هنوز قطعه‌ای ثبت نشده</div>';
  }
  el.innerHTML = html;
}

function wfSeek(i) {
  if (!currentMedia) return;
  var s = wfSegs[i];
  if (!s) return;
  currentMedia.currentTime = s.start;
  currentMedia.play().catch(function(){});
}

function wfDelete(i) {
  wfSegs.splice(i, 1);
  wfRenderSegs();
}

function wfDone() {
  if (wfPendingStart !== null) { toast('B رو بزن یا A رو لغو کن'); return; }
  if (!wfSegs.length) { toast('هیچ قطعه‌ای نیست'); return; }
  wfSegs.sort(function(a,b){ return a.start - b.start; });
  wfShowNamingModal();
}

function wfShowNamingModal() {
  var modal = document.getElementById('wf-naming-modal');
  var list = document.getElementById('wf-naming-list');
  if (!modal || !list) { toast('مودال نام‌گذاری پیدا نشد'); return; }
  var html = '';
  wfSegs.forEach(function(s, i){
    html += '<div class="wf-naming-row"><span class="wf-time">#' + (i+1) + ' ' + fmtTime(s.start) + '→' + fmtTime(s.end) + '</span>' +
      '<input type="text" class="wf-name-input wf-input" data-idx="' + i + '" value="' + s.label.replace(/"/g, '&quot;') + '">' +
      '</div>';
  });
  list.innerHTML = html;
  modal.classList.add('open');
}

function wfCloseNaming() {
  var m = document.getElementById('wf-naming-modal');
  if (m) m.classList.remove('open');
}

function wfSaveNames() {
  var inputs = document.querySelectorAll('.wf-name-input');
  inputs.forEach(function(inp){
    var idx = parseInt(inp.getAttribute('data-idx'), 10);
    if (wfSegs[idx]) wfSegs[idx].label = inp.value.trim() || ('تگ ' + (idx+1));
  });
  wfCloseNaming();
  var cnt = document.getElementById('wf-extract-count');
  if (cnt) cnt.textContent = wfSegs.length;
  var mi = document.getElementById('wf-metadata-input');
  if (mi) mi.value = '';
  var em = document.getElementById('wf-extract-modal');
  if (em) em.classList.add('open');
  else toast('مودال استخراج پیدا نشد');
}

function wfCloseExtract() {
  var m = document.getElementById('wf-extract-modal');
  if (m) m.classList.remove('open');
}

async function wfConfirmExtract() {
  var mi = document.getElementById('wf-metadata-input');
  var metadata = mi ? mi.value.trim() : '';
  var oi = document.getElementById('wf-out-dir');
  var outDir = oi ? oi.value.trim() : '';
  var ea = document.getElementById('wf-extract-audio');
  var extractAudio = ea ? ea.checked : false;
  var af = document.getElementById('wf-audio-format');
  var audioFormat = af ? af.value : 'mp3';
  var anm = document.getElementById('wf-audio-name-mode');
  var audioNameMode = anm ? anm.value : 'label';
  wfCloseExtract();

  toast('در حال ذخیره تگ‌ها...');
  try {
    var r1 = await fetchTO('/tags/batch', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({path: wfVideoPath, tags: wfSegs})
    }, 10000);
    var d1 = await r1.json();
    if (!d1.ok) { toast('خطا در ذخیره تگ'); return; }
    tags[wfVideoPath] = d1.tags;
    renderTags();
    addLog('تگ‌ها ذخیره شد: ' + d1.tags.length, 'info');

    toast('در حال برش ' + wfSegs.length + ' قطعه...' + (extractAudio ? ' + صوت' : ''));
    addLog('شروع extract: ' + wfSegs.length + ' قطعه' + (extractAudio ? ' + صوت ' + audioFormat : ''), 'info');
    var r2 = await fetchTO('/extract/with-dir', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        path: wfVideoPath, metadata: metadata, out_dir: outDir,
        extract_audio: extractAudio, audio_format: audioFormat, audio_name_mode: audioNameMode
      })
    }, 1200000);
    var d2 = await r2.json();
    if (!d2.ok) {
      toast('خطا: ' + (d2.error || '?'));
      addLog('extract error: ' + (d2.error || '?'), 'err');
      return;
    }
    toast('✓ ' + d2.extracted + ' از ' + d2.total + ' قطعه');
    addLog('extract OK: ' + d2.extracted + '/' + d2.total, 'info');
    addLog('پوشه ویدیو: ' + d2.out_dir, 'info');
    if (d2.audio_dir) addLog('پوشه صوت: ' + d2.audio_dir, 'info');
    wfMode = 'simple'; wfSegs = []; wfPendingStart = null; wfVideoPath = null;
    wfHideUI();
    doSearch();
  } catch(e) {
    toast('خطا');
    addLog('wfConfirmExtract: ' + e.message, 'err');
  }
}

function wfCancel() {
  if (!confirm('لغو همه‌ی قطعه‌ها؟')) return;
  wfMode = 'simple';
  wfSegs = [];
  wfPendingStart = null;
  wfVideoPath = null;
  wfHideUI();
}



// ========== پیش‌نمایش زنده ==========

function updateEditPreview() {
  var video = document.getElementById('edit-preview');
  if (!video) return;
  var rotate = parseFloat(document.getElementById('edit-rotate').value) || 0;
  var brightness = parseFloat(document.getElementById('edit-brightness').value) || 0;
  var contrast = parseFloat(document.getElementById('edit-contrast').value) || 0;
  var saturation = parseFloat(document.getElementById('edit-saturation').value) || 0;

  var vals = {
    'val-rotate': rotate + '°',
    'val-brightness': brightness.toFixed(2),
    'val-contrast': contrast.toFixed(2),
    'val-saturation': saturation.toFixed(2)
  };
  for (var k in vals) {
    var el = document.getElementById(k);
    if (el) el.textContent = vals[k];
  }

  var filters = [];
  if (brightness) filters.push('brightness(' + (1 + brightness) + ')');
  if (contrast) filters.push('contrast(' + (1 + contrast) + ')');
  if (saturation) filters.push('saturate(' + (1 + saturation) + ')');
  video.style.filter = filters.length ? filters.join(' ') : 'none';
  video.style.transform = rotate ? 'rotate(' + rotate + 'deg)' : 'none';

  var info = document.getElementById('crop-label');
  if (info && typeof cropState !== 'undefined') {
    info.textContent = Math.round(cropState.w) + 'x' + Math.round(cropState.h) +
      (cropState.rotate ? ' ↻' + cropState.rotate + '°' : '');
  }
}

function updateCropPreview() {
  var video = document.getElementById('edit-preview');
  if (!video || typeof cropState === 'undefined') return;
  var cropW = parseInt(document.getElementById('edit-crop-w').value) || 0;
  var cropH = parseInt(document.getElementById('edit-crop-h').value) || 0;
  var cropX = parseInt(document.getElementById('edit-crop-x').value) || 0;
  var cropY = parseInt(document.getElementById('edit-crop-y').value) || 0;
  var vals = {
    'val-crop-w': cropW,
    'val-crop-h': cropH,
    'val-crop-x': cropX,
    'val-crop-y': cropY
  };
  for (var k in vals) {
    var el = document.getElementById(k);
    if (el) el.textContent = vals[k];
  }
}

// ========== استخراج صوت مستقل ==========

function openAudioModal() {
  if (!currentItem) { toast('اول یه فایل باز کن'); return; }
  var modal = document.getElementById('audio-modal');
  if (!modal) return;
  document.getElementById('audio-start').value = '0';
  document.getElementById('audio-end').value = (currentMedia && currentMedia.duration ? currentMedia.duration : 0).toFixed(1);
  document.getElementById('audio-format').value = 'mp3';
  document.getElementById('audio-name').value = currentItem.title.substring(0, 60);
  document.getElementById('audio-out-dir').value = '';
  modal.classList.add('open');
}

function closeAudioModal() {
  var m = document.getElementById('audio-modal');
  if (m) m.classList.remove('open');
}

async function applyAudioExtract() {
  if (!currentItem) { toast('اول فایل باز کن'); return; }
  var start = parseFloat(document.getElementById('audio-start').value) || 0;
  var end = parseFloat(document.getElementById('audio-end').value) || 0;
  var format = document.getElementById('audio-format').value;
  var name = document.getElementById('audio-name').value.trim();
  var outDir = document.getElementById('audio-out-dir').value.trim();
  closeAudioModal();
  toast('در حال استخراج صوت...');
  addLog('شروع extract-audio: ' + name + ' (' + format + ')', 'info');
  try {
    var r = await fetchTO('/extract-audio', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        path: currentItem.path,
        start: start,
        end: end,
        format: format,
        name: name,
        out_dir: outDir
      })
    }, 600000);
    var d = await r.json();
    if (d.ok) {
      toast('✓ صوت ذخیره شد: ' + (d.size/1e6).toFixed(1) + ' MB');
      addLog('extract-audio OK: ' + d.out_path, 'info');
    } else {
      toast('خطا: ' + (d.error || '?'));
      addLog('extract-audio error: ' + (d.error || '?'), 'err');
    }
  } catch(e) {
    toast('خطا');
    addLog('extract-audio: ' + e.message, 'err');
  }
}



// ========== انتخابگر پوشه ==========

let dirBrowserState = {
  targetInput: null,
  currentPath: '',
  parentPath: null
};

function openDirBrowser(targetInputId) {
  dirBrowserState.targetInput = targetInputId;
  var modal = document.getElementById('dir-browser-modal');
  if (!modal) { toast('مودال انتخابگر پیدا نشد'); return; }
  modal.classList.add('open');
  browseDir('');
}

function closeDirBrowser() {
  var modal = document.getElementById('dir-browser-modal');
  if (modal) modal.classList.remove('open');
  dirBrowserState.targetInput = null;
}

async function browseDir(path) {
  var currentEl = document.getElementById('dir-current');
  var listEl = document.getElementById('dir-list');
  if (!listEl) return;
  listEl.innerHTML = '<div style="text-align:center;color:#888;padding:10px;">در حال خواندن...</div>';
  // اگه encode شده بود، decode کن
  try {
    if (path && (path.indexOf('%2F') >= 0 || path.indexOf('%2f') >= 0)) {
      path = decodeURIComponent(path);
    }
  } catch(e) {}
  try {
    var url = '/browse-dir' + (path ? '?path=' + encodeURIComponent(path) : '');
    var r = await fetchTO(url, {}, 6000);
    var d = await r.json();
    if (!d.ok) {
      listEl.innerHTML = '<div style="color:#b33;padding:10px;">خطا: ' + (d.error || '?') + '</div>';
      if (currentEl && d.path) currentEl.textContent = d.path;
      return;
    }
    dirBrowserState.currentPath = d.path;
    dirBrowserState.parentPath = d.parent;
    if (currentEl) currentEl.textContent = d.path + (d.writable ? '' : ' (غیرقابل‌نوشتن)');
    var html = '';
    if (d.parent) {
      html += '<div onclick="browseDir(' + JSON.stringify(d.parent).replace(/"/g, '&quot;') + ')" style="padding:8px 10px;border-bottom:1px solid #eee;cursor:pointer;color:#8a5a2b;font-weight:bold;">📁 .. (بالا)</div>';
    }
    d.dirs.forEach(function(dd) {
      var extra = '';
      if (dd.files !== undefined && dd.files >= 0) {
        extra = ' <span style="color:#888;font-size:11px;">(' + dd.files + ' فایل)</span>';
      }
      var safePath = JSON.stringify(dd.path).replace(/"/g, '&quot;');
      html += '<div onclick="browseDir(' + safePath + ')" style="padding:8px 10px;border-bottom:1px solid #eee;cursor:pointer;color:#8a5a2b;">📁 ' + dd.name + extra + '</div>';
    });
    if (!d.dirs.length && !d.files.length) {
      html += '<div style="padding:10px;color:#888;text-align:center;">این پوشه خالی است</div>';
    }
    listEl.innerHTML = html;
  } catch(e) {
    listEl.innerHTML = '<div style="color:#b33;padding:10px;">خطا: ' + e.message + '</div>';
  }
}

function dirUp() {
  if (dirBrowserState.parentPath) browseDir(dirBrowserState.parentPath);
}

function dirPick() {
  if (!dirBrowserState.targetInput) return;
  var el = document.getElementById(dirBrowserState.targetInput);
  if (el) { el.value = dirBrowserState.currentPath; toast('پوشه انتخاب شد'); }
  closeDirBrowser();
}



// ========== نام‌گذاری سریع تگ ==========



// ========== پارس زمان ==========

function parseTimeStr(s) {
  s = (s || '').trim();
  if (!s) return null;
  // قبول: "1:05", "1:05.5", "65", "65.5", "01:05", "1:5"
  if (s.indexOf(':') >= 0) {
    var parts = s.split(':');
    if (parts.length === 2) {
      var m = parseFloat(parts[0]);
      var sec = parseFloat(parts[1]);
      if (isNaN(m) || isNaN(sec)) return null;
      return m * 60 + sec;
    } else if (parts.length === 3) {
      var h = parseFloat(parts[0]);
      var m2 = parseFloat(parts[1]);
      var sec2 = parseFloat(parts[2]);
      if (isNaN(h) || isNaN(m2) || isNaN(sec2)) return null;
      return h * 3600 + m2 * 60 + sec2;
    }
    return null;
  }
  // فقط عدد
  var n = parseFloat(s);
  if (isNaN(n)) return null;
  return n;
}

function wfUpdateQuickDuration() {
  var si = document.getElementById('qname-start-input');
  var ei = document.getElementById('qname-end-input');
  var dur = document.getElementById('qname-dur');
  if (!dur) return;
  var s = parseTimeStr(si ? si.value : '');
  var e = parseTimeStr(ei ? ei.value : '');
  if (s !== null && e !== null && e > s) {
    dur.textContent = fmtTime(e - s);
    wfQuickState.start = s;
    wfQuickState.end = e;
  } else {
    dur.textContent = '—';
  }
}


function wfOpenQuickName() {
  var modal = document.getElementById('wf-quick-name-modal');
  if (!modal) { toast('مودال پیدا نشد'); return; }
  var s = wfQuickState.start;
  var e = wfQuickState.end;

  // پر کردن input های زمان
  var si = document.getElementById('qname-start-input');
  var ei = document.getElementById('qname-end-input');
  if (si) si.value = fmtTime(s);
  if (ei) ei.value = fmtTime(e);
  document.getElementById('qname-dur').textContent = fmtTime(e - s);

  var p1 = document.getElementById('qname-part1');
  var p2 = document.getElementById('qname-part2');
  var p3 = document.getElementById('qname-part3');
  if (p1) p1.value = wfLastParts.part1 || '';
  if (p2) p2.value = wfLastParts.part2 || '';
  if (p3) p3.value = wfLastParts.part3 || ('تگ ' + (wfSegs.length + 1));

  wfUpdateQuickPreview();
  modal.classList.add('open');

  // Enter listener
  [p1, p2, p3, si, ei].forEach(function(inp) {
    if (!inp) return;
    inp.onkeydown = function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveQuickName();
      }
    };
  });

  // آپدیت زنده‌ی مدت با تغییر زمان
  if (si) si.oninput = wfUpdateQuickDuration;
  if (ei) ei.oninput = wfUpdateQuickDuration;

  if (p3) setTimeout(function() { p3.focus(); p3.select(); }, 100);
}

function wfUpdateQuickPreview() {
  var p1 = (document.getElementById('qname-part1').value || '').trim();
  var p2 = (document.getElementById('qname-part2').value || '').trim();
  var p3 = (document.getElementById('qname-part3').value || '').trim();
  var parts = [];
  if (p1) parts.push(p1);
  if (p2) parts.push(p2);
  if (p3) parts.push(p3);
  var name = parts.join(' - ') || 'تگ';
  var el = document.getElementById('qname-preview');
  if (el) el.textContent = 'پیش‌نمایش: ' + name;
}

function closeQuickName(cancel) {
  var modal = document.getElementById('wf-quick-name-modal');
  if (modal) modal.classList.remove('open');
  if (cancel) {
    wfQuickState.pending = false;
    wfPendingStart = null;
    wfRenderSegs();
  }
}

function saveQuickName() {
  if (!wfQuickState.pending) return;
  var p1 = (document.getElementById('qname-part1').value || '').trim();
  var p2 = (document.getElementById('qname-part2').value || '').trim();
  var p3 = (document.getElementById('qname-part3').value || '').trim();
  if (!p3) { toast('قسمت سوم لازمه'); return; }

  // زمان‌های دستی
  var si = document.getElementById('qname-start-input');
  var ei = document.getElementById('qname-end-input');
  var s = parseTimeStr(si ? si.value : '');
  var e = parseTimeStr(ei ? ei.value : '');
  if (s === null) s = wfQuickState.start;
  if (e === null) e = wfQuickState.end;
  if (e <= s) { toast('زمان پایان باید بعد از شروع باشه'); return; }

  var parts = [];
  if (p1) parts.push(p1);
  if (p2) parts.push(p2);
  parts.push(p3);
  var fullLabel = parts.join(' - ');

  wfSegs.push({ start: s, end: e, label: fullLabel, part1: p1, part2: p2, part3: p3 });
  wfLastParts.part1 = p1;
  wfLastParts.part2 = p2;
  wfLastParts.part3 = p3;

  wfPendingStart = null;
  wfQuickState.pending = false;
  closeQuickName(false);
  wfRenderSegs();
  toast('تگ ثبت شد: ' + fullLabel + ' (' + fmtTime(s) + ' → ' + fmtTime(e) + ')');

  if (currentMedia) {
    var pauseMs = wfPauseMs;
    var countdownEl = document.getElementById('wf-countdown');
    if (!countdownEl) {
      countdownEl = document.createElement('div');
      countdownEl.id = 'wf-countdown';
      countdownEl.style.cssText = 'position:fixed;bottom:260px;right:10px;background:#4a7c59;color:#fff;padding:10px 16px;border-radius:8px;font-size:14px;z-index:999;box-shadow:0 2px 8px rgba(0,0,0,.3);display:flex;gap:10px;align-items:center;';
      document.body.appendChild(countdownEl);
    }
    var remaining = pauseMs / 1000;
    countdownEl.innerHTML = '<span id="wf-cd-text">ادامه در ' + remaining.toFixed(1) + ' ثانیه</span>' +
      '<button onclick="wfCancelPause()" style="padding:4px 10px;font-size:12px;background:#666;">توقف</button>' +
      '<button onclick="wfResumeNow()" style="padding:4px 10px;font-size:12px;background:#b8860b;">ادامه فوری</button>';
    countdownEl.style.display = 'flex';
    if (wfCountdownTimer) clearInterval(wfCountdownTimer);
    wfCountdownTimer = setInterval(function() {
      remaining -= 0.5;
      var txt = document.getElementById('wf-cd-text');
      if (txt) txt.textContent = 'ادامه در ' + Math.max(0, remaining).toFixed(1) + ' ثانیه';
      if (remaining <= 0) {
        clearInterval(wfCountdownTimer);
        wfCountdownTimer = null;
        if (countdownEl) countdownEl.style.display = 'none';
        if (currentMedia && wfMode === 'workflow') {
          currentMedia.play().catch(function(){});
        }
      }
    }, 500);
  }
}

function wfCancelPause() {
  if (wfCountdownTimer) { clearInterval(wfCountdownTimer); wfCountdownTimer = null; }
  var el = document.getElementById('wf-countdown');
  if (el) el.style.display = 'none';
  addLog('ادامه‌ی خودکار لغو شد — ویدیو متوقف', 'info');
}

function wfResumeNow() {
  if (wfCountdownTimer) { clearInterval(wfCountdownTimer); wfCountdownTimer = null; }
  var el = document.getElementById('wf-countdown');
  if (el) el.style.display = 'none';
  if (currentMedia) currentMedia.play().catch(function(){});
  addLog('ادامه‌ی فوری', 'info');
}



// ========== ساخت پوشه ==========

function openMkdirInline() {
  var el = document.getElementById('mkdir-inline');
  if (!el) { toast('مودال mkdir نیست'); return; }
  el.style.display = 'block';
  var inp = document.getElementById('mkdir-name');
  if (inp) {
    inp.value = '';
    inp.focus();
    inp.onkeydown = function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        doMkdir();
      }
    };
  }
}

function cancelMkdir() {
  var el = document.getElementById('mkdir-inline');
  if (el) el.style.display = 'none';
}

async function doMkdir() {
  var inp = document.getElementById('mkdir-name');
  if (!inp) return;
  var name = inp.value.trim();
  if (!name) { toast('اسم پوشه رو وارد کن'); return; }
  if (name.indexOf('/') >= 0 || name.startsWith('.')) {
    toast('نام نامعتبر');
    return;
  }
  try {
    var r = await fetchTO('/mkdir', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({parent: dirBrowserState.currentPath, name: name})
    }, 5000);
    var d = await r.json();
    if (d.ok) {
      toast('پوشه ساخته شد: ' + name);
      cancelMkdir();
      browseDir(dirBrowserState.currentPath);
    } else {
      toast('خطا: ' + (d.error || '?'));
      addLog('doMkdir error: ' + (d.error || '?'), 'err');
    }
  } catch(e) {
    toast('خطا');
    addLog('doMkdir: ' + e.message, 'err');
  }
}

