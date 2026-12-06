// Runs tests/test_analyzer.py inside Pyodide (the same CPython-on-WebAssembly
// build the browser uses), so error messages match what students will see.
import { loadPyodide } from "pyodide";
import { readFileSync } from "node:fs";

const root = new URL("..", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");

const py = await loadPyodide();
py.FS.mkdirTree("/app/py");
py.FS.mkdirTree("/app/tests");
py.FS.writeFile("/app/py/analyzer.py", read("py/analyzer.py"));
py.FS.writeFile("/app/tests/cases.py", read("tests/cases.py"));
py.FS.writeFile("/app/tests/test_analyzer.py", read("tests/test_analyzer.py"));
let out = "";
py.setStdout({ batched: (s) => { out += s + "\n"; } });
const code = py.runPython(`
import runpy, sys
sys.argv = ["test_analyzer.py"]
try:
    runpy.run_path("/app/tests/test_analyzer.py", run_name="__main__")
    rc = 0
except SystemExit as e:
    rc = e.code or 0
rc
`);
process.stdout.write(out);
process.exit(code);
