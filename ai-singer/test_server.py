import ast
import pathlib
import unittest

SOURCE_PATH = pathlib.Path(__file__).with_name("server.py")
EXPECTED_PUBLIC_DECLARATIONS = ["enforce_api_limits","health","note_name_to_midi","piano_roll_to_melody","submit_job","read_job_status","read_job_events","stop_job","validate_job","analyze_lyrics","analyze_job","align_job","prepare_job_conditioning","plan_phoneme_timing","prepare_model_conditioning","validate_model_conditioning"]

class TestServerStaticContract(unittest.TestCase):
    def test_source_parses_as_python(self):
        tree = ast.parse(SOURCE_PATH.read_text(encoding="utf-8"))
        self.assertIsInstance(tree, ast.Module)

    def test_public_top_level_api_is_stable(self):
        tree = ast.parse(SOURCE_PATH.read_text(encoding="utf-8"))
        declarations = [node.name for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and not node.name.startswith("_")]
        self.assertEqual(declarations, EXPECTED_PUBLIC_DECLARATIONS)

if __name__ == "__main__":
    unittest.main()
