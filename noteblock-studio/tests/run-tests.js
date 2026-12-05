// 自检脚本：node tests/run-tests.js
// 覆盖 MIDI 解析、音高折叠、布局坐标、.litematic 结构与位打包往返、gzip 压缩。
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const jsDir = path.join(__dirname, '..', 'js');
['nbt.js', 'midi.js', 'audio.js', 'song.js', 'samples.js', 'layout.js', 'nbs.js', 'litematic.js', 'zip.js', 'structure.js'].forEach((file) => {
  vm.runInThisContext(fs.readFileSync(path.join(jsDir, file), 'utf8'), { filename: file });
});

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (error) {
    failed += 1;
    console.error('  FAIL ' + name + ' -> ' + error.message);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error((message || '值不相等') + '：期望 ' + expected + '，实际 ' + actual);
  }
}

// --- 极简 NBT 读取器，用来校验写出结果 ---
function readNbt(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  let pos = 0;

  function u8() { return view.getUint8(pos++); }
  function i16() { const v = view.getInt16(pos); pos += 2; return v; }
  function i32() { const v = view.getInt32(pos); pos += 4; return v; }
  function i64() { const v = view.getBigInt64(pos); pos += 8; return v; }
  function f32() { const v = view.getFloat32(pos); pos += 4; return v; }
  function f64() { const v = view.getFloat64(pos); pos += 8; return v; }
  function str() { const len = view.getUint16(pos); pos += 2; const s = decoder.decode(bytes.subarray(pos, pos + len)); pos += len; return s; }

  function payload(type) {
    switch (type) {
      case 1: return u8();
      case 2: return i16();
      case 3: return i32();
      case 4: return i64();
      case 5: return f32();
      case 6: return f64();
      case 7: { const len = i32(); const out = bytes.subarray(pos, pos + len); pos += len; return out; }
      case 8: return str();
      case 9: {
        const element = u8();
        const len = i32();
        const items = [];
        for (let i = 0; i < len; i += 1) items.push(payload(element));
        return { element, items };
      }
      case 10: {
        const compound = {};
        for (;;) {
          const childType = u8();
          if (childType === 0) break;
          const name = str();
          compound[name] = payload(childType);
        }
        return compound;
      }
      case 11: { const len = i32(); const out = []; for (let i = 0; i < len; i += 1) out.push(i32()); return out; }
      case 12: { const len = i32(); const out = []; for (let i = 0; i < len; i += 1) out.push(i64()); return out; }
      default: throw new Error('未知标签类型 ' + type);
    }
  }

  const rootType = u8();
  assertEqual(rootType, 10, '根标签应为 compound');
  str(); // 根名称为空
  return payload(10);
}

// --- 构造一段最小可解析的 MIDI ---
function buildMidi(notes) {
  const ppq = 96;
  const events = [];

  function vlq(value) {
    const bytes = [value & 0x7f];
    let rest = value >> 7;
    while (rest > 0) {
      bytes.unshift((rest & 0x7f) | 0x80);
      rest >>= 7;
    }
    return bytes;
  }

  events.push({ tick: 0, data: [0xff, 0x51, 0x03, 0x07, 0xa1, 0x20] }); // 500000us/quarter -> 120 BPM
  notes.forEach((note) => {
    events.push({ tick: note.start, data: [0x90, note.midi, note.velocity || 100] });
    events.push({ tick: note.end, data: [0x80, note.midi, 0] });
  });
  events.push({ tick: Math.max(...notes.map((note) => note.end)) + 1, data: [0xff, 0x2f, 0x00] });
  events.sort((a, b) => a.tick - b.tick);

  const track = [];
  let last = 0;
  events.forEach((event) => {
    track.push(...vlq(event.tick - last));
    track.push(...event.data);
    last = event.tick;
  });

  const header = [0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, 0x01, (ppq >> 8) & 0xff, ppq & 0xff];
  const trackLength = track.length;
  const trackHeader = [0x4d, 0x54, 0x72, 0x6b, (trackLength >> 24) & 0xff, (trackLength >> 16) & 0xff, (trackLength >> 8) & 0xff, trackLength & 0xff];
  return new Uint8Array([...header, ...trackHeader, ...track]);
}

const midiBytes = buildMidi([
  { start: 0, end: 96, midi: 60 },
  { start: 96, end: 192, midi: 64 },
  { start: 192, end: 288, midi: 67 }
]);

console.log('\n[1] NBT 基础类型往返');
test('写出后能读回 compound / list / longArray', () => {
  const bytes = NBT.write(NBT.compound({
    name: NBT.string('测试'),
    count: NBT.int(42),
    flags: NBT.list('int', [NBT.int(1), NBT.int(2)]),
    longs: NBT.longArray([1n, 2n])
  }));
  const root = readNbt(bytes);
  assertEqual(root.name, '测试', '字符串');
  assertEqual(root.count, 42, '整数');
  assertEqual(root.flags.items.length, 2, '列表长度');
  assertEqual(root.longs.length, 2, 'long 数组长度');
  assertEqual(root.longs[1], 2n, 'long 值');
});

