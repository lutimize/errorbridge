"""ErrorBridge analyzer: runs a beginner's Python program and turns any error
into a structured diagnosis (kind, line, column, data, optional fix).

Runs inside Pyodide (CPython compiled to WebAssembly) in a Web Worker, and
also under plain CPython for the test suite. No network, no third-party code.
"""
import ast
import builtins
import difflib
import io
import keyword
import re
import sys
import traceback
import warnings
from contextlib import redirect_stdout, redirect_stderr

FILENAME = "<your code>"
MAX_OUTPUT = 20_000

# Characters that CJK input methods (and phones, word processors, chat apps)
# produce in place of the ASCII symbols Python needs.
LOOKALIKES = {
    "（": "(", "）": ")", "：": ":", "，": ",", "；": ";",
    "［": "[", "］": "]", "｛": "{", "｝": "}", "＝": "=",
    "＋": "+", "－": "-", "＊": "*", "／": "/", "＜": "<",
    "＞": ">", "！": "!", "．": ".", "。": ".", "、": ",",
    "＂": '"', "＇": "'", "｜": "|", "＃": "#", "％": "%",
    "＆": "&", "“": '"', "”": '"', "‘": "'", "’": "'",
    "「": '"', "」": '"', "　": " ", " ": " ", "​": "",
    "–": "-", "—": "-", "−": "-", "×": "*", "÷": "/",
    "﻿": "",
}
for _d in range(10):
    LOOKALIKES[chr(0xFF10 + _d)] = str(_d)
INVISIBLE = {" ", "​", "　", "﻿"}

BLOCK_KEYWORDS = ("if", "elif", "else", "for", "while", "def", "class", "try",
                  "except", "finally", "with")


class NeedInput(Exception):
    """Raised when the program calls input() and no answer is left."""


# ---------------------------------------------------------------- helpers

def _indent_of(line):
    return len(line) - len(line.lstrip(" \t"))


def _replace_word(line, old, new):
    return re.sub(r"(?<![\w.])" + re.escape(old) + r"(?!\w)", new, line, count=1)


def _fix(lines, changes):
    """changes: {line_number: new_text}. Returns a fix dict for the UI."""
    new = list(lines)
    out = []
    for n in sorted(changes):
        if 1 <= n <= len(lines) and changes[n] != lines[n - 1]:
            out.append({"n": n, "before": lines[n - 1], "after": changes[n]})
            new[n - 1] = changes[n]
    if not out:
        return None
    return {"lines": out, "code": "\n".join(new)}


def _replace_outside_strings(line, table):
    """Swap look-alike characters, leaving text inside ASCII quotes alone."""
    out, quote, i = [], None, 0
    while i < len(line):
        ch = line[i]
        if quote:
            out.append(ch)
            if ch == "\\" and i + 1 < len(line):
                out.append(line[i + 1])
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in "\"'":
            quote = ch
            out.append(ch)
        elif ch == "#":
            out.append(line[i:])
            break
        else:
            out.append(table.get(ch, ch))
        i += 1
    return "".join(out)


def _defined_names(code):
    """name -> first line where the program gives it a value."""
    found = {}
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return found

    def add(name, line):
        if name not in found or line < found[name]:
            found[name] = line

    for node in ast.walk(tree):
        if isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
            add(node.id, node.lineno)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            add(node.name, node.lineno)
            if not isinstance(node, ast.ClassDef):
                a = node.args
                for arg in a.posonlyargs + a.args + a.kwonlyargs:
                    add(arg.arg, node.lineno)
                for arg in (a.vararg, a.kwarg):
                    if arg:
                        add(arg.arg, node.lineno)
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            for alias in node.names:
                add((alias.asname or alias.name).split(".")[0], node.lineno)
        elif isinstance(node, ast.ExceptHandler) and node.name:
            add(node.name, node.lineno)
    return found


def _closest(word, candidates, cutoff=0.75):
    if len(word) <= 3:
        cutoff = min(cutoff, 0.6)
    candidates = [c for c in set(candidates) if c != word]
    lower = {c.lower(): c for c in candidates}
    if word.lower() in lower:
        return lower[word.lower()]
    hit = difflib.get_close_matches(word, candidates, n=1, cutoff=cutoff)
    return hit[0] if hit else None


