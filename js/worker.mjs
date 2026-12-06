// Runs student code in Pyodide (CPython on WebAssembly) off the main thread,
// so an endless loop can be stopped by terminating this worker.
import { loadPyodide } from "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs";

const ready = (async () => {
  const py = await loadPyodide();
  const src = await (await fetch(new URL("../py/analyzer.py", import.meta.url))).text();
  py.FS.writeFile("/home/pyodide/analyzer.py", src);
  py.runPython("import sys\nsys.path.insert(0, '/home/pyodide')\nimport analyzer");
  return py;
})();

ready.then(
  () => self.postMessage({ type: "ready" }),
  (e) => self.postMessage({ type: "fatal", error: String(e) }),
);

self.onmessage = async ({ data }) => {
  const py = await ready;
  py.globals.set("_code", data.code);
  py.globals.set("_inputs", JSON.stringify(data.inputs));
  try {
    const json = py.runPython("analyzer.diagnose_json(_code, _inputs)");
    self.postMessage({ type: "result", id: data.id, result: JSON.parse(json) });
  } catch (e) {
    self.postMessage({ type: "fatal", id: data.id, error: String(e) });
  }
};
