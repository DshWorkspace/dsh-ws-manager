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
  banner: { js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(pkg.name)}, factory: (require) => { const module = { exports: {} };` },
  footer: { js: 'return module.exports; } });' },
})

// DSH 的会话筛选、草稿和搜索共用许可证，模糊匹配依赖单独附带授权。
const upstream = import.meta.resolve('@deepseek-ai/dsh-client-ui-workspace/package.json')
await copyFile(new URL('LICENSE', upstream), new URL('../dist/LICENSE-DSH.txt', import.meta.url))
await copyFile(new URL('LICENSE', import.meta.resolve('fuzzysort')), new URL('../dist/LICENSE-fuzzysort.txt', import.meta.url))
