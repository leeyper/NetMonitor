'use strict';
/**
 * 跨平台启动器
 *
 * 直接 `electron .` 有一个坑：如果运行环境里存在 ELECTRON_RUN_AS_NODE=1
 * （部分终端、CI、编辑器会注入），Electron 会退化成 Node 进程而报错。
 * 这里统一清掉该变量后再拉起，Windows / macOS / Linux 行为一致。
 *
 * 用法：
 *   node scripts/start.js              启动组件
 *   node scripts/start.js test/probe.test.js   以指定脚本作为入口运行
 */

const path = require('path');
const { spawn } = require('child_process');

// 在普通 Node 进程里 require('electron') 返回可执行文件路径
const electronPath = require('electron');
const root = path.join(__dirname, '..');

const target = process.argv[2] || '.';
const extra = process.argv.slice(3);
const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, [target].concat(extra), { cwd: root, stdio: 'inherit', env });
child.on('close', code => process.exit(code === null ? 0 : code));