console.log('\n[2] MIDI 解析');
const parsed = MIDI.parse(midiBytes);
test('三个音符，时长约 1.5 秒（120 BPM）', () => {
  assertEqual(parsed.noteCount, 3, '音符数量');
  assert(Math.abs(parsed.durationSec - 1.5) < 0.01, '时长应接近 1.5 秒，实际 ' + parsed.durationSec);
});
test('音高与起始时间正确', () => {
  const notes = parsed.tracks[0].notes;
  assertEqual(notes[0].midi, 60, '第一个音');
  assert(Math.abs(notes[1].startSec - 0.5) < 0.01, '第二个音起点 0.5s');
  assert(Math.abs(notes[2].startSec - 1.0) < 0.01, '第三个音起点 1.0s');
});

console.log('\n[3] 音高折叠');
test('F#3–F#5 内保持不变', () => {
  assertEqual(Song.foldPitch(60).key, 6, 'MIDI 60 -> key 6');
  assertEqual(Song.foldPitch(54).key, 0, 'MIDI 54 -> key 0');
  assertEqual(Song.foldPitch(78).key, 24, 'MIDI 78 -> key 24');
});
test('越界按八度折叠', () => {
  assertEqual(Song.foldPitch(84).key, 18, 'MIDI 84 折叠到 72');
  assertEqual(Song.foldPitch(48).key, 6, 'MIDI 48 折叠到 60');
  assertEqual(Song.foldPitch(120).key, 18, 'MIDI 120 折叠到 72');
  assertEqual(Song.foldPitch(30).key, 0, 'MIDI 30 折叠到 54');
});

console.log('\n[4] 歌曲网格');
const song = Song.fromMidi(parsed, { tickRate: 10, maxLayers: 3, durationLimitSec: 90 });
test('tick 按 0.1 秒换算', () => {
  const ticks = song.layers[0].notes.map((note) => note.tick);
  assertEqual(ticks[0], 0, '第一个音 tick');
  assertEqual(ticks[1], 5, '第二个音 tick');
  assertEqual(ticks[2], 10, '第三个音 tick');
});
test('时长与统计', () => {
  assertEqual(song.ticks, 11, 'tick 总数');
  assertEqual(song.stats.keptNotes, 3, '保留音符数');
});

console.log('\n[5] 布局坐标');
const layout = Layout.build(song, {});
test('尺寸按 tick 推导', () => {
  assertEqual(layout.size.x, 11 * 2 + 2, 'X 尺寸');
  assertEqual(layout.size.y, 3, 'Y 尺寸');
  assertEqual(layout.size.z, 1, 'Z 尺寸');
});
test('调色板首项是空气，且包含三种音高', () => {
  assertEqual(layout.palette[0].name, 'minecraft:air', 'palette[0]');
  const states = layout.palette.map((state) => Layout.stateKey(state));
  assert(states.some((key) => key.includes('note=6')), '缺少 note=6');
  assert(states.some((key) => key.includes('note=10')), '缺少 note=10');
  assert(states.some((key) => key.includes('note=13')), '缺少 note=13');
});
test('每个 tick 都有中继器，拉杆在起点', () => {
  const states = layout.palette.map((state) => state.name);
  assert(states.includes('minecraft:repeater'), '缺少中继器');
  assert(states.includes('minecraft:lever'), '缺少拉杆');
  assert(states.includes('minecraft:redstone_wire'), '缺少红石粉');

  const repeaterIndex = layout.palette.findIndex((state) => state.name === 'minecraft:repeater');
  const gridAtTick = (tick) => layout.grid[2 + tick * 2 + 0 * layout.size.x + 1 * layout.size.x * layout.size.z];
  assertEqual(gridAtTick(0), repeaterIndex, 'tick 0 的中继器位置');
  assertEqual(gridAtTick(10), repeaterIndex, 'tick 10 的中继器位置');
});

console.log('\n[6] .litematic 结构');
const built = Litematica.build(song, layout, { name: '测试曲', author: 'QA', mcVersion: '1.21' });
const rootTag = readNbt(built.bytes);
test('根字段正确', () => {
  assertEqual(rootTag.Version, 5, 'Version');
  assertEqual(rootTag.MinecraftDataVersion, 3953, '1.21 的 DataVersion');
});
test('Metadata 与 Region 尺寸一致', () => {
  const region = rootTag.Regions.Main;
  assertEqual(region.Size.x, layout.size.x, 'Region.Size.x');
  assertEqual(region.Size.y, layout.size.y, 'Region.Size.y');
  assertEqual(region.Size.z, layout.size.z, 'Region.Size.z');
  assertEqual(rootTag.Metadata.TotalBlocks, layout.blockCount, 'TotalBlocks');
  assertEqual(rootTag.Metadata.EnclosingSize.x, layout.size.x, 'EnclosingSize.x');
});
test('调色板条目带 Name 与 Properties', () => {
  const palette = rootTag.Regions.Main.BlockStatePalette.items;
  assertEqual(palette.length, layout.palette.length, '调色板长度');
  assertEqual(palette[0].Name, 'minecraft:air', '首项名称');
  const noteEntry = palette.find((entry) => entry.Name === 'minecraft:note_block');
  assert(noteEntry && noteEntry.Properties, '音符盒条目缺少 Properties');
  assert('instrument' in noteEntry.Properties, '缺少 instrument 属性');
});

