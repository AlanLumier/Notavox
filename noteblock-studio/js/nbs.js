// .nbs（Note Block Song）读写：字段顺序与类型按 OpenNBS 公开格式规范实现。
// 我们的内部网格是 0.1 秒/tick，NBS 的 tempo 是「每秒多少 tick ×100」，
// 因此读入时按秒换算，写出时统一用 tempo 10.00，保证时间轴一一对应。
(function (root) {
  'use strict';

  var NBS_INSTRUMENTS = [
    'harp', 'bass', 'basedrum', 'snare', 'hat', 'guitar', 'flute', 'bell',
    'chime', 'xylophone', 'iron_xylophone', 'cow_bell', 'didgeridoo', 'bit', 'banjo', 'pling'
  ];

  var KEY_OFFSET = 33; // NBS 的 33–57 对应音符盒可用的 F#3–F#5

  function Reader(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = 0;
  }

  Reader.prototype.remaining = function () {
    return this.bytes.length - this.pos;
  };

  Reader.prototype.byte = function () {
    return this.view.getInt8(this.pos++);
  };

  Reader.prototype.unsignedByte = function () {
    return this.view.getUint8(this.pos++);
  };

  Reader.prototype.short = function () {
    var value = this.view.getInt16(this.pos, true);
    this.pos += 2;
    return value;
  };

  Reader.prototype.int = function () {
    var value = this.view.getInt32(this.pos, true);
    this.pos += 4;
    return value;
  };

  Reader.prototype.string = function () {
    var length = this.int();
    if (length < 0 || this.pos + length > this.bytes.length) {
      throw new Error('NBS 字符串长度异常，文件可能已损坏');
    }
    var slice = this.bytes.subarray(this.pos, this.pos + length);
    this.pos += length;
    return decoder.decode(slice);
  };

  var decoder = new TextDecoder('utf-8');
  var encoder = new TextEncoder();

  function Writer() {
    this.bytes = [];
  }

  Writer.prototype.byte = function (value) {
    this.bytes.push(value & 0xff);
  };

  Writer.prototype.short = function (value) {
    this.bytes.push(value & 0xff, (value >> 8) & 0xff);
  };

  Writer.prototype.int = function (value) {
    this.bytes.push(value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff);
  };

  Writer.prototype.string = function (text) {
    var data = encoder.encode(text || '');
    this.int(data.length);
    for (var i = 0; i < data.length; i += 1) this.bytes.push(data[i]);
  };

  Writer.prototype.result = function () {
    return new Uint8Array(this.bytes);
  };

  function isNbs(bytes) {
    return bytes.length >= 2 && bytes[0] === 0 && bytes[1] === 0;
  }

  function parse(bytes) {
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    if (bytes.length < 16) throw new Error('文件太小，不是有效的 .nbs');

    var reader = new Reader(bytes);
    var headerLength = reader.short();

    if (headerLength !== 0) {
      throw new Error('这是旧版（Version 0）的 .nbs，请在 Note Block Studio 中另存为新格式后再导入');
    }

    var version = reader.byte();
    var vanillaInstruments = reader.byte();
    var lengthTicks = reader.short();
    var layerCount = reader.short();

    var meta = {
      version: version,
      vanillaInstruments: vanillaInstruments,
      lengthTicks: lengthTicks,
      layerCount: layerCount,
      name: reader.string(),
      author: reader.string(),
      originalAuthor: reader.string(),
      description: reader.string()
    };

    meta.tempo = reader.short() / 100; // 每秒 tick 数
    reader.byte(); // auto-saving
    reader.byte(); // auto-save duration
    meta.timeSignature = reader.byte();
    meta.minutesSpent = reader.int();
    meta.leftClicks = reader.int();
    meta.rightClicks = reader.int();
    meta.blocksAdded = reader.int();
    meta.blocksRemoved = reader.int();
    meta.midiFileName = reader.string();
    reader.byte(); // loop on/off
    reader.byte(); // max loop count
    reader.short(); // loop start tick

    if (!meta.tempo || meta.tempo <= 0) meta.tempo = 10;

    var notes = [];
    var tick = -1;
    var maxTick = 0;
    var maxLayer = 0;

    for (;;) {
      if (reader.remaining() < 2) break;
      var tickJump = reader.short();
      if (tickJump === 0) break;
      tick += tickJump;

      var layer = -1;
      for (;;) {
        if (reader.remaining() < 2) throw new Error('NBS 音符数据在读取过程中意外结束');
        var layerJump = reader.short();
        if (layerJump === 0) break;
        layer += layerJump;

        var instrument = reader.unsignedByte();
        var key = reader.unsignedByte();
        var velocity = reader.unsignedByte();
        var panning = reader.unsignedByte();
        var pitch = reader.short();

        if (tick > maxTick) maxTick = tick;
        if (layer > maxLayer) maxLayer = layer;

        notes.push({
          tick: tick,
          layer: layer,
          instrument: instrument,
          key: key,
          velocity: velocity,
          panning: panning,
          pitch: pitch
        });
      }
    }

    // 第三部分（图层信息）可选：文件到这里结束也能用
    var layers = [];
    for (var index = 0; index < layerCount; index += 1) {
      if (reader.remaining() < 5) break;
      layers.push({
        name: reader.string(),
        locked: reader.byte() === 1,
        volume: reader.unsignedByte(),
        stereo: reader.unsignedByte()
      });
    }

    return {
      meta: meta,
      notes: notes,
      layers: layers,
      maxTick: maxTick,
      maxLayer: maxLayer,
      sourceSeconds: (maxTick + 1) / meta.tempo
    };
  }

  function foldKey(midi) {
    if (typeof root.Song !== 'undefined' && root.Song.foldPitch) {
      return root.Song.foldPitch(midi);
    }
    var value = midi;
    while (value < 54) value += 12;
    while (value > 78) value -= 12;
    return { key: Math.max(0, Math.min(24, value - 54)), midi: value, folded: false, clamped: false };
  }

  function toSong(parsed, options) {
    var opts = options || {};
    var maxLayers = opts.maxLayers || 6;
    var transpose = opts.transpose || 0;
    var tickRate = 10;
    var tempo = parsed.meta.tempo || 10;
    var scale = tickRate / tempo;

    var byLayer = {};
    var stats = { sourceNotes: parsed.notes.length, keptNotes: 0, droppedNotes: 0, foldedNotes: 0, clampedNotes: 0, mixedInstruments: 0 };
    var instrumentCounts = {};

    parsed.notes.forEach(function (note) {
      if (!byLayer[note.layer]) byLayer[note.layer] = [];
      byLayer[note.layer].push(note);
      instrumentCounts[note.layer] = instrumentCounts[note.layer] || {};
      instrumentCounts[note.layer][note.instrument] = (instrumentCounts[note.layer][note.instrument] || 0) + 1;
    });

    var layerIndexes = Object.keys(byLayer).map(Number);
    layerIndexes.sort(function (a, b) { return byLayer[b].length - byLayer[a].length; });
    var chosen = layerIndexes.slice(0, maxLayers);
    chosen.sort(function (a, b) { return a - b; });

    var layers = chosen.map(function (layerIndex) {
      var counts = instrumentCounts[layerIndex] || {};
      var dominantId = 0;
      var dominantCount = -1;
      Object.keys(counts).forEach(function (id) {
        if (counts[id] > dominantCount) {
          dominantCount = counts[id];
          dominantId = Number(id);
        }
      });

      var instrument = NBS_INSTRUMENTS[dominantId] || 'harp';
      var used = {};
      var notes = [];

      byLayer[layerIndex].forEach(function (note) {
        if (note.instrument !== dominantId) stats.mixedInstruments += 1;

        var mappedInstrument = NBS_INSTRUMENTS[note.instrument];
        if (!mappedInstrument) {
          // 自定义乐器（索引 >= 16）在当前音效体系里没有采样，退回本层主音色
          mappedInstrument = instrument;
          stats.customInstruments = (stats.customInstruments || 0) + 1;
        }

        var ourTick = Math.round(note.tick * scale);
        var folded = foldKey(note.key + 21 + transpose); // NBS key 0 = A0 = MIDI 21
        if (folded.folded) stats.foldedNotes += 1;
        if (folded.clamped) stats.clampedNotes += 1;

        var dedupeKey = ourTick + ':' + folded.key;
        if (used[dedupeKey]) {
          stats.droppedNotes += 1;
          return;
        }
        used[dedupeKey] = true;

        // 保留每个音符自己的音色，同一声部里可以钢琴与钟交替
        notes.push({
          tick: ourTick,
          key: folded.key,
          velocity: note.velocity || 100,
          instrument: mappedInstrument
        });
        stats.keptNotes += 1;
      });

      notes.sort(function (a, b) { return a.tick - b.tick || a.key - b.key; });

      var info = parsed.layers[layerIndex];
      var instrumentInfo = (root.Song && root.Song.instrumentById) ? root.Song.instrumentById(instrument) : null;

      return {
        name: (info && info.name) || ('声部 ' + (layerIndex + 1)),
        instrument: instrument,
        instrumentBlock: instrumentInfo ? instrumentInfo.block : 'minecraft:dirt',
        muted: false,
        notes: notes
      };
    }).filter(function (layer) { return layer.notes.length > 0; });

    var maxTick = 0;
    layers.forEach(function (layer) {
      layer.notes.forEach(function (note) {
        if (note.tick > maxTick) maxTick = note.tick;
      });
    });

    var ticks = Math.max(1, maxTick + 1);

    return {
      tickRate: tickRate,
      ticks: ticks,
      durationSec: ticks / tickRate,
      layers: layers,
      stats: stats,
      meta: {
        name: parsed.meta.name,
        author: parsed.meta.author,
        tempo: tempo,
        version: parsed.meta.version
      }
    };
  }

  // 统计摘要：给对比工具与测试用，避免两处各写一份统计逻辑
  function summarize(parsed) {
    var instruments = {};
    var minTick = Infinity;
    var maxTick = -1;
    var layers = {};

    parsed.notes.forEach(function (note) {
      var id = NBS_INSTRUMENTS[note.instrument] || ('custom:' + note.instrument);
      instruments[id] = (instruments[id] || 0) + 1;
      layers[note.layer] = true;
      if (note.tick < minTick) minTick = note.tick;
      if (note.tick > maxTick) maxTick = note.tick;
    });

    return {
      version: parsed.meta.version,
      name: parsed.meta.name,
      author: parsed.meta.author,
      tempo: parsed.meta.tempo,
      declaredTicks: parsed.meta.lengthTicks,
      notes: parsed.notes.length,
      layerCount: Object.keys(layers).length,
      minTick: parsed.notes.length ? minTick : 0,
      maxTick: maxTick,
      seconds: parsed.notes.length ? (maxTick + 1) / parsed.meta.tempo : 0,
      instruments: instruments
    };
  }
  function instrumentIndex(instrumentId) {
    var index = NBS_INSTRUMENTS.indexOf(instrumentId);
    return index === -1 ? 0 : index;
  }
  // 写出统一用 tempo 10.00 tick/s（与我们 0.1 秒网格一致），并补全可选的图层信息
  function write(song, meta) {
    var info = meta || {};
    var writer = new Writer();
    var tempoShort = 1000; // 10.00 ticks per second

    writer.short(0);
    writer.byte(5);
    writer.byte(16);
    writer.short(song.ticks);
    writer.short(song.layers.length);
    writer.string(info.name || '未命名乐曲');
    writer.string(info.author || 'Notavox');
    writer.string(info.author || 'Notavox');
    writer.string(info.description || '');
    writer.short(tempoShort);
    writer.byte(0);
    writer.byte(0);
    writer.byte(4);
    writer.int(0);
    writer.int(0);
    writer.int(0);
    writer.int(0);
    writer.int(0);
    writer.string('');
    writer.byte(0);
    writer.byte(0);
    writer.short(0);

    return writeNotes(writer, song);
  }

  function writeNotes(writer, song) {
    var lastTick = -1;
    var total = 0;

    for (var tick = 0; tick < song.ticks; tick += 1) {
      var rows = [];
      for (var layerIndex = 0; layerIndex < song.layers.length; layerIndex += 1) {
        var layer = song.layers[layerIndex];
        if (layer.muted) continue;
        for (var i = 0; i < layer.notes.length; i += 1) {
          if (layer.notes[i].tick === tick) {
            rows.push({ layerIndex: layerIndex, note: layer.notes[i], instrument: layer.instrument });
            break;
          }
        }
      }

      if (!rows.length) continue;

      writer.short(tick - lastTick);
      lastTick = tick;

      var previousLayer = -1;
      rows.forEach(function (row) {
        writer.short(row.layerIndex - previousLayer);
        previousLayer = row.layerIndex;
        writer.byte(instrumentIndex(row.note.instrument || row.instrument));
        writer.byte(Math.max(0, Math.min(87, row.note.key + KEY_OFFSET)));
        writer.byte(Math.max(0, Math.min(100, row.note.velocity || 100)));
        writer.byte(100);
        writer.short(0);
        total += 1;
      });

      writer.short(0); // 该 tick 的音符写完，回到 tick 步进
    }

    writer.short(0); // 结束音符区

    song.layers.forEach(function (layer) {
      writer.string(layer.name || '');
      writer.byte(0);
      writer.byte(100);
      writer.byte(100);
    });

    writer.byte(0); // custom instruments

    return { bytes: writer.result(), noteCount: total };
  }

  root.NBS = {
    INSTRUMENTS: NBS_INSTRUMENTS,
    isNbs: isNbs,
    parse: parse,
    toSong: toSong,
    summarize: summarize,
    write: write,
    instrumentIndex: instrumentIndex
  };
})(globalThis);
