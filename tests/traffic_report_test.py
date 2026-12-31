import importlib.util
import io
import json
from contextlib import redirect_stdout
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('traffic_report', Path(__file__).resolve().parents[1] / 'tools/traffic_report.py')
report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(report)

class TrafficReportTests(unittest.TestCase):
    def test_deduplicates_verified_live_orders_and_ignores_clicks_and_supplier_logs(self):
        paid = {'order': 'a' * 24, 'paid_at': 1000, 'amount': 2699, 'currency': 'usd', 'live': True}
        log = lambda p: '2026 INFO PAID_ORDER ' + json.dumps(p)
        messages = [log(paid), log(paid), log({**paid, 'order': 'b' * 24, 'live': False}),
                    'CJ order {"result":true}', 'HIT {"e":"checkout"}', 'PAID_ORDER malformed',
                    log({**paid, 'order': 'bad'}), log({**paid, 'amount': '2699'}), log({**paid, 'currency': None})]
        self.assertEqual(list(report.paid_orders(messages)), ['a' * 24])

    def test_replayed_old_payments_do_not_count_in_a_new_reporting_window(self):
        paid = {'order': 'a' * 24, 'paid_at': 1000, 'amount': 2699, 'currency': 'usd', 'live': True}
        self.assertEqual(report.paid_orders(['PAID_ORDER ' + json.dumps(paid)], start=1001), {})

    def test_separates_old_button_clicks_new_sessions_and_payments(self):
        def events(pattern, days):
            self.assertEqual(days, 7)
            if pattern == '"HIT "':
                return ['HIT ' + json.dumps({'e': e, 'v': 'visitor', 's': 'direct'}) for e in ['view', 'checkout', 'checkout_created']]
            self.assertEqual(pattern, '"PAID_ORDER "')
            return []
        out = io.StringIO()
        with patch.object(report, 'events', events), redirect_stdout(out):
            report.main(7)
        self.assertIn('결제창 생성 1', out.getvalue())
        self.assertIn('실결제 0건', out.getvalue())
        self.assertIn('이전 방식 결제 버튼 클릭 1건', out.getvalue())

if __name__ == '__main__':
    unittest.main()