console.log('\n[7] 位打包往返');
test('解包结果与 grid 完全一致', () => {
  const bits = Litematica.bitsFor(layout.palette.length);
  const perLong = Math.floor(64 / bits);
  const longs = rootTag.Regions.Main.BlockStates;
  assertEqual(longs.length, Math.ceil(layout.grid.length / perLong), 'long 数量');

  const unpacked = [];
  longs.forEach((value) => {
    for (let i = 0; i < perLong; i += 1) {
      const raw = (value >> BigInt(i * bits)) & ((1n << BigInt(bits)) - 1n);
      unpacked.push(Number(raw));
    }
  });

  for (let i = 0; i < layout.grid.length; i += 1) {
    assertEqual(unpacked[i], layout.grid[i], '索引 ' + i + ' 不一致');
  }
});

console.log('\n[8] 音频旋律提取');

function sineWave(frequency, seconds, rate, amplitude) {
  const sampleRate = rate || 8000;
  const data = new Float32Array(Math.floor(seconds * sampleRate));
  for (let i = 0; i < data.length; i += 1) {
    data[i] = Math.sin((2 * Math.PI * frequency * i) / sampleRate) * (amplitude || 0.5);
  }
  return data;
}

test('440Hz 单帧能识别出基频', () => {
  const frame = sineWave(440, 0.2).subarray(0, 512);
  const frequency = AudioPitch.detectPitch(frame, 8000);
  assert(frequency !== null, '没有识别到基频');
  assert(Math.abs(frequency - 440) < 12, '频率偏差过大: ' + frequency);
});

test('低音不会被压成低八度', () => {
  const result = AudioPitch.extract(sineWave(220, 1.0), 8000);
  assertEqual(result.notes.length, 1, '音符数');
  assertEqual(result.notes[0].midi, 57, '220Hz 应识别为 A3(57)');
});

test('静音不产生音符', () => {
  const result = AudioPitch.extract(new Float32Array(8000), 8000);
  assertEqual(result.notes.length, 0, '静音音符数');
});

test('两个不同音高切成两个音符', () => {
  const data = new Float32Array(8000 * 1.2);
  data.set(sineWave(440, 0.6), 0);
  data.set(sineWave(660, 0.6), 4800);
  const result = AudioPitch.extract(data, 8000);
  assertEqual(result.notes.length, 2, '音符数');
  assertEqual(result.notes[0].midi, 69, '第一个音应为 A4(69)');
  assertEqual(result.notes[1].midi, 76, '第二个音应为 E5(76)');
});

test('音阶吸附把半音拉回调内', () => {
  assertEqual(AudioPitch.snapToScale(61.4, 'major'), 62, 'C# 附近应吸到 D');
  assertEqual(AudioPitch.snapToScale(61, 'pentatonic'), 60, '五声音阶应吸到 C');
  assertEqual(AudioPitch.snapToScale(61.4, 'off'), 61, '关闭吸附时四舍五入');
});

test('旋律优先能把主旋律从强低音里分离出来', () => {
  const rate = 8000;
  const data = new Float32Array(rate * 2);
  const melody = [523, 587, 659, 587];
  for (let i = 0; i < data.length; i += 1) {
    const t = i / rate;
    const index = Math.min(melody.length - 1, Math.floor(t / 0.5));
    const local = t - index * 0.5;
    data[i] += 0.45 * Math.exp(-3 * local) * Math.sin(2 * Math.PI * melody[index] * t);
    data[i] += 0.3 * Math.sin(2 * Math.PI * 110 * t);
  }

  const result = AudioPitch.extract(data, rate, { scale: 'major' });
  const pitches = result.notes.map((note) => note.midi);
  assert(pitches.length >= 3, '音符数太少: ' + pitches.length);
  const highNotes = pitches.filter((midi) => midi >= 64).length;
  assert(highNotes >= pitches.length - 1, '应提取到高音旋律，实际: ' + pitches.join(','));
});

console.log('\n[9] 音域对齐与静音裁剪');
test('自动移调把中位音高放到音域中央', () => {
  const sample = { tracks: [{ notes: [{ midi: 80 }, { midi: 82 }] }] };
  const offset = Song.suggestTranspose(sample);
  assertEqual(offset, 66 - 82, '移调量');
});

test('裁剪开头静音后第一个音回到 tick 0', () => {
  const sample = {
    noteCount: 1,
    durationSec: 2.5,
    tracks: [{ name: 't', notes: [{ startSec: 2, endSec: 2.5, midi: 60, velocity: 100, channel: 0, track: 0 }] }]
  };
  const trimmed = Song.fromMidi(sample, { tickRate: 10, trimSilence: true });
  assertEqual(trimmed.layers[0].notes[0].tick, 0, '裁剪后位置');

  const kept = Song.fromMidi(sample, { tickRate: 10, trimSilence: false });
  assertEqual(kept.layers[0].notes[0].tick, 20, '不裁剪时保留原位置');
});

