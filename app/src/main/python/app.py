
# ========== Chaquopy / Android ==========
try:
    from chaquopy.utils import get_android_asset_path
    from com.chaquo.python import Python
    IS_ANDROID = True
except ImportError:
    IS_ANDROID = False
    def get_android_asset_path(x):
        return x

import json, os, shutil, subprocess, sys, time, threading, signal, socket
from flask import Flask, render_template, request, jsonify, send_file, abort
from datetime import datetime

if IS_ANDROID:
    app = Flask(__name__,
                static_folder=get_android_asset_path("static"),
                template_folder=get_android_asset_path("templates"))
else:
    app = Flask(__name__)
if IS_ANDROID:
    try:
        context = Python.getInstance().getApplication()
        BASE = context.getFilesDir().getAbsolutePath()
    except Exception:
        BASE = os.path.dirname(os.path.abspath(__file__))
else:
    BASE = os.path.dirname(os.path.abspath(__file__))
CATALOG = os.path.join(BASE, 'catalog.json')
RENAMES_FILE = os.path.join(BASE, 'renames.json')
BOOKMARKS_FILE = os.path.join(BASE, 'bookmarks.json')
TAGS_FILE = os.path.join(BASE, 'tags.json')
STARRED_FILE = os.path.join(BASE, 'starred.json')

SCAN_STATE = {
    'running': False, 'last': None, 'error': None,
    'started': None, 'progress': 'در انتظار',
    'logs': [], 'process': None,
}
ITEMS = []

def log(msg):
    ts = datetime.now().strftime('%H:%M:%S')
    SCAN_STATE['logs'].append({'ts': ts, 'msg': msg})
    if len(SCAN_STATE['logs']) > 200:
        SCAN_STATE['logs'] = SCAN_STATE['logs'][-200:]
    print(f"[{ts}] {msg}", file=sys.stderr)



def backup_tags():
    """بک‌آپ خودکار tags.json قبل از هر تغییر"""
    tags_file = os.path.join(BASE, 'tags.json')
    if os.path.isfile(tags_file):
        try:
            backup = os.path.join(BASE, f'tags-backup-{int(time.time())}.json')
            shutil.copy2(tags_file, backup)
            # حذف بک‌آپ‌های قدیمی (بیشتر از ۱۰ تا)
            backups = sorted([f for f in os.listdir(BASE) if f.startswith('tags-backup-')])
            while len(backups) > 10:
                try:
                    os.remove(os.path.join(BASE, backups[0]))
                except Exception:
                    pass
                backups.pop(0)
            return True
        except Exception as e:
            log(f'backup_tags error: {e}')
            return False
    return False

def load_catalog():
    global ITEMS
    if not os.path.isfile(CATALOG):
        return False
    try:
        with open(CATALOG, encoding='utf-8') as f:
            data = json.load(f)
        ITEMS = data.get('items', [])
        starred = load_json(STARRED_FILE, {})
        tags_all = load_json(TAGS_FILE, {})
        for x in ITEMS:
            x['starred'] = starred.get(x['path'], False)
            x['tag_count'] = len(tags_all.get(x['path'], []))
        return True
    except Exception as e:
        log(f"خطا در خواندن catalog: {e}")
        return False

def load_json(path, default):
    if not os.path.isfile(path):
        return default
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return default

def save_json(path, data):
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False)
    os.replace(tmp, path)

def run_scan():
    global ITEMS
    if SCAN_STATE['running']:
        return
    SCAN_STATE['running'] = True
    SCAN_STATE['started'] = time.time()
    SCAN_STATE['error'] = None
    SCAN_STATE['progress'] = 'در حال اسکن...'
    log('شروع اسکن')
    try:
        proc = subprocess.Popen(
            [sys.executable, os.path.join(BASE, 'scan.py')],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
        )
        SCAN_STATE['process'] = proc
        try:
            out, err = proc.communicate(timeout=1800)
        except subprocess.TimeoutExpired:
            proc.kill()
            out, err = proc.communicate()
            SCAN_STATE['error'] = 'اسکن timeout شد'
            log('اسکن timeout شد — متوقف شد')
            return
        if err:
            for line in err.strip().split('\n')[-15:]:
                if line.strip():
                    log(line.strip())
        if proc.returncode == 0:
            load_catalog()
            SCAN_STATE['last'] = time.time()
            SCAN_STATE['progress'] = f'تمام شد ({len(ITEMS)} فایل)'
            log(f'اسکن کامل شد: {len(ITEMS)} فایل')
        else:
            SCAN_STATE['error'] = f"returncode={proc.returncode}"
            log(f"اسکن با خطا: returncode={proc.returncode}")
    except Exception as e:
        SCAN_STATE['error'] = str(e)
        log(f'خطا در اسکن: {e}')
    finally:
        SCAN_STATE['running'] = False
        SCAN_STATE['process'] = None

if not load_catalog():
    log('کاتالوگ نیست — اسکن خودکار')
    threading.Thread(target=run_scan, daemon=True).start()
else:
    log(f'کاتالوگ بارگذاری شد: {len(ITEMS)} فایل')

@app.route('/')
def index():
    return render_template('index.html')

@app.route('/stats')
def stats():
    sources = {}
    for x in ITEMS:
        s = x.get('source') or 'other'
        sources[s] = sources.get(s, 0) + 1
    return jsonify({
        'total': len(ITEMS),
        'audio': sum(1 for x in ITEMS if x['kind']=='audio'),
        'video': sum(1 for x in ITEMS if x['kind']=='video'),
        'size_gb': round(sum(x['size'] for x in ITEMS)/1e9, 2),
        'sources': sources,
        'scanning': SCAN_STATE['running'],
        'scan_error': SCAN_STATE['error'],
        'scan_progress': SCAN_STATE['progress'],
        'scanned_at': (load_json(CATALOG, {}) or {}).get('scanned_at'),
        'tagged_files': len(load_json(TAGS_FILE, {})),
        'starred_count': sum(1 for v in load_json(STARRED_FILE, {}).values() if v),
        'prefs': load_json(PREFS_FILE, {}),
    })

