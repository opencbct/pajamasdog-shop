#!/usr/bin/env python3
"""11-28 형님: weekly visit report. Reads the "HIT {...}" lines that track.js → /hit writes to CloudWatch,
plus paid orders ("CJ order" lines). Usage:  python3 tools/traffic_report.py [days=7]
"""
import json, subprocess, sys, time, collections
DAYS = int(sys.argv[1]) if len(sys.argv) > 1 else 7
GROUP = '/aws/lambda/pajamasdog-checkout'
SKIP_SRC = {'test', 'curltest'}
NAMES = {'ig': 'Instagram', 'fb': 'Facebook', 'th': 'Threads', 'x': 'X', 'pin': 'Pinterest', 'yt': 'YouTube', 'tt': 'TikTok',
         'google': 'Google', 'bing': 'Bing', 'seo': 'Google (our product pages)', 'mail': 'E-mail', 'direct': 'Direct / unknown'}

def events(pattern):
    start = int((time.time() - DAYS * 86400) * 1000); out, token = [], None
    while True:
        cmd = ['aws', 'logs', 'filter-log-events', '--log-group-name', GROUP, '--start-time', str(start),
               '--filter-pattern', pattern, '--output', 'json']
        if token: cmd += ['--next-token', token]
        j = json.loads(subprocess.run(cmd, capture_output=True, text=True, check=True).stdout)
        out += [e['message'] for e in j.get('events', [])]
        token = j.get('nextToken')
        if not token: return out

hits = []
for m in events('"HIT "'):
    try: d = json.loads(m[m.index('HIT ') + 4:].strip())
    except Exception: continue
    if d.get('s') in SKIP_SRC: continue
    hits.append(d)
views = [h for h in hits if h.get('e') == 'view']
checkouts = [h for h in hits if h.get('e') == 'checkout']
orders = len(events('"CJ order"'))
visitors = {h.get('v') for h in views}
src_vis = collections.defaultdict(set)
for h in views: src_vis[h.get('s', 'direct')].add(h.get('v'))
feed = {p['id']: p['name'] for p in json.load(open(__file__.rsplit('/tools/', 1)[0] + '/products/feed.json'))}
prod = collections.Counter(h['id'] for h in views if h.get('id'))
mob = sum(1 for h in views if h.get('w') == 'm')

print(f'PajamasDog 방문 보고 · 지난 {DAYS}일')
print(f'방문자 {len(visitors)}명 · 페이지 보기 {len(views)} · 휴대폰 {round(100*mob/max(1,len(views)))}%')
print(f'결제 버튼 {len(checkouts)} → 실제 결제 {orders}')
print('\n어디서 왔나 (방문자 수)')
for s, v in sorted(src_vis.items(), key=lambda x: -len(x[1]))[:10]:
    print(f'  {NAMES.get(s, s):28} {len(v)}')
print('\n가장 많이 본 상품')
for pid, n in prod.most_common(5):
    print(f'  {n:4}  {feed.get(pid, pid)}')
