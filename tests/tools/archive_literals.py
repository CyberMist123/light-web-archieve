"""找「写死的归档目录名」（1202 隐藏归档）：代码里的字符串 / 正则 / 模板字面量中，作为路径一段出现的
`_archive` `._archive` `_trash` `._trash`。注释和 Python 的文档字符串（含只当说明用的裸字符串语句）不算。

    python tests/tools/archive_literals.py            打印全部命中（文件:行: 片段），给报告的 grep 清单用
    python tests/tools/archive_literals.py --json     JSON

`tests/test_guards.py::test_no_hardcoded_archive_dirnames` 用它：除了 ALLOWED 里的文件（归档根函数本体、迁移器），
命中必须为 0。测试文件不扫（合成数据要写目录名）。
"""

from __future__ import annotations

import ast
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SEG = re.compile(r"(?<![\w.-])\.?_(?:archive|trash)(?![\w-])")
PY_GLOBS = ("link_brain/**/*.py",)
JS_GLOBS = ("link_brain/assets/*.js", "obsidian-plugins/link-brain-actions/*.js", "tools/*.py", "tools/*.cjs",
            "scripts/*.py")
JS_SKIP = {"obsidian-plugins/link-brain-actions/main.js"}   # 构建产物：源文件已扫
# 允许写目录名的地方（每条一句理由，报告照抄）
ALLOWED = {
    "link_brain/layout.py": "后端唯一的归档根定义（DIRNAMES）",
    "link_brain/archive_layout.py": "迁移器：要认两种布局的旧前缀、逐字段改写",
    "obsidian-plugins/link-brain-actions/archive-layout.js": "插件唯一的归档根定义",
    "link_brain/assets/page-bootstrap.js": "页面共用前导 lb-page-core 的唯一源（页面脚本唯一的找根 / 归档根函数 lbFindRoot）",
    "link_brain/assets/lb-page-lib.js": "页面公共库兜底归档目录名（1 行常量 _ARC_VIS/_ARC_HID/_TRASH_VIS/_TRASH_HID，优先读 lb-page-core 传入的 lbArchiveDir）",
    "obsidian-plugins/link-brain-actions/page-host.js": "lb-page-core 的逐字副本（tests/test_page_host.cjs 锁两边一致）",
}


def _py_hits(path: Path) -> list[tuple[int, str]]:
    src = path.read_text(encoding="utf-8")
    try:
        tree = ast.parse(src)
    except SyntaxError:
        return []
    bare: set[int] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Expr) and isinstance(node.value, (ast.Constant, ast.JoinedStr)):
            bare.add(id(node.value))
    hits = []
    for node in ast.walk(tree):
        if id(node) in bare:
            continue
        texts = []
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            texts = [node.value]
        elif isinstance(node, ast.JoinedStr):
            texts = [v.value for v in node.values if isinstance(v, ast.Constant) and isinstance(v.value, str)]
            for v in node.values:
                if isinstance(v, ast.Constant):
                    bare.add(id(v))   # 已经按整串看过，别再单独报一遍
        for t in texts:
            if SEG.search(t):
                hits.append((node.lineno, t if len(t) < 120 else t[:117] + "..."))
                break
    return sorted(set(hits))


_REGEX_PREV = set("(,=:[!&|?{};+-*%<>~^") | {""}


def _js_literals(src: str):
    """粗切 JS：去掉注释，按 (行号, 内容) 吐出字符串 / 模板 / 正则字面量。够守卫用，不是完整解析器。"""
    i, n, line = 0, len(src), 1
    prev = ""
    while i < n:
        c = src[i]
        if c == "\n":
            line += 1
            i += 1
            continue
        if c in " \t\r":
            i += 1
            continue
        if src.startswith("//", i):
            j = src.find("\n", i)
            i = n if j < 0 else j
            continue
        if src.startswith("/*", i):
            j = src.find("*/", i + 2)
            j = n if j < 0 else j + 2
            line += src.count("\n", i, j)
            i = j
            continue
        if c in "'\"`" or (c == "/" and prev in _REGEX_PREV):
            quote, start, start_line = c, i, line
            i += 1
            in_class = False
            while i < n:
                ch = src[i]
                if ch == "\\":
                    i += 2
                    continue
                if ch == "\n":
                    line += 1
                    if quote in "'\"/":
                        break
                if quote == "/":
                    if ch == "[":
                        in_class = True
                    elif ch == "]":
                        in_class = False
                    elif ch == "/" and not in_class:
                        break
                elif ch == quote:
                    break
                i += 1
            yield start_line, src[start:i + 1]
            i += 1
            prev = "x"
            continue
        prev = c if not (c.isalnum() or c in "_$") else "x"
        if c == ")" or c == "]":
            prev = "x"
        i += 1


def _js_hits(path: Path) -> list[tuple[int, str]]:
    src = path.read_text(encoding="utf-8")
    if path.suffix == ".py":
        return []
    out = []
    for ln, lit in _js_literals(src):
        if SEG.search(lit):
            out.append((ln, lit if len(lit) < 120 else lit[:117] + "..."))
    return out


def scan(root: Path = ROOT) -> dict[str, list[tuple[int, str]]]:
    found: dict[str, list[tuple[int, str]]] = {}
    for g in PY_GLOBS:
        for p in sorted(root.glob(g)):
            rel = p.relative_to(root).as_posix()
            h = _py_hits(p)
            if h:
                found[rel] = h
    for g in JS_GLOBS:
        for p in sorted(root.glob(g)):
            rel = p.relative_to(root).as_posix()
            if rel in JS_SKIP or rel in found:
                continue
            h = _py_hits(p) if p.suffix == ".py" else _js_hits(p)
            if h:
                found[rel] = h
    return found


def violations(root: Path = ROOT) -> dict[str, list[tuple[int, str]]]:
    return {k: v for k, v in scan(root).items() if k not in ALLOWED}


if __name__ == "__main__":
    res = scan()
    if "--json" in sys.argv:
        print(json.dumps({k: [list(x) for x in v] for k, v in res.items()}, ensure_ascii=False, indent=1))
    else:
        for k, v in res.items():
            tag = f"  [允许：{ALLOWED[k]}]" if k in ALLOWED else ""
            print(f"## {k} ({len(v)}){tag}")
            for ln, t in v:
                print(f"  {ln}: {t}")
        bad = violations()
        print(f"\n违规文件 {len(bad)} 个，命中 {sum(len(v) for v in bad.values())} 处")
