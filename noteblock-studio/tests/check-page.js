// 静态检查：index.html 里的 id 与 app.js 里 getElementById 的引用必须一一对应，
// 脚本标签顺序也要覆盖依赖（NBT → MIDI → Song → Layout → Litematica → 交互层）。
'use strict';

const fs = require('fs');
const path = require('path');

const rootDir = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(rootDir, 'js', 'app.js'), 'utf8');

let failed = 0;

function check(name, fn) {
  try {
    fn();
    console.log('  ok   ' + name);
  } catch (error) {
    failed += 1;
    console.error('  FAIL ' + name + ' -> ' + error.message);
  }
}

function collectHtmlIds(source) {
  const ids = new Set();
  const pattern = /id="([^"]+)"/g;
  let match;
  while ((match = pattern.exec(source))) ids.add(match[1]);
  return ids;
}

function collectAppRefs(source) {
  const refs = new Set();
  const pattern = /getElementById\('([^']+)'\)/g;
  let match;
  while ((match = pattern.exec(source))) refs.add(match[1]);
  return refs;
}

function collectScripts(source) {
  const scripts = [];
  const pattern = /<script src="([^"]+)"><\/script>/g;
  let match;
  while ((match = pattern.exec(source))) scripts.push(match[1]);
  return scripts;
}

const htmlIds = collectHtmlIds(html);
const appRefs = collectAppRefs(app);
const scripts = collectScripts(html);

check('index.html 引用的脚本文件都存在', () => {
  scripts.forEach((src) => {
    if (!fs.existsSync(path.join(rootDir, src))) {
      throw new Error('缺少文件 ' + src);
    }
  });
  if (!scripts.length) throw new Error('没有找到脚本标签');
});

check('app.js 用到的 id 都写在 index.html 里', () => {
  const missing = [...appRefs].filter((id) => !htmlIds.has(id));
  if (missing.length) throw new Error('缺少 id：' + missing.join(', '));
});

check('脚本加载顺序满足依赖', () => {
  const required = ['js/nbt.js', 'js/midi.js', 'js/audio.js', 'js/song.js', 'js/samples.js', 'js/layout.js', 'js/nbs.js', 'js/litematic.js', 'js/zip.js', 'js/structure.js', 'js/synth.js', 'js/render.js', 'js/app.js'];
  const positions = required.map((name) => scripts.indexOf(name));
  positions.forEach((position, index) => {
    if (position === -1) throw new Error('未加载 ' + required[index]);
  });
  for (let i = 1; i < positions.length; i += 1) {
    if (positions[i] < positions[i - 1]) throw new Error('加载顺序错误：' + required[i]);
  }
});

check('页面不包含 emoji 图标', () => {
  const emojiPattern = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  if (emojiPattern.test(html)) throw new Error('检测到 emoji 字符，请改用内联 SVG 线性图标');
});

console.log('\n结果：' + (4 - failed) + ' 通过，' + failed + ' 失败');
if (failed > 0) process.exit(1);
