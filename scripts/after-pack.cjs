const fs = require('node:fs/promises');
const path = require('node:path');

// Preserve notices for bundled JavaScript and locally shipped PDF resources.
exports.default = async function afterPack(context) {
  const root=context.packager.projectDir,output=context.appOutDir;
  const target=path.join(output,'third-party-licenses');await fs.mkdir(target,{recursive:true});
  const notices=[];
  for(const name of ['react','react-dom','scheduler','pdfjs-dist']) {
    const source=path.join(root,'node_modules',name),pkg=JSON.parse(await fs.readFile(path.join(source,'package.json'),'utf8'));
    await fs.mkdir(path.join(target,name),{recursive:true});await fs.copyFile(path.join(source,'LICENSE'),path.join(target,name,'LICENSE'));
    notices.push({name,version:pkg.version,license:pkg.license,notice:`${name}/LICENSE`});
  }
  for(const directory of ['cmaps','standard_fonts','wasm','iccs']) {
    const source=path.join(root,'node_modules','pdfjs-dist',directory),destination=path.join(target,'pdfjs-dist',directory);
    await fs.mkdir(destination,{recursive:true});
    for(const file of await fs.readdir(source))if(/^(LICENSE|NOTICE|COPYING)/i.test(file))await fs.copyFile(path.join(source,file),path.join(destination,file));
  }
  // electron-builder also retains this notice as LICENSE.electron.txt.
  await fs.copyFile(path.join(root,'node_modules','electron','dist','LICENSE'),path.join(output,'LICENSE'));
  for(const file of ['LICENSE','LICENSES.chromium.html'])await fs.access(path.join(output,file));
  await fs.writeFile(path.join(target,'index.json'),JSON.stringify({packages:notices,electronNotices:['../LICENSE','../LICENSES.chromium.html'],pdfResources:'pdfjs-dist/{cmaps,standard_fonts,wasm,iccs}/LICENSE*'},null,2));
  await fs.copyFile(path.join(root,'启动阅读器.cmd'),path.join(output,'启动阅读器.cmd'));
  await fs.copyFile(path.join(root,'运行包使用说明.txt'),path.join(output,'使用说明.txt'));
};