@app.route('/logs')
def logs():
    return jsonify({'logs': SCAN_STATE['logs'], 'running': SCAN_STATE['running']})

@app.route('/scan/stop', methods=['POST'])
def scan_stop():
    proc = SCAN_STATE.get('process')
    if proc and proc.poll() is None:
        try:
            proc.terminate()
            time.sleep(1)
            if proc.poll() is None:
                proc.kill()
            log('اسکن توسط کاربر متوقف شد')
            SCAN_STATE['error'] = 'توسط کاربر متوقف شد'
            return jsonify({'ok': True, 'message': 'اسکن متوقف شد'})
        except Exception as e:
            return jsonify({'ok': False, 'error': str(e)}), 500
    return jsonify({'ok': False, 'error': 'اسکن در حال اجرا نیست'})

@app.route('/search')
def search():
    q = (request.args.get('q') or '').strip().lower()
    kind = request.args.get('kind', '').strip().lower()
    source = request.args.get('source', '').strip().lower()
    results = ITEMS
    if q:
        results = [x for x in results
                   if q in x['title'].lower()
                   or q in x['folder'].lower()
                   or q in x['name'].lower()]
    if kind in ('audio', 'video'):
        results = [x for x in results if x['kind'] == kind]
    if source == 'other':
        results = [x for x in results if not x.get('source')]
    elif source == 'starred':
        results = [x for x in results if x.get('starred')]
    elif source:
        results = [x for x in results if x.get('source') == source]
    out = results[:500]
    # tag_count و starred رو از فایل‌های جداگانه بخون
    tags_data = load_json(TAGS_FILE, {})
    starred_data = load_json(STARRED_FILE, {})
    for x in out:
        x["tag_count"] = len(tags_data.get(x["path"], []))
        x["starred"] = starred_data.get(x["path"], False)
    return jsonify({'count': len(out), 'total_matched': len(results), 'items': out})

@app.route('/rescan', methods=['POST'])
def rescan():
    if SCAN_STATE['running']:
        return jsonify({'ok': False, 'error': 'اسکن در حال اجراست'})
    threading.Thread(target=run_scan, daemon=True).start()
    return jsonify({'ok': True})

@app.route('/rename', methods=['POST'])
def rename():
    data = request.get_json(force=True)
    path = (data.get('path') or '').strip()
    title = data.get('title', '').strip()
    if not path:
        return jsonify({'ok': False, 'error': 'مسیر لازم است'}), 400
    renames = load_json(RENAMES_FILE, {})
    if title:
        renames[path] = title
    else:
        renames.pop(path, None)
    save_json(RENAMES_FILE, renames)
    for x in ITEMS:
        if x['path'] == path:
            if title:
                x['title'] = title
                x['title_source'] = 'manual'
            else:
                x['title_source'] = 'filename'
                x['title'] = os.path.splitext(x['name'])[0]
            break
    return jsonify({'ok': True})

@app.route('/bookmarks', methods=['GET', 'POST'])
def bookmarks():
    if request.method == 'GET':
        return jsonify(load_json(BOOKMARKS_FILE, {}))
    data = request.get_json(force=True)
    path = (data.get('path') or '').strip()
    if not path:
        return jsonify({'ok': False, 'error': 'مسیر لازم'}), 400
    bms = load_json(BOOKMARKS_FILE, {})
    bms.setdefault(path, [])
    bms[path].append({
        'id': data.get('id') or str(int(time.time() * 1000)),
        'label': data.get('label', ''),
        'start': float(data.get('start', 0)),
        'end': float(data.get('end', 0)),
        'created': time.time(),
    })
    save_json(BOOKMARKS_FILE, bms)
    return jsonify({'ok': True, 'bookmarks': bms[path]})

@app.route('/bookmarks/delete', methods=['POST'])
def bookmark_delete():
    data = request.get_json(force=True)
    path = data.get('path', '')
    bid = data.get('id', '')
    bms = load_json(BOOKMARKS_FILE, {})
    if path in bms:
        bms[path] = [b for b in bms[path] if b['id'] != bid]
        save_json(BOOKMARKS_FILE, bms)
    return jsonify({'ok': True})


@app.route('/tags', methods=['GET', 'POST'])
def tags():
    if request.method == 'GET':
        return jsonify(load_json(TAGS_FILE, {}))
    data = request.get_json(force=True)
    path = (data.get('path') or '').strip()
    if not path:
        return jsonify({'ok': False, 'error': 'مسیر لازم'}), 400
    backup_tags()
    tags = load_json(TAGS_FILE, {})
    tags.setdefault(path, [])
    tag_id = data.get('id') or str(int(time.time() * 1000))
    tag = {
        'id': tag_id,
        'label': data.get('label', ''),
        'start': float(data.get('start', 0)),
        'end': float(data.get('end', 0)),
        'color': data.get('color', '#8a5a2b'),
        'created': time.time(),
    }
    if data.get('edit'):
        # ویرایش تگ موجود
        tags[path] = [t if t['id'] != tag_id else tag for t in tags[path]]
    else:
        tags[path].append(tag)
    save_json(TAGS_FILE, tags)
    return jsonify({'ok': True, 'tags': tags[path], 'tag': tag})

