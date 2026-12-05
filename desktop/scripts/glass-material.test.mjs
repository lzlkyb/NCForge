import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import postcss from "postcss";
const stylesheet = name => postcss.parse(readFileSync(new URL(`../src/${name}.css`, import.meta.url), "utf8"));
const material = stylesheet("workbench-material");
const selection = stylesheet("selection-states");

function definitions(stylesheet, match) {
  const values = {};
  for (const rule of stylesheet.nodes.filter(node => node.type === "rule" && match(node.selector))) {
    for (const declaration of rule.nodes.filter(node => node.type === "decl")) values[declaration.prop] = declaration.value;
  }
  return values;
}

function glassDefinitions(stylesheet, dark) {
  return {
    ...definitions(stylesheet, selector => selector.startsWith(':is(html[data-ui-style="glass"]')),
    ...(dark ? definitions(stylesheet, selector => selector.startsWith(':is(html.dark[data-ui-style="glass"]')) : {}),
  };
}

function hsl(value) {
  const [hue, saturation, lightness, alpha = 1] = value.match(/[\d.]+/g).map(Number);
  const light = lightness / 100;
  const amplitude = saturation / 100 * Math.min(light, 1 - light);
  const channels = [0, 8, 4].map(offset => {
    const channel = (offset + hue / 30) % 12;
    return 255 * (light - amplitude * Math.max(-1, Math.min(channel - 3, 9 - channel, 1)));
  });
  return [...channels, alpha];
}
function over(foreground, background, strength = 1) {
  const alpha = (foreground[3] ?? 1) * strength;
  return foreground.slice(0, 3).map((channel, index) => channel * alpha + background[index] * (1 - alpha));
}
function luminance(color) {
  return color.slice(0, 3).map(channel => channel / 255)
    .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4)
    .reduce((sum, channel, index) => sum + channel * [.2126, .7152, .0722][index], 0);
}
function contrast(foreground, background) {
  const a = luminance(foreground), b = luminance(background);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}

for (const mode of ["light", "dark"]) {
  const selectionColors = {
    ...definitions(selection, selector => selector === ":root"),
    ...(mode === "dark" ? definitions(selection, selector => selector === ".dark") : {}),
  };
  const colors = { ...glassDefinitions(material, mode === "dark"), ...selectionColors };
  const resolve = value => value.replace(/var\((--[\w-]+)\)/g, (_, token) => resolve(colors[token]));
  const color = token => hsl(resolve(colors[token]));
  const resource = color("--material-resource");
  const reading = color("--material-reading-hsl");
  const active = color("--selection-bg");
  const inactive = color("--selection-inactive");

  test(`${mode} 雾面浮层、正文和选中态的文字达到 4.5:1`, () => {
    const floating = [...colors["--material-floating"].matchAll(/\/\s*([\d.]+)/g)][0][1];
    const popup = [...color("--popover").slice(0, 3), Number(floating)];
    // 黑白极端覆盖在任意编辑内容上出现的浮层叠色。
    const backdrops = [[0, 0, 0], [255, 255, 255]];
    const chrome = [...colors["--material-shell-light"].matchAll(/hsl\(([^()]+)\)/g)].map(match => hsl(match[1]));
    const samples = [resource, reading, active, inactive,
      ...[color("--material-shell"), ...chrome].map(base => over(color("--material-chrome"), base)),
      ...backdrops.map(base => over(popup, base))];
    for (const ink of ["--foreground", "--muted-foreground"]) {
      for (const surface of samples) assert.ok(contrast(color(ink), surface) >= 4.5, ink);
    }
    assert.ok(contrast(color("--selection-fg"), active) >= 4.5);
  });

  test(`${mode} 选中标记和焦点描边与相邻面均达到 3:1`, () => {
    for (const ink of ["--muted-foreground", "--selection-marker"]) {
      for (const surface of [resource, reading, active, inactive, color("--selection-hover")]) {
        assert.ok(contrast(color(ink), surface) >= 3, ink);
      }
    }
  });
}
