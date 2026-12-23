import pathlib
import unittest

class TestGeneratedSourceContract(unittest.TestCase):
    def test_source_is_non_empty(self):
        source_text = pathlib.Path(__file__).with_name("import-additional-instruments.py").read_text(encoding='utf-8')
        self.assertTrue(source_text.strip())

    def test_source_declares_get(self):
        source_text = pathlib.Path(__file__).with_name("import-additional-instruments.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+get\\s*\\(")

    def test_source_declares_midi(self):
        source_text = pathlib.Path(__file__).with_name("import-additional-instruments.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+midi\\s*\\(")

    def test_source_declares_import_setar_commons(self):
        source_text = pathlib.Path(__file__).with_name("import-additional-instruments.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+import_setar_commons\\s*\\(")

    def test_source_declares_import_drum_and_percussion_banks(self):
        source_text = pathlib.Path(__file__).with_name("import-additional-instruments.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+import_drum_and_percussion_banks\\s*\\(")

    def test_source_declares_import_handpan_bank(self):
        source_text = pathlib.Path(__file__).with_name("import-additional-instruments.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+import_handpan_bank\\s*\\(")

    def test_source_declares_import_xylophone_bank(self):
        source_text = pathlib.Path(__file__).with_name("import-additional-instruments.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+import_xylophone_bank\\s*\\(")

    def test_source_declares_import_violin_bank(self):
        source_text = pathlib.Path(__file__).with_name("import-additional-instruments.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+import_violin_bank\\s*\\(")

    def test_source_declares_main(self):
        source_text = pathlib.Path(__file__).with_name("import-additional-instruments.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+main\\s*\\(")
