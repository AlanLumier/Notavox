// 音频旋律提取：降采样 → YIN 基频 → 中值平滑 → 迟滞切分 → 音阶吸附。
// 真实混音里低音和鼓往往比主旋律更"稳"，所以必须靠 YIN 的累积均值归一化差值 + 迟滞判定压住抖动，
// 否则整首歌会被压成一条单调的等音高线。
(function (root) {
  'use strict';

  var TARGET_RATE = 8000;
  var FRAME_SIZE = 1024; // 128ms：低音也能有两个以上周期
  var HOP_SIZE = 320; // 40ms 步进，比音符盒 100ms 网格更细，留出量化余量
  var MIN_FREQ = 65;
  var MAX_FREQ = 1100;
  var YIN_THRESHOLD = 0.15;
  var MIN_CLARITY = 0.55; // 清晰度不够就当无音高，宁可留空也不要瞎猜
  var MIN_NOTE_MS = 90;
  var MERGE_GAP_MS = 70;
  var MAX_ANALYSIS_SEC = 300;

  var SCALES = {
    off: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    major: [0, 2, 4, 5, 7, 9, 11],
    minor: [0, 2, 3, 5, 7, 8, 10],
    pentatonic: [0, 2, 4, 7, 9]
  };

  var SENSITIVITY = {
    loose: { gate: 0.05, yin: 0.20 },
    normal: { gate: 0.12, yin: 0.15 },
    strict: { gate: 0.25, yin: 0.10 }
  };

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

  // 级联一阶高通≈4 阶：把贝斯/底鼓压下去，YIN 才不会锁在最低的周期性成分上。
  // 实测混合素材里 300Hz×4 能把旋律完整还原，2 阶仍会漏出低音。
  function highPass(data, rate, cutoff, stages) {
    var rc = 1 / (2 * Math.PI * cutoff);
    var alpha = rc / (rc + 1 / rate);
    var current = Float32Array.from(data);

    for (var stage = 0; stage < stages; stage += 1) {
      var out = new Float32Array(current.length);
      var previousIn = 0;
      var previousOut = 0;
      for (var i = 0; i < current.length; i += 1) {
        var sample = current[i];
        previousOut = alpha * (previousOut + sample - previousIn);
        previousIn = sample;
        out[i] = previousOut;
      }
      current = out;
    }

    return current;
  }

  function parabolic(values, index, limit) {
    if (index <= 0 || index >= limit) return index;
    var before = values[index - 1];
    var current = values[index];
    var after = values[index + 1];
    var denominator = 2 * (2 * current - before - after);
    if (Math.abs(denominator) < 1e-9) return index;
    var shift = (after - before) / denominator;
    return index + Math.max(-0.5, Math.min(0.5, shift));
  }

  // YIN：差值函数 → 累积均值归一化 → 取第一个低于阈值的谷，配抛物线插值
  function detectPitch(frame, rate, threshold) {
    var maxLag = Math.min(Math.floor(rate / MIN_FREQ), Math.floor(frame.length / 2));
    var minLag = Math.max(2, Math.floor(rate / MAX_FREQ));
    if (maxLag <= minLag + 2) return null;

    var difference = new Float32Array(maxLag + 1);
    var limit = frame.length - maxLag;

    for (var tau = minLag; tau <= maxLag; tau += 1) {
      var sum = 0;
      for (var i = 0; i < limit; i += 1) {
        var delta = frame[i] - frame[i + tau];
        sum += delta * delta;
      }
      difference[tau] = sum;
    }

    var normalized = new Float32Array(maxLag + 1);
    var running = 0;
    normalized[0] = 1;
    for (var t = 1; t <= maxLag; t += 1) {
      running += difference[t];
      normalized[t] = running > 1e-12 ? (difference[t] * t) / running : 1;
    }

    var estimate = -1;
    var gate = Math.max(threshold || YIN_THRESHOLD, 0.3);

    // 先找"足够强"的最小周期谷：宁可取高八度也不要被低八度带跑（拼接点最容易出这种问题）
    for (var candidate = minLag + 1; candidate < maxLag; candidate += 1) {
      var here = normalized[candidate];
      if (here < gate && here <= normalized[candidate - 1] && here <= normalized[candidate + 1]) {
        estimate = candidate;
        break;
      }
    }

    if (estimate === -1) {
      for (var strict = minLag; strict <= maxLag; strict += 1) {
        if (normalized[strict] < (threshold || YIN_THRESHOLD)) {
          while (strict + 1 <= maxLag && normalized[strict + 1] < normalized[strict]) strict += 1;
          estimate = strict;
          break;
        }
      }
    }

    if (estimate === -1) {
      var best = minLag;
      for (var scan = minLag; scan <= maxLag; scan += 1) {
        if (normalized[scan] < normalized[best]) best = scan;
      }
      if (normalized[best] > MIN_CLARITY) return null;
      estimate = best;
    }

    var refined = parabolic(normalized, estimate, maxLag);
    var frequency = rate / refined;
    if (frequency < MIN_FREQ || frequency > MAX_FREQ) return null;
    return frequency;
  }

  function frequencyToMidi(frequency) {
    return 69 + 12 * Math.log2(frequency / 440);
  }

  function snapToScale(midi, scaleName) {
    var degrees = SCALES[scaleName];
    if (!scaleName || !degrees || scaleName === 'off') return Math.round(midi);

    var rounded = Math.round(midi);
    var pitchClass = ((rounded % 12) + 12) % 12;
    if (degrees.indexOf(pitchClass) !== -1) return rounded;

    var best = rounded;
    var bestDistance = Infinity;
    for (var offset = -6; offset <= 6; offset += 1) {
      var candidate = rounded + offset;
      var candidateClass = ((candidate % 12) + 12) % 12;
      if (degrees.indexOf(candidateClass) === -1) continue;
      var distance = Math.abs(candidate - midi);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = candidate;
      }
    }
    return best;
  }

  function medianFilter(values, radius) {
    var out = values.slice();
    for (var i = 0; i < values.length; i += 1) {
      var window = [];
      for (var j = i - radius; j <= i + radius; j += 1) {
        if (j < 0 || j >= values.length) continue;
        if (values[j] === null) continue;
        window.push(values[j]);
      }
      if (!window.length) {
        out[i] = values[i];
        continue;
      }
      window.sort(function (a, b) { return a - b; });
      out[i] = window[Math.floor(window.length / 2)];
    }
    return out;
  }

  function extract(channelData, sampleRate, options) {
    var opts = options || {};
    var sensitivity = SENSITIVITY[opts.sensitivity] || SENSITIVITY.normal;
    var scale = opts.scale || 'off';
    var maxSeconds = Math.min(opts.maxSeconds || MAX_ANALYSIS_SEC, MAX_ANALYSIS_SEC);

    var usable = Math.min(channelData.length, Math.floor(sampleRate * maxSeconds));
    var source = channelData.subarray(0, usable);
    var down = downsample(source, sampleRate);

    // 默认旋律优先：整首混音里低音比旋律更"稳"，不滤掉就会得到一条低音嗡嗡声
    if (opts.emphasis !== 'none') {
      down = { data: highPass(down.data, down.rate, 300, 4), rate: down.rate };
    }

    var frames = [];
    var peakRms = 0;

    for (var offset = 0; offset + FRAME_SIZE <= down.data.length; offset += HOP_SIZE) {
      var frame = down.data.subarray(offset, offset + FRAME_SIZE);
      var level = rms(frame);
      if (level > peakRms) peakRms = level;
      frames.push({ offset: offset, rms: level });
    }

    if (!frames.length) {
      return { notes: [], stats: { frames: 0, voiced: 0, notes: 0, pitches: 0 }, durationSec: 0 };
    }

    var gateLevel = Math.max(0.004, peakRms * sensitivity.gate);
    var timePerFrame = HOP_SIZE / down.rate;
    var midis = new Array(frames.length).fill(null);
    var voiced = 0;

    for (var index = 0; index < frames.length; index += 1) {
      var info = frames[index];
      if (info.rms < gateLevel) continue;
      var frameData = down.data.subarray(info.offset, info.offset + FRAME_SIZE);
      var frequency = detectPitch(frameData, down.rate, sensitivity.yin);
      if (!frequency) continue;
      midis[index] = frequencyToMidi(frequency);
      voiced += 1;
    }

    // 先中值平滑，再按音阶吸附：都是为了让相邻帧不要乱跳
    var smoothed = medianFilter(medianFilter(midis, 2), 1);
    for (var s = 0; s < smoothed.length; s += 1) {
      if (smoothed[s] === null) continue;
      smoothed[s] = snapToScale(smoothed[s], scale);
    }

    // 迟滞切分：新音高要连续出现两帧才换，避免颤音把一句旋律切碎
    var segments = [];
    var current = null;

    for (var f = 0; f < smoothed.length; f += 1) {
      var value = smoothed[f];
      var time = f * timePerFrame;

      if (value === null) {
        if (current) {
          current.end = time;
          segments.push(current);
          current = null;
        }
        continue;
      }

      if (!current) {
        current = { midi: value, start: time, end: time + timePerFrame, pending: null };
        continue;
      }

      if (Math.abs(value - current.midi) < 0.65) {
        current.end = time + timePerFrame;
        current.pending = null;
        continue;
      }

      if (current.pending === null) {
        current.pending = { midi: value, count: 1 };
        continue;
      }

      current.pending.count += 1;
      if (current.pending.count >= 2) {
        current.end = time - timePerFrame;
        segments.push(current);
        current = { midi: current.pending.midi, start: time - timePerFrame, end: time + timePerFrame, pending: null };
      }
    }

    if (current) segments.push(current);

    // 短促的游离音（换音瞬间、八度误判）回正到两侧一致的音高，听感上少很多"突兀跳音"
    for (var k = 1; k < segments.length - 1; k += 1) {
      var segment = segments[k];
      if (segment.end - segment.start > 0.2) continue;
      var before = segments[k - 1];
      var after = segments[k + 1];
      if (before.midi === after.midi && Math.abs(segment.midi - before.midi) >= 2) {
        segment.midi = before.midi;
      }
    }

    var notes = [];
    var mergeGap = MERGE_GAP_MS / 1000;
    segments.forEach(function (segment) {
      var midi = Math.round(segment.midi);
      var previous = notes[notes.length - 1];
      if (previous && previous.midi === midi && segment.start - previous.endSec < mergeGap) {
        previous.endSec = segment.end;
        return;
      }
      if (segment.end - segment.start < MIN_NOTE_MS / 1000) return;
      notes.push({ midi: midi, startSec: segment.start, endSec: segment.end });
    });

    var distinct = {};
    notes.forEach(function (note) { distinct[note.midi] = true; });

    return {
      notes: notes,
      stats: {
        frames: frames.length,
        voiced: voiced,
        notes: notes.length,
        pitches: Object.keys(distinct).length
      },
      durationSec: down.data.length / down.rate
    };
  }

  root.AudioPitch = {
    extract: extract,
    detectPitch: detectPitch,
    snapToScale: snapToScale,
    SCALES: SCALES
  };
})(globalThis);
