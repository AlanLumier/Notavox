// 歌曲模型：把 MIDI 轨道收敛成音符盒可表达的网格（tick 0.1s × 25 个音高 × 16 种乐器）。
// 音符盒没有力度和声像，这里只保留"发不发声"，力度仅用于试听时的响度。
(function (root) {
  'use strict';

  var PITCH_MIN_MIDI = 54; // F#3
  var PITCH_MAX_MIDI = 78; // F#5

  // 乐器由音符盒下方方块决定，换音色就是换这块方块
  var INSTRUMENTS = [
    { id: 'harp', label: '钢琴', block: 'minecraft:dirt' },
    { id: 'bass', label: '贝斯', block: 'minecraft:oak_planks' },
    { id: 'basedrum', label: '底鼓', block: 'minecraft:stone' },
    { id: 'snare', label: '军鼓', block: 'minecraft:sand' },
    { id: 'hat', label: '踩镲', block: 'minecraft:glass' },
    { id: 'bell', label: '钟', block: 'minecraft:gold_block' },
    { id: 'flute', label: '长笛', block: 'minecraft:clay' },
    { id: 'chime', label: '风铃', block: 'minecraft:packed_ice' },
    { id: 'guitar', label: '吉他', block: 'minecraft:white_wool' },
    { id: 'xylophone', label: '木琴', block: 'minecraft:bone_block' },
    { id: 'iron_xylophone', label: '铁琴', block: 'minecraft:iron_block' },
    { id: 'cow_bell', label: '牛铃', block: 'minecraft:soul_sand' },
    { id: 'didgeridoo', label: '迪吉里杜管', block: 'minecraft:pumpkin' },
    { id: 'bit', label: '芯片音', block: 'minecraft:emerald_block' },
    { id: 'banjo', label: '班卓琴', block: 'minecraft:hay_block' },
    { id: 'pling', label: '电钢琴', block: 'minecraft:glowstone' }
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
        return { tick: Number(parts[0]), key: Number(parts[1]), velocity: 100 };
      }).sort(function (a, b) { return a.tick - b.tick || a.key - b.key; });

      return {
        name: track.name || ('轨道 ' + (index + 1)),
        instrument: instrumentId,
        instrumentBlock: instrumentById(instrumentId).block,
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

  root.Song = {
    INSTRUMENTS: INSTRUMENTS,
    PITCH_MIN_MIDI: PITCH_MIN_MIDI,
    PITCH_MAX_MIDI: PITCH_MAX_MIDI,
    instrumentById: instrumentById,
    noteName: noteName,
    foldPitch: foldPitch,
    guessInstrument: guessInstrument,
    suggestTranspose: suggestTranspose,
    fromMidi: fromMidi
  };
})(globalThis);