# ---------------------------------------------------------------- syntax

def _syntax(e, code, lines):
    msg = e.msg or ""
    ln = e.lineno or 1
    ln = min(max(ln, 1), max(len(lines), 1))
    col = e.offset or 0
    line = lines[ln - 1] if lines else ""
    d = {"type": type(e).__name__, "message": f"{type(e).__name__}: {msg}",
         "line": ln, "col": col, "end_col": getattr(e, "end_offset", None) or 0,
         "data": {}, "fix": None}

    def done(kind, fix=None, **data):
        d["kind"] = kind
        d["data"].update(data)
        d["fix"] = fix
        return d

    if isinstance(e, TabError) or "inconsistent use of tabs" in msg:
        changes = {}
        for i, l in enumerate(lines, 1):
            lead = l[:_indent_of(l)]
            if "\t" in lead:
                changes[i] = lead.replace("\t", "    ") + l[len(lead):]
        return done("tab_mix", _fix(lines, changes))

    if isinstance(e, IndentationError):
        prev = [l for l in lines[:ln - 1] if l.strip() and not l.strip().startswith("#")]
        if "unexpected indent" in msg:
            target = _indent_of(prev[-1]) if prev else 0
            return done("unexpected_indent",
                        _fix(lines, {ln: " " * target + line.lstrip(" \t")}))
        if "expected an indented block" in msg:
            m = re.search(r"after '?(\w+)'? (?:statement|definition|block)? ?on line (\d+)", msg)
            header = int(m.group(2)) if m else max(ln - 1, 1)
            stmt = m.group(1) if m else ""
            base = _indent_of(lines[header - 1]) if header <= len(lines) else 0
            fix = None
            if line.strip():
                fix = _fix(lines, {ln: " " * (base + 4) + line.lstrip(" \t")})
            return done("expected_indent", fix, header=header, stmt=stmt)
        if "unindent does not match" in msg:
            here = _indent_of(line)
            levels = sorted({_indent_of(l) for l in prev})
            lower = [x for x in levels if x < here]
            target = lower[-1] if lower else 0
            return done("unindent_mismatch",
                        _fix(lines, {ln: " " * target + line.lstrip(" \t")}))

    m = re.search(r"invalid (?:non-printable )?character (?:'.' \()?U\+([0-9A-Fa-f]+)", msg)
    if m:
        ch = chr(int(m.group(1), 16))
        cp = "U+" + m.group(1).upper()
        if ch in LOOKALIKES:
            changes = {}
            for i, l in enumerate(lines, 1):
                new = _replace_outside_strings(l, LOOKALIKES)
                if new != l:
                    changes[i] = new
            kind = "invisible_char" if ch in INVISIBLE else "lookalike_char"
            shown = "" if ch in INVISIBLE else ch
            return done(kind, _fix(lines, changes), char=shown, codepoint=cp,
                        ascii=LOOKALIKES[ch] or "(nothing)")
        return done("invalid_char", char=ch, codepoint=cp)

    if ("Maybe you meant '==' or ':=' instead of '='" in msg or
            "Maybe you meant '==' instead of '='" in msg) and \
            re.match(r"\s*(if|elif|while)\b", line):
        new = re.sub(r"(?<![=!<>:+\-*/%&|^])=(?!=)", "==", line, count=1)
        return done("assign_in_condition", _fix(lines, {ln: new}))

    if "Missing parentheses in call to 'print'" in msg:
        mm = re.match(r"^(\s*)print\s+(.*?)\s*$", line)
        fix = _fix(lines, {ln: f"{mm.group(1)}print({mm.group(2)})"}) if mm else None
        return done("print_parens", fix)

    if "expected ':'" in msg:
        stripped = line.rstrip()
        fix = None
        if "#" not in stripped and stripped and not stripped.endswith(":"):
            fix = _fix(lines, {ln: stripped + ":"})
        first = line.strip().split(" ")[0].split("(")[0]
        return done("missing_colon", fix, keyword=first)

    m = re.search(r"'([(\[{])' was never closed", msg)
    if m:
        opener = m.group(1)
        closer = {"(": ")", "[": "]", "{": "}"}[opener]
        fix = None
        if line.count(opener) > line.count(closer) and "#" not in line:
            fix = _fix(lines, {ln: line.rstrip() + closer * (line.count(opener) - line.count(closer))})
        return done("unclosed_bracket", fix, bracket=opener, closer=closer)

    m = re.search(r"unmatched '([)\]}])'", msg)
    if m:
        return done("unmatched_bracket", bracket=m.group(1))

    m = re.search(r"closing parenthesis '(.)' does not match opening parenthesis '(.)'", msg)
    if m:
        return done("mismatched_bracket", closer=m.group(1), opener=m.group(2))

    if "unterminated triple-quoted string" in msg:
        return done("unterminated_string", quote='"""')

    if "unterminated string literal" in msg:
        q = line[col - 1] if 0 < col <= len(line) and line[col - 1] in "\"'" else '"'
        fix = _fix(lines, {ln: line.rstrip() + q}) if line.count(q) % 2 == 1 else None
        return done("unterminated_string", fix, quote=q)

    if "Perhaps you forgot a comma" in msg:
        return done("missing_comma")

    if "invalid decimal literal" in msg:
        return done("bad_name_digit")

    if "outside function" in msg and "return" in msg:
        return done("return_outside")

    if msg.startswith("cannot assign to") or "cannot assign" in msg:
        return done("cannot_assign")

    if msg.startswith("invalid syntax"):
        tokens = re.findall(r"[A-Za-z_]\w*", line)
        kw = next((t for t in tokens if keyword.iskeyword(t) and
                   re.search(r"\b" + t + r"\s*=(?!=)", line)), None)
        if kw:
            return done("keyword_name", word=kw)

    return done("generic_syntax", detail=msg)


