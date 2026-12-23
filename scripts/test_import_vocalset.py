import pathlib
import unittest

class TestGeneratedSourceContract(unittest.TestCase):
    def test_source_is_non_empty(self):
        source_text = pathlib.Path(__file__).with_name("import-vocalset.py").read_text(encoding='utf-8')
        self.assertTrue(source_text.strip())

    def test_source_declares_fetch(self):
        source_text = pathlib.Path(__file__).with_name("import-vocalset.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+fetch\\s*\\(")

    def test_source_declares_read_wav(self):
        source_text = pathlib.Path(__file__).with_name("import-vocalset.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+read_wav\\s*\\(")

    def test_source_declares_rms_frames(self):
        source_text = pathlib.Path(__file__).with_name("import-vocalset.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+rms_frames\\s*\\(")

    def test_source_declares_stable_bounds(self):
        source_text = pathlib.Path(__file__).with_name("import-vocalset.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+stable_bounds\\s*\\(")

    def test_source_declares_estimate_pitch(self):
        source_text = pathlib.Path(__file__).with_name("import-vocalset.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+estimate_pitch\\s*\\(")

    def test_source_declares_make_loop(self):
        source_text = pathlib.Path(__file__).with_name("import-vocalset.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+make_loop\\s*\\(")

    def test_source_declares_write_wav(self):
        source_text = pathlib.Path(__file__).with_name("import-vocalset.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+write_wav\\s*\\(")

    def test_source_declares_main(self):
        source_text = pathlib.Path(__file__).with_name("import-vocalset.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+main\\s*\\(")
