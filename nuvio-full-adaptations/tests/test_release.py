import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

spec = importlib.util.spec_from_file_location("alkovio_release", Path(__file__).parents[1] / "Publish-Test-Release.py")
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)
HEAD = "a" * 40
RUN = "1234567890"


class ReleaseValidationTest(unittest.TestCase):
    def run_record(self, **changes):
        value = {"id": int(RUN), "status": "completed", "conclusion": "success", "head_branch": "main", "head_sha": HEAD,
                 "path": release.WORKFLOW, "workflow_id": 9, "repository": {"full_name": release.REPOSITORY}, "head_repository": {"full_name": release.REPOSITORY}}
        return value | changes

    def test_only_successful_main_run_of_the_exact_workflow_is_accepted(self):
        workflow = {"id": 9, "path": release.WORKFLOW}
        release.validate_run(self.run_record(), workflow, release.REPOSITORY, RUN)
        for change in ({"conclusion": "failure"}, {"status": "in_progress"}, {"head_branch": "other"}, {"head_repository": {"full_name": "other/fork"}}, {"path": "different.yml"}, {"workflow_id": 99}):
            with self.assertRaises(ValueError):
                release.validate_run(self.run_record(**change), workflow, release.REPOSITORY, RUN)

    def test_tv_only_retry_keeps_successful_earlier_mobile_desktop_jobs(self):
        def job(number, target, conclusion="success"):
            return {"id": number, "name": f"Full {target}", "status": "completed", "conclusion": conclusion, "head_sha": HEAD}
        jobs = [job(1, "desktop"), job(2, "mobile"), job(3, "tv", "failure"), job(4, "tv")]
        release.validate_jobs(jobs, HEAD)
        with self.assertRaises(ValueError):
            release.validate_jobs(jobs + [job(5, "desktop", "failure")], HEAD)

    def artifact(self, **changes):
        return {"id": 12, "name": "alkovio-full-mobile-test-app", "created_at": "2026-01-01", "expired": False,
                "digest": "sha256:" + "b" * 64, "workflow_run": {"id": int(RUN), "head_sha": HEAD, "head_branch": "main"}} | changes

    def test_artifacts_require_same_run_head_exact_name_and_digest(self):
        item = self.artifact()
        self.assertEqual(item, release.select_artifact([item], item["name"], RUN, HEAD))
        for change in ({"expired": True}, {"name": "different"}, {"digest": None}, {"workflow_run": {"id": 99, "head_sha": HEAD, "head_branch": "main"}}, {"workflow_run": {"id": int(RUN), "head_sha": "c" * 40, "head_branch": "main"}}):
            with self.assertRaises(ValueError):
                release.select_artifact([self.artifact(**change)], item["name"], RUN, HEAD)

    def test_receipt_identity_and_source_patch_are_verified(self):
        patch_bytes = b"fixture-source-patch"
        patch_hash = hashlib.sha256(patch_bytes).hexdigest()
        manifest = {"commit": HEAD, "archiveSha256": "d" * 64, "patchSha256": patch_hash, "applicationId": "fr.alkoscan.nuviotest.mobile"}
        receipt = {"formatVersion": 1, "target": "mobile", "applicationId": manifest["applicationId"], "variant": "fullDebug", "upstreamRepository": "https://github.com/NuvioMedia/NuvioMobile", "upstreamCommit": HEAD, "upstreamArchiveSha256": "d" * 64, "patchSha256": patch_hash}
        release.validate_receipt("mobile", receipt, manifest, patch_bytes)
        for change in ({"applicationId": "com.official.app"}, {"upstreamCommit": "e" * 40}, {"patchSha256": "f" * 64}, {"target": "tv"}):
            with self.assertRaises(ValueError):
                release.validate_receipt("mobile", receipt | change, manifest, patch_bytes)

    def test_existing_release_or_tag_is_never_overwritten(self):
        with patch.object(release, "gh_json", return_value={"id": 12}):
            with self.assertRaises(ValueError):
                release.require_unused_release(release.REPOSITORY)

    def test_a_403_is_not_mistaken_for_a_missing_release(self):
        for code in (403, 404):
            response = subprocess.CompletedProcess([], 1, f"HTTP/2.0 {code} Error\ncontent-type: application/json\n\n{{}}", "")
            with patch.object(release.subprocess, "run", return_value=response):
                if code == 404:
                    self.assertIsNone(release.gh_json("fixture", optional=True))
                else:
                    with self.assertRaises(ValueError):
                        release.gh_json("fixture", optional=True)

    def outer_archive(self, directory, entry, content):
        result = directory / "artifact.zip"
        with zipfile.ZipFile(result, "w") as archive:
            archive.writestr(entry, content)
        return result

    def test_original_apk_bytes_are_copied_without_resigning(self):
        apk = io.BytesIO()
        with zipfile.ZipFile(apk, "w") as archive:
            archive.writestr("AndroidManifest.xml", b"fixture-manifest")
            archive.writestr("classes.dex", b"fixture-dex")
        original = apk.getvalue()
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            result = release.extract_application("mobile", self.outer_archive(root, "androidApp-full-debug.apk", original), root)
            self.assertEqual("Alkovio-Telephone-Test-0.1.1.apk", result.name)
            self.assertEqual(original, result.read_bytes())
            self.assertEqual(hashlib.sha256(original).hexdigest(), release.sha256(result))

    def test_windows_zip_is_copied_without_recompression(self):
        portable = io.BytesIO()
        with zipfile.ZipFile(portable, "w") as archive:
            archive.writestr("AlkoscanNuvioTest/AlkoscanNuvioTest.exe", b"MZfixture")
        original = portable.getvalue()
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            result = release.extract_application("desktop", self.outer_archive(root, "AlkoscanNuvioTest-Windows.zip", original), root)
            self.assertEqual(original, result.read_bytes())

    def test_unexpected_or_escaping_archive_entry_is_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            archive = self.outer_archive(root, "../androidApp-full-debug.apk", b"fixture")
            with self.assertRaises(ValueError):
                release.extract_application("mobile", archive, root)


if __name__ == "__main__":
    unittest.main()
