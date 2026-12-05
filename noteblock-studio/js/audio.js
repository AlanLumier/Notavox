// 音频旋律提取：降采样到 4kHz 后用归一化自相关取基频，再切成音符。
// 只做单声部，和弦/混响/人声都会让结果变糊，所以这条路径在界面里标注为实验特性。
(function (root) {
  'use strict';

  var TARGET_RATE = 4000;
  var FRAME_SIZE = 512; // 128ms 窗口：再短就抓不住低音，再长会糊掉快节奏
  var HOP_SIZE = 64;
  var MIN_FREQ = 65;
  var MAX_FREQ = 1000;
  var CORRELATION_THRESHOLD = 0.62;
  var MIN_NOTE_MS = 70;

  function downsample(samples, sampleRate) {
    if (sampleRate <= TARGET_RATE) return { data: samples, rate: sampleRate };

    var ratio = sampleRate / TARGET_RATE;
    var length = Math.floor(samples.length / ratio);
    var out = new Float32Array(length);

    for (var i = 0; i < length; i += 1) {
      var start = Math.floor(i * ratio);
      var end = Math.min(samples.length, Math.floor((i + 1) * ratio));
      var sum = 0;
      for (var j = start; j < end; j += 1) sum += samples[j];
      out[i] = end > start ? sum / (end - start) : 0;
    }

    return { data: out, rate: TARGET_RATE };
  }

  function rms(frame) {
    var sum = 0;
    for (var i = 0; i < frame.length; i += 1) sum += frame[i] * frame[i];
    return Math.sqrt(sum / frame.length);
  }

  // 归一化自相关：取第一个足够强的峰作为基频周期，避开倍频（半周期）误判
  function detectPitch(frame, rate) {
    var minLag = Math.max(2, Math.floor(rate / MAX_FREQ));
    var maxLag = Math.min(frame.length - 8, Math.ceil(rate / MIN_FREQ));
    if (maxLag <= minLag) return null;

    var correlations = new Float32Array(maxLag + 1);
    var best = 0;

    for (var lag = minLag; lag <= maxLag; lag += 1) {
      var dot = 0;
      var energyA = 0;
      var energyB = 0;
      var limit = frame.length - lag;
      for (var i = 0; i < limit; i += 1) {
        dot += frame[i] * frame[i + lag];
        energyA += frame[i] * frame[i];
        energyB += frame[i + lag] * frame[i + lag];
      }
      var norm = Math.sqrt(energyA * energyB);
      correlations[lag] = norm > 1e-9 ? dot / norm : 0;
      if (correlations[lag] > best) best = correlations[lag];
    }

    if (best < CORRELATION_THRESHOLD) return null;

    var accept = best * 0.9;
    for (var candidate = minLag + 1; candidate < maxLag; candidate += 1) {
      var value = correlations[candidate];
      if (value >= accept && value >= correlations[candidate - 1] && value >= correlations[candidate + 1]) {
        return rate / candidate;
      }
    }

    return null;
  }

  function frequencyToMidi(frequency) {
    return 69 + 12 * Math.log2(frequency / 440);
  }

  function extract(channels, sampleRate, options) {
    var opts = options || {};
    var mono = channels;
    var down = downsample(mono, sampleRate);

    var frames = [];
    var peakRms = 0;

    for (var offset = 0; offset + FRAME_SIZE <= down.data.length; offset += HOP_SIZE) {
      var frame = down.data.subarray(offset, offset + FRAME_SIZE);
      var level = rms(frame);
      if (level > peakRms) peakRms = level;
      frames.push({ offset: offset, rms: level, frequency: null });
    }

    if (!frames.length) return { notes: [], stats: { frames: 0, voiced: 0, notes: 0 }, durationSec: 0 };

    var gate = Math.max(0.008, peakRms * (opts.noiseGate || 0.12));
    var voiced = 0;

    frames.forEach(function (frameInfo) {
      if (frameInfo.rms < gate) return;
      var frame = down.data.subarray(frameInfo.offset, frameInfo.offset + FRAME_SIZE);
      var frequency = detectPitch(frame, down.rate);
      if (frequency) {
        frameInfo.frequency = frequency;
        voiced += 1;
      }
    });

    var timePerFrame = HOP_SIZE / down.rate;

    // 单帧跳半音的抖动先抹掉，否则一段音会被切成碎片
    var midis = frames.map(function (frameInfo) {
      return frameInfo.frequency ? Math.round(frequencyToMidi(frameInfo.frequency)) : null;
    });
    for (var i = 1; i < midis.length - 1; i += 1) {
      if (midis[i] === null || midis[i - 1] === null || midis[i + 1] === null) continue;
      if (midis[i - 1] === midis[i + 1] && Math.abs(midis[i] - midis[i - 1]) === 1) {
        midis[i] = midis[i - 1];
      }
    }

    var segments = [];
    var current = null;

    midis.forEach(function (midi, index) {
      var time = index * timePerFrame;

      if (midi === null) {
        if (current) {
          current.end = time;
          segments.push(current);
          current = null;
        }
        return;
      }

      if (!current || Math.abs(current.midi - midi) >= 1) {
        if (current) {
          current.end = time;
          segments.push(current);
        }
        current = { midi: midi, start: time, end: time + timePerFrame };
      } else {
        current.end = time + timePerFrame;
      }
    });

    if (current) segments.push(current);

    // 拼接点常见的"差八度"误判：只对 150ms 以内的短段回正，避免把真实的八度跳进改掉
    for (var s = 1; s < segments.length - 1; s += 1) {
      var segment = segments[s];
      if (segment.end - segment.start > 0.15) continue;
      var before = segments[s - 1];
      var after = segments[s + 1];
      var anchor = Math.abs(segment.midi - before.midi) === 12 ? before
        : (Math.abs(segment.midi - after.midi) === 12 ? after : null);
      if (anchor) segment.midi = anchor.midi;
    }

    // 合并抖动产生的碎片，去掉过短的装饰音
    var notes = [];
    segments.forEach(function (segment) {
      var previous = notes[notes.length - 1];
      if (previous && previous.midi === segment.midi && segment.start - previous.endSec < 0.05) {
        previous.endSec = segment.end;
        return;
      }
      if (segment.end - segment.start < MIN_NOTE_MS / 1000) return;
      notes.push({ midi: segment.midi, startSec: segment.start, endSec: segment.end });
    });

    return {
      notes: notes,
      stats: { frames: frames.length, voiced: voiced, notes: notes.length },
      durationSec: down.data.length / down.rate
    };
  }

  root.AudioPitch = {
    extract: extract,
    detectPitch: detectPitch
  };
})(globalThis);
