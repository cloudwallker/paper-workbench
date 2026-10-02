"""Run quality checks with PATH Node and this Python; save logs only locally."""
import json
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PROJECT = ROOT.parents[1]


def main():
    node = shutil.which("node")
    if node is None:
        raise SystemExit("Node.js is required on PATH; see the project's engines requirement.")
    commands = [
        [sys.executable, "-m", "unittest", "discover", "-s", "tests/quality", "-p", "test_*.py"],
        [node, "--test", "tests/quality/real-corpus.test.mjs"],
    ]
    results = []
    for command in commands:
        started = time.perf_counter()
        result = subprocess.run(command, cwd=PROJECT, capture_output=True, text=True,
                                encoding="utf-8", errors="replace")
        output = result.stdout + result.stderr
        print(output.encode("ascii", "replace").decode(), flush=True)
        results.append({
            "command": "python -m unittest discover -s tests/quality -p test_*.py"
            if command[0] == sys.executable else "node --test tests/quality/real-corpus.test.mjs",
            "exit_code": result.returncode,
            "elapsed_seconds": round(time.perf_counter() - started, 3),
            "output": output,
        })
    results_dir = ROOT / "local-results"
    results_dir.mkdir(exist_ok=True)
    (results_dir / "quality-test-results.json").write_text(json.dumps({
        "run_utc": datetime.now(timezone.utc).isoformat(), "results": results,
        "model_calls": 0, "human_accuracy_claimed": False,
        "note": "Inspect skipped counts: a zero exit code with missing local caches is not a full corpus run.",
    }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if any(result["exit_code"] for result in results):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
