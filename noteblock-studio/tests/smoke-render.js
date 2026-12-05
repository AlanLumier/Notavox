// 渲染冒烟测试：用最小 canvas / DOM 桩跑一遍卷帘绘制与编辑交互，
// 目的是抓住 ctx 方法名写错、坐标算出 NaN 这类只在浏览器里才会炸的问题。
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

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

const drawCalls = [];
const context2d = new Proxy({}, {
  get(target, prop) {
    if (prop === 'canvas') return null;
    if (prop in target) return target[prop];
    return function (...args) {
      drawCalls.push({ method: String(prop), args });
    };
  },
  set(target, prop, value) {
    target[prop] = value;
    return true;
  }
});

function createCanvas(width, height) {
  const listeners = {};
  return {
    width: 0,
    height: 0,
    style: {},
    clientWidth: width,
    clientHeight: height,
    classList: { add() {}, remove() {}, contains() { return false; } },
    getBoundingClientRect() { return { left: 0, top: 0, width, height }; },
    getContext() { return context2d; },
    addEventListener(type, handler) { (listeners[type] = listeners[type] || []).push(handler); },
    dispatch(type, event) { (listeners[type] || []).forEach((handler) => handler(event)); }
  };
}

const canvas = createCanvas(900, 450);

['nbt.js', 'midi.js', 'audio.js', 'song.js', 'samples.js', 'layout.js', 'litematic.js', 'synth.js', 'render.js'].forEach((file) => {
  vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'js', file), 'utf8'), { filename: file });
});

const roll = PianoRoll.create(canvas);

const song = {
  tickRate: 10,
  ticks: 40,
  durationSec: 4,
  layers: [{
    name: '主旋律',
    instrument: 'harp',
    instrumentBlock: 'minecraft:dirt',
    muted: false,
    notes: [
      { tick: 0, key: 0, velocity: 100 },
      { tick: 5, key: 7, velocity: 100 },
      { tick: 12, key: 12, velocity: 100 },
      { tick: 30, key: 24, velocity: 100 }
    ]
  }]
};

check('卷帘能完成一次绘制且产生绘制调用', () => {
  roll.setSong(song);
  roll.resize();
  roll.draw();
  if (drawCalls.length === 0) throw new Error('没有产生任何绘制调用');
});

check('绘制坐标不出现 NaN', () => {
  const bad = drawCalls.filter((call) => call.args.some((arg) => typeof arg === 'number' && Number.isNaN(arg)));
  if (bad.length) throw new Error('出现 NaN 参数: ' + bad[0].method + '(' + bad[0].args.join(',') + ')');
});

check('点击空白处触发加音符回调', () => {
  let added = null;
  roll.setHandlers({ add: (tick, key) => { added = { tick, key }; }, move: null, delete: null });

  roll.setZoom(20);
  canvas.dispatch('mousedown', { button: 0, clientX: 60, clientY: 20 });
  if (!added) throw new Error('没有触发 add 回调');
  if (typeof added.tick !== 'number' || typeof added.key !== 'number') throw new Error('回调参数不合法');
});

check('按下音符后拖动触发移动回调', () => {
  let moved = null;
  roll.setHandlers({ add: () => { throw new Error('拖动时不应新增音符'); }, move: (layerIndex, noteIndex, tick, key) => { moved = { layerIndex, noteIndex, tick, key }; }, delete: null });

  roll.setZoom(20);
  // tick 30 在最左 600px，key 24 在最上面一行
  canvas.dispatch('mousedown', { button: 0, clientX: 600, clientY: 9 });
  canvas.dispatch('mousemove', { clientX: 700, clientY: 45 });
  if (!moved) throw new Error('没有触发 move 回调');
  if (moved.tick === 30) throw new Error('移动后的 tick 没变');
});

check('右键触发删除回调', () => {
  let deleted = null;
  roll.setHandlers({ add: null, move: null, delete: (layerIndex, noteIndex) => { deleted = { layerIndex, noteIndex }; } });
  canvas.dispatch('contextmenu', { preventDefault() {}, clientX: 600, clientY: 9 });
  if (!deleted) throw new Error('没有触发 delete 回调');
});

check('播放头绘制不报错', () => {
  roll.setPlayhead(12);
  roll.draw();
});

console.log('\n结果：' + (6 - failed) + ' 通过，' + failed + ' 失败');
if (failed > 0) process.exit(1);
