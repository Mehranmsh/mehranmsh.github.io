import pathlib
import unittest

class TestGeneratedSourceContract(unittest.TestCase):
    def test_source_is_non_empty(self):
        source_text = pathlib.Path(__file__).with_name("browser-smoke.py").read_text(encoding='utf-8')
        self.assertTrue(source_text.strip())

    def test_source_declares_log_message(self):
        source_text = pathlib.Path(__file__).with_name("browser-smoke.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+log_message\\s*\\(")

    def test_source_declares_make_test_wav(self):
        source_text = pathlib.Path(__file__).with_name("browser-smoke.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+make_test_wav\\s*\\(")

    def test_source_declares_make_test_midi(self):
        source_text = pathlib.Path(__file__).with_name("browser-smoke.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+make_test_midi\\s*\\(")

    def test_source_declares_export_track_audio(self):
        source_text = pathlib.Path(__file__).with_name("browser-smoke.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+export_track_audio\\s*\\(")

    def test_source_declares_main(self):
        source_text = pathlib.Path(__file__).with_name("browser-smoke.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+main\\s*\\(")

    def test_source_declares_mock_songwriter(self):
        source_text = pathlib.Path(__file__).with_name("browser-smoke.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+mock_songwriter\\s*\\(")

    def test_source_declares_mock_conditioning(self):
        source_text = pathlib.Path(__file__).with_name("browser-smoke.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+mock_conditioning\\s*\\(")

    def test_source_declares_capture_training_download(self):
        source_text = pathlib.Path(__file__).with_name("browser-smoke.py").read_text(encoding='utf-8')
        self.assertRegex(source_text, "(?m)^\\s*(?:async\\s+)?def\\s+capture_training_download\\s*\\(")