console.log('\n[10] 音色与垫方块');
test('16 种乐器都有垫方块与中文名', () => {
  assertEqual(Song.INSTRUMENTS.length, 16, '乐器数量');
  Song.INSTRUMENTS.forEach((instrument) => {
    assert(instrument.block && instrument.block.indexOf('minecraft:') === 0, instrument.id + ' 缺少方块 id');
    assert(instrument.blockLabel, instrument.id + ' 缺少方块中文名');
    assert(/^#[0-9a-f]{6}$/i.test(instrument.blockColor), instrument.id + ' 缺少色标');
  });
});

test('音色到方块的映射符合游戏规则', () => {
  const expected = {
    harp: 'minecraft:dirt',
    bell: 'minecraft:gold_block',
    chime: 'minecraft:packed_ice',
    flute: 'minecraft:clay',
    guitar: 'minecraft:white_wool',
    basedrum: 'minecraft:stone',
    snare: 'minecraft:sand',
    hat: 'minecraft:glass',
    bass: 'minecraft:oak_planks',
    bit: 'minecraft:emerald_block',
    pling: 'minecraft:glowstone'
  };
  Object.keys(expected).forEach((id) => {
    assertEqual(Song.instrumentById(id).block, expected[id], id + ' 的垫方块');
  });
});

test('采样文件名能被正确认领', () => {
  assertEqual(SampleBank.normalizeName('harp.ogg'), 'harp', '普通文件名');
  assertEqual(SampleBank.normalizeName('assets/minecraft/sounds/block/note_block/bell.OGG'), 'bell', '带路径与大写扩展名');
  assertEqual(SampleBank.isKnown(SampleBank.normalizeName('iron_xylophone.ogg')), true, '铁琴应被识别');
  assertEqual(SampleBank.isKnown(SampleBank.normalizeName('random.ogg')), false, '无关文件应被忽略');
});

test('播放速率与游戏音符盒换算一致', () => {
  assertEqual(SampleBank.playbackRateFor(12), 1, 'note 12 原速');
  assert(Math.abs(SampleBank.playbackRateFor(0) - 0.5) < 1e-9, 'note 0 应为半速');
  assert(Math.abs(SampleBank.playbackRateFor(24) - 2) < 1e-9, 'note 24 应为双速');
});

console.log('\n[11] 编辑操作');
test('加音符、去重与扩展长度', () => {
  const editable = Song.fromMidi(parsed, { tickRate: 10 });
  const before = editable.ticks;

  assertEqual(Song.addNote(editable, 0, 40, 5), true, '新位置应能添加');
  assertEqual(Song.addNote(editable, 0, 40, 5), false, '同位置重复应被拒绝');
  assertEqual(Song.moveNote(editable, 0, 0, 40, 5), false, '移动到已占位置应被拒绝');
  assertEqual(editable.ticks, 41, 'tick 总量应扩展到 41');
  assert(editable.ticks > before, '长度应增加');
});

test('移动音符会重新排序', () => {
  const editable = Song.fromMidi(parsed, { tickRate: 10 });
  Song.addNote(editable, 0, 20, 3);
  const notes = editable.layers[0].notes;
  const targetIndex = notes.findIndex((note) => note.tick === 20 && note.key === 3);
  assert(targetIndex !== -1, '没找到刚加的音符');

  Song.moveNote(editable, 0, targetIndex, 2, 3);
  const ticks = editable.layers[0].notes.map((note) => note.tick);
  assertEqual(ticks[0], 0, '第一个音仍在 0');
  assert(ticks.every((tick, i) => i === 0 || tick >= ticks[i - 1]), '排序应保持升序');
});

test('增删声部与换音色', () => {
  const editable = Song.fromMidi(parsed, { tickRate: 10 });
  const layer = Song.addLayer(editable, 'bell');
  assert(layer && layer.instrument === 'bell', '新增声部音色');
  assertEqual(layer.instrumentBlock, 'minecraft:gold_block', '垫方块应随音色');

  Song.setLayerInstrument(editable, editable.layers.length - 1, 'chime');
  assertEqual(editable.layers[editable.layers.length - 1].instrumentBlock, 'minecraft:packed_ice', '换音色后垫方块');

  const count = editable.layers.length;
  assertEqual(Song.removeLayer(editable, count - 1), true, '删除声部');
  assertEqual(editable.layers.length, count - 1, '声部数量');
});

test('撤销快照能完整还原', () => {
  const editable = Song.fromMidi(parsed, { tickRate: 10 });
  const snapshot = Song.cloneSnapshot(editable);

  Song.addNote(editable, 0, 60, 10);
  Song.addLayer(editable, 'flute');
  assert(countNotesDiff(editable, snapshot) === true, '改动后应与快照不同');

  Song.applySnapshot(editable, snapshot);
  assertEqual(JSON.stringify(Song.cloneSnapshot(editable)), JSON.stringify(snapshot), '还原后应一致');
});

function countNotesDiff(song, snapshot) {
  const total = song.layers.reduce((sum, layer) => sum + layer.notes.length, 0);
  const original = snapshot.layers.reduce((sum, layer) => sum + layer.notes.length, 0);
  return total !== original || song.layers.length !== snapshot.layers.length;
}

test('静音的声部不参与导出布局', () => {
  const muted = Song.fromMidi(parsed, { tickRate: 10 });
  const fullLayout = Layout.build(muted, {});
  muted.layers.forEach((layer) => { layer.muted = true; });
  let threw = false;
  try {
    Layout.build(muted, {});
  } catch (error) {
    threw = true;
  }
  assert(threw, '全部静音时应拒绝生成布局');
  assert(fullLayout.layerCount >= 1, '未静音时应正常出布局');
});

console.log('\n[12] .nbs 读写');

function buildNbsFixture() {
  const out = [];
  const byte = (value) => out.push(value & 0xff);
  const short = (value) => out.push(value & 0xff, (value >> 8) & 0xff);
  const int = (value) => out.push(value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff);
  const str = (text) => {
    const encoded = [...Buffer.from(text, 'utf8')];
    int(encoded.length);
    encoded.forEach(byte);
  };

  short(0);           // 新格式标记
  byte(5);            // NBS 版本
  byte(16);           // 原版乐器数量
  short(10);          // 歌曲长度（tick）
  short(1);           // 图层数量
  str('Fixture');
  str('QA');
  str('');
  str('');
  short(1225);        // tempo 12.25 tick/s
  byte(0); byte(0); byte(4);
  int(0); int(0); int(0); int(0); int(0);
  str('');
  byte(0); byte(0); short(0);

  // 一个音符：tick 3、layer 0、bell(7)、key 45(F#4)、velocity 100、pan 100、pitch 0
  short(4);           // 从 -1 跳到 tick 3
  short(1);           // 从 -1 跳到 layer 0
  byte(7); byte(45); byte(100); byte(100); short(0);
  short(0);           // 本 tick 结束
  short(0);           // 音符区结束

  str('Main'); byte(0); byte(100); byte(100);
  byte(0);            // 自定义乐器数量

  return new Uint8Array(out);
}

test('能解析规范构造的 .nbs 样本', () => {
  const parsed = NBS.parse(buildNbsFixture());
  assertEqual(parsed.meta.version, 5, '版本');
  assert(Math.abs(parsed.meta.tempo - 12.25) < 1e-6, 'tempo 应为 12.25');
  assertEqual(parsed.meta.name, 'Fixture', '歌名');
  assertEqual(parsed.notes.length, 1, '音符数量');
  assertEqual(parsed.notes[0].tick, 3, 'tick');
  assertEqual(parsed.notes[0].instrument, 7, '乐器索引');
  assertEqual(parsed.notes[0].key, 45, '按键');
  assertEqual(parsed.layers[0].name, 'Main', '图层名');
});

test('.nbs 转内部歌曲模型时按秒换算', () => {
  const parsed = NBS.parse(buildNbsFixture());
  const converted = NBS.toSong(parsed, { maxLayers: 6 });
  assertEqual(converted.layers.length, 1, '声部数');
  assertEqual(converted.layers[0].instrument, 'bell', '音色');
  assertEqual(converted.layers[0].instrumentBlock, 'minecraft:gold_block', '垫方块');
  // 3 tick / 12.25 tps = 0.2449s -> 我们的 0.1s 网格应为 tick 2
  assertEqual(converted.layers[0].notes[0].tick, 2, '换算后的 tick');
  // NBS key 45 -> MIDI 66 -> 折叠后 key 12
  assertEqual(converted.layers[0].notes[0].key, 12, '换算后的按键');
});

test('写出再读回内容一致', () => {
  const source = Song.fromMidi(parsed, { tickRate: 10, maxLayers: 3 });
  const written = NBS.write(source, { name: '往返测试', author: 'QA' });
  const reparsed = NBS.parse(written.bytes);
  const back = NBS.toSong(reparsed, { maxLayers: 6 });

  assertEqual(reparsed.meta.name, '往返测试', '歌名回读');
  assertEqual(reparsed.notes.length, written.noteCount, '写出的音符数与读回一致');
  assertEqual(back.layers.length, source.layers.length, '声部数一致');

  const sourceNotes = source.layers.reduce((sum, layer) => sum + layer.notes.length, 0);
  const backNotes = back.layers.reduce((sum, layer) => sum + layer.notes.length, 0);
  assertEqual(backNotes, sourceNotes, '音符总数一致');

  const sourceTicks = source.layers[0].notes.map((note) => note.tick);
  const backTicks = back.layers[0].notes.map((note) => note.tick);
  assertEqual(backTicks.join(','), sourceTicks.join(','), '第一个声部的 tick 序列一致');

  const sourceKeys = source.layers[0].notes.map((note) => note.key);
  const backKeys = back.layers[0].notes.map((note) => note.key);
  assertEqual(backKeys.join(','), sourceKeys.join(','), '第一个声部的按键序列一致');
});

test('写出字节以 0x00 0x00 开头且能被识别', () => {
  const source = Song.fromMidi(parsed, { tickRate: 10 });
  const written = NBS.write(source, { name: 'magic' });
  assertEqual(written.bytes[0], 0, '首字节');
  assertEqual(written.bytes[1], 0, '次字节');
  assertEqual(NBS.isNbs(written.bytes), true, '应被识别为 NBS');
});

test('摘要统计给出对比所需字段', () => {
  const summary = NBS.summarize(NBS.parse(buildNbsFixture()));
  assertEqual(summary.version, 5, '版本');
  assertEqual(summary.notes, 1, '音符数');
  assertEqual(summary.layerCount, 1, '图层数');
  assertEqual(summary.instruments.bell, 1, '音色统计');
  assert(Math.abs(summary.seconds - 4 / 12.25) < 0.01, '秒数换算');
});

test('自己写出的工程摘要与原始歌曲一致', () => {
  const source = Song.fromMidi(parsed, { tickRate: 10 });
  const written = NBS.write(source, { name: '摘要测试' });
  const summary = NBS.summarize(NBS.parse(written.bytes));

  assertEqual(summary.notes, written.noteCount, '音符数');
  assertEqual(summary.layerCount, source.layers.length, '图层数');
  assertEqual(summary.tempo, 10, 'tempo 应固定 10');
});
console.log('\n[13] 每音符独立音色');
test('添加音符可指定音色，整层换色会覆盖全部音符', () => {
  const editable = Song.fromMidi(parsed, { tickRate: 10 });
  Song.addNote(editable, 0, 30, 5, 100, 'bell');
  const note = editable.layers[0].notes.find((item) => item.tick === 30);
  assertEqual(note.instrument, 'bell', '新音符音色');

  Song.setLayerInstrument(editable, 0, 'chime');
  assert(editable.layers[0].notes.every((item) => item.instrument === 'chime'), '整层换色应覆盖所有音符');
});

test('单音符换音色只影响自己', () => {
  const editable = Song.fromMidi(parsed, { tickRate: 10 });
  Song.addNote(editable, 0, 30, 5, 100, 'bell');
  const index = editable.layers[0].notes.findIndex((item) => item.tick === 30);

  Song.setNoteInstrument(editable, 0, index, 'pling');
  assertEqual(editable.layers[0].notes[index].instrument, 'pling', '目标音符');
  assertEqual(editable.layers[0].notes.filter((item) => item.instrument === 'pling').length, 1, '只改一个');
});

test('同一声部里不同音色的垫方块各自正确', () => {
  const editable = Song.fromMidi(parsed, { tickRate: 10 });
  editable.layers[0].notes = [];
  Song.addNote(editable, 0, 0, 5, 100, 'bell');
  Song.addNote(editable, 0, 1, 6, 100, 'flute');

  const built = Layout.build(editable, {});
  const blockNames = built.palette.map((state) => state.name);
  assert(blockNames.includes('minecraft:gold_block'), '缺少金块（钟）');
  assert(blockNames.includes('minecraft:clay'), '缺少黏土（长笛）');

  const noteInstruments = built.palette
    .filter((state) => state.name === 'minecraft:note_block')
    .map((state) => state.props.instrument);
  assert(noteInstruments.includes('bell'), '音符盒状态缺少 bell');
  assert(noteInstruments.includes('flute'), '音符盒状态缺少 flute');
});

test('.nbs 往返保留每音符音色', () => {
  const editable = Song.fromMidi(parsed, { tickRate: 10 });
  editable.layers[0].notes = [];
  Song.addNote(editable, 0, 0, 5, 100, 'bell');
  Song.addNote(editable, 0, 1, 6, 100, 'flute');

  const written = NBS.write(editable, { name: 'per-note' });
  const back = NBS.toSong(NBS.parse(written.bytes), { maxLayers: 2 });
  const instruments = back.layers[0].notes.map((note) => note.instrument);
  assertEqual(instruments.join(','), 'bell,flute', '音色应原样读回');
});

test('撤销快照保留每音符音色', () => {
  const editable = Song.fromMidi(parsed, { tickRate: 10 });
  Song.addNote(editable, 0, 30, 5, 100, 'bit');
  const snapshot = Song.cloneSnapshot(editable);
  const index = editable.layers[0].notes.findIndex((item) => item.tick === 30);

  Song.setNoteInstrument(editable, 0, index, 'harp');
  Song.applySnapshot(editable, snapshot);

  const restored = editable.layers[0].notes.find((item) => item.tick === 30);
  assertEqual(restored.instrument, 'bit', '还原后的音色');
});

console.log('\n[14] 蛇形折叠布局');

function signalMap(layout) {
  const map = new Map();
  const sx = layout.size.x;
  const sz = layout.size.z;
  for (let z = 0; z < sz; z += 1) {
    for (let x = 0; x < sx; x += 1) {
      const index = layout.grid[x + z * sx + 1 * sx * sz];
      if (!index) continue;
      map.set(x + ',' + z, layout.palette[index]);
    }
  }
  return map;
}

function leverSupportKey(layout) {
  const sx = layout.size.x;
  const sz = layout.size.z;
  for (let z = 0; z < sz; z += 1) {
    for (let x = 0; x < sx; x += 1) {
      const index = layout.grid[x + z * sx + 2 * sx * sz];
      if (index && layout.palette[index].name === 'minecraft:lever') return x + ',' + z;
    }
  }
  return null;
}

// 零延时传播（粉/石块/音符盒）与中继器 +1 的红石语义，用来验证折返后节奏没被打乱
function computeDelays(layout, startKey) {
  const map = signalMap(layout);
  const delays = new Map();
  const queue = [{ key: startKey, delay: 0 }];

  function relax(key, delay) {
    const current = delays.get(key);
    if (current !== undefined && current <= delay) return;
    delays.set(key, delay);
    queue.push({ key: key, delay: delay });
  }

  relax(startKey, 0);

  while (queue.length) {
    queue.sort((a, b) => a.delay - b.delay);
    const item = queue.shift();
    if (item.delay > delays.get(item.key)) continue;

    const parts = item.key.split(',');
    const x = Number(parts[0]);
    const z = Number(parts[1]);
    const state = map.get(item.key);
    if (!state) continue;

    if (state.name === 'minecraft:repeater') {
      const front = state.props.facing === 'east' ? x + 1 : x - 1;
      relax(front + ',' + z, item.delay + 1);
      continue;
    }

    if (state.name === 'minecraft:redstone_wire' || state.name === 'minecraft:stone' || state.name === 'minecraft:note_block') {
      [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]].forEach((pair) => {
        const key = pair[0] + ',' + pair[1];
        const neighbor = map.get(key);
        if (!neighbor) return;

        if (neighbor.name === 'minecraft:redstone_wire' || neighbor.name === 'minecraft:stone') {
          relax(key, item.delay);
        } else if (neighbor.name === 'minecraft:note_block') {
          if (state.name !== 'minecraft:note_block') relax(key, item.delay);
        } else if (neighbor.name === 'minecraft:repeater') {
          const back = neighbor.props.facing === 'east' ? pair[0] - 1 : pair[0] + 1;
          if (back === x) relax(key, item.delay);
        }
      });
    }
  }

  return delays;
}

