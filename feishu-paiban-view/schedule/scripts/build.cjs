const webpack = require('webpack');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'..');
const mock=process.argv.includes('--mock-sdk');
const compiler = webpack({
  resolve:mock?{alias:{'@lark-opdev/block-bitable-api$':path.join(root,'test/mock-sdk.mjs')}}:{},
  mode:'production',context:root,devtool:false,
  entry:{
    view:{import:['./index.js','./preview.mjs'],library:{name:'PaibanPreview',type:'var',export:'previewSchedule'}},
    preview:'./preview-page.mjs'
  },
  output:{path:path.join(root,mock?'.t/mock-dist':'dist'),filename:'[name].js'},
  plugins:[{apply(c){
    c.hooks.thisCompilation.tap('Pages',compilation=>{
      for (const page of ['index.html','preview.html']) {
        compilation.emitAsset(page,new webpack.sources.RawSource(fs.readFileSync(path.join(root,page))));
      }
    });
  }}]
});
compiler.run((error,stats)=>{
  if (error || stats.hasErrors()) process.exitCode=1;
  console.log(error || stats.toString({modules:false,colors:false}));
  compiler.close(err=>{if(err) throw err;});
});
