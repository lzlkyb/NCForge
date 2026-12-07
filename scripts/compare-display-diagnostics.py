"""Compare display evidence only; never read logs, source, state or connection settings."""
import argparse
import json
from pathlib import Path
import zipfile

MAX_DISPLAY_BYTES = 512 * 1024
FIELDS = [
    ("程序版本", "build.appVersion"),
    ("程序 SHA-256", "build.binarySha256"),
    ("前端入口", "browser.build.entryAsset"),
    ("运行模式", "browser.build.mode"),
    ("当前 WebView2 版本", "window.activeWebviewRuntimeVersion"),
    ("原生窗口缩放", "window.scaleFactor"),
    ("浏览器 DPR", "browser.devicePixelRatio"),
    ("视口缩放", "browser.viewport.scale"),
    ("Windows 构建", "system.windows.build"),
    ("Windows 修订", "system.windows.revision"),
    ("远程会话标记", "system.windows.remoteSessionMetric"),
    ("会话协议 (2=RDP)", "system.windows.sessionProtocol"),
    ("进程 DPI 感知", "system.windows.processDpiAwareness"),
    ("字体平滑开启", "system.windows.fontSmoothing.enabled"),
    ("字体平滑类型", "system.windows.fontSmoothing.type"),
    ("字体平滑对比度", "system.windows.fontSmoothing.contrast"),
    ("字体平滑排列", "system.windows.fontSmoothing.orientation"),
    ("字体探测结果", "browser.fonts.probe.status"),
]


def read_display(path):
    with zipfile.ZipFile(path) as archive:
        matches = [item for item in archive.infolist() if item.filename == "display.json"]
        if not matches:
            return {}
        if len(matches) != 1 or matches[0].file_size > MAX_DISPLAY_BYTES:
            raise ValueError("显示诊断条目重复或超过 512 KiB")
        with archive.open(matches[0]) as stream:
            content = stream.read(MAX_DISPLAY_BYTES + 1)
        if len(content) > MAX_DISPLAY_BYTES:
            raise ValueError("显示诊断超过 512 KiB")
        value = json.loads(content)
        if not isinstance(value, dict):
            raise ValueError("display.json 必须为对象")
        return value


def lookup(value, path):
    for key in path.split("."):
        value = value.get(key) if isinstance(value, dict) else None
    return value


def get(value, path):
    value = lookup(value, path)
    return value if type(value) in (str, bool, int, float) else None


def cell(value):
    if value is None:
        return "未知 / 未采集"
    text = str(value)[:256]
    return text.replace("|", r"\|").replace("<", "&lt;").replace(">", "&gt;").replace("\n", " ").replace("\r", " ")


def row(label, left, right):
    state = "不可比较" if left is None or right is None else "相同" if left == right else "不同"
    return f"| {label} | {cell(left)} | {cell(right)} | {state} |"


def font_probe(value, family):
    probes = lookup(value, "browser.fonts.probe.probes")
    if not isinstance(probes, list):
        return None
    return next((item.get("status") for item in probes if isinstance(item, dict) and item.get("family") == family), None)


def metrics(value, phase):
    reference = lookup(value, "browser." + phase)
    if not isinstance(reference, dict):
        return None, {}
    result = {}
    values = reference.get("metrics")
    for item in values if isinstance(values, list) else []:
        if not isinstance(item, dict):
            continue
        role, weight, size = item.get("role"), item.get("weight"), item.get("fontSize")
        if role in ("interface", "code") and weight in (400, 500, 600) and size == 13:
            result[(role, weight)] = item
    return reference.get("version"), result


def compare(left, right):
    lines = ["# NCForge 显示诊断对比", "",
             "左侧为正常机，右侧为异常机。差异是排查线索，不是根因判定；数据相同也不能证明远程画面相同。", ""]
    if not left or not right:
        lines += ["至少一份包缺少 display.json。请使用包含显示诊断的新程序重新导出，并保留显示环境项。", ""]
    lines += ["| 项目 | 正常机 | 异常机 | 比较 |", "|---|---|---|---|"]
    lines += [row(label, get(left, path), get(right, path)) for label, path in FIELDS]
    for family in ("Noto Sans SC", "JetBrains Mono"):
        lines.append(row(family + " 加载", font_probe(left, family), font_probe(right, family)))
    for label, phase in (("加载探测前", "referenceBeforeProbe"), ("加载探测后", "referenceAfterProbe")):
        lv, lm = metrics(left, phase)
        rv, rm = metrics(right, phase)
        lines += ["", f"## 固定样本：{label}", ""]
        if lv != 1 or rv != 1:
            lines.append("缺少受支持的同版固定样本 v1，本组度量不可比较。")
            continue
        lines += ["| 样本（13px） | 正常机 CSS px | 异常机 CSS px | 比较 |", "|---|---|---|---|"]
        for role in ("interface", "code"):
            for weight in (400, 500, 600):
                for name, key in (("英文", "latinWidth"), ("中文", "chineseWidth")):
                    lines.append(row(f"{role} / {weight} / {name}", get(lm.get((role, weight), {}), key), get(rm.get((role, weight), {}), key)))
    lines += ["", "## 下一步", "",
              "1. 先核对程序指纹、入口与完整 WebView2 版本；缺失值不能当作相同。",
              "2. missing/error/timeout 表示字体证据不完整；加载成功不能证明所有字形或最终抗锯齿一致。",
              "3. 同版固定样本宽度不同，优先检查字体加载与回退；宽度相同但仍模糊，继续对照 DPI、平滑、合成与 RDP 图像传输。",
              "4. 在目标机打开 设置 → 诊断日志 → 文字清晰度对照，比较内置与系统字体，并保留实际画面。DataGrip 使用不同渲染路径，其正常不能排除 WebView2 或 RDP 对本软件的影响。"]
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("normal", type=Path)
    parser.add_argument("abnormal", type=Path)
    args = parser.parse_args()
    try:
        print(compare(read_display(args.normal), read_display(args.abnormal)), end="")
    except (OSError, ValueError, KeyError, zipfile.BadZipFile, RuntimeError):
        parser.exit(2, "无法读取诊断包：请确认两个文件为有效 ZIP，且显示诊断为有效 JSON。\n")


if __name__ == "__main__":
    main()