function buildEveryTickSong(ticks) {
  const notes = [];
  for (let tick = 0; tick < ticks; tick += 1) {
    notes.push({ tick: tick, key: tick % 25, velocity: 100 });
  }
  return {
    tickRate: 10, ticks: ticks, durationSec: ticks / 10,
    stats: { foldedNotes: 0, clampedNotes: 0, droppedNotes: 0 },
    layers: [{ name: 'L', instrument: 'harp', instrumentBlock: 'minecraft:dirt', muted: false, notes: notes }]
  };
}

test('折返后 X 长度大幅缩短', () => {
  const cadence = buildEveryTickSong(100);
  const straight = Layout.build(cadence, { fold: false });
  const folded = Layout.build(cadence, { fold: true, rowTicks: 16 });

  assertEqual(folded.layout, 'folded', '布局模式');
  assert(folded.size.x < straight.size.x / 3, 'X 应缩到三分之一以内，实际 ' + folded.size.x + ' / ' + straight.size.x);
  assert(folded.size.z > straight.size.z, 'Z 会变长');
});

test('折返后每个音符依旧能从拉杆一路驱动', () => {
  const cadence = buildEveryTickSong(40);
  const folded = Layout.build(cadence, { fold: true, rowTicks: 8 });
  const start = leverSupportKey(folded);
  assert(start !== null, '没找到拉杆');

  const delays = computeDelays(folded, start);
  folded.events.forEach((event) => {
    const key = event.x + ',' + event.z;
    assert(delays.has(key), 'tick ' + event.tick + ' 的音符没有被驱动到（' + key + '）');
  });
});

