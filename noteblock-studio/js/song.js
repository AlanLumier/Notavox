// 歌曲模型：把 MIDI 轨道收敛成音符盒可表达的网格（tick 0.1s × 25 个音高 × 16 种乐器）。
// 音符盒没有力度和声像，这里只保留"发不发声"，力度仅用于试听时的响度。
(function (root) {
  'use strict';

  var PITCH_MIN_MIDI = 54; // F#3
  var PITCH_MAX_MIDI = 78; // F#5

  // 乐器由音符盒下方方块决定：改音色 = 改垫在下面的方块，导出与界面必须同步显示
  var INSTRUMENTS = [
    { id: 'harp', label: '钢琴', block: 'minecraft:dirt', blockLabel: '泥土', blockColor: '#8b5a2b' },
    { id: 'bass', label: '贝斯', block: 'minecraft:oak_planks', blockLabel: '橡木木板', blockColor: '#b98a54' },
    { id: 'basedrum', label: '底鼓', block: 'minecraft:stone', blockLabel: '石头', blockColor: '#9aa0a6' },
    { id: 'snare', label: '军鼓', block: 'minecraft:sand', blockLabel: '沙子', blockColor: '#e3d5a1' },
    { id: 'hat', label: '踩镲', block: 'minecraft:glass', blockLabel: '玻璃', blockColor: '#cfe8f5' },
    { id: 'bell', label: '钟', block: 'minecraft:gold_block', blockLabel: '金块', blockColor: '#f2c744' },
    { id: 'flute', label: '长笛', block: 'minecraft:clay', blockLabel: '黏土块', blockColor: '#a8a29a' },
    { id: 'chime', label: '风铃', block: 'minecraft:packed_ice', blockLabel: '浮冰', blockColor: '#9fd8ef' },
    { id: 'guitar', label: '吉他', block: 'minecraft:white_wool', blockLabel: '白色羊毛', blockColor: '#f0f0f0' },
    { id: 'xylophone', label: '木琴', block: 'minecraft:bone_block', blockLabel: '骨块', blockColor: '#e8e2cf' },
    { id: 'iron_xylophone', label: '铁琴', block: 'minecraft:iron_block', blockLabel: '铁块', blockColor: '#c8ccd0' },
    { id: 'cow_bell', label: '牛铃', block: 'minecraft:soul_sand', blockLabel: '灵魂沙', blockColor: '#6b4a3a' },
    { id: 'didgeridoo', label: '迪吉里杜管', block: 'minecraft:pumpkin', blockLabel: '南瓜', blockColor: '#e08b2c' },
    { id: 'bit', label: '芯片音', block: 'minecraft:emerald_block', blockLabel: '绿宝石块', blockColor: '#2fbf71' },
    { id: 'banjo', label: '班卓琴', block: 'minecraft:hay_block', blockLabel: '干草块', blockColor: '#d9b74a' },
    { id: 'pling', label: '电钢琴', block: 'minecraft:glowstone', blockLabel: '荧石', blockColor: '#e5c07b' }
  ];

  function instrumentById(id) {
    for (var i = 0; i < INSTRUMENTS.length; i += 1) {
      if (INSTRUMENTS[i].id === id) return INSTRUMENTS[i];
    }
    return INSTRUMENTS[0];
  }

  function noteName(midi) {
    var names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    var octave = Math.floor(midi / 12) - 1;
    return names[midi % 12] + octave;
  }

  // 折叠进 F#3–F#5：先按八度等效移调，仍越界才钳制
  function foldPitch(midi) {
    var value = midi;
    var folded = false;
    while (value < PITCH_MIN_MIDI) { value += 12; folded = true; }
    while (value > PITCH_MAX_MIDI) { value -= 12; folded = true; }
    var clamped = false;
    if (value < PITCH_MIN_MIDI) { value = PITCH_MIN_MIDI; clamped = true; }
    if (value > PITCH_MAX_MIDI) { value = PITCH_MAX_MIDI; clamped = true; }
    return { key: value - PITCH_MIN_MIDI, midi: value, folded: folded, clamped: clamped };
  }

  function guessInstrument(track) {
    if (!track.notes.length) return 'harp';
    var isDrums = track.notes.every(function (note) { return note.channel === 9; });
    if (isDrums) {
      var avgDrum = track.notes.reduce(function (sum, note) { return sum + note.midi; }, 0) / track.notes.length;
      if (avgDrum < 40) return 'basedrum';
      if (avgDrum < 50) return 'snare';
      return 'hat';
    }
    var avg = track.notes.reduce(function (sum, note) { return sum + note.midi; }, 0) / track.notes.length;
    if (avg < 52) return 'bass';
    if (avg > 78) return 'chime';
    return 'harp';
  }

  function fromMidi(parsed, options) {
    var opts = options || {};
    var tickRate = opts.tickRate || 10; // 1 tick = 0.1s，与红石中继器最小延迟一致
    var maxLayers = opts.maxLayers || 4;
    var transpose = opts.transpose || 0;
    var limitSec = opts.durationLimitSec || 180;
    var instrumentOverrides = opts.instruments || [];

    var chosen = parsed.tracks
      .filter(function (track) { return track.notes.length > 0; })
      .sort(function (a, b) { return b.notes.length - a.notes.length; })
      .slice(0, maxLayers);

    // 掐掉开头静音，投影长度直接少一段空白
    var trimOffset = 0;
    if (opts.trimSilence !== false && chosen.length) {
      var earliest = Infinity;
      chosen.forEach(function (track) {
        track.notes.forEach(function (note) {
          if (note.startSec < earliest) earliest = note.startSec;
        });
      });
      if (isFinite(earliest) && earliest > 0) trimOffset = earliest;
    }

    var stats = { sourceNotes: parsed.noteCount, keptNotes: 0, droppedNotes: 0, foldedNotes: 0, clampedNotes: 0 };

    var layers = chosen.map(function (track, index) {
      var instrumentId = instrumentOverrides[index] || guessInstrument(track);
      var used = {};

      track.notes.forEach(function (note) {
        if (note.startSec - trimOffset >= limitSec) { stats.droppedNotes += 1; return; }
        var tick = Math.round((note.startSec - trimOffset) * tickRate);
        var folded = foldPitch(note.midi + transpose);
        if (folded.folded) stats.foldedNotes += 1;
        if (folded.clamped) stats.clampedNotes += 1;

        var dedupeKey = tick + ':' + folded.key;
        if (used[dedupeKey]) return; // 同一 tick 同一音高只留一个音符盒
        used[dedupeKey] = true;

        stats.keptNotes += 1;
      });

      var notes = Object.keys(used).map(function (dedupeKey) {
        var parts = dedupeKey.split(':');
        return { tick: Number(parts[0]), key: Number(parts[1]), velocity: 100, instrument: instrumentId };
      }).sort(function (a, b) { return a.tick - b.tick || a.key - b.key; });

      return {
        name: track.name || ('轨道 ' + (index + 1)),
        instrument: instrumentId,
        instrumentBlock: instrumentById(instrumentId).block,
        muted: false,
        notes: notes
      };
    });

    var maxTick = 0;
    layers.forEach(function (layer) {
      layer.notes.forEach(function (note) {
        if (note.tick > maxTick) maxTick = note.tick;
      });
    });

    var limitTicks = Math.floor(limitSec * tickRate);
    var ticks = Math.max(1, Math.min(maxTick + 1, limitTicks));

    return {
      tickRate: tickRate,
      ticks: ticks,
      durationSec: ticks / tickRate,
      layers: layers,
      stats: stats
    };
  }

  // 让中位音高落在音域中央，减少八度折叠带来的旋律跳动
  function suggestTranspose(parsed) {
    var pitches = [];
    parsed.tracks.forEach(function (track) {
      track.notes.forEach(function (note) { pitches.push(note.midi); });
    });
    if (!pitches.length) return 0;

    pitches.sort(function (a, b) { return a - b; });
    var median = pitches[Math.floor(pitches.length / 2)];
    var center = (PITCH_MIN_MIDI + PITCH_MAX_MIDI) / 2;
    var offset = Math.round(center - median);
    return Math.max(-24, Math.min(24, offset));
  }

  // --- 编辑操作：都是纯函数，便于测试，也给撤销栈提供确定性快照 ---

  function sortNotes(layer) {
    layer.notes.sort(function (a, b) { return a.tick - b.tick || a.key - b.key; });
  }

  function hasNote(layer, tick, key) {
    return layer.notes.some(function (note) { return note.tick === tick && note.key === key; });
  }

  function growTicks(song, tick) {
    if (tick + 1 > song.ticks) {
      song.ticks = tick + 1;
      song.durationSec = song.ticks / song.tickRate;
    }
  }

  function addNote(song, layerIndex, tick, key, velocity, instrument) {
    var layer = song.layers[layerIndex];
    if (!layer || tick < 0 || key < 0 || key > 24) return false;
    if (hasNote(layer, tick, key)) return false;

    layer.notes.push({
      tick: tick,
      key: key,
      velocity: velocity || 100,
      instrument: instrument || layer.instrument
    });
    sortNotes(layer);
    growTicks(song, tick);
    return true;
  }

  // 单音符换音色：NBS 里的常见用法，同一段里钢琴与钟交替
  function setNoteInstrument(song, layerIndex, noteIndex, instrumentId) {
    var layer = song.layers[layerIndex];
    if (!layer || !layer.notes[noteIndex]) return false;
    layer.notes[noteIndex].instrument = instrumentById(instrumentId).id;
    return true;
  }

  function removeNote(song, layerIndex, noteIndex) {
    var layer = song.layers[layerIndex];
    if (!layer || !layer.notes[noteIndex]) return null;
    var removed = layer.notes.splice(noteIndex, 1)[0];
    return removed;
  }

  function moveNote(song, layerIndex, noteIndex, tick, key) {
    var layer = song.layers[layerIndex];
    if (!layer || !layer.notes[noteIndex]) return false;

    var targetTick = Math.max(0, Math.round(tick));
    var targetKey = Math.max(0, Math.min(24, Math.round(key)));
    var note = layer.notes[noteIndex];

    if (note.tick === targetTick && note.key === targetKey) return false;
    if (hasNote(layer, targetTick, targetKey)) return false;

    note.tick = targetTick;
    note.key = targetKey;
    sortNotes(layer);
    growTicks(song, targetTick);
    return true;
  }

  function addLayer(song, instrumentId) {
    if (song.layers.length >= 6) return null;
    var instrument = instrumentById(instrumentId || 'harp');
    var layer = {
      name: '声部 ' + (song.layers.length + 1),
      instrument: instrument.id,
      instrumentBlock: instrument.block,
      muted: false,
      notes: []
    };
    song.layers.push(layer);
    return layer;
  }

  function removeLayer(song, index) {
    if (song.layers.length <= 1) return false;
    song.layers.splice(index, 1);
    return true;
  }

  function setLayerInstrument(song, index, instrumentId) {
    var layer = song.layers[index];
    if (!layer) return false;
    var instrument = instrumentById(instrumentId);
    layer.instrument = instrument.id;
    layer.instrumentBlock = instrument.block;
    // 整层换音色：把这一层已有音符一并改掉，符合"这层就是这种声音"的直觉
    layer.notes.forEach(function (note) { note.instrument = instrument.id; });
    return true;
  }

  function cloneSnapshot(song) {
    return {
      ticks: song.ticks,
      durationSec: song.durationSec,
      layers: song.layers.map(function (layer) {
        return {
          name: layer.name,
          instrument: layer.instrument,
          instrumentBlock: layer.instrumentBlock,
          muted: Boolean(layer.muted),
          notes: layer.notes.map(function (note) {
            return { tick: note.tick, key: note.key, velocity: note.velocity, instrument: note.instrument };
          })
        };
      })
    };
  }

  function applySnapshot(song, snapshot) {
    song.ticks = snapshot.ticks;
    song.durationSec = snapshot.durationSec;
    song.layers = snapshot.layers.map(function (layer) {
      return {
        name: layer.name,
        instrument: layer.instrument,
        instrumentBlock: layer.instrumentBlock,
        muted: Boolean(layer.muted),
        notes: layer.notes.map(function (note) {
          return { tick: note.tick, key: note.key, velocity: note.velocity, instrument: note.instrument };
        })
      };
    });
  }

  root.Song = {
    INSTRUMENTS: INSTRUMENTS,
    PITCH_MIN_MIDI: PITCH_MIN_MIDI,
    PITCH_MAX_MIDI: PITCH_MAX_MIDI,
    MAX_LAYERS: 6,
    instrumentById: instrumentById,
    noteName: noteName,
    foldPitch: foldPitch,
    guessInstrument: guessInstrument,
    suggestTranspose: suggestTranspose,
    fromMidi: fromMidi,
    addNote: addNote,
    removeNote: removeNote,
    moveNote: moveNote,
    addLayer: addLayer,
    removeLayer: removeLayer,
    setLayerInstrument: setLayerInstrument,
    setNoteInstrument: setNoteInstrument,
    cloneSnapshot: cloneSnapshot,
    applySnapshot: applySnapshot
  };
})(globalThis);
