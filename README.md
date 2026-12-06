# ErrorBridge

Python error messages, explained in your language.

ErrorBridge runs beginner Python code in the browser. When the code breaks, it explains the error in **English, Spanish, Chinese, Korean or Vietnamese**, points at the exact line and character, suggests a fix you can apply with one click, and translates the hard English words in Python's original message.

It is built for students who are learning to code in English as a second language. A traceback like `TypeError: can only concatenate str (not "int") to str` is two problems at once for them: the bug, and the English. ErrorBridge removes the second one so they can learn from the first.

**Try it:** https://lutimize.github.io/errorbridge/

## What it does

- **Runs real Python 3.14** (CPython compiled to WebAssembly with Pyodide) in a Web Worker. Nothing is sent to a server.
- **Diagnoses 40+ beginner error patterns**, not only the exception class: a missing colon, `=` instead of `==`, smart quotes pasted from a document, tabs mixed with spaces, `input()` used as a number, a misspelled name (`prnt`, `true`), a loop over an integer, a function that calls itself forever, and more.
- **Shows the broken line** with its neighbours and underlines the exact characters.
- **Suggests a fix** as a before/after diff for each changed line. "Apply fix and run again" applies it; "Undo fix" puts the original back.
- **Keeps the original English message** next to the explanation, with a small glossary of the difficult words, so students also learn to read real tracebacks.
- **Stops endless loops** after 5 seconds and explains what happened, instead of freezing the tab.
- **Handles `input()`**: answers are typed in an Input box, one per line.
- **Practice mode**: every explanation links to another broken example of the same kind.

## Accessibility

- Atkinson Hyperlegible Next and Mono fonts (designed for low-vision readers), with the system font for Vietnamese.
- Display options: larger text, wider spacing, high contrast. Light and dark mode follow the system.
- Keyboard only: Ctrl + Enter runs, Tab indents, Esc then Tab leaves the editor. A skip link jumps to the editor. Results are announced to screen readers (`aria-live`), and focus moves to the explanation title.
- Works on phones (375 px) up to wide desktop screens.

## How it works

```
index.html / js/app.js      UI, languages, display options, rendering
js/worker.mjs               Web Worker: loads Pyodide, runs the analyzer
py/analyzer.py              compile() for syntax errors, exec() for runtime errors,
                            then pattern rules that turn an exception into
                            {kind, line, col, data, fix}
js/i18n.js                  UI text, explanations for every kind, glossary (5 languages)
js/examples.js              broken examples, one or more per kind
tests/                      47 cases run on CPython and on Pyodide
```

The analyzer never trusts the exception type alone. It reads the source line, the exception message and the traceback frames that belong to the student's code, then decides the most likely beginner mistake and builds a fix that is checked to compile.

## Run locally

```
python -m http.server 8000
```

Then open http://localhost:8000. Tests: `npm install` then `npm test` (needs Python 3.12+ and Node 20+).

## Credits and disclosure

- [Pyodide](https://pyodide.org) 314.0.8 (MPL-2.0), loaded from the jsDelivr CDN.
- [Atkinson Hyperlegible Next and Mono](https://www.brailleinstitute.org/freefont/) by the Braille Institute, SIL Open Font License 1.1 (`fonts/OFL-*.txt`), files from Fontsource.
- AI tools: the code, explanations and translations were written with the help of Claude Code (Anthropic). Every error kind is covered by an automated test that runs the broken example and checks that the suggested fix runs.

## License

MIT, see [LICENSE](LICENSE).
