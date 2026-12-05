// 钢琴卷帘：只画可视区域，5 万音符也不至于卡住；音符是点事件，宽度固定按缩放走。
(function (root) {
  'use strict';

  var KEY_COUNT = 25;
  var ROW_HEIGHT = 18;
  var COLORS = ['#0f766e', '#b45309', '#7c3aed', '#be123c', '#0369a1', '#4d7c0f'];

  function createPianoRoll(canvas) {
    var ctx = canvas.getContext('2d');
    var song = null;
    var pxPerTick = 10;
    var scrollX = 0;
    var playheadTick = null;
    var dpr = root.devicePixelRatio || 1;
    var handlers = { add: null, move: null, delete: null, select: null };
    var drag = null;
    var press = null;
    var selected = null;

    function setHandlers(next) {
      handlers.add = next.add || null;
      handlers.move = next.move || null;
      handlers.delete = next.delete || null;
      handlers.select = next.select || null;
    }

    function setSelected(layerIndex, note) {
      selected = note ? { layerIndex: layerIndex, note: note } : null;
      draw();
    }

    function cellAt(clientX, clientY) {
      var rect = canvas.getBoundingClientRect();
      var x = clientX - rect.left + scrollX;
      var y = clientY - rect.top;
      var tick = Math.max(0, Math.round(x / pxPerTick));
      var key = KEY_COUNT - 1 - Math.floor(y / ROW_HEIGHT);
      if (key < 0 || key >= KEY_COUNT) return null;
      return { tick: tick, key: key };
    }

    canvas.addEventListener('mousedown', function (event) {
      if (event.button !== 0 || !song) return;
      press = { x: event.clientX, y: event.clientY };

      var hit = hitTest(event.clientX, event.clientY);
      if (hit) {
        drag = { layerIndex: hit.layerIndex, note: song.layers[hit.layerIndex].notes[hit.noteIndex] };
        canvas.classList.add('is-dragging');
        return;
      }

      var cell = cellAt(event.clientX, event.clientY);
      if (cell && handlers.add) handlers.add(cell.tick, cell.key);
    });

    canvas.addEventListener('mousemove', function (event) {
      if (!drag || !song) return;

      var layer = song.layers[drag.layerIndex];
      if (!layer) {
        drag = null;
        return;
      }

      var index = layer.notes.indexOf(drag.note);
      if (index === -1) {
        drag = null;
        return;
      }

      var cell = cellAt(event.clientX, event.clientY);
      if (!cell) return;
      if (drag.note.tick === cell.tick && drag.note.key === cell.key) return;

      if (handlers.move) handlers.move(drag.layerIndex, index, cell.tick, cell.key);
    });

    canvas.addEventListener('mouseup', function (event) {
      // 没有位移的按下算"选中"，让用户能改单个音符的音色
      if (drag && press &&
          Math.abs(event.clientX - press.x) < 3 && Math.abs(event.clientY - press.y) < 3 &&
          handlers.select) {
        handlers.select(drag.layerIndex, drag.note);
      }
      drag = null;
      press = null;
      canvas.classList.remove('is-dragging');
    });

    canvas.addEventListener('mouseleave', function () {
      drag = null;
      press = null;
      canvas.classList.remove('is-dragging');
    });

    canvas.addEventListener('contextmenu', function (event) {
      event.preventDefault();
      if (!song) return;
      var hit = hitTest(event.clientX, event.clientY);
      if (hit && handlers.delete) handlers.delete(hit.layerIndex, hit.noteIndex);
    });

    function resize() {
      var rect = canvas.getBoundingClientRect();
      dpr = root.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.floor(KEY_COUNT * ROW_HEIGHT * dpr);
      canvas.style.height = KEY_COUNT * ROW_HEIGHT + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw();
    }

    function setSong(next) {
      song = next;
      if (song) {
        scrollX = Math.min(scrollX, Math.max(0, song.ticks * pxPerTick - canvas.clientWidth));
      }
      draw();
    }

    function setZoom(value) {
      var anchor = scrollX / pxPerTick;
      pxPerTick = Math.min(40, Math.max(2, value));
      scrollX = Math.max(0, anchor * pxPerTick);
      draw();
    }

    function scrollBy(delta) {
      scrollX = Math.max(0, scrollX + delta);
      clampScroll();
      draw();
    }

    function clampScroll() {
      if (!song) return;
      var maxScroll = Math.max(0, song.ticks * pxPerTick - canvas.clientWidth + 40);
      scrollX = Math.min(maxScroll, Math.max(0, scrollX));
    }

    function rowY(key) {
      return (KEY_COUNT - 1 - key) * ROW_HEIGHT;
    }

    function draw() {
      var width = canvas.clientWidth;
      var height = KEY_COUNT * ROW_HEIGHT;

      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#faf8f4';
      ctx.fillRect(0, 0, width, height);

      // 黑白键行背景，方便对齐音高
      var blackKeys = [1, 3, 6, 8, 10];
      for (var key = 0; key < KEY_COUNT; key += 1) {
        var midi = key + 54;
        if (blackKeys.indexOf(midi % 12) !== -1) {
          ctx.fillStyle = '#f2efe8';
          ctx.fillRect(0, rowY(key), width, ROW_HEIGHT);
        }
      }

      if (!song) {
        ctx.fillStyle = '#8a857c';
        ctx.font = '13px system-ui, sans-serif';
        ctx.fillText('导入 MIDI 后在这里查看音符', 18, 32);
        return;
      }

      var startTick = Math.floor(scrollX / pxPerTick);
      var endTick = Math.ceil((scrollX + width) / pxPerTick);

      // 时间网格：每秒一条主线，缩放足够大时补 tick 线
      if (song.tickRate) {
        var stepTicks = pxPerTick >= 8 ? 1 : (pxPerTick >= 4 ? 5 : 10);
        ctx.strokeStyle = '#e4e0d8';
        ctx.lineWidth = 1;
        for (var tick = Math.floor(startTick / stepTicks) * stepTicks; tick <= endTick; tick += stepTicks) {
          var x = tick * pxPerTick - scrollX;
          if (x < 0) continue;
          var major = tick % (song.tickRate * 1) === 0;
          ctx.strokeStyle = major ? '#d3cec3' : '#f2efe8';
          ctx.beginPath();
          ctx.moveTo(x + 0.5, 0);
          ctx.lineTo(x + 0.5, height);
          ctx.stroke();
        }
      }

      var noteWidth = Math.max(3, pxPerTick * 0.8);

      song.layers.forEach(function (layer, layerIndex) {
        ctx.fillStyle = COLORS[layerIndex % COLORS.length];
        var notes = layer.notes;
        var low = 0;
        var high = notes.length;
        // 二分找起点，避免每帧遍历全部音符
        while (low < high) {
          var mid = (low + high) >> 1;
          if (notes[mid].tick < startTick) low = mid + 1;
          else high = mid;
        }
        for (var i = low; i < notes.length; i += 1) {
          var note = notes[i];
          if (note.tick > endTick) break;
          ctx.fillRect(note.tick * pxPerTick - scrollX, rowY(note.key) + 2, noteWidth, ROW_HEIGHT - 4);
        }
      });

      if (selected && selected.note) {
        var selNote = selected.note;
        var selX = selNote.tick * pxPerTick - scrollX;
        var selY = rowY(selNote.key);
        if (selX > -30 && selX < width + 30) {
          ctx.strokeStyle = '#111827';
          ctx.lineWidth = 2;
          ctx.strokeRect(selX - 1.5, selY + 1.5, noteWidth + 3, ROW_HEIGHT - 3);
        }
      }

      if (playheadTick !== null) {
        var headX = playheadTick * pxPerTick - scrollX;
        ctx.strokeStyle = '#b42318';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(headX, 0);
        ctx.lineTo(headX, height);
        ctx.stroke();
      }
    }

    function setPlayhead(tick) {
      playheadTick = tick;
      if (song && tick !== null) {
        var headX = tick * pxPerTick - scrollX;
        if (headX < 0 || headX > canvas.clientWidth - 60) {
          scrollX = Math.max(0, tick * pxPerTick - 80);
          clampScroll();
        }
      }
      draw();
    }

    function hitTest(clientX, clientY) {
      if (!song) return null;
      var rect = canvas.getBoundingClientRect();
      var x = clientX - rect.left + scrollX;
      var y = clientY - rect.top;
      var tick = Math.round(x / pxPerTick);
      var key = KEY_COUNT - 1 - Math.floor(y / ROW_HEIGHT);
      if (key < 0 || key >= KEY_COUNT) return null;

      for (var layerIndex = 0; layerIndex < song.layers.length; layerIndex += 1) {
        var notes = song.layers[layerIndex].notes;
        for (var i = 0; i < notes.length; i += 1) {
          if (notes[i].tick === tick && notes[i].key === key) {
            return { layerIndex: layerIndex, noteIndex: i };
          }
        }
      }
      return null;
    }

    return {
      resize: resize,
      setSong: setSong,
      setZoom: setZoom,
      scrollBy: scrollBy,
      setPlayhead: setPlayhead,
      setHandlers: setHandlers,
      setSelected: setSelected,
      hitTest: hitTest,
      draw: draw,
      colors: COLORS
    };
  }

  root.PianoRoll = { create: createPianoRoll, KEY_COUNT: KEY_COUNT };
})(globalThis);
