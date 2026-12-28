"""Reconstruct SideSeat's pinned production inputs and review a proposed web overlay.

No deploy, database connection, dependency installation or workspace file replacement.
Vercel requests, when explicitly requested, use only GET via the linked CLI.
"""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT / "docs/releases/2026-12-26-source"
DEPLOYMENT = "dpl_Bo5cBswyo7cxv6LGqfwA1MwQbGY3"
PIN = "f325bc2b18cf23d2733660db06058f9f3adbf7bde646c95f8077457e335f9267"
BASE = "59d7fa5d0e5a2525398d4850dd115319257ebf7f"
ORGANIZER = "e6129d55e7a3c89d4132163186aa8cc7d0659b2b"
CAPPED = "1c2f35a03dd51df5939a55160696c5a82020b358"
MARKER = re.compile(r"(?:\.sideseat-|release-|share-)[a-z0-9-]+-source\.json")
# Git blob IDs are NOT Vercel file hashes. Every reconstructed byte stream is checked.
HISTORY = {
    "AGENTS.md": "8a89c167737792903e2f7d31f248ea3fc3a13b7d",
    "README.md": "f2e908356e1e5eed23e7e662175dc8a2787393a4",
    "app/web/login/page.tsx": "50324e3887129fc35e72f96f4eaa295612a4671b",
    "app/web/web.css": "546240ed8abd1b137cdea496a4fe361326877187",
    "components/time-polls/use-shared-time-poll.ts": "43d2b19183a3fb4fe5a0e149ae3d28f1fa165f1c",
    "components/web/me.tsx": "c5fc1e07a3d75375333caeb44738f1f11a64d12f",
    "components/web/web-login.tsx": "c2f1017002c53063cf855faa6f0c095be6464e5c",
    "components/web/web-signup.tsx": "54c47dc9379bf8e88999e61ff9575011e165b0f8",
    "lib/api/v1/time-poll-contact-service.ts": "2ad06db89aa75626e7113d9e60cb25c4ce5000e5",
    "lib/api/v1/time-poll-service.ts": "46ba82e985136247ce7e4930c38bedc707c3a506",
    "lib/calendar/smart-input-policy.ts": "1ddc900f85d24b6c42d23dc3de28c6a5a1259273",
    "lib/time-polls/browser-types.ts": "865b1c4b93e22386a668aa57aea6879eb222bcd0",
    "lib/time-polls/domain.ts": "441ee13d5872e66c2430aeb176250a6bb38b92fd",
    "openapi/v1.json": "53e6442f7962d703132e50e7f4e4bbc5638171b5",
    "prisma/schema.prisma": "d01ab457358caec5d9a73f5e912a981f211d7127",
    "scripts/test-calendar-parser-timezones.mjs": "f79b2ca429c8130fb48df3e4c1e27e964afeed73",
}
SCOPE = ("app", "components", "hooks", "lib", "prisma", "public", "openapi",
         "middleware.ts", "next.config.ts", "package.json", "package-lock.json",
         "postcss.config.js", "tailwind.config.ts", "vercel.json", "scripts/build.mjs",
         "scripts/build-database-policy.mjs", "scripts/check-openapi-v1.mjs",
         "scripts/check-production-readiness.mjs")
# The DST input change replaces smart-input-policy.ts. Its deployed blob
# remains pinned above for reconstruction and review of the candidate delta.
KEEP = {"lib/analytics/layer2-outcome-pilot.ts", "lib/media/private-blob.ts"}


def require(condition, why):
    if not condition:
        raise SystemExit(why)


def git(*args):
    return subprocess.check_output(["git", "--no-replace-objects", *args], cwd=ROOT)


def sha(data):
    return hashlib.sha1(data).hexdigest()


def read_tree():
    data = (DOCS / "deployment.tsv").read_bytes()
    require(hashlib.sha256(data).hexdigest() == PIN, "Unrecognized deployment manifest")
    entries = {}
    for line in data.decode().splitlines():
        uid, mode, path = line.split("\t")
        entries[path] = uid, int(mode, 8)
    require(len(entries) == 1440, "Incomplete deployment manifest")
    return entries