# ---------------------------------------------------------------- runtime

def _user_frame(e):
    """The innermost traceback frame that runs the student's code."""
    tb, frame = e.__traceback__, None
    while tb:
        if tb.tb_frame.f_code.co_filename == FILENAME:
            frame = tb.tb_frame
        tb = tb.tb_next
    return frame


def _concat_fix(e, lines, ln, line):
    """"Age: " + age  ->  "Age: " + str(age), for names that hold numbers."""
    frame = _user_frame(e)
    if frame is None:
        return None
    values = {**frame.f_globals, **frame.f_locals}
    indent = line[: len(line) - len(line.lstrip())]
    body = line.strip()
    src = body[:-1] + " pass" if body.endswith(":") else body
    try:
        tree = ast.parse(src)
    except SyntaxError:
        return None
    def strish(n):
        if isinstance(n, ast.Constant):
            return isinstance(n.value, str)
        if isinstance(n, ast.JoinedStr):
            return True
        if isinstance(n, ast.Name):
            return isinstance(values.get(n.id), str)
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Name):
            return n.func.id in ("str", "input")
        if isinstance(n, ast.BinOp) and isinstance(n.op, ast.Add):
            return strish(n.left) or strish(n.right)
        return False

    def numeric(n):
        return (isinstance(n, ast.Name) and n.id in values
                and type(values[n.id]) in (int, float))

    spans = []
    for node in ast.walk(tree):
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
            for side, other in ((node.left, node.right), (node.right, node.left)):
                if numeric(side) and strish(other):
                    spans.append((side.col_offset, side.end_col_offset))
    if not spans:
        return None
    for a, b in sorted(set(spans), reverse=True):
        body = body[:a] + "str(" + body[a:b] + ")" + body[b:]
    return _fix(lines, {ln: indent + body})


