#!/usr/bin/env python3
"""Weekly visits and verified customer payments. Usage: python3 tools/traffic_report.py [days=7]
PAID_ORDER follows a Stripe lookup. Browser clicks and supplier creation are not payments.
New payment logs cannot establish historical orders from before this version was deployed.
"""
import json, subprocess, sys, time, collections, re
from pathlib import Path
GROUP = '/aws/lambda/pajamasdog-checkout'
SKIP_SRC = {'test', 'curltest'}
NAMES = {'ig': 'Instagram', 'fb': 'Facebook', 'th': 'Threads', 'x': 'X', 'pin': 'Pinterest', 'yt': 'YouTube', 'tt': 'TikTok',
         'google': 'Google', 'bing': 'Bing', 'seo': 'Google (our product pages)', 'mail': 'E-mail', 'direct': 'Direct / unknown'}

def events(pattern, days):
    start = int((time.time() - days * 86400) * 1000); out, token = [], None
    while True:
        cmd = ['aws', 'logs', 'filter-log-events', '--log-group-name', GROUP, '--start-time', str(start),
               '--filter-pattern', pattern, '--output', 'json']
        if token: cmd += ['--next-token', token]
        j = json.loads(subprocess.run(cmd, capture_output=True, text=True, check=True).stdout)
        out += [e['message'] for e in j.get('events', [])]
        next_token = j.get('nextToken')
        if not next_token or next_token == token: return out
        token = next_token

def records(messages, marker):
    for message in messages:
        try: value = json.loads(message.split(marker, 1)[1].strip())
        except (ValueError, IndexError, TypeError): continue
        if isinstance(value, dict): yield value

def paid_orders(messages, start=0):
    # Hash of the session ID: dedupe retries without retaining a reusable session token.
    return {d['order']: d for d in records(messages, 'PAID_ORDER ')
            if d.get('live') is True and re.fullmatch(r'[a-f0-9]{24}', str(d.get('order', '')))
            and isinstance(d.get('paid_at'), int) and not isinstance(d['paid_at'], bool) and start <= d['paid_at'] <= time.time()
            and isinstance(d.get('amount'), int) and not isinstance(d['amount'], bool) and d['amount'] >= 0
            and re.fullmatch(r'[a-z]{3}', str(d.get('currency', '')))}

def main(days):
    hits = [d for d in records(events('"HIT "', days), 'HIT ') if d.get('s') not in SKIP_SRC]
    views = [h for h in hits if h.get('e') == 'view']
    checkouts = [h for h in hits if h.get('e') == 'checkout_created']
    legacy_clicks = [h for h in hits if h.get('e') == 'checkout']
    orders = paid_orders(events('"PAID_ORDER "', days), time.time() - days * 86400)
    visitors = {h['v'] for h in views if h.get('v')}
    src_vis = collections.defaultdict(set)
    for h in views:
        if h.get('v'): src_vis[h.get('s', 'direct')].add(h['v'])
    feed = {p['id']: p['name'] for p in json.loads((Path(__file__).resolve().parents[1] / 'products/feed.json').read_text())}
    prod = collections.Counter(h['id'] for h in views if h.get('id'))
    mob = sum(1 for h in views if h.get('w') == 'm')

    print(f'PajamasDog 방문 보고 · 지난 {days}일')
    print(f'방문자 {len(visitors)}명 · 페이지 보기 {len(views)} · 휴대폰 {round(100*mob/max(1,len(views)))}%')
    print(f'결제창 생성 {len(checkouts)} · Stripe 확인 실결제 {len(orders)}건 (새 결제 로그 기준, 테스트 제외, 주문별 중복 제거)')
    if legacy_clicks: print(f'이전 방식 결제 버튼 클릭 {len(legacy_clicks)}건 — 결제창 생성/실결제 여부 확인 불가')
    print('공급사 주문 생성·대금 결제·제작·배송은 별도 단계이며 위 실결제 건수에 합산하지 않습니다.')
    print('\n어디서 왔나 (방문자 수)')
    for s, v in sorted(src_vis.items(), key=lambda x: -len(x[1]))[:10]: print(f'  {NAMES.get(s, s):28} {len(v)}')
    print('\n가장 많이 본 상품')
    for pid, n in prod.most_common(5): print(f'  {n:4}  {feed.get(pid, pid)}')

if __name__ == '__main__':
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 7)
