process.env.NODE_ENV = 'development';
const webpack = require('webpack');
const DevServer = require('webpack-dev-server');
const {BitableAppWebpackPlugin,opdevMiddleware} = require('@lark-opdev/block-bitable-webpack-utils');
const compiler = webpack({mode:'development', entry:'./index.js',devtool:false,
  output:{publicPath:'/block/',filename:'view.js'},
  plugins:[new BitableAppWebpackPlugin({open:false}),{apply(c){
    c.hooks.thisCompilation.tap('ViewHTML', compilation => {
      compilation.fileDependencies.add(require('node:path').resolve('index.html'));
      compilation.hooks.processAssets.tap('ViewHTML',()=>compilation.emitAsset('index.html',new webpack.sources.RawSource(require('node:fs').readFileSync('index.html'))));
    });
  }}]});
const server = new DevServer({host:'localhost',port:8080,static:false,hot:false,client:false,webSocketServer:false,
  setupMiddlewares(list,s){
    list.unshift((req,res,next)=>{
      const path=req.url.split('?')[0];
      if(['/api/block','/api/meta','/block/index.html','/block/view.js'].includes(path)){
        res.on('finish',()=>console.info(req.method,path,res.statusCode));
      }
      next();
    });
    list.push(opdevMiddleware(s));return list;
  }},compiler);
server.start().catch(e=>{console.error(e.message);process.exit(1)});
