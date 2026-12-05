// 页面交互：读文件 → 建曲 → 排版 → 试听 → 导出，全部在本地完成。
(function () {
  'use strict';

  var SETTINGS_KEY = 'noteblock-studio.settings';
  var DEFAULT_SETTINGS = {
    songName: '',
    songAuthor: '',
    mcVersion: '1.20.1',
    transpose: 0,
    maxLayers: 3,
    durationLimit: 90
  };

  var el = {
    fileInput: document.getElementById('fileInput'),
    dropzone: document.getElementById('dropzone'),
    fileMeta: document.getElementById('fileMeta'),
    metaName: document.getElementById('metaName'),
    metaNotes: document.getElementById('metaNotes'),
    metaDuration: document.getElementById('metaDuration'),
    metaTracks: document.getElementById('metaTracks'),
    songName: document.getElementById('songName'),
    songAuthor: document.getElementById('songAuthor'),
    mcVersion: document.getElementById('mcVersion'),
    transpose: document.getElementById('transpose'),
    maxLayers: document.getElementById('maxLayers'),
    durationLimit: document.getElementById('durationLimit'),
    rebuildBtn: document.getElementById('rebuildBtn'),
    layerCard: document.getElementById('layerCard'),
    layerList: document.getElementById('layerList'),
    playBtn: document.getElementById('playBtn'),
    stopBtn: document.getElementById('stopBtn'),
    zoomRange: document.getElementById('zoomRange'),
    statSize: document.getElementById('statSize'),
    statBlocks: document.getElementById('statBlocks'),
    statLayers: document.getElementById('statLayers'),
    statDuration: document.getElementById('statDuration'),
    statPalette: document.getElementById('statPalette'),
    statFolded: document.getElementById('statFolded'),
    warnLine: document.getElementById('warnLine'),
    exportBtn: document.getElementById('exportBtn'),
    statusLine: document.getElementById('statusLine')
  };

  var state = {
    parsed: null,
    song: null,
    layout: null,
    fileName: '',
    player: null,
    raf: null
  };

  var roll = PianoRoll.create(document.getElementById('roll'));

  function setStatus(text, kind) {
    el.statusLine.textContent = text;
    el.statusLine.className = 'status' + (kind ? ' is-' + kind : '');
  }

  function formatNumber(value) {
    return Number(value).toLocaleString('zh-CN');
  }

  function loadSettings() {
    try {
      var raw = localStorage.getItem(SETTINGS_KEY);
      return raw ? Object.assign({}, DEFAULT_SETTINGS, JSON.parse(raw)) : Object.assign({}, DEFAULT_SETTINGS);
    } catch (error) {
      return Object.assign({}, DEFAULT_SETTINGS);
    }
  }

  function saveSettings(settings) {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (error) {
      // 隐私模式下写入会失败，功能本身不依赖存储
    }
  }

  function applySettings(settings) {
    el.songName.value = settings.songName;
    el.songAuthor.value = settings.songAuthor;
    el.mcVersion.value = settings.mcVersion;
    el.transpose.value = settings.transpose;
    el.maxLayers.value = String(settings.maxLayers);
    el.durationLimit.value = String(settings.durationLimit);
  }

  function readSettings() {
    return {
      songName: el.songName.value.trim(),
      songAuthor: el.songAuthor.value.trim(),
      mcVersion: el.mcVersion.value,
      transpose: Number(el.transpose.value) || 0,
      maxLayers: Number(el.maxLayers.value) || 3,
      durationLimit: Number(el.durationLimit.value) || 90
    };
  }

  function readFile(file) {
    if (!file) return;
    setStatus('正在解析 ' + file.name + ' …');
    var reader = new FileReader();

    reader.onload = function () {
      try {
        var parsed = MIDI.parse(new Uint8Array(reader.result));
        if (!parsed.noteCount) throw new Error('这个文件里没有音符');
        state.parsed = parsed;
        state.fileName = file.name.replace(/\.[^.]+$/, '');
        renderFileMeta(file.name, parsed);
        rebuild();
      } catch (error) {
        state.parsed = null;
        setStatus(error.message || '解析失败', 'error');
      }
    };

    reader.onerror = function () {
      setStatus('读取文件失败', 'error');
    };

    reader.readAsArrayBuffer(file);
  }

  function renderFileMeta(name, parsed) {
    el.fileMeta.hidden = false;
    el.metaName.textContent = name;
    el.metaNotes.textContent = formatNumber(parsed.noteCount);
    el.metaDuration.textContent = parsed.durationSec.toFixed(1) + ' 秒';
    el.metaTracks.textContent = String(parsed.tracks.filter(function (track) { return track.notes.length; }).length);
  }

  function rebuild() {
    if (!state.parsed) return;

    var settings = readSettings();
    saveSettings(settings);

    try {
      var song = Song.fromMidi(state.parsed, {
        tickRate: 10,
        maxLayers: settings.maxLayers,
        transpose: settings.transpose,
        durationLimitSec: settings.durationLimit
      });

      if (!song.layers.length) throw new Error('没有任何音符落在可导出的范围内');

      var layout = Layout.build(song, {});
      state.song = song;
      state.layout = layout;

      renderLayers();
      updateStats(song, layout);
      roll.setSong(song);
      roll.setPlayhead(null);

      el.playBtn.disabled = false;
      el.stopBtn.disabled = true;
      el.exportBtn.disabled = false;
      el.rebuildBtn.disabled = false;

      setStatus('已生成 ' + layout.layerCount + ' 声部 / ' + formatNumber(layout.blockCount) + ' 个方块', 'ok');
    } catch (error) {
      state.song = null;
      state.layout = null;
      el.playBtn.disabled = true;
      el.exportBtn.disabled = true;
      setStatus(error.message || '生成失败', 'error');
    }
  }

  function renderLayers() {
    var song = state.song;
    el.layerCard.hidden = false;
    el.layerList.textContent = '';

    song.layers.forEach(function (layer, index) {
      var row = document.createElement('div');
      row.className = 'layer-row';

      var swatch = document.createElement('span');
      swatch.className = 'layer-swatch';
      swatch.style.background = roll.colors[index % roll.colors.length];
      row.appendChild(swatch);

      var name = document.createElement('span');
      name.className = 'layer-name';
      name.textContent = layer.name;
      name.title = layer.name + ' · ' + layer.notes.length + ' 个音符';
      row.appendChild(name);

      var select = document.createElement('select');
      Song.INSTRUMENTS.forEach(function (instrument) {
        var option = document.createElement('option');
        option.value = instrument.id;
        option.textContent = instrument.label;
        option.selected = instrument.id === layer.instrument;
        select.appendChild(option);
      });
      select.addEventListener('change', function () {
        layer.instrument = select.value;
        layer.instrumentBlock = Song.instrumentById(select.value).block;
        state.layout = Layout.build(song, {});
        updateStats(song, state.layout);
        roll.draw();
        setStatus('音色已切换为 ' + Song.instrumentById(select.value).label, 'ok');
      });
      row.appendChild(select);

      el.layerList.appendChild(row);
    });
  }

  function updateStats(song, layout) {
    var size = layout.size;
    el.statSize.textContent = size.x + ' × ' + size.y + ' × ' + size.z;
    el.statBlocks.textContent = formatNumber(layout.blockCount);
    el.statLayers.textContent = String(layout.layerCount);
    el.statDuration.textContent = song.durationSec.toFixed(1) + 's';
    el.statPalette.textContent = formatNumber(layout.palette.length);
    el.statFolded.textContent = formatNumber(song.stats.foldedNotes + song.stats.clampedNotes);

    var warnings = [];
    if (song.stats.clampedNotes > 0) {
      warnings.push(song.stats.clampedNotes + ' 个音符超出 F#3–F#5 被钳制到边缘音');
    }
    if (song.stats.droppedNotes > 0) {
      warnings.push(song.stats.droppedNotes + ' 个音符超出时长上限被丢弃');
    }
    if (song.stats.foldedNotes > 0) {
      warnings.push(song.stats.foldedNotes + ' 个音符做了八度折叠');
    }
    el.warnLine.hidden = warnings.length === 0;
    el.warnLine.textContent = warnings.join('；');
  }

  function startPlayback() {
    if (!state.song) return;
    if (!state.player) {
      state.player = Synth.createPlayer();
      state.player.setOnStop(function () {
        el.stopBtn.disabled = true;
        el.playBtn.disabled = false;
        cancelAnimationFrame(state.raf);
        state.raf = null;
        roll.setPlayhead(null);
      });
    }

    state.player.play(state.song);
    el.playBtn.disabled = true;
    el.stopBtn.disabled = false;

    var loop = function () {
      if (!state.player.isPlaying()) return;
      roll.setPlayhead(state.player.tick());
      state.raf = requestAnimationFrame(loop);
    };
    state.raf = requestAnimationFrame(loop);
  }

  function stopPlayback() {
    if (state.player) state.player.stop();
  }

  function sanitizeFileName(name) {
    return (name || '乐曲').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
  }

  function download(bytes, fileName) {
    var blob = new Blob([bytes], { type: 'application/octet-stream' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function exportLitematic() {
    if (!state.song || !state.layout) return;
    var settings = readSettings();
    setStatus('正在打包 …');

    var built;
    try {
      built = Litematica.build(state.song, state.layout, {
        name: settings.songName || state.fileName || '未命名乐曲',
        author: settings.songAuthor || 'Notavox',
        mcVersion: settings.mcVersion
      });
    } catch (error) {
      setStatus(error.message || '打包失败', 'error');
      return;
    }

    Litematica.gzip(built.bytes).then(function (compressed) {
      var name = sanitizeFileName(settings.songName || state.fileName) + '.litematic';
      download(compressed, name);
      setStatus('已导出 ' + name + '（' + Math.max(1, Math.round(compressed.length / 1024)) + ' KB）', 'ok');
    }).catch(function (error) {
      setStatus(error.message || '压缩失败', 'error');
    });
  }

  // 事件绑定
  el.fileInput.addEventListener('change', function () {
    readFile(el.fileInput.files && el.fileInput.files[0]);
    el.fileInput.value = '';
  });

  ['dragenter', 'dragover'].forEach(function (type) {
    el.dropzone.addEventListener(type, function (event) {
      event.preventDefault();
      el.dropzone.classList.add('is-dragging');
    });
  });

  ['dragleave', 'drop'].forEach(function (type) {
    el.dropzone.addEventListener(type, function (event) {
      event.preventDefault();
      el.dropzone.classList.remove('is-dragging');
    });
  });

  el.dropzone.addEventListener('drop', function (event) {
    var file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    readFile(file);
  });

  el.rebuildBtn.addEventListener('click', rebuild);
  el.playBtn.addEventListener('click', startPlayback);
  el.stopBtn.addEventListener('click', stopPlayback);
  el.exportBtn.addEventListener('click', exportLitematic);

  el.zoomRange.addEventListener('input', function () {
    roll.setZoom(Number(el.zoomRange.value));
  });

  [el.transpose, el.maxLayers, el.durationLimit, el.mcVersion].forEach(function (input) {
    input.addEventListener('change', function () {
      saveSettings(readSettings());
      if (state.parsed) rebuild();
    });
  });

  [el.songName, el.songAuthor].forEach(function (input) {
    input.addEventListener('change', function () { saveSettings(readSettings()); });
  });

  document.getElementById('roll').addEventListener('click', function (event) {
    var hit = roll.hitTest(event.clientX, event.clientY);
    if (!hit || !state.song) return;

    var layer = state.song.layers[hit.layerIndex];
    var removed = layer.notes[hit.noteIndex];
    layer.notes.splice(hit.noteIndex, 1);

    if (!state.song.layers.some(function (item) { return item.notes.length; })) {
      setStatus('所有音符都被删掉了，重新生成即可恢复', 'error');
      roll.setSong(state.song);
      return;
    }

    state.layout = Layout.build(state.song, {});
    updateStats(state.song, state.layout);
    roll.setSong(state.song);
    setStatus('已删除 ' + Song.noteName(removed.key + Song.PITCH_MIN_MIDI) + ' 这个音符', 'ok');
  });

  document.getElementById('roll').addEventListener('wheel', function (event) {
    if (event.shiftKey || Math.abs(event.deltaY) > 0) {
      event.preventDefault();
      roll.scrollBy(event.deltaX || event.deltaY);
    }
  }, { passive: false });

  window.addEventListener('resize', function () { roll.resize(); });

  window.addEventListener('beforeunload', function () {
    if (state.player) state.player.stop();
  });

  applySettings(loadSettings());
  roll.resize();
  setStatus('等待导入文件');
})();
