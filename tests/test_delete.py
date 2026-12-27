"""Offline regression checks for deleting one note, including stale API work."""
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest import mock


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("delete_notes_app", ROOT / "app.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def source(answer="123", **changes):
    item = {
        "url": "https://www.zhihu.com/question/42/answer/" + answer,
        "title": "如何记住读过的内容？", "author": "测试作者",
        "text": "这段待删除的原文包含完整的因果解释。", "complete": True,
        "captured_at": "2026-12-26T16:00:00-05:00", "captured_date": "2026-12-26",
        "source": "manual", "warnings": [],
    }
    item.update(changes)
    return item


class DeleteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.env = mock.patch.dict(os.environ, {"OPENAI_API_KEY": "", "ZHIHU_NOTES_API_KEY": ""})
        self.env.start()
        self.app = module.App(self.temp.name, start_worker=False)
        self.threads = []
        self.releases = []
        self.thread_errors = []

    def tearDown(self):
        for release in self.releases:
            release.set()
        for thread in self.threads:
            thread.join(timeout=3)
        self.app.close()
        self.env.stop()
        self.temp.cleanup()

    def configure(self):
        self.app.update_settings({"api_key": "fake-local-test-key", "model": "mock-model", "auto_summarize": True})

    def save(self, identity, title="待删除的摘要标题", summary="待删除的摘要", thought="待删除的个人想法"):
        self.app.save_note({"id": identity, "summary_title": title, "summary": summary, "thought": thought})

    def run_job(self, job):
        def run():
            try:
                self.app._process(job)
            except BaseException as error:
                self.thread_errors.append(error)
        thread = threading.Thread(target=run, daemon=True)
        self.threads.append(thread)
        thread.start()
        return thread

    def finish_job(self, thread, release):
        release.set()
        thread.join(timeout=3)
        self.assertFalse(thread.is_alive(), "后台任务应在模拟 API 返回后结束。")
        self.assertEqual(self.thread_errors, [])

    def test_delete_updates_all_outputs_and_persists_without_removing_other_notes(self):
        first = self.app.capture(source())
        second = self.app.capture(source("456", url="https://zhuanlan.zhihu.com/p/456", text="另一篇原文需要保留。"))
        self.save(first["id"])
        self.save(second["id"], title="保留的文章", summary="保留这篇摘要", thought="保留我的想法")

        result = self.app.delete_note(first["id"])
        self.assertTrue(result["deleted"])
        self.assertEqual(result["id"], first["id"])
        self.assertEqual(result["state"], self.app.state())
        self.assertEqual(result["state"]["stats"]["total"], 1)
        self.assertEqual(result["state"]["stats"]["done"], 1)
        self.assertEqual([note["id"] for note in result["state"]["notes"]], [second["id"]])

        markdown = self.app.export("markdown")[0]
        sources = json.loads(self.app.export("json")[0])
        chat = self.app.export("chat")[0]
        self.assertEqual([item["id"] for item in sources["items"]], [second["id"]])
        self.assertNotIn(first["id"], chat)
        for text in (markdown, json.dumps(sources, ensure_ascii=False), chat):
            self.assertNotIn(source()["url"], text)
            self.assertNotIn(source()["text"], text)
            self.assertNotIn("待删除的摘要", text)
            self.assertNotIn("待删除的个人想法", text)
        self.assertIn("保留这篇摘要", markdown)
        path = Path(self.temp.name) / "notes.md"
        self.assertEqual(path.read_text(encoding="utf-8"), markdown)

        self.app.close()
        self.app = module.App(self.temp.name, start_worker=False)
        self.assertEqual([note["id"] for note in self.app.state()["notes"]], [second["id"]])
        repeated = self.app.delete_note(first["id"])
        self.assertFalse(repeated["deleted"])
        self.assertEqual(repeated["state"]["stats"]["total"], 1)
        self.app.delete_note(second["id"])
        self.assertEqual(self.app.state()["stats"]["total"], 0)
        self.assertEqual(path.read_text(encoding="utf-8"), "")
        self.assertEqual(self.app.export("markdown")[0], "")

    def test_incomplete_source_is_removed_from_chat_export(self):
        captured = self.app.capture(source(complete=False, warnings=["待补全文"]))
        self.assertIn(source()["text"], self.app.export("chat")[0])
        self.app.delete_note(captured["id"])
        self.assertNotIn(source()["text"], self.app.export("chat")[0])
        self.assertEqual(json.loads(self.app.export("json")[0])["items"], [])

    def test_invalid_or_bulk_identifiers_cannot_delete_notes(self):
        self.app.capture(source())
        self.app.capture(source("456"))
        for identity in (None, "", "*", "all", 123, ["answer:123"], {"all": True}, "answer:123 OR 1=1", "answer:" + "1" * 100):
            with self.subTest(identity=identity):
                with self.assertRaises(module.UserError):
                    self.app.delete_note(identity)
                self.assertEqual(self.app.state()["stats"]["total"], 2)
        self.assertFalse(self.app.delete_note("answer:999")["deleted"])
        self.assertEqual(self.app.state()["stats"]["total"], 2)

    def test_deleting_a_queued_note_does_not_call_the_api(self):
        self.configure()
        self.app.api_callable = mock.Mock(return_value=("不应该生成", "不应该调用"))
        captured = self.app.capture(source())
        queued = self.app.jobs.get_nowait()
        self.app.delete_note(captured["id"])
        self.app._process(queued)
        self.app.api_callable.assert_not_called()
        self.assertEqual(self.app.state()["notes"], [])

    def test_old_queued_job_cannot_process_a_recaptured_identical_id(self):
        self.configure()
        self.app.api_callable = mock.Mock(return_value=("新采集的笔记", "只由新任务生成"))
        captured = self.app.capture(source())
        old_job = self.app.jobs.get_nowait()
        self.app.delete_note(captured["id"])
        recaptured = self.app.capture(source())  # Same id, text, timestamp and revision.
        self.assertFalse(recaptured["duplicate"])
        new_job = self.app.jobs.get_nowait()

        self.app._process(old_job)
        self.app.api_callable.assert_not_called()
        self.assertEqual(self.app.state()["notes"][0]["status"], "queued")
        self.app._process(new_job)
        self.app.api_callable.assert_called_once()
        self.assertEqual(self.app.state()["notes"][0]["summary"], "只由新任务生成")

    def test_deleting_an_inflight_note_discards_the_result_without_resurrecting_it(self):
        self.configure()
        started, release = threading.Event(), threading.Event()
        self.releases.append(release)

        def generate(*args):
            started.set()
            if not release.wait(timeout=3):
                raise module.UserError("测试中的请求未收到释放信号。")
            return "删除前的摘要", "这份结果不应恢复笔记。"

        self.app.api_callable = generate
        captured = self.app.capture(source())
        thread = self.run_job(self.app.jobs.get_nowait())
        self.assertTrue(started.wait(timeout=2))
        self.assertEqual(self.app.state()["notes"][0]["status"], "summarizing")
        result = self.app.delete_note(captured["id"])
        self.assertEqual(result["state"]["notes"], [])
        self.finish_job(thread, release)
        self.assertEqual(self.app.state()["notes"], [])
        self.assertEqual((Path(self.temp.name) / "notes.md").read_text(encoding="utf-8"), "")

    def test_old_inflight_success_or_error_cannot_overwrite_a_new_inflight_capture(self):
        self.configure()
        for old_fails, answer in ((False, "123"), (True, "456")):
            with self.subTest(old_fails=old_fails):
                old_started, new_started = threading.Event(), threading.Event()
                old_release, new_release = threading.Event(), threading.Event()
                self.releases.extend([old_release, new_release])
                calls = []

                def generate(*args):
                    calls.append(args[2]["id"])
                    if len(calls) == 1:
                        old_started.set()
                        if not old_release.wait(timeout=3):
                            raise module.UserError("测试中的旧请求未收到释放信号。")
                        if old_fails:
                            raise module.UserError("已删除任务的旧错误")
                        return "已删除任务的旧标题", "已删除任务的旧摘要"
                    new_started.set()
                    if not new_release.wait(timeout=3):
                        raise module.UserError("测试中的新请求未收到释放信号。")
                    return "新标题", "新任务的摘要"

                self.app.api_callable = generate
                captured = self.app.capture(source(answer))
                old_thread = self.run_job(self.app.jobs.get_nowait())
                self.assertTrue(old_started.wait(timeout=2))
                self.app.delete_note(captured["id"])
                self.app.capture(source(answer))
                new_thread = self.run_job(self.app.jobs.get_nowait())
                self.assertTrue(new_started.wait(timeout=2))

                # Force the dangerous case: the replacement is also 'summarizing'
                # with revision 0 when the deleted request returns.
                self.finish_job(old_thread, old_release)
                current = next(note for note in self.app.state()["notes"] if note["id"] == captured["id"])
                self.assertEqual(current["status"], "summarizing")
                self.assertEqual(current["summary"], "")
                self.assertEqual(current["error"], "")
                self.finish_job(new_thread, new_release)
                current = next(note for note in self.app.state()["notes"] if note["id"] == captured["id"])
                self.assertEqual(current["summary"], "新任务的摘要")
                self.assertEqual(current["status"], "done")
                self.assertEqual(len(calls), 2)

    def test_deleting_an_existing_note_keeps_the_imported_link_index(self):
        self.configure()
        markdown = "[已经整理过](https://www.zhihu.com/question/42/answer/123)：原笔记。"
        self.app.add_existing(markdown)
        captured = self.app.capture(source())
        self.assertEqual(captured["status"], "existing")
        self.app.delete_note(captured["id"])
        self.app.close()
        self.app = module.App(self.temp.name, start_worker=False)
        self.configure()
        self.assertEqual(self.app.add_existing(markdown)["added"], 0)
        recaptured = self.app.capture(source())
        self.assertEqual(recaptured["status"], "existing")
        self.assertEqual(self.app.jobs.qsize(), 0)

    def request(self, method, path, token="", body=None, origin=None):
        """Exercise the real Handler with HTTP bytes and no sockets/network."""
        headers = {"Host": "127.0.0.1:8765", "X-ZN-Token": token, "Content-Type": "application/json"}
        if origin is not None:
            headers["Origin"] = origin
        data = json.dumps(body).encode("utf-8") if body is not None else b""
        headers["Content-Length"] = str(len(data))
        raw = (method + " " + path + " HTTP/1.0\r\n" + "\r\n".join(key + ": " + value for key, value in headers.items()) + "\r\n\r\n").encode() + data

        class Connection:
            def __init__(self):
                self.output = io.BytesIO()

            def makefile(self, *args):
                return io.BytesIO(raw)

            def sendall(self, value):
                self.output.write(value)

        connection = Connection()
        server = SimpleNamespace(server_address=("127.0.0.1", 8765), app=self.app)
        module.Handler(connection, ("127.0.0.1", 43210), server)
        head, result = connection.output.getvalue().split(b"\r\n\r\n", 1)
        return int(head.split()[1]), json.loads(result)

    def test_delete_endpoint_requires_admin_token_and_returns_the_current_state(self):
        captured = self.app.capture(source())
        path, body = "/api/note/delete", {"id": captured["id"]}
        for token in ("", "invalid-token", self.app.capture_token):
            status, _ = self.request("POST", path, token, body)
            self.assertEqual(status, 401)
            self.assertEqual(self.app.state()["stats"]["total"], 1)
        status, _ = self.request("POST", path, self.app.dashboard_token, body, origin="https://www.zhihu.com")
        self.assertEqual(status, 403)
        self.assertEqual(self.app.state()["stats"]["total"], 1)
        status, _ = self.request("GET", path + "?id=" + captured["id"], self.app.dashboard_token)
        self.assertEqual(status, 404)
        self.assertEqual(self.app.state()["stats"]["total"], 1)

        status, result = self.request("POST", path, self.app.dashboard_token, body)
        self.assertEqual(status, 200)
        self.assertTrue(result["ok"])
        self.assertTrue(result["deleted"])
        self.assertEqual(result["state"], self.app.state())
        self.assertEqual(result["state"]["notes"], [])
        self.assertNotIn(self.app.dashboard_token, json.dumps(result))
        self.assertNotIn(self.app.capture_token, json.dumps(result))
        status, result = self.request("POST", path, self.app.dashboard_token, body)
        self.assertEqual(status, 200)
        self.assertFalse(result["deleted"])

    def test_delete_endpoint_rejects_bulk_or_missing_identifiers(self):
        self.app.capture(source())
        for body in ({}, {"all": True}, {"ids": ["answer:123"]}, {"id": ["answer:123"]}):
            status, _ = self.request("POST", "/api/note/delete", self.app.dashboard_token, body)
            self.assertEqual(status, 400)
            self.assertEqual(self.app.state()["stats"]["total"], 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
