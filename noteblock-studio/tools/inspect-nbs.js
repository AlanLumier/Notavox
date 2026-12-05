// .nbs 对比工具：把 Note Block Studio 导出的工程与网页版导出的工程读进来做逐项对照。
// 用法：
//   node tools/inspect-nbs.js song.nbs              单文件摘要
//   node tools/inspect-nbs.js mine.nbs theirs.nbs   双文件对照 + 差异结论
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const jsDir = path.join(__dirname, '..', 'js');
['nbt.js', 'song.js', 'nbs.js'].forEach((file) => {
  vm.runInThisContext(fs.readFileSync(path.join(jsDir, file), 'utf8'), { filename: file });
});

function load(file) {
  const bytes = new Uint8Array(fs.readFileSync(file));
  return NBS.summarize(NBS.parse(bytes));
}

function printSummary(label, summary) {
  console.log(`${label}：${summary.name || '(未命名)'} — ${summary.author || '(未知作者)'}`);
  console.log(`  格式版本 ${summary.version} · tempo ${summary.tempo} tick/s · 声明长度 ${summary.declaredTicks} tick`);
  console.log(`  实际音符 ${summary.notes} 个 · 图层 ${summary.layerCount} 个 · tick 范围 ${summary.minTick}–${summary.maxTick}（约 ${summary.seconds.toFixed(2)} 秒）`);

  const pairs = Object.keys(summary.instruments).sort((a, b) => summary.instruments[b] - summary.instruments[a]);
  if (pairs.length) {
    console.log('  音色分布：' + pairs.map((id) => `${id}×${summary.instruments[id]}`).join('  '));
  } else {
    console.log('  音色分布：（空）');
  }
}

function diff(a, b) {
  const lines = [];
  const same = (ok, text) => `${ok ? '一致' : '不同'}：${text}`;

  lines.push(same(a.notes === b.notes, `音符数 ${a.notes} vs ${b.notes}`));

  const dTicks = Math.abs(a.maxTick - b.maxTick);
  lines.push(same(dTicks <= 1, `末尾 tick ${a.maxTick} vs ${b.maxTick}（差 ${dTicks}）`));

  lines.push(same(Math.abs(a.tempo - b.tempo) < 0.01, `tempo ${a.tempo} vs ${b.tempo}`));

  const ids = new Set([...Object.keys(a.instruments), ...Object.keys(b.instruments)]);
  const instrumentDiffs = [];
  ids.forEach((id) => {
    const left = a.instruments[id] || 0;
    const right = b.instruments[id] || 0;
    if (left !== right) instrumentDiffs.push(`${id} ${left} vs ${right}`);
  });
  lines.push(same(instrumentDiffs.length === 0, instrumentDiffs.length ? '音色差异 ' + instrumentDiffs.join('，') : '音色分布'));

  return lines;
}

const files = process.argv.slice(2);
if (!files.length) {
  console.log('用法：node tools/inspect-nbs.js <文件.nbs> [对比文件.nbs]');
  process.exit(1);
}

try {
  const first = load(files[0]);
  printSummary('文件 A', first);

  if (files[1]) {
    console.log('');
    const second = load(files[1]);
    printSummary('文件 B', second);

    console.log('\n对照结论（以 A 为基准）：');
    diff(first, second).forEach((line) => console.log('  ' + line));
  }
} catch (error) {
  console.error('读取失败：' + error.message);
  process.exit(1);
}
