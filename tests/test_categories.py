"""Offline checks for local categories, legacy migration, and manual overrides."""
import importlib.util
import io
import json
import os
from pathlib import Path
import sqlite3
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("category_notes_app", ROOT / "app.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def source(answer="123", **changes):
    item = {
        "url": "https://www.zhihu.com/question/42/answer/" + answer,
        "title": "科研论文怎样阅读", "author": "测试作者",
        "text": "科研论文中的物理假设决定推导的适用范围。", "complete": True,
        "captured_at": "2026-12-26T16:00:00-05:00", "captured_date": "2026-12-26",
        "source": "manual", "warnings": [],
    }
    item.update(changes)
    return item


class CategoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.env = mock.patch.dict(os.environ, {"OPENAI_API_KEY": "", "ZHIHU_NOTES_API_KEY": ""})
        self.env.start()
        self.provider = mock.Mock(return_value=("科研中的假设", "论文需要说明物理假设的适用条件。"))
        self.app = module.App(self.temp.name, start_worker=False, api_callable=self.provider)

    def tearDown(self):
        self.app.close()
        self.env.stop()
        self.temp.cleanup()

    def note(self, identity="answer:123"):
        return next(note for note in self.app.state()["notes"] if note["id"] == identity)

    def save(self, identity="answer:123", title="科研笔记", summary="论文中的物理假设必须明确。"):
        self.app.save_note({"id": identity, "summary_title": title, "summary": summary, "thought": "自己的想法"})

    def configure(self):
        self.app.update_settings({"api_key": "fake-local-test-key", "model": "mock-model", "auto_summarize": True})

    def make_legacy_database(self):
        """Create the actual pre-category schema in this test's private temp dir."""
        self.app.close()
        path = Path(self.temp.name) / "notes.sqlite3"
        path.unlink()
        with sqlite3.connect(str(path)) as db:
            db.row_factory = sqlite3.Row
            db.executescript("""
                CREATE TABLE notes (
                    id TEXT PRIMARY KEY, url TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
                    author TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '',
                    complete INTEGER NOT NULL DEFAULT 0, warnings TEXT NOT NULL DEFAULT '[]',
                    captured_at TEXT NOT NULL, captured_date TEXT NOT NULL, source TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL, summary_title TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '',
                    thought TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE existing (id TEXT PRIMARY KEY, url TEXT NOT NULL);
            """)
            db.execute("""INSERT INTO notes
                (id,url,title,author,text,complete,warnings,captured_at,captured_date,source,status,summary_title,summary,thought,error,revision)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (
                    "answer:123", source()["url"], "白条的利息与债务", "旧作者", "原文提到贷款利率与利息成本。", 1,
                    '["文字内容"]', source()["captured_at"], source()["captured_date"], "like", "done",
                    "借贷成本", "贷款的利息需要按剩余本金判断。", "保留旧想法", "", 7,
                ))
            db.execute("INSERT INTO existing (id,url) VALUES (?,?)", ("answer:999", "https://www.zhihu.com/answer/999"))
            before = dict(db.execute("SELECT * FROM notes").fetchone())
        return before

    def test_representative_topics_get_the_expected_coarse_category(self):
        examples = [
            ("科研品味", "把论文中的具体问题抽象成共性问题。", "学习科研"),
            ("面试怎样谈工资", "先了解岗位的薪资范围，再讨论自己的经历。", "职场工作"),
            ("拖延和内耗", "降低对完美的要求，先启动一个小任务。", "心理成长"),
            ("维系朋友之间的友谊", "尊重对方的边界，保持适度联系。", "人际关系"),
            ("睡眠与营养", "建立稳定作息，合理安排饮食。", "生活健康"),
            ("白条的利息与债务", "分期付款的成本与利息计算方式有关。", "财经"),
            ("大模型与开源软件", "程序可以先跑起来，再逐步理解算法。", "科技"),
            ("历史中的政治制度", "国家制度会受到长期文化和权力关系影响。", "社会人文"),
        ]
        for title, summary, expected in examples:
            with self.subTest(title=title):
                self.assertEqual(module.classify_category(title=title, summary=summary), expected)

    def test_uncertain_conflicting_and_substring_matches_stay_other(self):
        for values in (
            {},
            {"title": "几点观察", "summary": "也许如此，要看具体情况。"},
            {"title": "股票与睡眠"},
            {"title": "学习"},
            {"title": "SAID", "text": "plain words about a walk"},
            {"text": "股票 " * 100},
            {"text": "https://example.test/ai/python/github"},
        ):
            with self.subTest(values=values):
                self.assertEqual(module.classify_category(**values), "其他")

    def test_titles_and_summaries_outweigh_long_source_tangents(self):
        self.assertEqual(module.classify_category(title="论文阅读和科研", text="股票 基金 贷款 银行 债券 利息 " * 500), "学习科研")
        self.assertEqual(module.classify_category(summary_title="合理安排睡眠和饮食", summary="根据营养需求调整饮食。", text="算法 开源 软件 编程 " * 500), "生活健康")
        self.assertEqual(module.classify_category(title="随手一记", text="论文中的物理假设决定模型推导适用的范围。"), "学习科研")

    def test_legacy_schema_migrates_without_changing_content_or_revision(self):
        before = self.make_legacy_database()
        self.app = module.App(self.temp.name, start_worker=False, api_callable=self.provider)
        after = dict(self.app.db.execute("SELECT * FROM notes WHERE id='answer:123'").fetchone())
        self.assertEqual({key: after[key] for key in before}, before)
        self.assertEqual(after["category"], "财经")
        self.assertIs(self.note()["category_manual"], False)
        self.assertEqual(self.app.db.execute("SELECT COUNT(*) FROM existing").fetchone()[0], 1)
        self.assertEqual(self.app.jobs.qsize(), 0)
        self.provider.assert_not_called()
        self.assertIn("保留旧想法", self.app.export("markdown")[0])
        self.app.close()
        self.app = module.App(self.temp.name, start_worker=False, api_callable=self.provider)
        self.assertEqual(self.note()["category"], "财经")

    def test_failed_backfill_rolls_back_schema_changes_and_preserves_legacy_data(self):
        before = self.make_legacy_database()
        with mock.patch.object(module, "classify_category", side_effect=RuntimeError("模拟回填失败")):
            with self.assertRaisesRegex(RuntimeError, "模拟回填失败"):
                module.App(self.temp.name, start_worker=False, api_callable=self.provider)
        with sqlite3.connect(str(Path(self.temp.name) / "notes.sqlite3")) as db:
            db.row_factory = sqlite3.Row
            columns = {row["name"] for row in db.execute("PRAGMA table_info(notes)")}
            self.assertNotIn("category", columns)
            self.assertNotIn("category_manual", columns)
            self.assertEqual(dict(db.execute("SELECT * FROM notes").fetchone()), before)
        self.app = module.App(self.temp.name, start_worker=False, api_callable=self.provider)
        self.assertEqual(self.note()["category"], "财经")

    def test_auto_category_refreshes_on_capture_completion_and_note_edits(self):
        self.app.capture(source(title="随手一记", text="还没有完整内容。", complete=False))
        self.assertEqual(self.note()["category"], "其他")
        self.app.capture(source(title="随手一记", text="大模型的软件实现涉及编程与算法。" * 2))
        self.assertEqual(self.note()["category"], "科技")
        self.save(title="睡眠和营养", summary="建立规律睡眠，合理安排饮食和营养。")
        self.assertEqual(self.note()["category"], "生活健康")
        self.assertIs(self.note()["category_manual"], False)
        self.provider.assert_not_called()

    def test_manual_category_survives_recapture_edit_and_restart(self):
        self.app.capture(source())
        result = self.app.set_category("answer:123", "财经")
        self.assertIs(result["category_manual"], True)
        self.app.capture(source(title="运动与营养", text="合理安排睡眠、营养和运动。" * 10))
        self.save(title="睡眠和营养", summary="规律的睡眠和合理的饮食。")
        self.assertEqual(self.note()["category"], "财经")
        self.app.close()
        self.app = module.App(self.temp.name, start_worker=False, api_callable=self.provider)
        self.assertEqual(self.note()["category"], "财经")
        self.assertIs(self.note()["category_manual"], True)
        self.provider.assert_not_called()

    def test_manual_other_and_restore_auto_are_distinct(self):
        self.app.capture(source(title="随手一记"))
        self.app.set_category("answer:123", "其他")
        self.app.capture(source(title="随手一记", text=source()["text"] * 3))
        self.assertEqual(self.note()["category"], "其他")
        self.assertIs(self.note()["category_manual"], True)
        result = self.app.set_category("answer:123", "")
        self.assertEqual(result["category"], "学习科研")
        self.assertIs(result["category_manual"], False)
        self.save(title="睡眠和营养", summary="合理安排饮食，保证睡眠。")
        self.assertEqual(self.note()["category"], "生活健康")

    def test_category_change_does_not_touch_status_revision_queue_or_markdown(self):
        self.app.capture(source())
        self.save()
        self.configure()
        self.app.capture(source("456"))
        original_markdown = (Path(self.temp.name) / "notes.md").read_bytes()
        count = self.app.jobs.qsize()
        for identity in ("answer:123", "answer:456"):
            before = dict(self.app.db.execute("SELECT * FROM notes WHERE id=?", (identity,)).fetchone())
            token = self.app._job_tokens.get(identity)
            for category in ("人际关系", ""):
                result = self.app.set_category(identity, category)
                self.assertEqual(result["state"], self.app.state())
                after = dict(self.app.db.execute("SELECT * FROM notes WHERE id=?", (identity,)).fetchone())
                for field in before:
                    if field not in ("category", "category_manual"):
                        self.assertEqual(after[field], before[field], field)
                self.assertIs(self.app._job_tokens.get(identity), token)
                self.assertEqual(self.app.jobs.qsize(), count)
                self.assertEqual((Path(self.temp.name) / "notes.md").read_bytes(), original_markdown)
        self.provider.assert_not_called()
        self.app._process(self.app.jobs.get_nowait())
        self.provider.assert_called_once()
        self.assertEqual(self.note("answer:456")["status"], "done")

    def test_generated_summary_refreshes_auto_category_with_one_normal_api_call(self):
        self.configure()
        self.provider.return_value = ("带团队和培养员工", "领导要提供容错空间，并支持团队完成业务。")
        self.app.capture(source(title="随手一记", text="一段不含明确主题词的完整正文。"))
        self.assertEqual(self.note()["category"], "其他")
        self.app._process(self.app.jobs.get_nowait())
        self.assertEqual(self.note()["category"], "职场工作")
        self.assertIs(self.note()["category_manual"], False)
        self.provider.assert_called_once()

    def test_manual_override_during_generation_survives_without_invalidating_summary(self):
        self.configure()
        self.app.capture(source())
        before = self.app.db.execute("SELECT revision FROM notes WHERE id='answer:123'").fetchone()[0]

        def generate(*args):
            self.app.set_category("answer:123", "社会人文")
            return "大模型与开源软件", "开源软件为大模型提供编程工具。"

        self.provider.side_effect = generate
        self.app._process(self.app.jobs.get_nowait())
        note = self.note()
        self.assertEqual(note["category"], "社会人文")
        self.assertIs(note["category_manual"], True)
        self.assertEqual(note["status"], "done")
        self.assertEqual(note["summary_title"], "大模型与开源软件")
        self.assertEqual(self.app.db.execute("SELECT revision FROM notes WHERE id='answer:123'").fetchone()[0], before)
        self.provider.assert_called_once()

    def test_state_and_json_expose_categories_without_changing_markdown(self):
        self.app.capture(source(category="财经", category_manual=True))
        self.assertEqual(self.note()["category"], "学习科研")
        self.assertIs(self.note()["category_manual"], False)  # Capture cannot forge an override.
        self.save()
        before = self.app.export("markdown")[0]
        self.app.set_category("answer:123", "生活健康")
        expected = ["学习科研", "职场工作", "心理成长", "人际关系", "生活健康", "财经", "科技", "社会人文", "其他"]
        self.assertEqual(self.app.state()["categories"], expected)
        exported = json.loads(self.app.export("json")[0])["items"][0]
        self.assertEqual(exported["category"], "生活健康")
        self.assertIs(exported["category_manual"], True)
        self.assertEqual(self.app.export("markdown")[0], before)

    def request(self, token, body, origin=None):
        headers = {"Host": "127.0.0.1:8765", "X-ZN-Token": token, "Content-Type": "application/json"}
        if origin is not None:
            headers["Origin"] = origin
        data = json.dumps(body).encode("utf-8")
        headers["Content-Length"] = str(len(data))
        raw = ("POST /api/note/category HTTP/1.0\r\n" + "\r\n".join(key + ": " + value for key, value in headers.items()) + "\r\n\r\n").encode() + data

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

    def test_category_endpoint_requires_admin_and_supports_restoring_auto(self):
        self.app.capture(source())
        body = {"id": "answer:123", "category": "财经"}
        for token in ("", "wrong-token", self.app.capture_token):
            status, _ = self.request(token, body)
            self.assertEqual(status, 401)
            self.assertIs(self.note()["category_manual"], False)
        status, _ = self.request(self.app.dashboard_token, body, origin="https://www.zhihu.com")
        self.assertEqual(status, 403)
        status, result = self.request(self.app.dashboard_token, body)
        self.assertEqual(status, 200)
        self.assertEqual(result["id"], "answer:123")
        self.assertEqual(result["category"], "财经")
        self.assertIs(result["category_manual"], True)
        self.assertEqual(result["state"], self.app.state())
        status, result = self.request(self.app.dashboard_token, {"id": "answer:123", "category": ""})
        self.assertEqual(status, 200)
        self.assertEqual(result["category"], "学习科研")
        self.assertIs(result["category_manual"], False)

    def test_invalid_categories_and_ids_are_rejected_without_mutation(self):
        self.app.capture(source())
        self.app.set_category("answer:123", "心理成长")
        original = self.app.state()
        invalid = [{"id": "answer:123", "category": value} for value in (None, False, [], " ", "购物", "财经 ")]
        invalid.extend([{}, {"id": "answer:123"}, {"id": "answer:999", "category": "科技"}, {"id": ["answer:123"], "category": "科技"}])
        for body in invalid:
            with self.subTest(body=body):
                status, _ = self.request(self.app.dashboard_token, body)
                self.assertEqual(status, 400)
                self.assertEqual(self.app.state(), original)
        self.provider.assert_not_called()


if __name__ == "__main__":
    unittest.main(verbosity=2)
