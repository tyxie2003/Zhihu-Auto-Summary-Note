"""Meaningful backend regressions; no external network or paid API calls."""
import importlib.util
import io
import json
import os
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("zhihu_app", ROOT / "app.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def source(answer="123", **changes):
    item = {
        "url": "https://www.zhihu.com/question/42/answer/" + answer + "?utm_source=test#comment",
        "title": "为什么要做读书笔记？", "author": "示例作者", "text": "作者认为记录因果比只记结论有用。必要的例子可以帮助之后回忆。",
        "captured_at": "2026-12-26T16:00:00-05:00", "captured_date": "2026-12-26",
        "source": "like", "complete": True, "warnings": [],
    }
    item.update(changes)
    return item


class BackendTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = mock.patch.dict(os.environ, {"OPENAI_API_KEY": "", "ZHIHU_NOTES_API_KEY": ""})
        self.env.start()
        self.app = module.App(self.tmp.name, start_worker=False)

    def tearDown(self):
        self.app.close()
        self.env.stop()
        self.tmp.cleanup()

    def configured(self, **changes):
        data = {"api_key": "test-secret-not-a-real-key", "model": "mock-model", "auto_summarize": True}
        data.update(changes)
        self.app.update_settings(data)

    def test_url_identity_and_foreign_host_rejection(self):
        first = module.canonical_url("https://www.zhihu.com/question/42/answer/123?from=x")
        other = module.canonical_url("https://www.zhihu.com/answer/123#hello")
        self.assertEqual(first[0], other[0])
        self.assertNotIn("?", first[1])
        for url in ["https://www.zhihu.com.evil.test/question/42/answer/123", "https://www.zhihu.com@evil.test/question/42/answer/123", "javascript:alert(1)", "https://www.zhihu.com/question/42"]:
            with self.assertRaises(module.UserError):
                module.canonical_url(url)

    def test_capture_deduplicates_and_only_enqueues_once(self):
        self.configured()
        first = self.app.capture(source())
        duplicate = self.app.capture(source(url="https://www.zhihu.com/answer/123"))
        self.assertFalse(first["duplicate"])
        self.assertTrue(duplicate["duplicate"])
        self.assertEqual(self.app.jobs.qsize(), 1)
        self.assertEqual(len(self.app.state()["notes"]), 1)

    def test_full_text_and_manual_note_survive_later_excerpt(self):
        self.app.capture(source())
        self.app.save_note({"id": "answer:123", "summary_title": "标题", "summary": "我的手工笔记", "thought": "我的想法"})
        self.app.capture(source(text="片段", complete=False))
        note = self.app.state()["notes"][0]
        self.assertEqual(note["text"], source()["text"])
        self.assertTrue(note["complete"])
        self.assertEqual(note["summary"], "我的手工笔记")
        self.assertEqual(note["thought"], "我的想法")
        self.assertEqual(note["status"], "done")

    def test_incomplete_upgrades_to_full_and_can_then_summarize(self):
        self.configured()
        self.app.capture(source(text="片段", complete=False))
        self.assertEqual(self.app.jobs.qsize(), 0)
        self.app.capture(source())
        self.assertEqual(self.app.jobs.qsize(), 1)
        self.assertEqual(self.app.state()["notes"][0]["status"], "queued")

    def test_empty_and_equal_length_incomplete_sources_upgrade_without_duplicate_jobs(self):
        self.configured()
        provider = mock.Mock(side_effect=AssertionError("采集回归测试不能调用 API。"))
        self.app.api_callable = provider
        full_text = source()["text"]
        cases = (
            ("empty", "123", "", "没有读取到正文，请等待页面加载或展开回答后重新采集。"),
            ("equal_length", "456", full_text, "回答尚未展开，当前内容可能只是摘要。"),
        )
        for case, answer, previous_text, warning in cases:
            with self.subTest(case=case):
                count_before = len(self.app.state()["notes"])
                jobs_before = self.app.jobs.qsize()
                first = self.app.capture(source(answer, text=previous_text, complete=False, warnings=[warning]))
                previous = next(note for note in self.app.state()["notes"] if note["id"] == first["id"])
                self.assertEqual(previous["text"], previous_text)
                self.assertEqual(previous["warnings"], [warning])
                self.assertFalse(previous["complete"])
                self.assertEqual(previous["status"], "incomplete")
                self.assertEqual(self.app.jobs.qsize(), jobs_before)

                full = source(answer, text=full_text, complete=True, warnings=[])
                upgraded = self.app.capture(full)
                self.assertTrue(upgraded["ok"])
                self.assertTrue(upgraded["duplicate"])
                self.assertEqual(upgraded["id"], first["id"])
                self.assertEqual(upgraded["status"], "queued")
                notes = self.app.state()["notes"]
                self.assertEqual(len(notes), count_before + 1)
                matches = [note for note in notes if note["id"] == first["id"]]
                self.assertEqual(len(matches), 1)
                self.assertEqual(matches[0]["text"], full_text)
                self.assertTrue(matches[0]["complete"])
                self.assertEqual(matches[0]["warnings"], [])
                self.assertEqual(matches[0]["status"], "queued")
                self.assertEqual(self.app.jobs.qsize(), jobs_before + 1)

                duplicate = self.app.capture(full)
                self.assertTrue(duplicate["duplicate"])
                self.assertEqual(duplicate["id"], first["id"])
                self.assertEqual(duplicate["status"], "queued")
                self.assertEqual(len(self.app.state()["notes"]), count_before + 1)
                self.assertEqual(self.app.jobs.qsize(), jobs_before + 1)
        provider.assert_not_called()

    def test_existing_markdown_prevents_cost_and_does_not_enter_export(self):
        self.configured()
        result = self.app.add_existing("2026-01-01\n\n[旧笔记](https://www.zhihu.com/question/99/answer/123)：已整理\n")
        self.assertEqual(result["added"], 1)
        self.app.capture(source())
        self.assertEqual(self.app.state()["notes"][0]["status"], "existing")
        self.assertEqual(self.app.jobs.qsize(), 0)
        self.assertEqual(self.app.export("markdown")[0], "")

    def test_key_is_not_in_state_exports_or_disk_unless_remembered(self):
        secret = "test-secret-not-a-real-key"
        self.configured()
        self.app.capture(source())
        self.assertNotIn(secret, json.dumps(self.app.state()))
        self.assertNotIn(secret, self.app.export("json")[0])
        self.assertNotIn(secret, self.app.export("chat")[0])
        settings = Path(self.tmp.name) / "settings.json"
        self.assertNotIn(secret, settings.read_text())
        self.app.update_settings({"remember_key": True})
        self.assertIn(secret, settings.read_text())
        self.assertEqual(stat.S_IMODE(settings.stat().st_mode), 0o600)
        self.app.update_settings({"remember_key": False})
        self.assertNotIn(secret, settings.read_text())

    def test_success_creates_markdown_but_failure_remains_retryable(self):
        self.configured()
        self.app.api_callable = lambda settings, key, item: ("记下因果", "作者认为，记录原因有助于回忆。")
        self.app.capture(source())
        self.app._process("answer:123")
        note = self.app.state()["notes"][0]
        self.assertEqual(note["status"], "done")
        text = (Path(self.tmp.name) / "notes.md").read_text()
        self.assertIn("2026-12-26", text)
        self.assertIn("[记下因果](https://www.zhihu.com/question/42/answer/123)：", text)
        self.assertEqual(self.app.summarize("answer:123")["queued"], 0)

        def fail(*args):
            raise module.UserError("模拟限流")

        self.app.api_callable = fail
        self.app.capture(source("456"))
        self.app._process("answer:456")
        failed = next(note for note in self.app.state()["notes"] if note["id"] == "answer:456")
        self.assertEqual(failed["status"], "error")
        self.assertEqual(failed["summary"], "")
        self.assertEqual(failed["text"], source()["text"])
        self.assertNotIn("answer/456", self.app.export("markdown")[0])

    def test_manual_edit_during_api_call_wins(self):
        self.configured()
        self.app.capture(source())

        def generate(settings, key, item):
            self.app.save_note({"id": item["id"], "summary_title": "手动", "summary": "保留我的改动", "thought": ""})
            return "自动", "不应该覆盖"

        self.app.api_callable = generate
        self.app._process("answer:123")
        self.assertEqual(self.app.state()["notes"][0]["summary"], "保留我的改动")

    def test_source_update_during_generation_requires_review(self):
        self.configured()
        self.app.capture(source())

        def generate(*args):
            self.app.capture(source(text=source()["text"] + "这是新补充的正文。"))
            return "旧正文摘要", "已过时"

        self.app.api_callable = generate
        self.app._process("answer:123")
        note = self.app.state()["notes"][0]
        self.assertEqual(note["status"], "pending")
        self.assertEqual(note["summary"], "")
        self.assertIn("正文发生更新", note["error"])

    def test_import_validation_before_any_writes(self):
        with self.assertRaises(module.UserError):
            self.app.import_items({"items": [source(), source("456", url="https://example.com")]})
        self.assertEqual(len(self.app.state()["notes"]), 0)

    def test_long_source_is_preserved_without_partial_summary(self):
        self.configured()
        text = "中" * 60001
        self.app.capture(source(text=text))
        note = self.app.state()["notes"][0]
        self.assertEqual(note["text"], text)
        self.assertEqual(note["status"], "error")
        self.assertEqual(self.app.jobs.qsize(), 0)

    def test_restart_does_not_resubmit_an_interrupted_paid_request(self):
        self.configured(remember_key=True)
        self.app.capture(source())
        self.app.close()
        self.app = module.App(self.tmp.name, start_worker=False)
        self.assertEqual(self.app.state()["notes"][0]["status"], "error")
        self.assertEqual(self.app.jobs.qsize(), 0)

    def test_second_launch_cannot_mutate_running_queue(self):
        self.configured()
        self.app.capture(source())
        before = (Path(self.tmp.name) / "settings.json").read_bytes()
        with self.assertRaisesRegex(module.UserError, "已有一个助手"):
            module.App(self.tmp.name, start_worker=False)
        self.assertEqual(self.app.state()["notes"][0]["status"], "queued")
        self.assertEqual((Path(self.tmp.name) / "settings.json").read_bytes(), before)

    def test_switching_provider_never_reuses_old_key_implicitly(self):
        self.configured(auto_summarize=False)
        with self.assertRaisesRegex(module.UserError, "新 Key"):
            self.app.update_settings({"base_url": "https://api.other.example/v1"})
        self.assertEqual(self.app.settings["base_url"], "https://api.openai.com/v1")
        self.app.update_settings({"base_url": "https://api.other.example/v1", "clear_key": True})
        self.assertFalse(self.app.configured())
        self.app.close()
        with mock.patch.dict(os.environ, {"OPENAI_API_KEY": "openai-only-secret"}):
            self.app = module.App(self.tmp.name, start_worker=False)
        self.assertFalse(self.app.configured())
        self.assertEqual(self.app.api_key, "")

    def test_summary_parser_rejects_truncated_and_invalid_responses(self):
        result = {"choices": [{"finish_reason": "stop", "message": {"content": '```json\n{"title":"短标题","summary":"摘要"}\n```'}}]}
        self.assertEqual(module.parse_summary_response(result), ("短标题", "摘要"))
        result["choices"][0]["finish_reason"] = "length"
        with self.assertRaises(module.UserError):
            module.parse_summary_response(result)
        result["choices"][0] = {"message": {"content": '{"title":"只有标题"}'}}
        with self.assertRaises(module.UserError):
            module.parse_summary_response(result)

    def test_api_request_is_text_only_and_never_forwards_cookies(self):
        class Response:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                pass

            def read(self, length):
                return json.dumps({"choices": [{"finish_reason": "stop", "message": {"content": '{"title":"标题","summary":"笔记"}'}}]}).encode()

        opener = mock.Mock()
        opener.open.return_value = Response()
        settings = {"base_url": "https://api.example.test/v1", "model": "example"}
        with mock.patch.object(module.urllib.request, "build_opener", return_value=opener):
            self.assertEqual(module.call_summary_api(settings, "fake-key", source()), ("标题", "笔记"))
        request = opener.open.call_args[0][0]
        payload = json.loads(request.data)
        self.assertEqual(request.full_url, "https://api.example.test/v1/chat/completions")
        self.assertNotIn("Cookie", request.headers)
        self.assertNotIn(source()["url"], request.data.decode())
        self.assertIn(source()["text"], payload["messages"][1]["content"])


class HTTPBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.app = module.App(self.tmp.name, start_worker=False)
        self.port = 8765
        self.server = SimpleNamespace(server_address=("127.0.0.1", self.port), app=self.app)

    def tearDown(self):
        self.app.close()
        self.tmp.cleanup()

    def request(self, method, path, token="", body=None, headers=None):
        # Run the actual HTTP handler on byte streams; this also works in environments
        # that disallow opening local sockets. It is not a live browser/network test.
        values = {"Host": "127.0.0.1:%s" % self.port, "X-ZN-Token": token}
        if headers:
            values.update(headers)
        if body is not None:
            body = json.dumps(body).encode()
            values["Content-Type"] = "application/json"
        else:
            body = b""
        values["Content-Length"] = str(len(body))
        raw = (method + " " + path + " HTTP/1.0\r\n" + "\r\n".join(k + ": " + v for k, v in values.items()) + "\r\n\r\n").encode() + body

        class Connection:
            def __init__(self):
                self.output = io.BytesIO()

            def makefile(self, *args):
                return io.BytesIO(raw)

            def sendall(self, data):
                self.output.write(data)

        connection = Connection()
        module.Handler(connection, ("127.0.0.1", 43210), self.server)
        head, data = connection.output.getvalue().split(b"\r\n\r\n", 1)
        lines = head.decode().split("\r\n")
        response_headers = dict(line.split(": ", 1) for line in lines[1:])
        return int(lines[0].split()[1]), data, response_headers

    def test_tokens_are_separated_and_capture_cannot_read_notes(self):
        self.assertEqual(self.request("GET", "/api/state")[0], 401)
        self.assertEqual(self.request("GET", "/api/state", self.app.capture_token)[0], 401)
        self.assertEqual(self.request("POST", "/api/settings", self.app.capture_token, {"model": "bad"})[0], 401)
        self.assertEqual(self.request("POST", "/api/capture", self.app.capture_token, source())[0], 200)
        status, payload, headers = self.request("GET", "/api/state", self.app.dashboard_token)
        self.assertEqual(status, 200)
        self.assertEqual(len(json.loads(payload)["notes"]), 1)
        self.assertNotIn("Access-Control-Allow-Origin", headers)

    def test_host_and_origin_guards(self):
        self.assertEqual(self.request("GET", "/api/state", self.app.dashboard_token, headers={"Host": "rebind.example.test"})[0], 403)
        self.assertEqual(self.request("POST", "/api/settings", self.app.dashboard_token, {"model": "bad"}, {"Origin": "https://evil.example"})[0], 403)
        self.assertEqual(self.request("POST", "/api/capture", self.app.capture_token, source(), {"Origin": "https://www.zhihu.com"})[0], 200)
        self.assertEqual(self.request("POST", "/api/settings", self.app.dashboard_token, {"model": "bad"}, {"Origin": "https://www.zhihu.com"})[0], 403)

    def test_extension_origins_are_capture_only_and_still_require_token(self):
        for scheme in ("chrome-extension", "moz-extension", "safari-web-extension"):
            origin = scheme + "://example-extension-id"
            with self.subTest(origin=origin):
                self.assertEqual(self.request("POST", "/api/capture", self.app.capture_token, source(), {"Origin": origin})[0], 200)
                self.assertEqual(self.request("POST", "/api/capture", "", source(), {"Origin": origin})[0], 401)
                self.assertEqual(self.request("GET", "/api/state", self.app.dashboard_token, headers={"Origin": origin})[0], 403)
        for origin in ("null", "chrome-extension://", "chrome-extension://user:password@example", "chrome-extensionx://example", "https://evil.example", "moz-extension://example/path"):
            with self.subTest(rejected_origin=origin):
                self.assertEqual(self.request("POST", "/api/capture", self.app.capture_token, source(), {"Origin": origin})[0], 403)


if __name__ == "__main__":
    unittest.main()
