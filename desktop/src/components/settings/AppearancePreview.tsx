import { Icon } from "../ui/icon";
import type { Appearance } from "../../lib/appearance";
import type { UiDensity } from "../../lib/uiDensity";
import type { Theme } from "../../lib/theme";
import "../../settings-previews.css";

export function AppearancePreview({ theme, density, appearance }: {
  theme: Theme; density: UiDensity; appearance: Appearance;
}) {
  const materials: Appearance[] = [appearance, appearance === "glass" ? "classic" : "glass"];
  return <div className="settings-appearance-comparison" role="group" aria-label="工作台外观预览">
    {materials.map(material => <figure key={material} className="settings-appearance-preview"
      data-theme={theme} data-density={density} data-material={material}>
      <figcaption>
        {material === "classic" ? "经典" : theme === "dark" ? "柔光玻璃 · 烟灰磨砂" : "柔光玻璃 · 珍珠白磨砂"}
        {material === appearance && <span>正在使用</span>}
      </figcaption>
      <div className="appearance-preview-window" aria-hidden="true">
        <div className="appearance-preview-chrome"><b>NCForge</b><span>NC 开发工作台</span></div>
        <div className="appearance-preview-body">
          <div className="appearance-preview-nav"><span className="selected"><Icon name="file" size={16} />文件</span><span>数据库</span><span>设置</span></div>
          <div className="appearance-preview-document"><div className="appearance-preview-tab">Demo.java</div>
            <pre><span>public class</span> Demo {"{"}{"\n"}{"    "}<span>public void</span> execute() {"{"}{"\n"}{"        "}System.out.println("NCForge");{"\n"}{"    }\n}"}</pre>
          </div>
        </div>
      </div>
    </figure>)}
  </div>;
}
