// 试听：用 Web Audio 合成 16 种音色的近似版本，配合前瞻调度保证节奏稳定。
// 目的不是还原采样，而是让用户在导出前就能判断"这首歌放进音符盒能不能听"。
(function (root) {
  'use strict';

  var LOOKAHEAD_MS = 25;
  var HORIZON_SEC = 0.15;

  function frequencyOf(key) {
    return 440 * Math.pow(2, (key + 54 - 69) / 12);
  }

  function noiseBuffer(ctx) {
    var length = Math.floor(ctx.sampleRate * 0.4);
    var buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    var channel = buffer.getChannelData(0);
    for (var i = 0; i < length; i += 1) {
      channel[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  function createPlayer() {
    var ctx = null;
    var noise = null;
    var timer = null;
    var song = null;
    var cursors = [];
    var startTime = 0;
    var endTime = 0;
    var voices = [];
    var onStop = null;
    var sampleBank = null;

    function setSampleBank(bank) {
      sampleBank = bank;
    }

    function ensureContext() {
      if (!ctx) {
        ctx = new (root.AudioContext || root.webkitAudioContext)();
        noise = noiseBuffer(ctx);
      }
      return ctx;
    }

    function schedulePluck(time, frequency, instrument, duration) {
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      var types = {
        harp: 'triangle',
        bass: 'sine',
        bell: 'sine',
        chime: 'sine',
        flute: 'sine',
        bit: 'square',
        pling: 'triangle',
        iron_xylophone: 'triangle',
        xylophone: 'sine',
        guitar: 'sawtooth',
        banjo: 'sawtooth',
        cow_bell: 'square',
        didgeridoo: 'sawtooth'
      };

      osc.type = types[instrument] || 'triangle';
      osc.frequency.value = frequency;

      var decay = instrument === 'bell' || instrument === 'chime' ? 1.6 : 0.45;
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(0.28, time + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + Math.max(duration, decay));

      osc.connect(gain).connect(ctx.destination);
      osc.start(time);
      osc.stop(time + Math.max(duration, decay) + 0.02);
      voices.push(osc);
      return osc;
    }

    function scheduleNoise(time, filterType, filterFrequency, duration, peak) {
      var source = ctx.createBufferSource();
      var filter = ctx.createBiquadFilter();
      var gain = ctx.createGain();

      source.buffer = noise;
      filter.type = filterType;
      filter.frequency.value = filterFrequency;

      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(peak, time + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);

      source.connect(filter).connect(gain).connect(ctx.destination);
      source.start(time);
      source.stop(time + duration + 0.02);
      voices.push(source);
    }

    function scheduleSample(buffer, time, key) {
      var source = ctx.createBufferSource();
      source.buffer = buffer;
      // 与游戏同一套换算：note 12 原速，每半音 ×2^(1/12)
      source.playbackRate.value = root.SampleBank.playbackRateFor(key);
      source.connect(ctx.destination);
      source.start(time);
      voices.push(source);
    }

    function scheduleNote(note, instrument, time) {
      if (sampleBank) {
        var buffer = sampleBank.get(instrument);
        if (buffer) {
          scheduleSample(buffer, time, note.key);
          return;
        }
      }

      var frequency = frequencyOf(note.key);
      switch (instrument) {
        case 'basedrum': {
          var osc = ctx.createOscillator();
          var gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(120, time);
          osc.frequency.exponentialRampToValueAtTime(48, time + 0.16);
          gain.gain.setValueAtTime(0.5, time);
          gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.2);
          osc.connect(gain).connect(ctx.destination);
          osc.start(time);
          osc.stop(time + 0.22);
          voices.push(osc);
          break;
        }
        case 'snare':
          scheduleNoise(time, 'bandpass', 1800, 0.16, 0.28);
          break;
        case 'hat':
          scheduleNoise(time, 'highpass', 6000, 0.06, 0.16);
          break;
        default:
          schedulePluck(time, frequency, instrument, 0.28);
      }
    }

    function pump() {
      if (!song) return;
      var now = ctx.currentTime;
      var horizon = now + HORIZON_SEC;

      song.layers.forEach(function (layer, layerIndex) {
        var cursor = cursors[layerIndex];
        while (cursor < layer.notes.length) {
          var note = layer.notes[cursor];
          var time = startTime + note.tick / song.tickRate;
          if (time > horizon) break;
          if (time >= now - 0.05) scheduleNote(note, layer.instrument, time);
          cursor += 1;
        }
        cursors[layerIndex] = cursor;
      });

      if (now > endTime + 0.5) stop();
    }

    function play(targetSong) {
      ensureContext();
      if (ctx.state === 'suspended') ctx.resume();
      stop();

      song = targetSong;
      cursors = song.layers.map(function () { return 0; });
      startTime = ctx.currentTime + 0.12;
      endTime = startTime + song.ticks / song.tickRate;
      timer = root.setInterval(pump, LOOKAHEAD_MS);
      pump();
    }

    function stop() {
      if (timer) {
        root.clearInterval(timer);
        timer = null;
      }
      voices.forEach(function (voice) {
        try { voice.stop(); } catch (error) { /* 已结束的声源忽略 */ }
      });
      voices = [];
      song = null;
      if (onStop) onStop();
    }

    function tick() {
      if (!ctx || !song) return 0;
      return Math.max(0, (ctx.currentTime - startTime) * song.tickRate);
    }

    function isPlaying() {
      return song !== null;
    }

    return {
      play: play,
      stop: stop,
      tick: tick,
      isPlaying: isPlaying,
      setSampleBank: setSampleBank,
      setOnStop: function (handler) { onStop = handler; }
    };
  }

  root.Synth = { createPlayer: createPlayer };
})(globalThis);
