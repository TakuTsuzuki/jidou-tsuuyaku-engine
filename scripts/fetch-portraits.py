#!/usr/bin/env python3
"""S70-5: fetch public-domain portraits from Wikimedia Commons for the kuso-kora quote cards.
Only files whose Commons license metadata says public domain / CC0 are kept; every file gets a manifest
entry with source URL, license and artist. Run only after owner approval (2026-09-12: approved)."""
import json, os, sys, time, urllib.parse, urllib.request
OUT = 'src/renderer/src/assets/portraits'
UA = {'User-Agent': 'jido-tsuyaku-kun-portrait-fetch/1.0 (owner tooling; contact via repo)'}
FIGURES = {
  'soseki': 'Natsume Soseki', 'fukuzawa': 'Fukuzawa Yukichi', 'dazai': 'Dazai Osamu', 'akutagawa': 'Akutagawa Ryunosuke',
  'kenji': 'Miyazawa Kenji', 'shiki': 'Masaoka Shiki', 'basho': 'Matsuo Basho portrait', 'issa': 'Kobayashi Issa',
  'takuboku': 'Ishikawa Takuboku', 'ichiyo': 'Higuchi Ichiyo', 'noguchi': 'Noguchi Hideyo', 'ryoma': 'Sakamoto Ryoma',
  'nobunaga': 'Oda Nobunaga portrait', 'hideyoshi': 'Toyotomi Hideyoshi portrait', 'ieyasu': 'Tokugawa Ieyasu portrait',
  'shotoku': 'Prince Shotoku portrait', 'murasaki': 'Murasaki Shikibu portrait', 'seishonagon': 'Sei Shonagon',
  'rikyu': 'Sen no Rikyu portrait', 'musashi': 'Miyamoto Musashi self portrait', 'hokusai': 'Hokusai self portrait',
  'ogai': 'Mori Ogai', 'chuya': 'Nakahara Chuya', 'yakumo': 'Lafcadio Hearn', 'ikkyu': 'Ikkyu Sojun portrait',
  'ryokan': 'Ryokan Taigu portrait', 'hakushu': 'Kitahara Hakushu', 'sontoku': 'Ninomiya Sontoku',
  'shakespeare': 'Chandos portrait Shakespeare', 'socrates': 'Socrates bust Louvre', 'archimedes': 'Archimedes Fetti',
  'napoleon': 'Napoleon David study Tuileries', 'lincoln': 'Abraham Lincoln 1863 portrait', 'newton': 'Isaac Newton Kneller 1689',
  'beethoven': 'Beethoven Stieler', 'davinci': 'Leonardo da Vinci self portrait', 'galileo': 'Galileo Sustermans',
  'columbus': 'Christopher Columbus portrait Sebastiano', 'edison': 'Thomas Edison portrait', 'wright': 'Wright brothers portrait'
}
API = 'https://commons.wikimedia.org/w/api.php'
def get(params):
    q = urllib.parse.urlencode({**params, 'format': 'json'})
    for attempt in range(5):
        try:
            req = urllib.request.Request(f'{API}?{q}', headers=UA)
            with urllib.request.urlopen(req, timeout=30) as r: return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code in (429, 503) and attempt < 4: time.sleep(3 * (attempt + 1)); continue
            raise
    raise RuntimeError('unreachable')
def pd_ok(meta):
    lic = (meta.get('LicenseShortName', {}).get('value', '') + ' ' + meta.get('License', {}).get('value', '')).lower()
    return 'public domain' in lic or lic.strip().startswith('pd') or 'cc0' in lic or ' pd' in lic
manifest_path = os.path.join(OUT, 'manifest.json')
manifest = json.load(open(manifest_path)) if os.path.exists(manifest_path) else {'portraits': {}}
manifest.setdefault('portraits', {})
report = []
for key, query in FIGURES.items():
    if key in manifest['portraits'] and os.path.exists(os.path.join(OUT, manifest['portraits'][key]['file'])):
        report.append((key, 'kept')); continue
    try:
        hits = get({'action': 'query', 'list': 'search', 'srsearch': f'{query} filetype:bitmap', 'srnamespace': 6, 'srlimit': 8}).get('query', {}).get('search', [])
        chosen = None
        for h in hits:
            title = h['title']
            info = get({'action': 'query', 'titles': title, 'prop': 'imageinfo', 'iiprop': 'url|mime|extmetadata|size', 'iiurlwidth': 640})
            page = next(iter(info['query']['pages'].values()))
            ii = (page.get('imageinfo') or [None])[0]
            if not ii or ii.get('mime') not in ('image/jpeg', 'image/png'): continue
            meta = ii.get('extmetadata', {})
            if not pd_ok(meta): continue
            chosen = (title, ii, meta); break
        if not chosen: report.append((key, 'no-pd-hit')); continue
        title, ii, meta = chosen
        url = ii.get('thumburl') or ii['url']
        ext = '.png' if ii['mime'] == 'image/png' else '.jpg'
        fname = f'{key}{ext}'
        req = urllib.request.Request(url, headers=UA)
        with urllib.request.urlopen(req, timeout=60) as r: data = r.read()
        if len(data) > 2_000_000: report.append((key, 'too-large')); continue
        open(os.path.join(OUT, fname), 'wb').write(data)
        manifest['portraits'][key] = {
            'file': fname, 'title': title, 'source': ii.get('descriptionurl', ''),
            'license': meta.get('LicenseShortName', {}).get('value', ''), 'artist': meta.get('Artist', {}).get('value', '')[:120],
            'eyes': [[0.38, 0.40], [0.62, 0.40]]
        }
        report.append((key, f'ok {len(data)//1024}KB {meta.get("LicenseShortName", {}).get("value", "")}'))
        time.sleep(1.5)
    except Exception as e:
        report.append((key, f'error {type(e).__name__}'))
json.dump(manifest, open(manifest_path, 'w'), ensure_ascii=False, indent=1)
for k, r in report: print(f'{k:12s} {r}')
