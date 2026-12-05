// 标准 MIDI 文件解析：只取本项目需要的部分（音符、速度、速度映射、轨道名）。
// 支持 format 0/1、running status、常用 meta 事件；SMPTE 时间基准不支持，遇到直接报错而不是静默出错。
(function (root) {
  'use strict';

  function ascii(data, start, length) {
    var out = '';
    for (var i = 0; i < length; i += 1) out += String.fromCharCode(data[start + i]);
    return out;
  }

  function parse(data) {
    if (!(data instanceof Uint8Array)) data = new Uint8Array(data);

    var view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    var pos = 0;

    function u8() { return view.getUint8(pos++); }
    function u16() { var v = view.getUint16(pos); pos += 2; return v; }
    function u32() { var v = view.getUint32(pos); pos += 4; return v; }
    function u16le() { var v = view.getUint16(pos, true); pos += 2; return v; }

    function vlq() {
      var value = 0;
      var byte;
      do {
        byte = u8();
        value = (value << 7) | (byte & 0x7f);
      } while (byte & 0x80);
      return value;
    }

    function chunkId() {
      var id = ascii(data, pos, 4);
      pos += 4;
      return id;
    }

    if (chunkId() !== 'MThd') throw new Error('不是 MIDI 文件：缺少 MThd 头');
    var headerLength = u32();
    var format = u16();
    var trackCount = u16();
    var division = u16();
    pos += headerLength - 6;

    if (division & 0x8000) {
      throw new Error('暂不支持 SMPTE 时间基准的 MIDI，请用普通 PPQ 文件');
    }
    if (division === 0) throw new Error('MIDI 头部的 PPQ 为 0，文件可能已损坏');

    var tracks = [];
    var tempoEvents = [];

    for (var t = 0; t < trackCount && pos + 8 <= data.length; t += 1) {
      var id = chunkId();
      var length = u32();
      if (id !== 'MTrk') {
        pos += length;
        continue;
      }

      var end = pos + length;
      var tick = 0;
      var runningStatus = 0;
      var name = '';
      var notes = [];
      var active = {};
      var trackIndex = tracks.length;

      while (pos < end) {
        tick += vlq();
        var status = data[pos];

        if (status & 0x80) {
          pos += 1;
          if (status < 0xf0) runningStatus = status;
        } else {
          status = runningStatus;
          if (!status) throw new Error('MIDI 事件缺少状态字节');
        }

        var type = status & 0xf0;
        var channel = status & 0x0f;

        if (status === 0xff) {
          var metaType = u8();
          var metaLength = vlq();
          if (metaType === 0x03) {
            name = ascii(data, pos, metaLength).replace(/\0/g, '').trim();
          } else if (metaType === 0x51 && metaLength === 3) {
            var micros = (data[pos] << 16) | (data[pos + 1] << 8) | data[pos + 2];
            tempoEvents.push({ tick: tick, microsPerQuarter: micros });
          }
          pos += metaLength;
          if (metaType === 0x2f) break;
        } else if (status === 0xf0 || status === 0xf7) {
          var sysexLength = vlq();
          pos += sysexLength;
        } else if (type === 0x90 || type === 0x80) {
          var note = u8();
          var velocity = u8();
          var key = channel + ':' + note;
          if (type === 0x90 && velocity > 0) {
            if (!active[key]) active[key] = [];
            active[key].push({ tick: tick, velocity: velocity });
          } else if (active[key] && active[key].length) {
            var started = active[key].shift();
            notes.push({
              startTick: started.tick,
              endTick: Math.max(tick, started.tick + 1),
              midi: note,
              velocity: started.velocity,
              channel: channel,
              track: trackIndex
            });
          }
        } else if (type === 0xc0 || type === 0xd0) {
          pos += 1;
        } else {
          pos += 2;
        }
      }

      // 收尾：没有对应 note off 的音符按最短时长补齐
      Object.keys(active).forEach(function (key) {
        while (active[key].length) {
          var startedItem = active[key].shift();
          notes.push({
            startTick: startedItem.tick,
            endTick: startedItem.tick + 1,
            midi: Number(key.split(':')[1]),
            velocity: startedItem.velocity,
            channel: Number(key.split(':')[0]),
            track: trackIndex
          });
        }
      });

      pos = end;
      tracks.push({ index: trackIndex, name: name || ('轨道 ' + (trackIndex + 1)), notes: notes });
    }

    // 速度映射：把 tick 换算成秒，音序器里 tempo 是全局的，取所有轨道的 tempo 事件
    tempoEvents.sort(function (a, b) { return a.tick - b.tick; });
    if (!tempoEvents.length) tempoEvents.push({ tick: 0, microsPerQuarter: 500000 });

    var timing = buildTiming(tempoEvents, division);
    tracks.forEach(function (track) {
      track.notes.forEach(function (note) {
        note.startSec = timing.toSeconds(note.startTick);
        note.endSec = timing.toSeconds(note.endTick);
      });
      track.notes.sort(function (a, b) { return a.startSec - b.startSec || a.midi - b.midi; });
    });

    var durationSec = 0;
    tracks.forEach(function (track) {
      track.notes.forEach(function (note) {
        if (note.endSec > durationSec) durationSec = note.endSec;
      });
    });

    return {
      format: format,
      ppq: division,
      tracks: tracks,
      durationSec: durationSec,
      noteCount: tracks.reduce(function (sum, track) { return sum + track.notes.length; }, 0)
    };
  }

  function buildTiming(tempoEvents, ppq) {
    var points = [];
    var seconds = 0;
    var lastTick = 0;
    var microsPerQuarter = tempoEvents[0].microsPerQuarter;

    tempoEvents.forEach(function (event) {
      seconds += ((event.tick - lastTick) / ppq) * (microsPerQuarter / 1000000);
      lastTick = event.tick;
      microsPerQuarter = event.microsPerQuarter;
      points.push({ tick: event.tick, seconds: seconds, microsPerQuarter: microsPerQuarter });
    });

    return {
      toSeconds: function (tick) {
        var point = points[0];
        for (var i = 0; i < points.length; i += 1) {
          if (points[i].tick <= tick) point = points[i];
          else break;
        }
        return point.seconds + ((tick - point.tick) / ppq) * (point.microsPerQuarter / 1000000);
      }
    };
  }

  root.MIDI = { parse: parse };
})(globalThis);