@app.route('/tags/delete', methods=['POST'])
def tag_delete():
    data = request.get_json(force=True)
    path = data.get('path', '')
    tid = data.get('id', '')
    backup_tags()
    tags = load_json(TAGS_FILE, {})
    if path in tags:
        tags[path] = [t for t in tags[path] if t['id'] != tid]
        save_json(TAGS_FILE, tags)
    return jsonify({'ok': True})

@app.route('/tags/all', methods=['GET'])
def tags_all():
    """همه‌ی تگ‌های یکسان در کل کتابخانه"""
    tags = load_json(TAGS_FILE, {})
    labels = {}
    for path, arr in tags.items():
        for t in arr:
            lbl = t.get('label', '').strip()
            if lbl:
                labels[lbl] = labels.get(lbl, 0) + 1
    return jsonify(labels)

@app.route('/star', methods=['POST'])
def star():
    data = request.get_json(force=True)
    path = (data.get('path') or '').strip()
    if not path:
        return jsonify({'ok': False, 'error': 'مسیر لازم'}), 400
    starred = load_json(STARRED_FILE, {})
    starred[path] = not starred.get(path, False)
    save_json(STARRED_FILE, starred)
    # اعمال فوری روی حافظه
    for x in ITEMS:
        if x['path'] == path:
            x['starred'] = starred[path]
            break
    return jsonify({'ok': True, 'starred': starred[path]})

@app.route('/starred', methods=['GET'])
def starred():
    return jsonify(load_json(STARRED_FILE, {}))

@app.route('/extract', methods=['POST'])
def extract():
    """برش ویدیو بر اساس تگ — با ffmpeg"""
    data = request.get_json(force=True)
    path = (data.get('path') or '').strip()
    tag_id = data.get('tag_id', '').strip()
    if not path or not tag_id:
        return jsonify({'ok': False, 'error': 'path و tag_id لازم'}), 400
    tags = load_json(TAGS_FILE, {})
    tag = None
    for t in tags.get(path, []):
        if t['id'] == tag_id:
            tag = t
            break
    if not tag:
        return jsonify({'ok': False, 'error': 'تگ پیدا نشد'}), 404
    if not os.path.isfile(path):
        return jsonify({'ok': False, 'error': 'فایل اصلی نیست'}), 404

    # نام خروجی
    src_dir = os.path.dirname(path)
    src_name = os.path.splitext(os.path.basename(path))[0]
    out_dir = os.path.join(src_dir, 'Taged_Cuts')
    os.makedirs(out_dir, exist_ok=True)
    safe_label = ''.join(c if c.isalnum() or c in '._- ' else '_' for c in tag['label'])[:60].strip() or 'tag'
    ext = os.path.splitext(path)[1]
    out_name = f'{src_name}__{safe_label}{ext}'
    out_path = os.path.join(out_dir, out_name)
    # اگه هست، شماره اضافه
    if os.path.exists(out_path):
        i = 1
        base, e = os.path.splitext(out_path)
        while os.path.exists(f'{base}_{i}{e}'):
            i += 1
        out_path = f'{base}_{i}{e}'

    if not shutil.which('ffmpeg'):
        return jsonify({'ok': False, 'error': 'ffmpeg نصب نیست — pkg install ffmpeg'}), 500

    # برش با ffmpeg: از start به مدت (end-start)، بدون re-encode (سریع)
    start = tag['start']
    dur = max(0, tag['end'] - tag['start'])
    if dur < 0.5:
        return jsonify({'ok': False, 'error': 'مدت خیلی کوتاه'}), 400

    log(f'extract: {path} [{start:.1f} → {tag["end"]:.1f}] → {out_path}')
    try:
        r = subprocess.run(
            ['ffmpeg', '-y', '-ss', f'{start:.3f}', '-i', path,
             '-t', f'{dur:.3f}', '-c', 'copy', '-avoid_negative_ts', 'make_zero',
             out_path],
            capture_output=True, text=True, timeout=600
        )
        if r.returncode != 0:
            log('ffmpeg error: ' + r.stderr[-300:])
            return jsonify({'ok': False, 'error': 'ffmpeg خطا: ' + r.stderr[-200:]}), 500
        size = os.path.getsize(out_path)
        log(f'extract OK: {out_path} ({size/1e6:.1f} MB)')
        return jsonify({'ok': True, 'out_path': out_path, 'size': size})
    except subprocess.TimeoutExpired:
        return jsonify({'ok': False, 'error': 'timeout'}), 500
    except Exception as e:
        return jsonify({'ok': False, 'error': str(e)}), 500


