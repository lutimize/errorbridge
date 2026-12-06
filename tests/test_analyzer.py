"""Run every case through the analyzer (CPython). Usage: python -I tests/test_analyzer.py"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "py"))
sys.path.insert(0, str(ROOT / "tests"))
import analyzer  # noqa: E402
from cases import CASES  # noqa: E402


def check(case):
    cid, code, inputs, kind, line, has_fix, fixed_runs = case
    r = analyzer.diagnose(code, inputs)
    problems = []
    err = r["error"]
    if r["ok"] or not err:
        return [f"expected {kind}, program ran fine"]
    if err["kind"] != kind:
        problems.append(f"kind {err['kind']} != {kind} ({err['message']})")
    if err["line"] != line:
        problems.append(f"line {err['line']} != {line}")
    if bool(err["fix"]) != has_fix:
        problems.append(f"fix present={bool(err['fix'])}, expected {has_fix}")
    if err["fix"] and fixed_runs:
        r2 = analyzer.diagnose(err["fix"]["code"], inputs)
        if not r2["ok"]:
            problems.append(f"fixed code still fails: {r2['error']['message']}")
    return problems


def main():
    failed = 0
    for case in CASES:
        p = check(case)
        if p:
            failed += 1
            print(f"FAIL {case[0]}: " + "; ".join(p))
    ok_run = analyzer.diagnose("print('hi')\nx = int(input())\nprint(x * 2)\n", ["21"])
    assert ok_run["ok"] and ok_run["stdout"] == "hi\n21\n42\n", ok_run
    print(f"{len(CASES) - failed}/{len(CASES)} cases pass (Python {sys.version.split()[0]})")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
