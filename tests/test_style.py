"""Independent offline regression checks for editable note style."""
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("style_review_app", ROOT / "app.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


def source(text="读书时，把一个问题里的相关论点放在一起，能够更容易看清因果关系。"):
    return {
        "url": "https://www.zhihu.com/question/100/answer/200",
        "title": "怎样写阅读笔记", "author": "测试作者", "text": text,
        "complete": True, "warnings": [], "source": "manual",
        "captured_at": "2026-12-26T18:00:00-05:00", "captured_date": "2026-12-26",
    }


class EditableStyleChecks(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.app = mod.App(self.temp.name, start_worker=False)

    def tearDown(self):
        self.app.close()
        self.temp.cleanup()

    def test_default_and_custom_style_are_visible_and_persistent(self):
        default = self.app.state()["settings"]["style_rules"]
        self.assertTrue(default.strip())
        custom = "先写概念，后写两句因果。\n保留改变含义的限定，不写引言总结。"
        result = self.app.update_settings({"style_rules": custom})
        self.assertEqual(result["settings"]["style_rules"], custom)
        self.app.close()
        self.app = mod.App(self.temp.name, start_worker=False)
        self.assertEqual(self.app.state()["settings"]["style_rules"], custom)

    def test_whitespace_style_is_rejected_without_mutating_the_old_style(self):
        previous = self.app.state()["settings"]["style_rules"]
        with self.assertRaises(mod.UserError):
            self.app.update_settings({"style_rules": " \n\t "})
        self.assertEqual(self.app.state()["settings"]["style_rules"], previous)

    def test_existing_settings_without_style_migrate_to_a_default(self):
        default = self.app.state()["settings"]["style_rules"]
        self.app.close()
        path = Path(self.temp.name) / "settings.json"
        settings = json.loads(path.read_text(encoding="utf-8"))
        settings.pop("style_rules", None)
        path.write_text(json.dumps(settings), encoding="utf-8")
        self.app = mod.App(self.temp.name, start_worker=False)
        self.assertEqual(self.app.state()["settings"]["style_rules"], default)

    def test_api_and_chat_export_both_use_the_saved_style(self):
        custom = "风格回归标记：把相关论点合并；直接陈述，不增加点评。"
        self.app.update_settings({"style_rules": custom, "model": "mock-model"})
        self.app.capture(source())
        text, _, _ = self.app.export("chat")
        self.assertIn(custom, text)
        requests = []
        class FakeResponse(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self, *args): self.close()
        class FakeOpener:
            def open(self, request, timeout):
                requests.append(json.loads(request.data))
                return FakeResponse(json.dumps({"choices": [{
                    "finish_reason": "stop",
                    "message": {"content": json.dumps({"title": "组织阅读笔记", "summary": "把相关论点放在一起，便于看清因果。"}, ensure_ascii=False)},
                }]}).encode())
        with patch.object(mod.urllib.request, "build_opener", return_value=FakeOpener()):
            result = mod.call_summary_api(self.app.settings, "dummy-not-a-real-key", source())
        self.assertEqual(len(requests), 1)
        self.assertEqual(result[0], "组织阅读笔记")
        sent = "\n".join(message["content"] for message in requests[0]["messages"])
        self.assertIn(custom, sent)
        self.assertNotIn("要表述为“作者认为／主张／声称”", sent)
        self.assertNotIn("笔记：作者认为，业务强", sent)

    def test_saving_style_does_not_rewrite_finished_notes(self):
        result = self.app.capture(source())
        self.app.save_note({"id": result["id"], "summary_title": "原来的标题", "summary": "原来的摘要。", "thought": "我的想法。"})
        original = self.app.markdown()
        self.app.update_settings({"style_rules": "只用短句，保留公式。"})
        self.assertEqual(self.app.markdown(), original)
        self.assertEqual(self.app.jobs.qsize(), 0)

    def test_style_only_change_does_not_enqueue_pending_material(self):
        self.app.update_settings({"api_key": "dummy", "model": "mock", "auto_summarize": True})
        result = self.app.capture(source())
        def source_changed_mid_request(*_):
            self.app.capture(source("这是一篇补全后的更长正文。" * 10))
            return "旧正文摘要", "旧正文对应的笔记不能覆盖新正文。"
        self.app.api_callable = source_changed_mid_request
        self.app._process(self.app.jobs.get_nowait())
        self.assertEqual(self.app.state()["notes"][0]["status"], "pending")
        self.assertEqual(self.app.jobs.qsize(), 0)
        self.app.update_settings({"style_rules": "合并同一主题的内容。"})
        self.assertEqual(self.app.jobs.qsize(), 0)
        self.assertEqual(self.app.state()["notes"][0]["status"], "pending")


if __name__ == "__main__":
    unittest.main(verbosity=2)
