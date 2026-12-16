import os, json, sys, subprocess, re
from datetime import datetime

AUDIO_EXT = {'.mp3','.m4a','.wav','.ogg','.flac','.opus','.aac','.wma','.amr','.mka','.mid'}
VIDEO_EXT = {'.mp4','.mkv','.avi','.3gp','.webm','.mov','.m4v','.flv','.ts','.wmv','.m2ts','.mpg','.mpeg'}

BASE = os.path.expanduser('~/tar-app')
CATALOG_PATH = os.path.join(BASE, 'catalog.json')

SKIP_DIRS = {'.cache','.thumbnails','LOST.DIR','.Trash','.trash'}

SOURCE_PATTERNS = {
    'aparat': ['aparat', 'آپارات'],
    'telegram': ['telegram', 'تلگرام'],
    'whatsapp': ['whatsapp', 'واتساپ'],
    'instagram': ['instagram', 'اینستاگرام'],
    'youtube': ['youtube', 'یوتیوب'],
    'soundcloud': ['soundcloud', 'ساندکلاد'],
    'castbox': ['castbox'],
    'podcast': ['podcast', 'پادکست'],
    'nava': ['nava', 'نوا'],
    'spotify': ['spotify'],
}

ROOTS = []
for r in ['/storage/emulated/0', '/sdcard', os.path.expanduser('~/storage/shared')]:
    if os.path.isdir(r):
        ROOTS = [r]
        break

if not ROOTS:
    print("✗ مسیر حافظه پیدا نشد", file=sys.stderr)
    sys.exit(1)

HAS_FFPROBE = subprocess.run(['which', 'ffprobe'], capture_output=True).returncode == 0

def get_meta_title(path):
    if not HAS_FFPROBE:
        return None
    try:
        r = subprocess.run(
            ['ffprobe', '-v', 'error', '-show_entries', 'format_tags=title',
             '-of', 'default=noprint_wrappers=1:nokey=1', path],
            capture_output=True, text=True, timeout=8
        )
        if r.returncode == 0:
            t = r.stdout.strip()
            if t and len(t) > 1:
                return t
    except Exception:
        pass
    return None

def clean_name(filename):
    name = os.path.splitext(filename)[0]
    while True:
        base, ext = os.path.splitext(name)
        if ext.lower() in (AUDIO_EXT | VIDEO_EXT):
            name = base
        else:
            break
    name = re.sub(r'^\d{1,3}[\s\-_.]+', '', name)
    return name.strip()

def detect_source(dirpath, filename):
    combined = (dirpath + '/' + filename).lower()
    for source, patterns in SOURCE_PATTERNS.items():
        for p in patterns:
            if p.lower() in combined:
                return source
    return None

items = []
seen = set()
errors = 0

for root in ROOTS:
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False, topdown=True):
        dirnames[:] = [d for d in dirnames if not d.startswith('.') and d not in SKIP_DIRS]
        for fn in filenames:
            if fn.startswith('.'):
                continue
            ext = os.path.splitext(fn)[1].lower()
            if ext in AUDIO_EXT:
                kind = 'audio'
            elif ext in VIDEO_EXT:
                kind = 'video'
            else:
                continue
            full = os.path.join(dirpath, fn)
            try:
                real = os.path.realpath(full)
                if real in seen:
                    continue
                seen.add(real)
                size = os.path.getsize(full)
                if size < 10_000:
                    continue
            except (OSError, PermissionError):
                errors += 1
                continue

            meta_title = get_meta_title(full)
            title = meta_title if meta_title else clean_name(fn)
            source = detect_source(dirpath, fn)

            items.append({
                'path': full,
                'name': fn,
                'title': title,
                'title_source': 'meta' if meta_title else 'filename',
                'kind': kind,
                'size': size,
                'folder': os.path.basename(dirpath) or 'root',
                'parent_path': dirpath,
                'ext': ext,
                'source': source,
            })

items.sort(key=lambda x: (x['folder'].lower(), x['title'].lower()))

# تشخیص پوشه‌های آپارات (حتی اگه فایل نداشته باشن)
aparat_paths = []
for sub in ['/sdcard/Download/Aparat', '/sdcard/Aparat',
            '/sdcard/Android/data/com.aparat',
            '/sdcard/Android/data/com.aparat/files',
            '/sdcard/Android/data/com.aparat/cache']:
    if os.path.isdir(sub):
        try:
            n = sum(len(f) for _,_,f in os.walk(sub))
            aparat_paths.append({'path': sub, 'files': n, 'accessible': True})
        except PermissionError:
            aparat_paths.append({'path': sub, 'files': -1, 'accessible': False})

catalog = {
    'scanned_at': datetime.now().isoformat(timespec='seconds'),
    'root': ROOTS[0],
    'count': len(items),
    'items': items,
    'aparat_paths': aparat_paths,
}
os.makedirs(BASE, exist_ok=True)
with open(CATALOG_PATH, 'w', encoding='utf-8') as f:
    json.dump(catalog, f, ensure_ascii=False)

n_audio = sum(1 for x in items if x['kind']=='audio')
n_video = sum(1 for x in items if x['kind']=='video')
n_meta = sum(1 for x in items if x['title_source']=='meta')
sources = {}
for x in items:
    s = x.get('source') or 'other'
    sources[s] = sources.get(s, 0) + 1

print(f"", file=sys.stderr)
print(f"✓ اسکن تمام شد", file=sys.stderr)
print(f"  کل: {len(items)} | صوتی: {n_audio} | ویدیو: {n_video}", file=sys.stderr)
print(f"  متادیتا: {n_meta} | اسم فایل: {len(items)-n_meta}", file=sys.stderr)
print(f"  منابع: {sources}", file=sys.stderr)
print(f"  حجم: {sum(x['size'] for x in items)/1e9:.2f} GB", file=sys.stderr)
if aparat_paths:
    print(f"  پوشه‌های آپارات:", file=sys.stderr)
    for p in aparat_paths:
        print(f"    {p['path']} → {p['files']} فایل (دسترسی: {'✓' if p['accessible'] else '✗'})", file=sys.stderr)
