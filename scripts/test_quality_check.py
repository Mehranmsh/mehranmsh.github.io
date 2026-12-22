import pathlib
import unittest

class TestGeneratedSourceContract(unittest.TestCase):
    def test_source_is_non_empty(self):
        source_text = pathlib.Path(__file__).with_name("quality-check.py").read_text(encoding='utf-8')
        self.assertTrue(source_text.strip())

    def test_source_declares___init__(self):
        source_text = pathlib.Path(__file__).with_name("quality-check.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+__init__\\s*\\(")

    def test_source_declares_handle_starttag(self):
        source_text = pathlib.Path(__file__).with_name("quality-check.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+handle_starttag\\s*\\(")

    def test_source_declares_handle_data(self):
        source_text = pathlib.Path(__file__).with_name("quality-check.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+handle_data\\s*\\(")

    def test_source_declares_handle_endtag(self):
        source_text = pathlib.Path(__file__).with_name("quality-check.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+handle_endtag\\s*\\(")

    def test_source_declares_run_node_check(self):
        source_text = pathlib.Path(__file__).with_name("quality-check.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+run_node_check\\s*\\(")

    def test_source_declares_run_runner_inline_node_checks(self):
        source_text = pathlib.Path(__file__).with_name("quality-check.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+run_runner_inline_node_checks\\s*\\(")

    def test_source_declares_main(self):
        source_text = pathlib.Path(__file__).with_name("quality-check.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+main\\s*\\(")

    def test_source_declares_InlineScripts(self):
        source_text = pathlib.Path(__file__).with_name("quality-check.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*class\\s+InlineScripts\\s*[:(]")