test('跨行折返不引入额外延迟', () => {
  const cadence = buildEveryTickSong(40);
  const folded = Layout.build(cadence, { fold: true, rowTicks: 8 });
  const delays = computeDelays(folded, leverSupportKey(folded));

  const sorted = folded.events.slice().sort((a, b) => a.tick - b.tick);
  for (let i = 1; i < sorted.length; i += 1) {
    const before = delays.get(sorted[i - 1].x + ',' + sorted[i - 1].z);
    const current = delays.get(sorted[i].x + ',' + sorted[i].z);
    assertEqual(current - before, 1, 'tick ' + sorted[i].tick + ' 与上一 tick 的延迟差');
  }
});

test('直链布局同样满足逐 tick 递增', () => {
  const cadence = buildEveryTickSong(20);
  const straight = Layout.build(cadence, { fold: false });
  const delays = computeDelays(straight, leverSupportKey(straight));

  const sorted = straight.events.slice().sort((a, b) => a.tick - b.tick);
  for (let i = 1; i < sorted.length; i += 1) {
    const before = delays.get(sorted[i - 1].x + ',' + sorted[i - 1].z);
    const current = delays.get(sorted[i].x + ',' + sorted[i].z);
    assertEqual(current - before, 1, 'tick ' + sorted[i].tick + ' 的延迟差');
  }
});

