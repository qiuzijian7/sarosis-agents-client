/** Build browser module; executed as a registered package-local chunk. */
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const plugin = resolve(here, '..');
const target = resolve(plugin, 'lib/client.teamHeader.js');
const manifest = JSON.parse(readFileSync(resolve(plugin, 'package.json'), 'utf8'));
const result = await build({ entryPoints: [resolve(plugin, 'src/teamHeader.js')], bundle: true, write: false, format: 'cjs', platform: 'browser', target: 'es2022', jsx: 'automatic', jsxImportSource: 'react', loader: { '.js': 'jsx' }, external: ['react', 'react/jsx-runtime', 'react-dom'], nodePaths: [resolve(plugin, '../../node_modules')], define: { 'process.env.NODE_ENV': '"production"' } });
const nativeOptions = { bundle: true, write: false, format: 'cjs', platform: 'browser', target: 'es2022', jsx: 'automatic', jsxImportSource: 'react', loader: { '.js': 'jsx' }, external: ['react', 'react/jsx-runtime', 'react-dom'], nodePaths: [resolve(plugin, '../../node_modules')], define: { 'process.env.NODE_ENV': '"production"' } };
const native = await build({ ...nativeOptions, entryPoints: [resolve(plugin, 'src/teamNative.js')] });
const directory = await build({ ...nativeOptions, entryPoints: [resolve(plugin, 'src/nativeDirectory.js')] });
const output = result.outputFiles[0].text;
const module = 'window.__ModuleLoader__.load({ id: ' + JSON.stringify(manifest.name) + ', chunk: "client.teamHeader.js", factory(require) { var module = { exports: {} }; var exports = module.exports;\n' + output + '\nreturn module.exports; } });\n';
if (process.argv.includes('--check')) { if (readFileSync(target, 'utf8').replaceAll('\r\n', '\n') !== module) { throw new Error('Team header chunk is stale'); } console.log('Team header bundle verified'); }
else { writeFileSync(target, module); console.log('Team header bundle built'); }
const nativeTarget = resolve(plugin, 'lib/client.teamNative.js');
const nativeModule = 'window.__ModuleLoader__.load({ id: ' + JSON.stringify(manifest.name) + ', chunk: "client.teamNative.js", factory(require) { var module = { exports: {} }; var exports = module.exports;\n' + native.outputFiles[0].text + '\nreturn module.exports; } });\n';
if (process.argv.includes('--check')) { if (readFileSync(nativeTarget, 'utf8').replaceAll('\r\n', '\n') !== nativeModule) { throw new Error('Team native bridge is stale'); } console.log('Team native bridge verified'); } else { writeFileSync(nativeTarget, nativeModule); console.log('Team native bridge built'); }
const directoryTarget = resolve(plugin, 'lib/client.nativeDirectory.js');
const directoryModule = 'window.__ModuleLoader__.load({ id: ' + JSON.stringify(manifest.name) + ', chunk: "client.nativeDirectory.js", factory(require) { var module = { exports: {} }; var exports = module.exports;\n' + directory.outputFiles[0].text + '\nreturn module.exports; } });\n';
if (process.argv.includes('--check')) { if (readFileSync(directoryTarget, 'utf8').replaceAll('\r\n', '\n') !== directoryModule) { throw new Error('Directory policy chunk is stale'); } console.log('Directory policy bundle verified'); } else { writeFileSync(directoryTarget, directoryModule); console.log('Directory policy bundle built'); }
