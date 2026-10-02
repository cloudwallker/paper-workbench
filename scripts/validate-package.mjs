import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import * as asar from '@electron/asar';

const root=process.cwd(),output=path.join(root,'release/v2/win-unpacked'),archive=path.join(output,'resources/app.asar');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const files=asar.listPackage(archive).map(file=>file.replaceAll('\\','/'));
assert.ok(!files.some(file=>/\/(?:node_modules|test-results|user-data|research)\//.test(file)),'目录包不包含开发依赖、测试或论文缓存');
assert.ok(!files.some(file=>/\.(?:db|pdf)$|\/(?:\.env(?:\.|$)|credentials[^/]*)/i.test(file)),'不包含用户数据库、PDF、凭据或环境文件');
const pkg=JSON.parse(asar.extractFile(archive,'package.json').toString());assert.equal(pkg.version,'0.2.0');
const checked=[];
async function verifyDirectory(directory) {
  for(const entry of await fs.readdir(path.join(root,directory),{withFileTypes:true})) {
    const file=path.join(directory,entry.name);
    if(entry.isDirectory()){await verifyDirectory(file);continue;}
    const source=await fs.readFile(path.join(root,file)),packaged=asar.extractFile(archive,file);
    assert.equal(sha(packaged),sha(source),`${file}: 包内与最终源码/构建不一致`);
    checked.push({file:file.replaceAll('\\','/'),sha256:sha(source)});
  }
}
await verifyDirectory('desktop');await verifyDirectory('dist/renderer');
const licenses=[];
async function verifyLicense(source,destination) {const original=await fs.readFile(path.join(root,source)),copy=await fs.readFile(path.join(output,destination));assert.equal(sha(copy),sha(original));licenses.push({file:destination.replaceAll('\\','/'),sha256:sha(copy)});}
for(const file of ['LICENSE','LICENSES.chromium.html'])await verifyLicense(`node_modules/electron/dist/${file}`,file);
for(const name of ['react','react-dom','scheduler','pdfjs-dist'])await verifyLicense(`node_modules/${name}/LICENSE`,`third-party-licenses/${name}/LICENSE`);
for(const directory of ['cmaps','standard_fonts','wasm','iccs'])for(const file of await fs.readdir(path.join(root,'node_modules/pdfjs-dist',directory)))if(/^(LICENSE|NOTICE|COPYING)/i.test(file))await verifyLicense(`node_modules/pdfjs-dist/${directory}/${file}`,`third-party-licenses/pdfjs-dist/${directory}/${file}`);
assert.deepEqual(await fs.readFile(path.join(output,'启动阅读器.cmd')),await fs.readFile(path.join(root,'启动阅读器.cmd')));
assert.deepEqual(await fs.readFile(path.join(output,'使用说明.txt')),await fs.readFile(path.join(root,'运行包使用说明.txt')));
const report={date:'2026-10-02',version:pkg.version,archiveFiles:files.length,sourceAndAssetsVerified:checked.length,sourceAndAssets:checked,licenseFilesVerified:licenses.length,licenses,excluded:{nodeModules:true,userData:true,pdfCorpus:true,credentials:true},asarSha256:sha(await fs.readFile(archive))};
await fs.mkdir(path.join(root,'docs/validation'),{recursive:true});
await fs.writeFile(path.join(root,'docs/validation/package-2026-10-02.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({version:pkg.version,sourceAndAssetsVerified:checked.length,licenseFilesVerified:licenses.length,excluded:report.excluded,asarSha256:report.asarSha256},null,2));