def vercel_get(suffix):
    result = subprocess.run(
        ["vercel", "api", f"/v{8 if suffix else 6}/deployments/{DEPLOYMENT}/files{suffix}",
         "--method", "GET", "--raw", "--non-interactive"], cwd=ROOT, capture_output=True)
    require(result.returncode == 0, "Vercel GET failed. Check project access.")
    return json.loads(result.stdout)


def verify_live(entries):
    context = subprocess.run(["vercel", "project", "inspect", "--non-interactive"],
                             cwd=ROOT, capture_output=True)
    require(context.returncode == 0 and b"baichus-projects/sideseat" in context.stdout + context.stderr,
            "Expected the existing SideSeat project link")
    source = next(item for item in vercel_get("") if item["name"] == "src")
    found = {}

    def walk(children, prefix=""):
        for item in children:
            path = prefix + item["name"]
            if item["type"] == "directory":
                walk(item["children"], path + "/")
            else:
                require(item["type"] == "file" and path not in found, "Unexpected Vercel entry")
                found[path] = item["uid"], item["mode"]

    walk(source["children"])
    require(found == entries, "Vercel file tree differs from the pinned manifest")
    print(f"Vercel GET verified {len(entries)} source paths, modes and hashes.")


def git_files(paths):
    # Read raw blobs without checking out files, changing the index or consulting .env.
    with subprocess.Popen(["git", "--no-replace-objects", "cat-file", "--batch"], cwd=ROOT, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE) as process:
        files = {}
        for path, ref in paths.items():
            process.stdin.write((ref + "\n").encode())
            process.stdin.flush()
            header = process.stdout.readline().split()
            require(len(header) == 3 and header[1] == b"blob", "Missing Git history for " + path)
            files[path] = process.stdout.read(int(header[2]))
            require(process.stdout.read(1) == b"\n", "Unexpected Git stream")
        process.stdin.close()
        require(process.wait() == 0, "Git file lookup failed")
        return files


def release_edits(source):
    # Recreate the isolated, capped production edits on the frozen October Git inputs.
    shared = "components/time-polls/shared-time-poll.tsx"
    plans = "components/web/plans.tsx"
    for path in (shared, plans):
        current = git("show", ORGANIZER + ":" + path).decode().splitlines(True)
        capped = git("show", CAPPED + ":" + path).decode().splitlines(True)
        if path == shared:
            current[29:33] = capped[28:32]
            current[147] = current[147].replace(
                "{target === null ? accepted : `${accepted}/${target}`}", "{accepted}/{target ?? 0}")
            current[148] = current[148].replace("remaining !== null && ", "")
        else:
            current[706] = capped[705]
            current[956] = capped[955]
            current[1170] = current[1170].replace("不设人数上限", "最多 20 人（含你）")
            current.insert(1188, capped[1171])
            current[1056:1090] = capped[1057:1066] + current[1074:1081] + current[1089:1090]
        source[path] = "".join(current).encode()
    patch = git("show", BASE + ":docs/qa/evidence/2026-10-03-repeat-backend/preserved-production-baseline.patch")
    analytics = "lib/analytics/layer2-outcome-pilot.ts"
    lines = source[analytics].splitlines(True)
    lines.insert(45, patch.splitlines(True)[6][1:])
    source[analytics] = b"".join(lines)
    source["lib/media/private-blob.ts"] += b"\n"


def reconstruct(entries, markers):
    roots = {path.split("/")[0] for path in entries if not MARKER.fullmatch(path)}
    paths = git("ls-tree", "-r", "--name-only", "-z", BASE, "--", *sorted(roots)).decode().split("\0")[:-1]
    tracked = git_files({path: BASE + ":" + path for path in paths})
    source = {path: tracked[path] for path in entries if not MARKER.fullmatch(path)}
    source.update(git_files(HISTORY))
    release_edits(source)
    if markers:
        for path, (uid, _) in entries.items():
            if MARKER.fullmatch(path):
                data = base64.b64decode(vercel_get("/" + uid)["data"], validate=True)
                require(sha(data) == uid and isinstance(json.loads(data), dict), "Invalid release marker")
                source[path] = data
    for path, data in source.items():
        require(sha(data) == entries[path][0], "Source hash mismatch for " + path)
    print(f"Reconstructed and verified {len(source)} files, {len(entries) - len(source)} metadata markers omitted.")
    return tracked, source


