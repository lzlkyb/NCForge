// Real browser geometry matters: jsdom does not clamp scrollTop or anchor virtual rows.
/* global document, requestAnimationFrame, Event, KeyboardEvent, HTMLInputElement */
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const origin = process.env.NCFORGE_QA_ORIGIN || 'http://127.0.0.1:1432';
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin + '/ui-quality-design.html?production=1&scene=meta&appearance=glass', { waitUntil: 'networkidle', timeout: 60000 });
  await page.locator('.meta-field-table').waitFor();
  const result = await page.evaluate(async () => {
    // Use Vite's actual optimized React module so the harness shares its hook dispatcher.
    const source = await (await fetch('/src/components/meta/MetaFieldTable.tsx')).text();
    const reactUrl = source.match(/from "([^"]+\/react\.js\?v=[^"]+)"/)[1];
    const React = (await import(reactUrl)).default;
    const { createRoot } = (await import(reactUrl.replace('react.js', 'react-dom_client.js'))).default;
    const { MetaFieldTable } = await import('/src/components/meta/MetaFieldTable.tsx');
    const { MetaSemanticPanel } = await import('/src/components/meta/MetaSemanticPanel.tsx');
    const { metaEntity, metaAttr, metaDetail } = await import('/src/test/metaFixtures.ts');
    const { applyUiDensity } = await import('/src/lib/uiDensity.ts');
    const node = document.createElement('div');
    node.className = 'app-shell';
    node.style.cssText = 'position:fixed;inset:80px 0 0;z-index:99999';
    document.body.append(node);
    const entity = metaEntity('long', Array.from({ length: 2000 }, (_, i) => metaAttr('field' + i, 'field' + i, { nullable: false, style: 'ARRAY', isKey: true })));
    const detail = metaDetail('long', { entities: [entity] });
    let selected = null, staged = null;
    const root = createRoot(node);
    function App() {
      const [selection, setSelection] = React.useState(null);
      return React.createElement('div', { className: 'meta-workbench', style: { height: 500, width: 680, display: 'flex' } },
        React.createElement(MetaFieldTable, { entity, detail, onStage: async (_label, ops) => { staged = ops; return true; },
          selectedAttrId: selection, selectedIds: [], onSelectedIds: () => {}, filter: '', scroll: { left: 0, top: 0 }, locked: false, onFilter: () => {},
          onSelect: id => { selected = id; setSelection(id); }, onInspect: () => {}, onEdit: () => {}, onAdd: () => {}, onScroll: () => {} }));
    }
    const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    root.render(React.createElement(App));
    await frame(); await frame();
    const scroll = node.querySelector('.meta-field-scroll');
    scroll.scrollTop = 1000 * 26;
    scroll.dispatchEvent(new Event('scroll', { bubbles: true })); await frame();
    const sample = density => {
      const row = node.querySelector('tr[data-attr]'), index = Number(row.dataset.attr.slice(5));
      const box = row.getBoundingClientRect(), container = scroll.getBoundingClientRect();
      return { density, scroll: scroll.scrollTop, rows: node.querySelectorAll('tr[data-attr]').length,
        rowHeight: box.height, first: index, geometryError: Math.abs(box.top - container.top + scroll.scrollTop - ((index + 1) * box.height + 1)) };
    };
    const measurements = [sample('standard')];
    for (const density of ['compact', 'comfortable', 'standard']) { applyUiDensity(density); await frame(); measurements.push(sample(density)); }
    const narrowConstraints = [];
    for (const width of [680, 960, 1280]) {
      node.firstElementChild.style.width = width + 'px'; await frame();
      for (const density of ['compact', 'comfortable', 'standard']) {
        applyUiDensity(density); await frame();
        const cell = node.querySelector('tr[data-attr] .meta-constraints');
        narrowConstraints.push({ ...sample(density), width, title: cell.parentElement.title,
          lines: new Set([...cell.children].map(tag => tag.getBoundingClientRect().top)).size });
      }
    }
    scroll.focus(); scroll.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })); await frame();
    const last = node.querySelector('tr[data-attr="field1999"]'), bottom = [];
    for (const density of ['compact', 'comfortable', 'standard']) {
      applyUiDensity(density); await frame();
      bottom.push({ ...sample(density), sameNode: !!last && node.querySelector('tr[data-attr="field1999"]') === last });
    }
    scroll.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true })); await frame();
    const input = node.querySelector('[aria-label="快速编辑显示名"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '密度切换仍保留');
    input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); await frame();
    const editing = [];
    for (const density of ['compact', 'comfortable', 'standard']) {
      applyUiDensity(density); await frame();
      editing.push({ density, same: node.querySelector('[aria-label="快速编辑显示名"]') === input,
        value: input.value, focused: document.activeElement === input, height: input.parentElement.getBoundingClientRect().height });
    }
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await frame();

    const itf = { id: 'IObject', name: 'IObject', displayName: '业务对象', fullClass: 'nc.vo.IObject', external: true,
      attrs: Array.from({ length: 2000 }, (_, i) => ({ id: 'I' + i, name: 'interface' + i, displayName: '接口属性' + i, typeName: 'String', dataType: '', style: 'SINGLE', dbType: 'varchar', sequence: i })) };
    const semantic = metaDetail('mapping', { interfaces: [itf], entities: [metaEntity('head', [], { interfaceIds: [itf.id], mappings: [] })] });
    const props = { detail: semantic, selection: { kind: 'interface', interfaceId: itf.id }, onSelect: () => {}, onStage: async () => true, onEdited: () => {}, locked: false };
    root.render(React.createElement(MetaSemanticPanel, props)); await frame(); await frame();
    const mappings = node.querySelector('.meta-field-scroll');
    mappings.scrollTop = 1000 * 26; mappings.dispatchEvent(new Event('scroll', { bubbles: true })); await frame();
    const mappingMeasurements = [];
    for (const density of ['compact', 'comfortable', 'standard']) {
      applyUiDensity(density); await frame();
      const row = node.querySelector('tr[data-mapping]');
      mappingMeasurements.push({ density, scroll: mappings.scrollTop, rowHeight: row.getBoundingClientRect().height,
        rows: node.querySelectorAll('tr[data-mapping]').length, first: row.dataset.mapping });
    }
    root.render(React.createElement(MetaSemanticPanel, { ...props, selection: { kind: 'interfaceAttr', interfaceId: itf.id, attrId: 'I1999' } })); await frame();
    const lastMapping = node.querySelector('tr[data-mapping="head/I1999"]'), mappingBottom = [];
    for (const density of ['compact', 'comfortable', 'standard']) {
      applyUiDensity(density); await frame();
      mappingBottom.push({ density, sameNode: !!lastMapping && node.querySelector('tr[data-mapping="head/I1999"]') === lastMapping });
    }
    root.unmount(); node.remove();
    return { measurements, narrowConstraints, bottom, editing, selected, staged, mappingMeasurements, mappingBottom };
  });
  for (const sample of [...result.measurements, ...result.narrowConstraints, ...result.mappingMeasurements]) {
    assert(sample.rows < 60, 'Only visible virtual rows should mount');
    assert.equal(sample.rowHeight, { standard: 26, compact: 22, comfortable: 30 }[sample.density]);
    assert(Math.abs(sample.scroll / sample.rowHeight - 1000) < 2, 'Density should preserve the viewport field');
  }
  for (const sample of result.measurements) assert(sample.geometryError < 2, 'Virtual spacer and real row geometry must agree');
  for (const sample of result.narrowConstraints) {
    assert(sample.geometryError < 2, 'Constraint tags must not stretch virtual rows');
    assert.equal(sample.lines, 1); assert.equal(sample.title, 'PK · 非空 · ARRAY');
  }
  for (const sample of [...result.bottom, ...result.mappingBottom]) assert(sample.sameNode, 'Selected final row must remain mounted');
  for (const sample of result.editing) {
    assert(sample.same && sample.focused, 'Inline edit and focus must survive density changes');
    assert.equal(sample.value, '密度切换仍保留'); assert(sample.height >= 26);
  }
  assert.equal(result.staged[0].value, '密度切换仍保留');
  assert.deepEqual(errors, []);
  await writeFile(new URL('../../docs/工作台质感升级实施验收/长表格浏览器验收.json', import.meta.url), JSON.stringify(result, null, 2));
  console.log('PASS: 2000 fields and 2000 mappings retain viewport, final selection and inline edits across all densities.');
} finally { await browser.close(); }
