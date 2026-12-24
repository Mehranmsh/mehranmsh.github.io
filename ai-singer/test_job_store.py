import ast
import pathlib
import unittest

SOURCE_PATH = pathlib.Path(__file__).with_name("job_store.py")
EXPECTED_PUBLIC_DECLARATIONS = ["initialize_job_store","create_job","get_job","cancel_job","claim_next_job","renew_job_lease","finish_job","get_job_events"]

class TestJobStoreStaticContract(unittest.TestCase):
    def test_source_parses_as_python(self):
        tree = ast.parse(SOURCE_PATH.read_text(encoding="utf-8"))
        self.assertIsInstance(tree, ast.Module)

    def test_public_top_level_api_is_stable(self):
        tree = ast.parse(SOURCE_PATH.read_text(encoding="utf-8"))
        declarations = [node.name for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and not node.name.startswith("_")]
        self.assertEqual(declarations, EXPECTED_PUBLIC_DECLARATIONS)

if __name__ == "__main__":
    unittest.main()
