# SPDX-License-Identifier: Apache-2.0
"""可选图标只读自包内声明，按当前可见的根发布提供，不接受客户端路径。"""

import json
import re
from pathlib import Path
from xml.etree import ElementTree

from ..registry import Registry

_SVG = "{http://www.w3.org/2000/svg}"
_ELEMENTS = {
    "svg",
    "defs",
    "g",
    "path",
    "rect",
    "circle",
    "ellipse",
    "line",
    "polygon",
    "polyline",
    "linearGradient",
    "radialGradient",
    "stop",
    "title",
    "desc",
}
_ATTRIBUTES = {
    "viewBox",
    "width",
    "height",
    "id",
    "transform",
    "d",
    "fill",
    "fill-rule",
    "opacity",
    "fill-opacity",
    "stroke",
    "stroke-width",
    "stroke-linecap",
    "stroke-linejoin",
    "stroke-opacity",
    "x",
    "y",
    "x1",
    "x2",
    "y1",
    "y2",
    "cx",
    "cy",
    "r",
    "rx",
    "ry",
    "points",
    "stop-color",
    "stop-opacity",
    "offset",
    "gradientUnits",
    "gradientTransform",
}


def _read(path: Path, limit: int) -> bytes:
    if path.is_symlink() or not path.is_file():
        raise ValueError
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    if not data or len(data) > limit:
        raise ValueError
    return data


def _svg(path: Path) -> bytes:
    data = _read(path, 64 * 1024)
    text = data.decode("utf-8")
    if "<!" in text or "<?" in text or "\0" in text:
        raise ValueError
    root = ElementTree.fromstring(text)
    if root.tag != _SVG + "svg":
        raise ValueError
    for node in root.iter():
        if node.tag not in _TAGS or not node.attrib.keys() <= _ATTRIBUTES:
            raise ValueError
        for name in ("fill", "stroke"):
            paint = node.get(name)
            if paint and not re.fullmatch(r"#[a-fA-F0-9]{3,8}|[a-zA-Z]+|url\(#[\w-]+\)", paint):
                raise ValueError
    return data


_TAGS = {_SVG + name for name in _ELEMENTS}


def load_icons(root: Path) -> dict[str, bytes]:
    """按入口模块读取静态 SVG。单图错误不影响同包的其他入口或应用登记。"""
    folder = root / "icons"
    try:
        if folder.is_symlink():
            return {}
        spec = json.loads(_read(folder / "manifest.json", 8192))
        if (
            not isinstance(spec, dict)
            or type(spec.get("schema")) is not int
            or spec["schema"] != 1
            or not isinstance(spec.get("icons"), dict)
            or len(spec["icons"]) > 32
        ):
            return {}
    except OSError, ValueError, RecursionError:
        return {}
    result = {}
    for entry, name in spec["icons"].items():
        if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}\.svg", name):
            continue
        try:
            result[entry] = _svg(folder / name)
        except OSError, ValueError, ElementTree.ParseError:
            continue
    return result


class DesktopIcons:
    """只在安装代启动时读包，后续按实际发布的模块名选图。"""

    def __init__(self, registry: Registry, programs: dict[str, bytes]) -> None:
        self._registry = registry
        self._programs = programs
        roots = {path: load_icons(path) for path in set(registry.assets.values())}
        self._icons = {key: roots[path] for key, path in registry.assets.items()}

    def visible(self) -> dict[str, bytes]:
        """撤回、换代和不兼容的入口都不能继续通过旧发布号读取。"""
        catalog = self._registry.catalog().excluding(self._registry.applications.incompatible)
        result = self._programs.copy()
        for node in catalog.nodes:
            if node.parent:
                continue
            item = self._registry.visible(node.component)
            if item and (image := self._icons[node.component].get(item.module)):
                result[node.publication] = image
        return result
