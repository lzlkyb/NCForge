import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
import zipfile

spec = importlib.util.spec_from_file_location("display_compare", Path(__file__).with_name("compare-display-diagnostics.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def snapshot(width=220, version=1):
    return {"browser": {"referenceAfterProbe": {"version": version, "metrics": [
        {"role": role, "weight": weight, "fontSize": 13, "latinWidth": width, "chineseWidth": 143}
        for role in ("interface", "code") for weight in (400, 500, 600)]}}}


class DisplayComparisonTests(unittest.TestCase):
    def test_missing_values_are_not_equal(self):
        report = module.compare({}, {})
        self.assertIn("缺少 display.json", report)
        self.assertIn("不可比较", report)
        self.assertNotIn("| 相同 |", report)

    def test_fixed_metrics_compare_by_role_and_weight(self):
        left, right = snapshot(), snapshot(240)
        right["browser"]["referenceAfterProbe"]["metrics"].reverse()
        report = module.compare(left, right)
        self.assertIn("| code / 600 / 英文 | 220 | 240 | 不同 |", report)
        self.assertIn("| interface / 400 / 中文 | 143 | 143 | 相同 |", report)

    def test_different_protocol_versions_are_not_compared(self):
        report = module.compare(snapshot(), snapshot(version=2))
        self.assertNotIn("code / 600", report)
        self.assertIn("不可比较", report)

    def test_only_display_json_is_read_from_zip(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as directory:
            path = Path(directory) / "evidence.zip"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("display.json", json.dumps(snapshot()))
                archive.writestr("logs/private.log", "secret SQL")
                archive.writestr("state.json", "private connection")
            data = module.read_display(path)
            self.assertEqual(data, snapshot())
            self.assertNotIn("secret", module.compare(data, data))

    def test_old_zip_and_oversized_display(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as directory:
            path = Path(directory) / "evidence.zip"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("meta.json", "{}")
            self.assertEqual(module.read_display(path), {})
            with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                archive.writestr("display.json", "x" * (module.MAX_DISPLAY_BYTES + 1))
            with self.assertRaises(ValueError):
                module.read_display(path)

    def test_null_sections_do_not_crash_or_claim_equality(self):
        report = module.compare({"browser": None}, {"browser": {"fonts": None}})
        self.assertNotIn("| 相同 |", report)

    def test_html_and_table_delimiters_are_escaped(self):
        self.assertEqual(module.cell("<img>|x\ny"), "&lt;img&gt;\\|x y")


if __name__ == "__main__":
    unittest.main()
