'use strict';
/** 打包为免安装目录（dist/NetMonitor-win32-x64/NetMonitor.exe） */

const path = require('path');
const fs = require('fs');
const { packager } = require('@electron/packager');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'dist');

(async () => {
  const started = Date.now();
  const paths = await packager({
    dir: ROOT,
    name: 'NetMonitor',
    platform: 'win32',
    arch: 'x64',
    out: OUT,
    overwrite: true,
    icon: path.join(ROOT, 'build', 'app.ico'),
    asar: true,
    prune: true,
    ignore: [/^\/dist/, /^\/build/, /^\/scripts/, /^\/test/, /^\/docs/, /^\/\.github/, /^\/README\.md$/, /^\/CHANGELOG\.md$/, /^\/CONTRIBUTING\.md$/],
    win32metadata: {
      CompanyName: 'Yves.Li',
      FileDescription: 'Clash 网络状态监控',
      ProductName: 'NetMonitor',
      InternalName: 'NetMonitor',
      OriginalFilename: 'NetMonitor.exe',
    },
  });

  for (const p of paths) {
    const exe = path.join(p, 'NetMonitor.exe');
    const size = fs.existsSync(exe) ? fs.statSync(exe).size : 0;
    console.log('输出目录:', p);
    console.log('主程序  :', exe, size ? (size / 1024).toFixed(0) + ' KB' : '(缺失)');
  }
  console.log('耗时    :', ((Date.now() - started) / 1000).toFixed(1) + 's');
})().catch(e => {
  console.error('打包失败:', e);
  process.exit(1);
});
