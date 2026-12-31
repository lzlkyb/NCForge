import { useId } from "react";
import { useCompactRail, useRailExpanded, setRailExpanded } from "../../lib/layoutStore";
import { useEditorPrefs, setEditorPrefs } from "../../lib/editorPrefs";
import { requestSettingsSection } from "../../lib/settingsJump";
import { SettingsRow } from "../ui/SettingsRow";
import { Card } from "../ui/card";
import { Button } from "../ui/button";
import { SettingsField, integerRange } from "./SettingsField";

export function CommonSettings() {
  const expanded = useRailExpanded(), compact = useCompactRail(), navigation = useId();
  const { fontSize } = useEditorPrefs();
  return <Card className="flex flex-col gap-1 p-2">
    <SettingsRow label="主导航" controlId={navigation} sub={compact ? "窗口较窄，导航已自动收起。" : "设置左侧模块标签的显示方式。"}
      control={<select className="wb-common-select" id={navigation} disabled={compact} value={expanded ? "expanded" : "collapsed"}
        onChange={e => setRailExpanded(e.target.value === "expanded")}><option value="expanded">展开</option><option value="collapsed">收起</option></select>} />
    <SettingsRow label="编辑器字号" sub="应用于代码与 SQL 编辑器。"
      control={<SettingsField value={fontSize} type="number" min={9} max={28} unit="px" ariaLabel="常用设置编辑器字号" validate={integerRange(9, 28, "px")}
        onSave={value => { if (!setEditorPrefs({ fontSize: Number(value) })) throw new Error("字号已在本次会话生效，保存到本机失败。"); }} />} />
    <SettingsRow label="NC 环境" sub="检测 NC 安装目录和运行环境。"
      control={<Button size="sm" variant="outline" onClick={() => requestSettingsSection("NC 安装与检测")}>查看配置</Button>} />
    <SettingsRow label="测试发版环境" sub="管理补丁发版的目标服务器。"
      control={<Button size="sm" variant="outline" onClick={() => requestSettingsSection("测试发版环境")}>管理环境</Button>} />
  </Card>;
}