test('多声部折叠时总线不会串到折返粉', () => {
  const cadence = buildEveryTickSong(24);
  const twoLayers = {
    tickRate: 10, ticks: cadence.ticks, durationSec: cadence.durationSec, stats: cadence.stats,
    layers: [
      JSON.parse(JSON.stringify(cadence.layers[0])),
      Object.assign(JSON.parse(JSON.stringify(cadence.layers[0])), { name: 'L2', instrument: 'bell', instrumentBlock: 'minecraft:gold_block' })
    ]
  };

  // 若总线与折返粉串电，第二个声部的音会被总线直接点亮（延迟 0），而不是从各自起点走一格
  const folded = Layout.build(twoLayers, { fold: true, rowTicks: 8 });
  const delays = computeDelays(folded, leverSupportKey(folded));
  const secondLayer = folded.events.filter((event) => event.layer === 1).sort((a, b) => a.tick - b.tick);
  assert(secondLayer.length > 0, '第二个声部没有音符');
  assertEqual(delays.get(secondLayer[0].x + ',' + secondLayer[0].z), 1, '第二个声部首个音应在 1 个中继器之后');
});
console.log('\n[15] 结构数据包');
function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const entries = {};
  let pos = 0;

  while (pos + 4 <= bytes.length) {
    if (view.getUint32(pos, true) !== 0x04034b50) break;
    const crc = view.getUint32(pos + 14, true);
    const size = view.getUint32(pos + 22, true);
    const nameLength = view.getUint16(pos + 26, true);
    const extraLength = view.getUint16(pos + 28, true);
    const name = decoder.decode(bytes.subarray(pos + 30, pos + 30 + nameLength));
    const dataStart = pos + 30 + nameLength + extraLength;
    entries[name] = { crc: crc, data: bytes.subarray(dataStart, dataStart + size) };
    pos = dataStart + size;
  }

  return entries;
}