def _runtime(e, code, lines, inputs_used):
    tb = [f for f in traceback.extract_tb(e.__traceback__) if f.filename == FILENAME]
    last = tb[-1] if tb else None
    ln = last.lineno if last else 1
    line = lines[ln - 1] if 0 < ln <= len(lines) else ""
    tname = type(e).__name__
    english = "".join(traceback.format_exception_only(type(e), e)).strip()
    d = {"type": tname, "message": english, "line": ln,
         "col": (getattr(last, "colno", None) or 0) + 1 if last else 0,
         "end_col": (getattr(last, "end_colno", None) or 0) + 1 if last else 0,
         "stack": [f.lineno for f in tb], "data": {}, "fix": None}
    msg = str(e)

    def done(kind, fix=None, **data):
        d["kind"] = kind
        d["data"].update(data)
        d["fix"] = fix
        return d

    uses_input = "input(" in code

    if isinstance(e, NeedInput):
        return done("need_input", count=inputs_used)

    if isinstance(e, UnboundLocalError):
        name = getattr(e, "name", None) or (re.findall(r"'(\w+)'", msg) or [""])[0]
        return done("unbound_local", name=name)

    if isinstance(e, NameError):
        name = getattr(e, "name", None) or (re.findall(r"'(\w+)'", msg) or [""])[0]
        defined = _defined_names(code)
        if name in defined and defined[name] > ln:
            return done("name_before_def", name=name, defline=defined[name])
        special = {"true": "True", "false": "False", "none": "None", "null": "None",
                   "nil": "None", "println": "print", "echo": "print",
                   "console": "print", "length": "len", "string": "str",
                   "integer": "int", "elif_": "elif"}
        suggest = (special.get(name) or _closest(name, list(defined))
                   or _closest(name, [b for b in dir(builtins) if not b.startswith("_")]))
        if suggest:
            return done("name_typo", _fix(lines, {ln: _replace_word(line, name, suggest)}),
                        name=name, suggest=suggest)
        fix = None
        if re.search(r"\(\s*" + re.escape(name) + r"\s*\)", line):
            fix = _fix(lines, {ln: _replace_word(line, name, f'"{name}"')})
        return done("name_unknown", fix, name=name)

    if isinstance(e, RecursionError):
        return done("recursion")

    if isinstance(e, ZeroDivisionError):
        return done("zero_div")

    if isinstance(e, ModuleNotFoundError):
        name = e.name or ""
        pool = sorted(getattr(sys, "stdlib_module_names", ()))
        suggest = _closest(name, pool, cutoff=0.7)
        fix = None
        if suggest:
            fix = _fix(lines, {ln: _replace_word(line, name, suggest)})
        return done("module_missing", fix, name=name, suggest=suggest)

    if isinstance(e, AttributeError):
        m = re.search(r"'(\w+)' object has no attribute '(\w+)'", msg) or \
            re.search(r"module '([\w.]+)' has no attribute '(\w+)'", msg)
        tname2, attr = (m.group(1), m.group(2)) if m else ("value", getattr(e, "name", ""))
        if m and msg.startswith("module"):
            tname2 = "module " + tname2
        obj = getattr(e, "obj", None)
        pool = [a for a in dir(obj) if not a.startswith("_")] if obj is not None else []
        suggest = _closest(attr, pool, cutoff=0.6) if pool else None
        fix = None
        if suggest:
            fix = _fix(lines, {ln: line.replace("." + attr, "." + suggest, 1)})
        return done("attr_error", fix, type=tname2, attr=attr, suggest=suggest)

    if isinstance(e, IndexError):
        m = re.search(r"(\w+) index out of range", msg)
        return done("index_range", seq=m.group(1) if m else "list")

    if isinstance(e, KeyError):
        key = repr(e.args[0]) if e.args else "?"
        return done("key_error", key=key)

    if isinstance(e, ValueError):
        m = re.search(r"invalid literal for int\(\) with base 10: (.+)", msg)
        if m:
            value = m.group(1)
            looks_decimal = bool(re.fullmatch(r"'\s*-?\d+\.\d*\s*'", value))
            fix = None
            if looks_decimal and "int(" in line:
                fix = _fix(lines, {ln: line.replace("int(", "float(", 1)})
            return done("int_parse", fix, value=value, func="int",
                        decimal=looks_decimal, from_input=uses_input)
        m = re.search(r"could not convert string to float: (.+)", msg)
        if m:
            return done("int_parse", value=m.group(1), func="float",
                        decimal=False, from_input=uses_input)
        return done("generic_runtime", type=tname)

    if isinstance(e, TypeError):
        m = re.search(r'can only concatenate str \(not "(\w+)"\) to str', msg)
        if m:
            fix = _concat_fix(e, lines, ln, line)
            return done("concat_str", fix, other=m.group(1), from_input=uses_input)
        m = re.search(r"unsupported operand type\(s\) for (.+?): '(\w+)' and '(\w+)'", msg)
        if m:
            return done("bad_operand", op=m.group(1), a=m.group(2), b=m.group(3),
                        from_input=uses_input and "str" in (m.group(2), m.group(3)))
        m = re.search(r"'(.+?)' not supported between instances of '(\w+)' and '(\w+)'", msg)
        if m:
            return done("compare_types", op=m.group(1), a=m.group(2), b=m.group(3),
                        from_input=uses_input and "str" in (m.group(2), m.group(3)))
        m = re.search(r"'(\w+)' object is not callable", msg)
        if m:
            return done("not_callable", type=m.group(1))
        m = re.search(r"'(\w+)' object is not subscriptable", msg)
        if m:
            return done("not_subscriptable", type=m.group(1))
        m = re.search(r"'(\w+)' object is not iterable", msg)
        if m:
            fix = None
            mm = re.match(r"^(\s*for\s+.+?\s+in\s+)(.+?)(\s*:\s*)$", line)
            if mm and m.group(1) == "int" and "range(" not in mm.group(2):
                fix = _fix(lines, {ln: f"{mm.group(1)}range({mm.group(2)}){mm.group(3)}"})
            return done("not_iterable", fix, type=m.group(1))
        m = re.search(r"(\w+)\(\) missing (\d+) required positional arguments?: (.+)", msg)
        if m:
            return done("missing_arg", func=m.group(1), n=int(m.group(2)),
                        names=m.group(3).replace("'", ""))
        m = re.search(r"(\w+)\(\) takes (\d+) positional arguments? but (\d+) (?:were|was) given", msg)
        if m:
            return done("too_many_args", func=m.group(1), expected=int(m.group(2)),
                        given=int(m.group(3)))
        if "does not support item assignment" in msg and "'str'" in msg:
            return done("str_item_assign")
        return done("generic_runtime", type=tname)

    return done("generic_runtime", type=tname)