@app.route('/extract/batch', methods=['POST'])
def extract_batch():
    data = request.get_json(force=True)
    path = (data.get('path') or '').strip()
    metadata = (data.get('metadata') or '').strip()
    if not path:
        return jsonify({'ok': False, 'error': 'path لازم'}), 400
    if not os.path.isfile(path):
        return jsonify({'ok': False, 'error': 'فایل اصلی نیست'}), 404

    tags = load_json(TAGS_FILE, {}).get(path, [])
    if not tags:
        return jsonify({'ok': False, 'error': 'هیچ تگی نیست'}), 400

    tags_sorted = sorted(tags, key=lambda t: t['start'])
    if not shutil.which('ffmpeg'):
        return jsonify({'ok': False, 'error': 'ffmpeg نصب نیست'}), 500

    src_dir = os.path.dirname(path)
    out_dir = os.path.join(src_dir, 'Extracted')
    os.makedirs(out_dir, exist_ok=True)
    ext = os.path.splitext(path)[1]

    results = []
    for i, tag in enumerate(tags_sorted, 1):
        safe_label = ''.join(c if c.isalnum() or c in '._- ' else '_' for c in tag['label'])[:60].strip() or f'tag_{i}'
        out_name = f'{i:02d}_{safe_label}{ext}'
        out_path = os.path.join(out_dir, out_name)
        if os.path.exists(out_path):
            base, e = os.path.splitext(out_path)
            j = 1
            while os.path.exists(f'{base}_{j}{e}'):
                j += 1
            out_path = f'{base}_{j}{e}'

        start = tag['start']
        dur = max(0, tag['end'] - tag['start'])
        if dur < 0.5:
            results.append({'tag': tag['label'], 'ok': False, 'error': 'کوتاه'})
            continue

        log(f'batch {i}/{len(tags_sorted)}: {tag["label"]}')
        try:
            cmd = ['ffmpeg', '-y', '-ss', f'{start:.3f}', '-i', path,
                   '-t', f'{dur:.3f}', '-c', 'copy', '-avoid_negative_ts', 'make_zero']
            if metadata:
                cmd += ['-metadata', f'album={metadata}']
            cmd += ['-metadata', f'title={tag["label"]}']
            cmd += ['-metadata', f'track={i}/{len(tags_sorted)}']
            cmd += [out_path]
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
            if r.returncode == 0 and os.path.isfile(out_path):
                size = os.path.getsize(out_path)
                results.append({'tag': tag['label'], 'ok': True, 'out_path': out_path, 'size': size})
            else:
                results.append({'tag': tag['label'], 'ok': False, 'error': r.stderr[-200:]})
        except Exception as e:
            results.append({'tag': tag['label'], 'ok': False, 'error': str(e)})

    ok_count = sum(1 for r in results if r['ok'])
    return jsonify({'ok': True, 'extracted': ok_count, 'total': len(results),
                    'results': results, 'out_dir': out_dir, 'metadata': metadata})


@app.route('/tags/batch', methods=['POST'])
def tags_batch_save():
    backup_tags()
    data = request.get_json(force=True)
    path = (data.get('path') or '').strip()
    tags_list = data.get('tags', [])
    if not path:
        return jsonify({'ok': False, 'error': 'path لازم'}), 400
    tags = load_json(TAGS_FILE, {})
    tags[path] = []
    for i, t in enumerate(tags_list):
        tags[path].append({
            'id': t.get('id') or str(int(time.time() * 1000)) + str(i),
            'label': t.get('label', f'تگ {i+1}'),
            'start': float(t.get('start', 0)),
            'end': float(t.get('end', 0)),
            'color': t.get('color', '#8a5a2b'),
            'created': time.time(),
        })
    save_json(TAGS_FILE, tags)
    for x in ITEMS:
        if x['path'] == path:
            x['tag_count'] = len(tags[path])
            break
    return jsonify({'ok': True, 'tags': tags[path]})

@app.route('/media')
def media():
    p = request.args.get('path', '')
    if not p:
        abort(400, description='no path')

    norm = os.path.abspath(p)
    real = os.path.realpath(p)

    # همه‌ی مسیرهای ممکن حافظه‌ی اندروید
    allowed_prefixes = (
        '/storage/',       # emulated + SD card
        '/sdcard/',
        '/mnt/runtime/',   # mount runtime
        '/mnt/user/',      # user mount
        '/mnt/media_rw/',  # raw media mount (SD)
    )

    def is_allowed(path):
        return any(path.startswith(pref) for pref in allowed_prefixes)

    for c in (p, norm, real):
        if is_allowed(c) and os.path.isfile(c):
            log('media 200: ' + c[:150])
            return send_file(c, conditional=True)

    log('media 403/404: p=' + p[:150] + ' | real=' + real[:150])
    if any(is_allowed(c) for c in (p, norm, real)):
        abort(404, description='file not found: ' + real)
    abort(403, description='path not allowed: ' + real)

@app.route('/test-video')
def test_video():
    return render_template('test_video.html')

@app.route('/wf-debug')
def wf_debug():
    return render_template('wf-debug.html')



# ========== ویرایش ویدیو (فیلترها) ==========

VIDEO_FILTERS_FILE = os.path.join(BASE, 'video_filters.json')
PREFS_FILE = os.path.join(BASE, 'prefs.json')

@app.route('/prefs', methods=['GET', 'POST'])
def prefs():
    if request.method == 'GET':
        return jsonify(load_json(PREFS_FILE, {'save_dir': '', 'ask_dir': True}))
    data = request.get_json(force=True)
    save_json(PREFS_FILE, data)
    return jsonify({'ok': True})

@app.route('/filters/<path:filename>', methods=['POST'])
def save_video_filters(filename):
    """ذخیره‌ی فیلترهای ویرایشی برای یه ویدیو"""
    data = request.get_json(force=True)
    filters = load_json(VIDEO_FILTERS_FILE, {})
    filters[filename] = data
    save_json(VIDEO_FILTERS_FILE, filters)
    return jsonify({'ok': True})

@app.route('/filters/<path:filename>', methods=['GET'])
def get_video_filters(filename):
    filters = load_json(VIDEO_FILTERS_FILE, {})
    return jsonify(filters.get(filename, {}))