test('ZIP 写入器能被解出自洽的条目', () => {
  const encoder = new TextEncoder();
  const zip = Zip.create([
    { name: 'pack.mcmeta', data: encoder.encode('{"pack":{}}') },
    { name: 'data/x/a.txt', data: encoder.encode('hello') }
  ]);

  const entries = readZip(zip);
  assertEqual(Object.keys(entries).length, 2, '条目数');
  assertEqual(entries['data/x/a.txt'].data.length, 5, '内容长度');
  assertEqual(TextDecoder ? new TextDecoder().decode(entries['data/x/a.txt'].data) : '', 'hello', '内容');
  assertEqual(entries['pack.mcmeta'].crc, Zip.crc32(encoder.encode('{"pack":{}}')), 'CRC 一致');
});

test('结构 NBT 的尺寸、调色板与方块数正确', () => {
  const tiny = buildEveryTickSong(6);
  const layout = Layout.build(tiny, { fold: true, rowTicks: 4 });
  const built = Structure.buildNbt(layout, { mcVersion: '1.21' });
  const rootTag = readNbt(built.bytes);

  assertEqual(rootTag.size.items[0], layout.size.x, 'size.x');
  assertEqual(rootTag.size.items[1], layout.size.y, 'size.y');
  assertEqual(rootTag.size.items[2], layout.size.z, 'size.z');
  assertEqual(rootTag.palette.items.length, layout.palette.length, 'palette 长度');
  assertEqual(rootTag.blocks.items.length, layout.blockCount, 'blocks 数量');
  assertEqual(rootTag.DataVersion, 3953, '1.21 的 DataVersion');
  assertEqual(rootTag.entities.items.length, 0, 'entities 应为空');
});

test('数据包目录随版本切换', () => {
  const tiny = buildEveryTickSong(6);
  const layout = Layout.build(tiny, { fold: true, rowTicks: 4 });
  const nbt = zlib.gzipSync(Buffer.from(Structure.buildNbt(layout, { mcVersion: '1.20.1' }).bytes));

  const legacy = readZip(Structure.buildDatapack(nbt, { mcVersion: '1.20.1', name: 'Demo Song' }).zip);
  assert('data/notavox/functions/place_demo_song.mcfunction' in legacy, '1.20.1 应使用 functions 复数目录');
  assert('data/notavox/structures/demo_song.nbt' in legacy, '1.20.1 应使用 structures');

  const modern = readZip(Structure.buildDatapack(nbt, { mcVersion: '1.21', name: 'Demo Song' }).zip);
  assert('data/notavox/function/place_demo_song.mcfunction' in modern, '1.21 应使用 function 单数目录');
  assert('data/notavox/structure/demo_song.nbt' in modern, '1.21 应使用 structure');

  const mcmeta = JSON.parse(new TextDecoder().decode(modern['pack.mcmeta'].data));
  assertEqual(mcmeta.pack.pack_format, 34, '1.21 的 pack_format');
});

test('函数内容是 execute ... place structure', () => {
  const tiny = buildEveryTickSong(4);
  const layout = Layout.build(tiny, { fold: true, rowTicks: 4 });
  const nbt = zlib.gzipSync(Buffer.from(Structure.buildNbt(layout, { mcVersion: '1.21' }).bytes));
  const entries = readZip(Structure.buildDatapack(nbt, { mcVersion: '1.21', name: 'My Song' }).zip);
  const command = new TextDecoder().decode(entries['data/notavox/function/place_my_song.mcfunction'].data);

  assert(command.indexOf('place structure notavox:my_song') !== -1, '命令内容：' + command);
  assert(command.indexOf('execute at @s') === 0, '应以 execute at @s 开头');
});

test('结构 ID 会被规范成合法命名空间', () => {
  assertEqual(Structure.sanitizeId('My Song!! 2024'), 'my_song_2024', '大小写与符号');
  assertEqual(Structure.sanitizeId(''), 'song', '空名回退');
});
console.log('\n[16] gzip 压缩');
(async () => {
  const compressed = await Litematica.gzip(built.bytes);
  const restored = zlib.gunzipSync(Buffer.from(compressed));
  test('压缩后可用 zlib 解开且内容一致', () => {
    assertEqual(restored.length, built.bytes.length, '解压后长度');
    assertEqual(Buffer.compare(restored, Buffer.from(built.bytes)), 0, '解压内容');
    assert(compressed.length < built.bytes.length, '压缩后应更小');
  });

  console.log('\n结果：' + passed + ' 通过，' + failed + ' 失败');
  if (failed > 0) process.exit(1);
})();