# ---------------------------------------------------------------- entry

def diagnose(code, inputs=()):
    """Run `code` and return a dict the UI can render."""
    code = code.replace("\r\n", "\n").replace("\r", "\n")
    lines = code.split("\n")
    result = {"ok": True, "stdout": "", "error": None}
    out = io.StringIO()

    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            compiled = compile(code, FILENAME, "exec")
    except SyntaxError as e:  # includes IndentationError and TabError
        result["ok"] = False
        result["error"] = _syntax(e, code, lines)
        return result

    queue = list(inputs)
    used = [0]

    def fake_input(prompt=""):
        out.write(str(prompt))
        if not queue:
            raise NeedInput()
        value = queue.pop(0)
        used[0] += 1
        out.write(value + "\n")
        return value

    safe_builtins = dict(vars(builtins))
    safe_builtins["input"] = fake_input
    env = {"__name__": "__main__", "__builtins__": safe_builtins}
    old_limit = sys.getrecursionlimit()
    try:
        sys.setrecursionlimit(min(old_limit, 400))
        with redirect_stdout(out), redirect_stderr(out):
            exec(compiled, env)
    except SystemExit:
        pass
    except BaseException as e:  # noqa: BLE001 - every error is the product here
        if isinstance(e, KeyboardInterrupt):
            raise
        result["ok"] = False
        result["error"] = _runtime(e, code, lines, used[0])
    finally:
        sys.setrecursionlimit(old_limit)
    text = out.getvalue()
    if len(text) > MAX_OUTPUT:
        text = text[:MAX_OUTPUT] + "\n..."
    result["stdout"] = text
    return result


def diagnose_json(code, inputs_json="[]"):
    import json
    return json.dumps(diagnose(code, json.loads(inputs_json)), ensure_ascii=False)
