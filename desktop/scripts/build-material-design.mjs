import { build, loadConfigFromFile } from 'vite';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, resolve(desktop, 'vite.config.ts'));
if (!loaded) throw new Error('未找到工作台 Vite 配置');
const source = loaded.config;
let sessionCycle;
await build({
  ...source,
  configFile: false,
  root: desktop,
  base: './',
  logLevel: 'warn',
  build: {
    ...source.build,
    outDir: resolve(desktop, '../design/NCForge-工作台质感升级-2026-12-05/preview'),
    emptyOutDir: false,
    reportCompressedSize: false,
    rollupOptions: {
      ...source.build?.rollupOptions,
      input: resolve(desktop, 'workbench-material-design.html'),
      // Keep the store's entire static cycle together without pulling unrelated early seed modules in.
      output: {
        onlyExplicitManualChunks: true,
        manualChunks(id, graph) {
          if (!sessionCycle) {
            const store = [...graph.getModuleIds()].find(path => path.endsWith('/src/lib/dbStore.ts'));
            const visit = (start, field) => {
              const seen = new Set(), queue = start ? [start] : [];
              while (queue.length) {
                const next = queue.pop();
                if (seen.has(next)) continue;
                seen.add(next);
                queue.push(...(graph.getModuleInfo(next)?.[field] ?? []));
              }
              return seen;
            };
            const dependencies = visit(store, 'importedIds'), importers = visit(store, 'importers');
            sessionCycle = new Set([...dependencies].filter(path => importers.has(path)));
          }
          if (sessionCycle.has(id)) return 'preview-db-session';
        },
      },
    },
  },
});
console.log('工作台质感交互设计稿已生成（未构建 EXE）');