def candidate_delta(entries, tracked, source):
    reported = ["action\tdeployed_sha1\tgit_59d7fa5d_sha1\tworktree_sha1\tpath"]
    candidate = dict(source)
    current = set(git("ls-files", "-z", "--cached", "--others", "--exclude-standard",
                      "--", *SCOPE).decode().split("\0")[:-1])
    for path in sorted(set(entries) | set(tracked) | current):
        deployed = entries[path][0] if path in entries else "-"
        base = sha(tracked[path]) if path in tracked else "-"
        workspace = "-"
        if MARKER.fullmatch(path):
            continue  # Metadata-only rows are already in deployment.tsv.
        if path in current:
            file = ROOT / path
            require(file.resolve() == file and file.is_file(), "Missing or linked path " + path)
            if path not in tracked:
                require(file.suffix in {".ts", ".tsx", ".mts", ".mjs", ".css", ".sql"} or path == "lib/membership/apple-roots.json",
                        "Review new source type before inclusion " + path)
            data = file.read_bytes()
            workspace = sha(data)
            if deployed == base == workspace:
                continue
            if path in KEEP:
                require(base == workspace, "Previously retained production code changed " + path)
                action = "keep"
            elif deployed == workspace:
                action = "restored"
            else:
                action = "add" if deployed == "-" else "replace"
                candidate[path] = data
        else:
            require(not any(path == root or path.startswith(root + "/") for root in SCOPE),
                    "Review deleted source before proceeding " + path)
            if deployed == base:
                continue
            action = "omit" if deployed == "-" else "keep"
        reported.append("\t".join([action, deployed, base, workspace, path]))
    return candidate, ("\n".join(reported) + "\n").encode()


def export(files, entries, kind):
    dist = ROOT / "dist"
    require(dist.resolve() == dist, "Refusing linked export directory")
    dist.mkdir(exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix="sideseat-" + kind + "-", dir=dist))
    for path, data in files.items():
        dest = folder / path
        require(folder in dest.resolve().parents, "Invalid destination")
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open("xb") as out:
            out.write(data)
        dest.chmod(entries[path][1] & 0o777 if path in entries else 0o644)
        require(dest.read_bytes() == data, "Export verification failed " + path)
    print(f"Verified {len(files)} exported files in {folder.relative_to(ROOT)}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="GET and verify the entire pinned Vercel src tree")
    parser.add_argument("--markers", action="store_true", help="also read the pinned Vercel provenance JSON files")
    parser.add_argument("--refresh", action="store_true", help="replace only the proposed candidate delta TSV")
    parser.add_argument("--export", choices=["baseline", "candidate"], help="write a new isolated tree under dist/")
    args = parser.parse_args()
    require(not args.markers or args.live, "--markers needs --live")
    require(not args.refresh or not args.export, "Review the delta before export")
    require(git("rev-parse", "--show-toplevel").decode().strip() == str(ROOT), "Expected project root")
    entries = read_tree()
    if args.live:
        verify_live(entries)
    tracked, source = reconstruct(entries, args.markers)
    if args.export == "baseline":
        export(source, entries, "baseline")
        return
    candidate, delta = candidate_delta(entries, tracked, source)
    report = DOCS / "candidate-delta.tsv"
    if args.refresh:
        require(report.resolve() == report, "Refusing linked report path")
        report.write_bytes(delta)
        print("Updated the proposed delta. Review it before export.")
    else:
        require(report.read_bytes() == delta, "Source drift. Regenerate and review candidate-delta.tsv.")
    print(f"Proposed source tree contains {len(candidate)} files including {sum(bool(MARKER.fullmatch(p)) for p in candidate)} metadata markers.")
    if args.export == "candidate":
        export(candidate, entries, "candidate")


if __name__ == "__main__":
    main()
