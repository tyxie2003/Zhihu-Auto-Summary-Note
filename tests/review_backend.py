"""Independent offline checks: no network providers or real user records."""
import importlib.util
import io
import json
from email.message import Message
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("reviewed_app", ROOT / "app.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


def capture(**changes):
    item = {
        "url": "https://www.zhihu.com/question/123/answer/2052160338242580743?from=test#fragment",
        "title": "测试问题", "author": "测试作者", "text": "完整的测试正文。",
        "complete": True, "captured_at": "2026-12-26T16:00:00-05:00",
        "captured_date": "2026-12-26", "warnings": [], "source": "manual",
    }
    item.update(changes)
    return item


class IndependentBackendChecks(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.calls = []
        def fake_api(settings, key, source):
            self.calls.append(source["text"])
            return "标题", "作者认为，这是测试摘要。"
        self.app = mod.App(self.temp.name, start_worker=False, api_callable=fake_api)

    def tearDown(self):
        self.app.close()
        self.temp.cleanup()

    def test_large_id_dedup_and_partial_upgrade(self):
        result = self.app.capture(capture(text="摘要",complete=False))
        self.assertEqual(result["id"],"answer:2052160338242580743")
        self.app.capture(capture())
        self.app.capture(capture(text="更短",complete=False))
        notes = self.app.state()["notes"]
        self.assertEqual(len(notes),1)
        self.assertEqual(notes[0]["text"],"完整的测试正文。")
        self.assertTrue(notes[0]["complete"])

    def test_repeated_capture_schedules_once_and_manual_edit_wins(self):
        self.app.update_settings({"api_key":"dummy-key-for-tests","model":"mock-model","auto_summarize":True})
        result = self.app.capture(capture())
        self.app.capture(capture())
        self.assertEqual(self.app.jobs.qsize(),1)
        self.app.save_note({"id":result["id"],"summary_title":"手写","summary":"我自己的笔记","thought":"想法"})
        self.app._process(self.app.jobs.get_nowait())
        self.assertEqual(self.calls,[])
        self.assertIn("我自己的笔记",self.app.markdown())

    def test_existing_links_cancel_pending_and_exclude_export(self):
        result = self.app.capture(capture())
        self.app.save_note({"id":result["id"],"summary_title":"测试","summary":"测试摘要"})
        self.app.add_existing("[旧笔记](https://www.zhihu.com/answer/2052160338242580743)")
        self.assertEqual(self.app.markdown(),"")
        self.assertEqual(self.app.state()["notes"][0]["status"],"existing")

    def test_api_failure_preserves_text_and_is_not_done(self):
        def failure(*_):
            raise RuntimeError("dummy-key-must-not-leak")
        self.app.api_callable=failure
        self.app.update_settings({"api_key":"dummy-key-must-not-leak","model":"mock","auto_summarize":True})
        self.app.capture(capture())
        self.app._process(self.app.jobs.get_nowait())
        note=self.app.state()["notes"][0]
        self.assertEqual(note["status"],"error")
        self.assertEqual(note["text"],"完整的测试正文。")
        self.assertNotIn("dummy-key",json.dumps(self.app.state()))

    def test_invalid_response_rejected_and_no_silent_truncation(self):
        for content, reason in [('{}','stop'),('{"title":"x","summary":"y"}','length'),('not json','stop')]:
            with self.assertRaises(mod.UserError):
                mod.parse_summary_response({"choices":[{"message":{"content":content},"finish_reason":reason}]})
        self.app.update_settings({"api_key":"dummy","model":"mock","auto_summarize":True})
        self.app.capture(capture(text="文"*60001))
        self.assertEqual(len(self.app.state()["notes"][0]["text"]),60001)
        self.assertEqual(self.app.jobs.qsize(),0)

    def test_offline_http_handler_token_scope_origin_and_script_pairing(self):
        # The execution environment forbids opening sockets, so invoke the real
        # request handler with an in-memory HTTP response stream.
        def get(path,token,origin=None):
            handler=mod.Handler.__new__(mod.Handler)
            handler.server=SimpleNamespace(server_address=('127.0.0.1',8765),app=self.app)
            handler.headers=Message()
            handler.headers['Host']='127.0.0.1:8765'
            handler.headers['X-ZN-Token']=token
            if origin:handler.headers['Origin']=origin
            handler.path=path
            handler.requestline='GET '+path+' HTTP/1.1'
            handler.request_version='HTTP/1.1'
            handler.command='GET'
            handler.wfile=io.BytesIO()
            handler.do_GET()
            head,body=handler.wfile.getvalue().split(b'\r\n\r\n',1)
            status=int(head.split(b' ',2)[1])
            return status,body
        self.assertEqual(get('/api/state',self.app.capture_token)[0],401)
        self.assertEqual(get('/api/state',self.app.dashboard_token,'https://www.zhihu.com')[0],403)
        status,body=get('/api/capture/status',self.app.capture_token)
        self.assertEqual(status,200)
        self.assertEqual(json.loads(body),{'ok':True})
        status,script=get('/api/userscript',self.app.dashboard_token)
        self.assertEqual(status,200)
        script=script.decode()
        self.assertNotIn('__ZN_PORT__',script)
        self.assertNotIn('__ZN_CAPTURE_TOKEN__',script)
        self.assertNotIn(self.app.dashboard_token,script)
        self.assertIn(self.app.capture_token,script)


if __name__ == '__main__':
    unittest.main(verbosity=2)