@app.route('/edit', methods=['POST'])
def edit_video():
    """برش + فیلتر + چرخش آزاد + تغییر اندازه + برش ابعاد با ffmpeg"""
    data = request.get_json(force=True)
    src_path = data.get('path', '').strip()
    if not src_path or not os.path.isfile(src_path):
        return jsonify({'ok': False, 'error': 'فایل نیست'}), 404
    if not shutil.which('ffmpeg'):
        return jsonify({'ok': False, 'error': 'ffmpeg نصب نیست'}), 500

    out_dir = data.get('out_dir', '').strip()
    if not out_dir:
        out_dir = os.path.join(os.path.dirname(src_path), 'Edited')
    os.makedirs(out_dir, exist_ok=True)

    start = float(data.get('start', 0))
    end = float(data.get('end', 0))
    duration = data.get('duration', 0)
    if duration:
        duration = float(duration)
    elif end > start:
        duration = end - start
    else:
        duration = 0

    # چرخش آزاد (0 تا 360)
    rotate = float(data.get('rotate', 0))  # درجه
    # تغییر اندازه
    scale_w = data.get('scale_w', 0)
    scale_h = data.get('scale_h', 0)
    # برش ابعاد (crop)
    crop_x = data.get('crop_x', 0)
    crop_y = data.get('crop_y', 0)
    crop_w = data.get('crop_w', 0)
    crop_h = data.get('crop_h', 0)
    # رنگ
    brightness = float(data.get('brightness', 0))
    contrast = float(data.get('contrast', 0))
    saturation = float(data.get('saturation', 0))
    label = data.get('label', 'edited')

    vf_parts = []

    # ۱. برش ابعاد (اولین کار — چون قبل از تغییر اندازه)
    if crop_w and crop_h:
        cx = int(crop_x) if crop_x else 0
        cy = int(crop_y) if crop_y else 0
        vf_parts.append(f'crop={int(crop_w)}:{int(crop_h)}:{cx}:{cy}')

    # ۲. چرخش آزاد — با rotate filter
    if rotate and abs(rotate) > 0.1:
        rad = rotate * 3.141592653589793 / 180.0
        # rotate: angle=رادیان، output از bounding box استفاده کن
        vf_parts.append(f'rotate={rad:.6f}:ow=rotw({rad:.6f}):oh=roth({rad:.6f}):c=black@0')

    # ۳. تغییر اندازه
    if scale_w or scale_h:
        if scale_w and not scale_h:
            vf_parts.append(f'scale={int(scale_w)}:-2')
        elif scale_h and not scale_w:
            vf_parts.append(f'scale=-2:{int(scale_h)}')
        else:
            vf_parts.append(f'scale={int(scale_w)}:{int(scale_h)}:force_original_aspect_ratio=decrease')

    # ۴. رنگ
    if brightness:
        vf_parts.append(f'eq=brightness={brightness:.2f}')
    if contrast:
        vf_parts.append(f'eq=contrast={1+contrast:.2f}')
    if saturation:
        vf_parts.append(f'eq=saturation={1+saturation:.2f}')

    src_name = os.path.splitext(os.path.basename(src_path))[0]
    ext = os.path.splitext(src_path)[1]
    safe_label = ''.join(c if c.isalnum() or c in '._- ' else '_' for c in label)[:60].strip() or 'edited'
    out_name = f'{src_name}__{safe_label}{ext}'
    out_path = os.path.join(out_dir, out_name)
    if os.path.exists(out_path):
        base, e = os.path.splitext(out_path)
        i = 1
        while os.path.exists(f'{base}_{i}{e}'):
            i += 1
        out_path = f'{base}_{i}{e}'

    cmd = ['ffmpeg', '-y']
    if start > 0:
        cmd += ['-ss', f'{start:.3f}']
    cmd += ['-i', src_path]
    if duration > 0:
        cmd += ['-t', f'{duration:.3f}']
    if vf_parts:
        cmd += ['-vf', ','.join(vf_parts)]
        cmd += ['-c:a', 'aac']  # اگه فیلتر باشه صدا هم encode
    else:
        cmd += ['-c:a', 'copy']
    cmd += [out_path]

    log(f'edit: {os.path.basename(src_path)} → {os.path.basename(out_path)}')
    log(f'  rotate={rotate}°, crop={crop_w}x{crop_h}@{crop_x},{crop_y}, scale={scale_w}x{scale_h}')
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
        if r.returncode != 0:
            log('edit error: ' + r.stderr[-300:])
            return jsonify({'ok': False, 'error': 'ffmpeg: ' + r.stderr[-200:]}), 500
        size = os.path.getsize(out_path)
        log(f'edit OK: {out_path} ({size/1e6:.1f} MB)')
        return jsonify({'ok': True, 'out_path': out_path, 'size': size, 'out_dir': out_dir})
    except Exception as e:
        return jsonify({'ok': False, 'error': str(e)}), 500

