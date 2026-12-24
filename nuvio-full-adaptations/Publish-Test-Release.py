"""Validate one successful Full run, then optionally publish its existing binaries."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import tempfile
import zipfile

REPOSITORY = "stalkodiques/alkovio"
WORKFLOW = ".github/workflows/full-clients-test.yml"
TAG = "alkovio-test-0.1.1"
TARGETS = {
    "tv": ("NuvioTV", "fr.alkoscan.nuviotest.tv", "app-full-universal-debug.apk", "Alkovio-TV-Test-0.1.1.apk"),
    "mobile": ("NuvioMobile", "fr.alkoscan.nuviotest.mobile", "androidApp-full-debug.apk", "Alkovio-Telephone-Test-0.1.1.apk"),
    "desktop": ("NuvioDesktop", "AlkoscanNuvioTest", "AlkoscanNuvioTest-Windows.zip", "Alkovio-Windows-Test-0.1.1.zip"),
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha256(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def gh_json(endpoint, *, optional=False, pages=False):
    arguments = ["gh", "api", "--hostname", "github.com", endpoint]
    if optional:
        arguments.append("--include")
    if pages:
        arguments += ["--paginate", "--slurp"]
    result = subprocess.run(arguments, capture_output=True, encoding="utf-8", timeout=120)
    body = result.stdout.lstrip("\ufeff")
    if optional:
        status = re.match(r"HTTP/\S+\s+(\d{3})[^\n]*\n", body)
        require(status is not None, "GitHub did not return an HTTP status for the existing-release check.")
        if status[1] == "404":
            return None
        require(status[1] == "200" and result.returncode == 0, "GitHub existing-release check failed; publication stopped.")
        body = re.split(r"\r?\n\r?\n", body, maxsplit=1)[-1]
    require(result.returncode == 0, "GitHub API request failed; publication stopped.")
    return json.loads(body)


def validate_run(run, workflow, repository, run_id):
    require(str(run.get("id")) == run_id, "Unexpected source run id.")
    require(run.get("status") == "completed" and run.get("conclusion") == "success", "The source Full run must be completed and successful.")
    require(run.get("head_branch") == "main", "The source run must come from main.")
    for field in ("repository", "head_repository"):
        require(run.get(field, {}).get("full_name", "").lower() == repository.lower(), "The source run must belong to this repository, without a fork.")
    require(run.get("path") == WORKFLOW and workflow.get("path") == WORKFLOW and run.get("workflow_id") == workflow.get("id"), "Unexpected source workflow.")
    require(re.fullmatch(r"[0-9a-f]{40}", run.get("head_sha") or "") is not None, "Invalid source commit.")


def validate_jobs(jobs, head):
    # A TV-only retry keeps the earlier successful Mobile/Desktop jobs.
    for target in TARGETS:
        matches = [job for job in jobs if job.get("name") == f"Full {target}"]
        require(matches, f"Missing source job for {target}.")
        latest = max(matches, key=lambda job: job["id"])
        require(latest.get("status") == "completed" and latest.get("conclusion") == "success" and latest.get("head_sha") == head, f"The latest {target} job is not successful for the source commit.")


def select_artifact(artifacts, name, run_id, head):
    matches = [artifact for artifact in artifacts if artifact.get("name") == name and not artifact.get("expired")]
    require(matches, f"Missing or expired artifact: {name}.")
    artifact = max(matches, key=lambda item: (item.get("created_at", ""), item["id"]))
    origin = artifact.get("workflow_run", {})
    require(str(origin.get("id")) == run_id and origin.get("head_sha") == head and origin.get("head_branch") == "main", f"Unexpected artifact origin: {name}.")
    require(re.fullmatch(r"sha256:[0-9a-f]{64}", artifact.get("digest") or "") is not None, f"Missing artifact digest: {name}.")
    return artifact


def download_artifact(repository, artifact, destination):
    # Native stdout goes straight into a binary file, never through text redirection.
    with destination.open("wb") as stream:
        result = subprocess.run(["gh", "api", "--hostname", "github.com", f"repos/{repository}/actions/artifacts/{artifact['id']}/zip"], stdout=stream, stderr=subprocess.PIPE, timeout=600)
    require(result.returncode == 0, "Artifact download failed.")
    require(sha256(destination) == artifact["digest"].removeprefix("sha256:"), "Artifact digest mismatch.")


def source_file(repository, head, relative):
    response = gh_json(f"repos/{repository}/contents/{relative}?ref={head}")
    require(response.get("encoding") == "base64", "Unexpected source file encoding.")
    return base64.b64decode(response["content"])


def validate_receipt(target, receipt, manifest, patch):
    project, identity, _, _ = TARGETS[target]
    source = manifest["upstream"] if target == "tv" else manifest
    require(receipt.get("formatVersion") == 1 and receipt.get("target") == target, "Unexpected build provenance format or target.")
    require(receipt.get("applicationId") == identity and manifest.get("applicationId") == identity, "Unexpected application identity.")
    require(receipt.get("upstreamRepository") == f"https://github.com/NuvioMedia/{project}", "Unexpected upstream repository.")
    for field, expected in (("upstreamCommit", source["commit"]), ("upstreamArchiveSha256", source["archiveSha256"]), ("patchSha256", hashlib.sha256(patch).hexdigest())):
        require(receipt.get(field) == expected, f"Build provenance mismatch: {target}/{field}.")
    require(receipt.get("variant") == ("portableWindows" if target == "desktop" else "fullDebug"), "Unexpected build variant.")
    if target != "tv":
        require(manifest.get("patchSha256") == receipt["patchSha256"], "Source patch/provenance mismatch.")


def receipt_from_archive(path):
    with zipfile.ZipFile(path) as archive:
        receipts = [entry for entry in archive.infolist() if PurePosixPath(entry.filename.replace("\\", "/")).name == "build-provenance.json"]
        require(len(receipts) == 1 and receipts[0].file_size <= 65536, "Expected one bounded build-provenance.json in reports.")
        return json.loads(archive.read(receipts[0]).decode("utf-8-sig"))


def extract_application(target, path, output):
    _, _, original_name, asset_name = TARGETS[target]
    destination = output / asset_name
    with zipfile.ZipFile(path) as archive:
        files = [entry for entry in archive.infolist() if not entry.is_dir()]
        require(len(files) == 1 and files[0].filename == original_name and 0 < files[0].file_size <= 1500000000, f"Unexpected application files for {target}.")
        with archive.open(files[0]) as source, destination.open("wb") as result:
            shutil.copyfileobj(source, result, length=1024 * 1024)
    # The successful build collector already checked the APK package id. Verify the
    # package shape here without rebuilding, resigning, or extracting its contents.
    with zipfile.ZipFile(destination) as application:
        names = [name.replace("\\", "/") for name in application.namelist()]
        if target != "desktop":
            require("AndroidManifest.xml" in names and "classes.dex" in names, "Unexpected APK package.")
        else:
            for name in names:
                require(name.startswith("AlkoscanNuvioTest/") and ".." not in PurePosixPath(name).parts, "Unexpected portable Windows root.")
            launcher = "AlkoscanNuvioTest/AlkoscanNuvioTest.exe"
            require(launcher in names, "Missing portable Windows launcher.")
            # Compress-Archive preserves this path in the current build workflow.
            original = next(name for name in application.namelist() if name.replace("\\", "/") == launcher)
            with application.open(original) as executable:
                require(executable.read(2) == b"MZ", "Unexpected portable Windows executable.")
    return destination


def require_unused_release(repository):
    for endpoint in (f"repos/{repository}/releases/tags/{TAG}", f"repos/{repository}/git/ref/tags/{TAG}"):
        require(gh_json(endpoint, optional=True) is None, "This test release or tag already exists; nothing will be overwritten.")


def prepare(repository, run_id, output):
    require(repository == REPOSITORY and re.fullmatch(r"[1-9][0-9]{0,19}", run_id) is not None, "Invalid repository or run id.")
    run = gh_json(f"repos/{repository}/actions/runs/{run_id}")
    workflow = gh_json(f"repos/{repository}/actions/workflows/full-clients-test.yml")
    validate_run(run, workflow, repository, run_id)
    require_unused_release(repository)
    head = run["head_sha"]
    job_pages = gh_json(f"repos/{repository}/actions/runs/{run_id}/jobs?filter=all&per_page=100", pages=True)
    validate_jobs([job for page in job_pages for job in page["jobs"]], head)
    pages = gh_json(f"repos/{repository}/actions/runs/{run_id}/artifacts?per_page=100", pages=True)
    artifacts = [artifact for page in pages for artifact in page["artifacts"]]
    require(not output.exists(), "Use a fresh output directory.")
    output.mkdir(parents=True)
    assets = []
    with tempfile.TemporaryDirectory(prefix="alkovio-release-") as temporary:
        temporary = Path(temporary)
        for target in TARGETS:
            app = select_artifact(artifacts, f"alkovio-full-{target}-test-app", run_id, head)
            reports = select_artifact(artifacts, f"alkovio-full-{target}-test-reports", run_id, head)
            app_path, report_path = temporary / f"{target}-app.zip", temporary / f"{target}-reports.zip"
            download_artifact(repository, app, app_path)
            download_artifact(repository, reports, report_path)
            manifest_path = "tv/sources.json" if target == "tv" else f"{target}/provenance.json"
            patch_path = "tv/patches/0001-alkoscan-full-tv.patch" if target == "tv" else f"{target}/alkoscan-test.patch"
            manifest = json.loads(source_file(repository, head, f"nuvio-full-adaptations/{manifest_path}").decode("utf-8-sig"))
            patch = source_file(repository, head, f"nuvio-full-adaptations/{patch_path}")
            validate_receipt(target, receipt_from_archive(report_path), manifest, patch)
            assets.append(extract_application(target, app_path, output))
            print(f"Verified {target}: artifact {app['id']}, source {head}.")
    sums = output / "SHA256SUMS.txt"
    sums.write_text("".join(f"{sha256(asset)}  {asset.name}\n" for asset in assets), encoding="ascii")
    return run, assets + [sums]


def publish(repository, run, assets, output):
    require_unused_release(repository)
    notes = output / "release-notes.md"
    notes.write_text(
        "Applications Full de test isolées pour TV Android, téléphone Android et Windows.\n\n"
        "Télécharger l’application correspondant à chaque appareil. Sous Windows, extraire le ZIP puis ouvrir AlkoscanNuvioTest.exe dans son dossier.\n\n"
        f"Guide de configuration et partage du profil Nuvio : https://github.com/{repository}#télécharger-et-configurer\n\n"
        f"Construction et tests : https://github.com/{repository}/actions/runs/{run['id']}\n\n"
        f"Sources et correctifs : https://github.com/{repository}/tree/{run['head_sha']}\n\n"
        "Les APK conservent leur signature debug. Connexion, synchronisation et lecture à vérifier sur les appareils.\n",
        encoding="utf-8",
    )
    command = ["gh", "release", "create", TAG, *map(str, assets), "--repo", repository, "--target", run["head_sha"], "--title", "Alkovio Test 0.1.1", "--notes-file", str(notes), "--draft", "--prerelease", "--latest=false"]
    require(subprocess.run(command, timeout=1200).returncode == 0, "Release draft/upload failed; inspect any draft before retrying.")
    # A tag can be created during the draft upload. Never publish if it points elsewhere.
    reference = gh_json(f"repos/{repository}/git/ref/tags/{TAG}", optional=True)
    require(reference is None or reference.get("object", {}).get("type") == "commit" and reference["object"]["sha"] == run["head_sha"], "Unexpected release tag commit; draft left unpublished.")
    require(subprocess.run(["gh", "release", "edit", TAG, "--repo", repository, "--draft=false", "--prerelease", "--latest=false"], timeout=120).returncode == 0, "Release publication failed; draft preserved.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repository", required=True)
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--publish", action="store_true", help="Publish only after all inputs and binaries were verified.")
    options = parser.parse_args()
    require(bool(os.environ.get("GH_TOKEN")), "GH_TOKEN must be supplied by the release workflow.")
    os.environ["GH_HOST"] = "github.com"
    os.environ["GH_PROMPT_DISABLED"] = "1"
    os.environ.pop("GH_DEBUG", None)
    run, assets = prepare(options.repository, options.run_id, options.output)
    if options.publish:
        publish(options.repository, run, assets, options.output)
    else:
        print("Validation completed; no release was created.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, zipfile.BadZipFile, subprocess.TimeoutExpired) as error:
        raise SystemExit(f"Release stopped: {error}") from None
