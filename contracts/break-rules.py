"""Breaks one rule of a contract at a time and runs its tests, to find rules that no test holds.

    python3 contracts/break-rules.py tapline                    an app's contract on the session
    python3 contracts/break-rules.py engine/port                a contract of the platform's own
    python3 contracts/break-rules.py stellar/hub flyby-hub      one on Stellar, and its package
    python3 contracts/break-rules.py tapline --list             only says what it would break
    python3 contracts/break-rules.py tapline --part 1/4         a quarter of them, for a copy of its own

It changes the source in place and puts it back, so run it in a copy of the repository.
Each change takes a build and a run of the tests. It prints the changes that no test caught;
some of those change nothing that can be seen, such as `>=` for `>` at a value that never comes up.
"""
import argparse
import glob
import re
import subprocess
import sys

FLIPS = {">=": ">", "<=": "<", ">": ">=", "<": "<=", "==": "!=", "!=": "==", "&&": "||", "||": "&&", "max": "min", "min": "max", "+": "-", "-": "+"}
SWAPS = [r" (>=|<=|>|<|==|!=) ", r" (&&|\|\|) ", r"\.(max|min)\(", r" ([+-]) (?=[\w(])"]
SKIP = ("//", "pub const", "const", "#[")


def breaks(line, core):
    """Each way to break this line."""
    text = line.strip()
    if text.startswith(SKIP):
        return
    if re.match(r"ensure\(.*\);$", text):
        yield ""
    for swap in SWAPS:
        for m in re.finditer(swap, line):
            yield line[: m.start(1)] + FLIPS[m[1]] + line[m.end(1) :]
    call = r"(?!return|let|ensure|assert)[\w.:&]+(\(.*\))?[\w.()&, ]*\(.*\)\??;$" if core else r"self\.[\w.]+\(.*\);$"
    if re.match(call, text):
        yield ""
    guard = re.match(r"(\s*(?:\} else )?if )(?!let )(.*) \{\s*$", line)
    if core and guard:
        yield f"{guard[1]}false && ({guard[2]}) {{"


def main():
    args = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    args.add_argument("contract")
    args.add_argument("package", nargs="?")
    args.add_argument("--part", default="1/1")
    args.add_argument("--slow", default="", help="tests to leave out at first, by comma")
    args.add_argument("--list", action="store_true")
    given = args.parse_args()
    core = "/" in given.contract
    where = given.contract if core else f"apps/{given.contract}/contract"
    package = given.package or given.contract.split("/")[-1]
    space = "stellar" if where.startswith("stellar") else "engine"
    files = sorted(f for f in glob.glob(f"{where}/src/**/*.rs", recursive=True) if not re.search(r"(main|test|testutils)\.rs$", f))
    if not files:
        sys.exit(f"No contract in {where}. Run this in the repository's root folder.")

    changes = []
    for file in files:
        source = open(file).read().split("\n")
        for i, line in enumerate(source):
            changes += [(file, i, line, new) for new in breaks(line, core)]
    part, parts = map(int, given.part.split("/"))
    mine = changes[part - 1 :: parts]
    print(f"{len(changes)} changes, {len(mine)} here", flush=True)
    said = lambda file, i, line, new: f"{file}:{i + 1}: {line.strip()}  ->  {new.strip() or 'nothing'}"
    if given.list:
        return print("\n".join(said(*change) for change in mine))

    def tests(skipped):
        """What came of it: `caught` if a test failed."""
        early = ["-Zunstable-options", "--fail-fast"] if space == "engine" else []
        command = ["cargo", "test", "--locked", "-p", package, "--", *early, *(x for name in skipped for x in ("--skip", name))]
        try:
            run = subprocess.run(command, cwd=space, capture_output=True, text=True, timeout=1500)
        except subprocess.TimeoutExpired:
            return "caught"
        return "passes" if not run.returncode else "no build" if "could not compile" in run.stderr else "caught"

    if tests([]) != "passes":
        sys.exit("The tests have to pass before anything is broken.")
    slow = [name for name in given.slow.split(",") if name]
    count = {"caught": 0, "passes": 0, "no build": 0}
    for change in mine:
        file, i, _, new = change
        source = open(file).read()
        lines = source.split("\n")
        lines[i] = new
        try:
            open(file, "w").write("\n".join(lines))
            what = tests(slow) if slow else "passes"
            if what == "passes":
                what = tests([])
        finally:
            open(file, "w").write(source)
        count[what] += 1
        if what == "passes":
            print("NOT CAUGHT", said(*change), flush=True)
    print(f"{count['caught']} caught, {count['passes']} not caught, {count['no build']} did not build")


main()
