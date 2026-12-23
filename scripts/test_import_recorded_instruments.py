import pathlib
import unittest

class TestGeneratedSourceContract(unittest.TestCase):
    def test_source_is_non_empty(self):
        source_text = pathlib.Path(__file__).with_name("import-recorded-instruments.py").read_text(encoding='utf-8')
        self.assertTrue(source_text.strip())

    def test_source_declares_read_url(self):
        source_text = pathlib.Path(__file__).with_name("import-recorded-instruments.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+read_url\\s*\\(")

    def test_source_declares_midi(self):
        source_text = pathlib.Path(__file__).with_name("import-recorded-instruments.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+midi\\s*\\(")

    def test_source_declares_parse_sample(self):
        source_text = pathlib.Path(__file__).with_name("import-recorded-instruments.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+parse_sample\\s*\\(")

    def test_source_declares_main(self):
        source_text = pathlib.Path(__file__).with_name("import-recorded-instruments.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+main\\s*\\(")

    def test_source_declares_download(self):
        source_text = pathlib.Path(__file__).with_name("import-recorded-instruments.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+download\\s*\\(")
