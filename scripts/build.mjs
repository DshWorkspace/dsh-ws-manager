import { copyFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import pkg from '../package.json' with { type: 'json' }

const root = fileURLToPath(new URL('../', import.meta.url))

await build({
  absWorkingDir: root,
  entryPoints: ['src/client.jsx'],
  outfile: 'dist/client.js',
  bundle: true,
  platform: 'browser',
  format: 'cjs',
  jsx: 'automatic',
  loader: { '.css': 'text' },
  external: pkg.dsh.client.external,
  // tree.ts 同时提供搜索和工作区投影，搜索模块没有注册副作用，无需捆绑其模糊匹配器。
  plugins: [{
    name: 'dsh-tree',
    setup(builder) {
      builder.onResolve({ filter: /^@deepseek-ai\/dsh-util-text-search$/ }, ({ path }) => ({
        path: fileURLToPath(import.meta.resolve(path)), sideEffects: false,
      }))
    },
  }],
  banner: { js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(pkg.name)}, factory: (require) => { const module = { exports: {} };` },
  footer: { js: 'return module.exports; } });' },
})

// 分发包内含 DSH 的会话筛选与草稿读取逻辑，两者共用同一份许可证。
const upstream = import.meta.resolve('@deepseek-ai/dsh-client-ui-workspace/package.json')
await copyFile(new URL('LICENSE', upstream), new URL('../dist/LICENSE-DSH.txt', import.meta.url))
