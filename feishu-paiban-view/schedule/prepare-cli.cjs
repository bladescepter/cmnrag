// The official CLI unpacks private runtime modules into node_modules. npm can
// prune these on a later install, without rerunning the package postinstall.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const cli = path.dirname(require.resolve('@lark-opdev/cli/package.json'));
const version = require(path.join(cli,'package.json')).version;
if (fs.existsSync(path.join(cli,'node_modules/@bdeefe/feishu-devtools-core/libs/config/env.js'))) process.exit(0);
if (version !== '3.4.4') throw Error('请核对新版 opdev 的安装方式');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'schedule-opdev-'));
try {
  const file = execFileSync('npm',['pack','--silent','--ignore-scripts','--prefer-offline','@lark-opdev/cli@3.4.4'],{cwd:tmp,encoding:'utf8'}).trim();
  const archive = path.join(tmp,file);
  const digest = crypto.createHash('sha512').update(fs.readFileSync(archive)).digest('base64');
  if(digest!=='fr5rOftGlwkrQYfDybo1+QoGztO0CIzivnBn41Stb18jRpp35A2VXZRt8LUQXD1snrWkokwLz8qXlOzLUiELOA==')throw Error('opdev 安装包校验失败');
  execFileSync('tar',['-xzf',archive,'-C',tmp,'package/temp_modules']);
  execFileSync(process.execPath,['scripts/recover-modules.js',path.join(tmp,'package/temp_modules'),'node_modules'],{cwd:cli});
  require('@lark-opdev/block-bitable-webpack-utils');
}finally{fs.rmSync(tmp,{recursive:true,force:true});}
