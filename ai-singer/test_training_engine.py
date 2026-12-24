import ast
import pathlib
import unittest

SOURCE_PATH = pathlib.Path(__file__).with_name("training_engine.py")
EXPECTED_PUBLIC_DECLARATIONS = ["TrainingConfig","compute_training_loss","train_one_epoch","evaluate","save_checkpoint","load_checkpoint"]

class TestTrainingEngineStaticContract(unittest.TestCase):
    def test_source_parses_as_python(self):
        tree = ast.parse(SOURCE_PATH.read_text(encoding="utf-8"))
        self.assertIsInstance(tree, ast.Module)

    def test_public_top_level_api_is_stable(self):
        tree = ast.parse(SOURCE_PATH.read_text(encoding="utf-8"))
        declarations = [node.name for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and not node.name.startswith("_")]
        self.assertEqual(declarations, EXPECTED_PUBLIC_DECLARATIONS)

if __name__ == "__main__":
    unittest.main()