@app.route('/extract/with-dir', methods=['POST'])
def extract_with_dir():
    """استخراج دسته‌ای + انتخاب پوشه + صوت اختیاری در پوشه‌ی متادیتا"""
    data = request.get_json(force=True)
    path = (data.get('path') or '').strip()
    metadata = (data.get('metadata') or '').strip()
    out_dir = (data.get('out_dir') or '').strip()
    tags_list = data.get('tags', [])
    extract_audio = bool(data.get('extract_audio', False))
    audio_format = data.get('audio_format', 'mp3') or 'mp3'
    audio_name_mode = data.get('audio_name_mode', 'label')

    if not path:
        return jsonify({'ok': False, 'error': 'path لازم'}), 400
    if not os.path.isfile(path):
        return jsonify({'ok': False, 'error': 'فایل اصلی نیست'}), 404
    if not tags_list:
        tags_list = load_json(TAGS_FILE, {}).get(path, [])
    if not tags_list:
        return jsonify({'ok': False, 'error': 'هیچ تگی نیست'}), 400
    if not out_dir:
        out_dir = os.path.join(os.path.dirname(path), 'Extracted')
    os.makedirs(out_dir, exist_ok=True)

    if not shutil.which('ffmpeg'):
        return jsonify({'ok': False, 'error': 'ffmpeg نصب نیست'}), 500

    audio_dir = None
    if extract_audio:
        if metadata:
            safe_meta = ''.join(c if c.isalnum() or c in '._- ' else '_' for c in metadata)[:60].strip()
            audio_folder = safe_meta or 'Audio'
        else:
            audio_folder = 'Audio'
        audio_dir = os.path.join(out_dir, audio_folder)
        os.makedirs(audio_dir, exist_ok=True)

    tags_sorted = sorted(tags_list, key=lambda t: t['start'])
    ext = os.path.splitext(path)[1]
    src_name = os.path.splitext(os.path.basename(path))[0]
    results = []

    for i, tag in enumerate(tags_sorted, 1):
        safe_label = ''.join(c if c.isalnum() or c in '._- ' else '_' for c in tag['label'])[:60].strip() or f'tag_{i}'
        base_name = f'{i:02d}_{safe_label}'
        start = tag['start']
        end = tag['end']
        dur = max(0, end - start)
        if dur < 0.5:
            results.append({'tag': tag['label'], 'ok': False, 'error': 'کوتاه'})
            continue

        out_path = os.path.join(out_dir, base_name + ext)
        if os.path.exists(out_path):
            base, e = os.path.splitext(out_path)
            j = 1
            while os.path.exists(f'{base}_{j}{e}'):
                j += 1
            out_path = f'{base}_{j}{e}'

        log(f'video {i}/{len(tags_sorted)}: {tag["label"]}')
        try:
            cmd = ['ffmpeg', '-y', '-ss', f'{start:.3f}', '-i', path,
                   '-t', f'{dur:.3f}', '-c', 'copy', '-avoid_negative_ts', 'make_zero']
            if metadata:
                cmd += ['-metadata', f'album={metadata}']
            cmd += ['-metadata', f'title={tag["label"]}']
            cmd += ['-metadata', f'track={i}/{len(tags_sorted)}']
            cmd += [out_path]
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
            if r.returncode == 0 and os.path.isfile(out_path):
                size = os.path.getsize(out_path)
                results.append({'tag': tag['label'], 'ok': True, 'out_path': out_path, 'size': size, 'kind': 'video'})
            else:
                results.append({'tag': tag['label'], 'ok': False, 'error': r.stderr[-200:]})
        except Exception as e:
            results.append({'tag': tag['label'], 'ok': False, 'error': str(e)})

        if extract_audio:
            if audio_format == 'mp3':
                audio_ext = '.mp3'
                codec = ['-c:a', 'libmp3lame', '-b:a', '192k']
            elif audio_format == 'm4a':
                audio_ext = '.m4a'
                codec = ['-c:a', 'aac', '-b:a', '192k']
            elif audio_format == 'wav':
                audio_ext = '.wav'
                codec = ['-c:a', 'pcm_s16le']
            else:
                audio_ext = '.mp3'
                codec = ['-c:a', 'libmp3lame', '-b:a', '192k']

            if audio_name_mode == 'auto':
                start_mm = int(start // 60)
                start_ss = int(start % 60)
                end_mm = int(end // 60)
                end_ss = int(end % 60)
                audio_base = f'{src_name} - قسمت {i} ({start_mm}:{start_ss:02d} تا {end_mm}:{end_ss:02d})'
            else:
                audio_base = f'{i:02d}_{safe_label}'

            safe_audio = ''.join(c if c.isalnum() or c in '._- ()' else '_' for c in audio_base)[:120].strip() or f'audio_{i}'
            out_audio = os.path.join(audio_dir, safe_audio + audio_ext)
            if os.path.exists(out_audio):
                base, e = os.path.splitext(out_audio)
                j = 1
                while os.path.exists(f'{base}_{j}{e}'):
                    j += 1
                out_audio = f'{base}_{j}{e}'

            log(f'audio {i}/{len(tags_sorted)}: {tag["label"]}')
            try:
                cmd = ['ffmpeg', '-y', '-ss', f'{start:.3f}', '-i', path,
                       '-t', f'{dur:.3f}', '-vn'] + codec + ['-avoid_negative_ts', 'make_zero']
                if metadata:
                    cmd += ['-metadata', f'album={metadata}']
                cmd += ['-metadata', f'title={tag["label"]}']
                cmd += ['-metadata', f'track={i}/{len(tags_sorted)}']
                cmd += [out_audio]
                r = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
                if r.returncode == 0 and os.path.isfile(out_audio):
                    asize = os.path.getsize(out_audio)
                    results.append({'tag': tag['label'], 'ok': True, 'audio_path': out_audio, 'audio_size': asize, 'kind': 'audio'})
                else:
                    results.append({'tag': tag['label'], 'ok': False, 'audio_error': r.stderr[-200:]})
            except Exception as e:
                results.append({'tag': tag['label'], 'ok': False, 'audio_error': str(e)})

    ok_count = sum(1 for r in results if r.get('ok'))
    return jsonify({
        'ok': True, 'extracted': ok_count, 'total': len(results),
        'results': results, 'out_dir': out_dir, 'audio_dir': audio_dir,
        'metadata': metadata, 'extract_audio': extract_audio,
    })

@app.route('/extract-audio', methods=['POST'])
def extract_audio_only():
    data = request.get_json(force=True)
    path = (data.get('path') or '').strip()
    if not path or not os.path.isfile(path):
        return jsonify({'ok': False, 'error': 'فایل نیست'}), 404
    if not shutil.which('ffmpeg'):
        return jsonify({'ok': False, 'error': 'ffmpeg نصب نیست'}), 500

    start = float(data.get('start', 0))
    end = float(data.get('end', 0))
    duration = data.get('duration', 0)
    if duration:
        duration = float(duration)
    elif end > start:
        duration = end - start
    else:
        duration = 0

    fmt = data.get('format', 'mp3') or 'mp3'
    out_dir = data.get('out_dir', '').strip()
    name_override = (data.get('name') or '').strip()

    if not out_dir:
        out_dir = os.path.join(os.path.dirname(path), 'Audio')
    os.makedirs(out_dir, exist_ok=True)

    if fmt == 'mp3':
        ext = '.mp3'
        codec = ['-c:a', 'libmp3lame', '-b:a', '192k']
    elif fmt == 'm4a':
        ext = '.m4a'
        codec = ['-c:a', 'aac', '-b:a', '192k']
    elif fmt == 'wav':
        ext = '.wav'
        codec = ['-c:a', 'pcm_s16le']
    else:
        ext = '.mp3'
        codec = ['-c:a', 'libmp3lame', '-b:a', '192k']

    src_name = os.path.splitext(os.path.basename(path))[0]
    base = name_override or src_name
    safe = ''.join(c if c.isalnum() or c in '._- ' else '_' for c in base)[:80].strip() or 'audio'
    out_path = os.path.join(out_dir, safe + ext)
    if os.path.exists(out_path):
        b, e = os.path.splitext(out_path)
        i = 1
        while os.path.exists(f'{b}_{i}{e}'):
            i += 1
        out_path = f'{b}_{i}{e}'

    cmd = ['ffmpeg', '-y']
    if start > 0:
        cmd += ['-ss', f'{start:.3f}']
    cmd += ['-i', path]
    if duration > 0:
        cmd += ['-t', f'{duration:.3f}']
    cmd += ['-vn'] + codec + ['-avoid_negative_ts', 'make_zero', out_path]

    log(f'extract-audio: {os.path.basename(path)} → {os.path.basename(out_path)}')
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
        if r.returncode != 0:
            log('extract-audio error: ' + r.stderr[-300:])
            return jsonify({'ok': False, 'error': 'ffmpeg: ' + r.stderr[-200:]}), 500
        size = os.path.getsize(out_path)
        log(f'extract-audio OK: {out_path} ({size/1e6:.1f} MB)')
        return jsonify({'ok': True, 'out_path': out_path, 'size': size, 'out_dir': out_dir})
    except Exception as e:
        return jsonify({'ok': False, 'error': str(e)}), 500



@app.route('/browse-dir', methods=['GET'])
def browse_dir():
    p = request.args.get('path', '').strip()
    if not p:
        for start in ['/storage/emulated/0', '/sdcard', os.path.expanduser('~/storage/shared')]:
            if os.path.isdir(start):
                p = start
                break
    if not p or not os.path.isdir(p):
        return jsonify({'ok': False, 'error': 'پوشه نیست'}), 404
    real = os.path.realpath(p)
    allowed = ('/storage/', '/sdcard/', '/mnt/', '/data/data/com.termux/files/home/')
    if not any(real.startswith(x) for x in allowed):
        return jsonify({'ok': False, 'error': 'دسترسی ندارید'}), 403
    dirs = []
    files = []
    try:
        for entry in os.listdir(p):
            full = os.path.join(p, entry)
            try:
                if os.path.isdir(full):
                    dirs.append({'name': entry, 'path': full})
                elif os.path.isfile(full):
                    size = os.path.getsize(full)
                    files.append({'name': entry, 'size': size})
            except (OSError, PermissionError):
                continue
    except PermissionError:
        return jsonify({'ok': False, 'error': 'دسترسی ندارید'}), 403
    dirs.sort(key=lambda x: x['name'].lower())
    files.sort(key=lambda x: x['name'].lower())
    parent = os.path.dirname(p)
    return jsonify({
        'ok': True,
        'path': p,
        'parent': parent if parent != p else None,
        'dirs': dirs[:100],
        'files': files[:50],
    })



@app.route('/mkdir', methods=['POST'])
def mkdir_endpoint():
    data = request.get_json(force=True)
    parent = (data.get('parent') or '').strip()
    name = (data.get('name') or '').strip()
    if not parent or not name:
        return jsonify({'ok': False, 'error': 'parent و name لازم'}), 400
    if '/' in name or name.startswith('.'):
        return jsonify({'ok': False, 'error': 'نام پوشه نامعتبر'}), 400
    if not os.path.isdir(parent):
        return jsonify({'ok': False, 'error': 'پوشه‌ی والد نیست'}), 404
    full = os.path.join(parent, name)
    if os.path.exists(full):
        return jsonify({'ok': False, 'error': 'این پوشه از قبل هست', 'path': full}), 409
    try:
        os.makedirs(full, exist_ok=True)
        log(f'mkdir: {full}')
        return jsonify({'ok': True, 'path': full, 'name': name})
    except Exception as e:
        return jsonify({'ok': False, 'error': str(e)}), 500



@app.route('/tags/export', methods=['GET'])
def tags_export():
    """خروجی JSON همه‌ی تگ‌ها"""
    tags = load_json(TAGS_FILE, {})
    backups = sorted([f for f in os.listdir(BASE) if f.startswith('tags-backup-')])
    return jsonify({
        'ok': True,
        'tags': tags,
        'exported_at': time.strftime('%Y-%m-%d %H:%M:%S'),
        'backups_count': len(backups),
        'backups': backups[-5:],
    })


@app.route('/tags/import', methods=['POST'])
def tags_import():
    """ورود تگ‌ها از JSON"""
    backup_tags()
    data = request.get_json(force=True)
    tags = data.get('tags', {})
    if not isinstance(tags, dict):
        return jsonify({'ok': False, 'error': 'فرمت نامعتبر'}), 400
    save_json(TAGS_FILE, tags)
    log(f'tags imported: {len(tags)} files')
    return jsonify({'ok': True, 'files': len(tags)})


@app.route('/tags/backups', methods=['GET'])
def tags_backups():
    """لیست بک‌آپ‌های موجود"""
    backups = []
    for f in sorted(os.listdir(BASE)):
        if f.startswith('tags-backup-') and f.endswith('.json'):
            full = os.path.join(BASE, f)
            try:
                data = json.load(open(full, encoding='utf-8'))
                count = len(data)
            except Exception:
                count = 0
            backups.append({
                'name': f,
                'size': os.path.getsize(full),
                'files': count,
                'timestamp': int(f.replace('tags-backup-', '').replace('.json', '') or 0),
            })
    backups.sort(key=lambda x: -x['timestamp'])
    return jsonify({'ok': True, 'backups': backups})


@app.route('/tags/restore', methods=['POST'])
def tags_restore():
    """بازیابی از بک‌آپ"""
    data = request.get_json(force=True)
    name = data.get('name', '').strip()
    if not name or not name.startswith('tags-backup-'):
        return jsonify({'ok': False, 'error': 'نام بک‌آپ نامعتبر'}), 400
    full = os.path.join(BASE, name)
    if not os.path.isfile(full):
        return jsonify({'ok': False, 'error': 'بک‌آپ پیدا نشد'}), 404
    backup_tags()
    shutil.copy2(full, os.path.join(BASE, 'tags.json'))
    log(f'tags restored from: {name}')
    return jsonify({'ok': True})


@app.route('/extract/resume', methods=['POST'])
def extract_resume():
    """ادامه‌ی برش از جایی که قطع شد"""
    data = request.get_json(force=True)
    path = (data.get('path') or '').strip()
    out_dir = (data.get('out_dir') or '').strip()
    metadata = (data.get('metadata') or '').strip()
    if not path or not os.path.isfile(path):
        return jsonify({'ok': False, 'error': 'فایل اصلی نیست'}), 404
    if not shutil.which('ffmpeg'):
        return jsonify({'ok': False, 'error': 'ffmpeg نصب نیست'}), 500

    tags_data = load_json(TAGS_FILE, {}).get(path, [])
    if not tags_data:
        return jsonify({'ok': False, 'error': 'هیچ تگی نیست'}), 400

    if not out_dir:
        out_dir = os.path.join(os.path.dirname(path), 'Extracted')
    os.makedirs(out_dir, exist_ok=True)

    tags_sorted = sorted(tags_data, key=lambda t: t['start'])
    ext = os.path.splitext(path)[1]
    src_name = os.path.splitext(os.path.basename(path))[0]
    total = len(tags_sorted)
    missing = []
    for i, tag in enumerate(tags_sorted, 1):
        safe_label = ''.join(c if c.isalnum() or c in '._- ' else '_' for c in tag['label'])[:60].strip() or f'tag_{i}'
        out_name = f'{i:02d}_{safe_label}{ext}'
        out_path = os.path.join(out_dir, out_name)
        if not os.path.isfile(out_path):
            missing.append((i, tag, out_name, out_path))

    if not missing:
        return jsonify({'ok': True, 'extracted': 0, 'total': 0, 'message': 'همه بریده شدن'})

    ok = 0
    failed = []
    for i, tag, out_name, out_path in missing:
        start = tag['start']
        end = tag['end']
        dur = max(0, end - start)
        if dur < 0.5:
            continue
        cmd = ['ffmpeg', '-y', '-ss', f'{start:.3f}', '-i', path,
               '-t', f'{dur:.3f}', '-c', 'copy', '-avoid_negative_ts', 'make_zero']
        if metadata:
            cmd += ['-metadata', f'album={metadata}']
        cmd += ['-metadata', f'title={tag["label"]}']
        cmd += ['-metadata', f'track={i}/{total}']
        cmd += [out_path]
        try:
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
            if r.returncode == 0 and os.path.isfile(out_path):
                ok += 1
            else:
                failed.append(f'#{i}: {tag["label"][:40]}')
        except Exception as e:
            failed.append(f'#{i}: {e}')

    return jsonify({
        'ok': True, 'extracted': ok, 'total': len(missing),
        'remaining': len(missing) - ok, 'failed': failed[:10],
        'out_dir': out_dir,
    })

@app.route('/shutdown', methods=['POST'])
def shutdown():
    def kill():
        time.sleep(0.5)
        os.kill(os.getpid(), signal.SIGTERM)
    threading.Thread(target=kill, daemon=True).start()
    return jsonify({'ok': True, 'message': 'سرور خاموش می‌شه'})

def find_free_port(start=5000, end=5100):
    for port in range(start, end):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                s.bind(('0.0.0.0', port))
                return port
        except OSError:
            continue
    return None



def start_server():
    app.run(host='0.0.0.0', port=5000, debug=False, use_reloader=False)


def get_local_ip():
    import socket
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('8.8.8.8', 80))
        ip = s.getsockname()[0]
    except Exception:
        ip = '127.0.0.1'
    finally:
        s.close()
    return ip


if __name__ == '__main__':
    if IS_ANDROID:
        print(f"سرور لوکال: http://127.0.0.1:5000")
        print(f"IP شبکه: http://{get_local_ip()}:5000")
        start_server()
        import sys as _s; _s.exit(0)
    port = find_free_port(5000, 5100)
    if port is None:
        print("✗ پورت آزاد پیدا نشد", file=sys.stderr)
        sys.exit(1)
    with open(os.path.join(BASE, '.port'), 'w') as f:
        f.write(str(port))
    print("", file=sys.stderr)
    print("================================================", file=sys.stderr)
    print(f"  سرور آماده:  http://127.0.0.1:{port}", file=sys.stderr)
    print("================================================", file=sys.stderr)
    app.run(host='0.0.0.0', port=port, debug=False)
