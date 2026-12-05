// 页面交互：导入 → 编辑（增删拖拽、撤销重做、图层）→ 试听 → 导出，全程本地完成。
(function () {
  'use strict';

  var SETTINGS_KEY = 'noteblock-studio.settings';
  var HISTORY_LIMIT = 80;
  var DEFAULT_SETTINGS = {
    songName: '',
    songAuthor: '',
    mcVersion: '1.20.1',
    transpose: 0,
    maxLayers: 3,
    durationLimit: 90,
    layoutMode: 'folded',
    rowTicks: 32,
    trimSilence: true,
    scale: 'off',
    sensitivity: 'normal',
    emphasis: 'melody',
    loop: false
  };

  var el = {
    fileInput: document.getElementById('fileInput'),
    dropzone: document.getElementById('dropzone'),
    fileMeta: document.getElementById('fileMeta'),
    metaName: document.getElementById('metaName'),
    metaType: document.getElementById('metaType'),
    metaNotes: document.getElementById('metaNotes'),
    metaDuration: document.getElementById('metaDuration'),
    metaTracks: document.getElementById('metaTracks'),
    songName: document.getElementById('songName'),
    songAuthor: document.getElementById('songAuthor'),
    mcVersion: document.getElementById('mcVersion'),
    transpose: document.getElementById('transpose'),
    autoTuneBtn: document.getElementById('autoTuneBtn'),
    maxLayers: document.getElementById('maxLayers'),
    durationLimit: document.getElementById('durationLimit'),
    layoutMode: document.getElementById('layoutMode'),
    rowTicks: document.getElementById('rowTicks'),
    trimSilence: document.getElementById('trimSilence'),
    audioScale: document.getElementById('audioScale'),
    audioSensitivity: document.getElementById('audioSensitivity'),
    audioEmphasis: document.getElementById('audioEmphasis'),
    rebuildBtn: document.getElementById('rebuildBtn'),
    layerCard: document.getElementById('layerCard'),
    layerList: document.getElementById('layerList'),
    addLayerBtn: document.getElementById('addLayerBtn'),
    sampleFolderBtn: document.getElementById('sampleFolderBtn'),
    sampleFilesBtn: document.getElementById('sampleFilesBtn'),
    sampleFolderInput: document.getElementById('sampleFolderInput'),
    sampleFilesInput: document.getElementById('sampleFilesInput'),
    sampleStatus: document.getElementById('sampleStatus'),
    playBtn: document.getElementById('playBtn'),
    stopBtn: document.getElementById('stopBtn'),
    loopToggle: document.getElementById('loopToggle'),
    brushInstrument: document.getElementById('brushInstrument'),
    undoBtn: document.getElementById('undoBtn'),
    redoBtn: document.getElementById('redoBtn'),
    progressRange: document.getElementById('progressRange'),
    zoomRange: document.getElementById('zoomRange'),
    statSize: document.getElementById('statSize'),
    statBlocks: document.getElementById('statBlocks'),
    statLayers: document.getElementById('statLayers'),
    statDuration: document.getElementById('statDuration'),
    statPalette: document.getElementById('statPalette'),
    statFolded: document.getElementById('statFolded'),
    warnLine: document.getElementById('warnLine'),
    exportBtn: document.getElementById('exportBtn'),
    nbsExportBtn: document.getElementById('nbsExportBtn'),
    datapackBtn: document.getElementById('datapackBtn'),
    statusLine: document.getElementById('statusLine')
  };

  var state = {
    parsed: null,
    song: null,
    layout: null,
    fileName: '',
    fileType: '',
    audioData: null,
    audioWarning: '',
    nbsParsed: null,
    sampleBank: null,
    audioContext: null,
    player: null,
    raf: null,
    pausedTick: 0,
    activeLayer: 0,
    selected: null,
    brushInstrument: 'harp',
    history: [],
    historyIndex: -1,
    lastHistoryScope: '',
    lastHistoryAt: 0
  };

  var roll = PianoRoll.create(document.getElementById('roll'));

  function setStatus(text, kind) {
    el.statusLine.textContent = text;
    el.statusLine.className = 'status' + (kind ? ' is-' + kind : '');
  }

  function formatNumber(value) {
    return Number(value).toLocaleString('zh-CN');
  }

  // ---------- 设置 ----------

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
    el.layoutMode.value = settings.layoutMode || 'folded';
    el.rowTicks.value = String(settings.rowTicks || 32);
    el.trimSilence.checked = settings.trimSilence !== false;
    el.audioScale.value = settings.scale || 'off';
    el.audioSensitivity.value = settings.sensitivity || 'normal';
    el.audioEmphasis.value = settings.emphasis || 'melody';
    el.loopToggle.checked = Boolean(settings.loop);
  }

  function readSettings() {
    return {
      songName: el.songName.value.trim(),
      songAuthor: el.songAuthor.value.trim(),
      mcVersion: el.mcVersion.value,
      transpose: Number(el.transpose.value) || 0,
      maxLayers: Number(el.maxLayers.value) || 3,
      durationLimit: Number(el.durationLimit.value) || 90,
      layoutMode: el.layoutMode.value,
      rowTicks: Number(el.rowTicks.value) || 32,
      trimSilence: el.trimSilence.checked,
      scale: el.audioScale.value,
      sensitivity: el.audioSensitivity.value,
      emphasis: el.audioEmphasis.value,
      loop: el.loopToggle.checked
    };
  }

  function getAudioContext() {
    if (!state.audioContext) {
      state.audioContext = new (window.AudioContext || window.webkitAudioContext)();
    }
    return state.audioContext;
  }

  // ---------- 导入 ----------

  function looksLikeMidi(bytes) {
    return bytes.length > 12 &&
      bytes[0] === 0x4d && bytes[1] === 0x54 && bytes[2] === 0x68 && bytes[3] === 0x64;
  }

  function readFile(file) {
    if (!file) return;

    setStatus('正在读取 ' + file.name + ' …');
    var reader = new FileReader();

    reader.onload = function () {
      var bytes = new Uint8Array(reader.result);
      if (/\.nbs$/i.test(file.name) || NBS.isNbs(bytes)) {
        handleNbs(bytes, file.name);
      } else if (looksLikeMidi(bytes)) {
        handleMidi(bytes, file.name);
      } else {
        handleAudio(reader.result, file.name);
      }
    };

    reader.onerror = function () {
      setStatus('读取文件失败', 'error');
    };

    reader.readAsArrayBuffer(file);
  }

  function handleNbs(bytes, fileName) {
    try {
      var parsed = NBS.parse(bytes);
      if (!parsed.notes.length) throw new Error('.nbs 里没有音符');

      state.nbsParsed = parsed;
      state.parsed = null;
      state.audioData = null;
      state.audioWarning = '';
      state.fileName = fileName.replace(/\.[^.]+$/, '');
      renderFileMeta(fileName, 'NBS 工程', parsed.notes.length, parsed.sourceSeconds, parsed.maxLayer + 1);
      rebuild();
    } catch (error) {
      state.nbsParsed = null;
      resetParsed(error.message || '.nbs 解析失败');
    }
  }

  function handleMidi(bytes, fileName) {
    try {
      var parsed = MIDI.parse(bytes);
      if (!parsed.noteCount) throw new Error('这个文件里没有音符');
      state.audioData = null;
      state.audioWarning = '';
      state.nbsParsed = null;
      acceptParsed(parsed, fileName, 'MIDI');
    } catch (error) {
      resetParsed(error.message || 'MIDI 解析失败');
    }
  }

  function handleAudio(buffer, fileName) {
    setStatus('正在解码音频 …');

    getAudioContext().decodeAudioData(buffer).then(function (audioBuffer) {
      state.audioData = {
        data: mixdown(audioBuffer),
        sampleRate: audioBuffer.sampleRate,
        fileName: fileName
      };
      analyseAudio();
    }).catch(function (error) {
      resetParsed(error && error.message ? error.message : '音频解码失败');
    });
  }

  function analyseAudio() {
    if (!state.audioData) return;

    var settings = readSettings();
    var started = performance.now();
    setStatus('正在提取旋律 …');

    var extraction;
    try {
      extraction = AudioPitch.extract(state.audioData.data, state.audioData.sampleRate, {
        scale: settings.scale,
        sensitivity: settings.sensitivity,
        emphasis: settings.emphasis,
        maxSeconds: settings.durationLimit
      });
    } catch (error) {
      resetParsed('分析音频失败：' + (error.message || '未知错误'));
      return;
    }

    if (!extraction.notes.length) {
      resetParsed('这段音频里没有提取到旋律：试试灵敏度调「宽松」，或截取旋律更清楚的片段');
      return;
    }

    var parsed = {
      format: 'audio',
      ppq: 0,
      tracks: [{
        index: 0,
        name: '音频旋律',
        notes: extraction.notes.map(function (note) {
          return {
            startSec: note.startSec,
            endSec: note.endSec,
            midi: note.midi,
            velocity: 100,
            channel: 0,
            track: 0
          };
        })
      }],
      durationSec: extraction.durationSec,
      noteCount: extraction.notes.length,
      audioStats: extraction.stats
    };

    if (extraction.notes.length >= 12 && extraction.stats.pitches <= 3) {
      state.audioWarning = '只提取到 ' + extraction.stats.pitches +
        ' 个音高，可能锁在了低音/鼓点上：把音阶设为「大调」、灵敏度调到「严格」，或只截取旋律清楚的片段再试';
    } else {
      state.audioWarning = '';
    }

    acceptParsed(parsed, state.audioData.fileName, '音频');

    if (state.song) {
      var elapsed = Math.round(performance.now() - started);
      setStatus('音频分析完成：' + extraction.notes.length + ' 个音符 / ' +
        extraction.stats.voiced + ' 帧有声 / ' + elapsed + ' ms', 'ok');
    }
  }

  function mixdown(audioBuffer) {
    var length = audioBuffer.length;
    var mix = new Float32Array(length);
    for (var channel = 0; channel < audioBuffer.numberOfChannels; channel += 1) {
      var data = audioBuffer.getChannelData(channel);
      for (var i = 0; i < length; i += 1) mix[i] += data[i] / audioBuffer.numberOfChannels;
    }
    return mix;
  }

  function acceptParsed(parsed, fileName, type) {
    state.parsed = parsed;
    state.nbsParsed = null;
    state.fileName = fileName.replace(/\.[^.]+$/, '');
    state.fileType = type;
    var trackCount = parsed.tracks.filter(function (track) { return track.notes.length; }).length;
    renderFileMeta(fileName, type, parsed.noteCount, parsed.durationSec, trackCount);
    rebuild();
  }

  function resetParsed(message) {
    state.parsed = null;
    setStatus(message, 'error');
  }

  function renderFileMeta(name, type, noteCount, durationSec, trackCount) {
    el.fileMeta.hidden = false;
    el.metaName.textContent = name;
    el.metaType.textContent = type;
    el.metaNotes.textContent = formatNumber(noteCount);
    el.metaDuration.textContent = durationSec.toFixed(1) + ' 秒';
    el.metaTracks.textContent = String(trackCount);
  }

  // ---------- 建曲 ----------

  function rebuild() {
    if (state.nbsParsed) {
      buildFromNbs();
      return;
    }
    if (!state.parsed) return;

    var settings = readSettings();
    saveSettings(settings);

    try {
      var song = Song.fromMidi(state.parsed, {
        tickRate: 10,
        maxLayers: settings.maxLayers,
        transpose: settings.transpose,
        durationLimitSec: settings.durationLimit,
        trimSilence: settings.trimSilence
      });

      if (!song.layers.length) throw new Error('没有任何音符落在可导出的范围内');
      activateSong(song, '已生成 ' + song.layers.length + ' 声部 / ' + formatNumber(countNotes(song)) + ' 个音符');
    } catch (error) {
      deactivateSong(error.message);
    }
  }

  function buildFromNbs() {
    var settings = readSettings();
    saveSettings(settings);

    try {
      var song = NBS.toSong(state.nbsParsed, {
        maxLayers: settings.maxLayers,
        transpose: settings.transpose
      });

      if (!song.layers.length) throw new Error('.nbs 里没有可导入的音符');

      if (song.stats.mixedInstruments > 0) {
        state.audioWarning = '该工程有 ' + song.stats.mixedInstruments +
          ' 个音符的音色与所在声部主音色不同，导入时已统一成主音色';
      } else {
        state.audioWarning = '';
      }

      activateSong(song, '已导入 .nbs：' + song.layers.length + ' 声部 / ' + formatNumber(countNotes(song)) + ' 个音符');
    } catch (error) {
      deactivateSong(error.message);
    }
  }

  function activateSong(song, message) {
    state.song = song;
    state.activeLayer = 0;
    state.pausedTick = 0;
    state.history = [];
    state.historyIndex = -1;
    pushHistory('init');
    refreshAll();
    setStatus(message, 'ok');
  }

  function deactivateSong(message) {
    state.song = null;
    state.layout = null;
    el.playBtn.disabled = true;
    el.exportBtn.disabled = true;
    el.nbsExportBtn.disabled = true;
    el.datapackBtn.disabled = true;
    setStatus(message || '生成失败', 'error');
  }

  function countNotes(song) {
    return song.layers.reduce(function (sum, layer) { return sum + layer.notes.length; }, 0);
  }

  function refreshAll() {
    if (!state.song) return;

    state.selected = null;
    renderLayers();
    refreshLayout();
    roll.setSong(state.song);
    roll.setSelected(null);
    roll.setPlayhead(null);
    updateTransport();
    el.playBtn.disabled = false;
    el.rebuildBtn.disabled = false;
    el.nbsExportBtn.disabled = false;
    el.datapackBtn.disabled = false;
    el.progressRange.max = String(Math.max(1, state.song.ticks));
  }

  function layoutOptions() {
    var settings = readSettings();
    return {
      fold: settings.layoutMode !== 'straight',
      rowTicks: settings.rowTicks
    };
  }

  function refreshLayout() {
    if (!state.song) return;
    try {
      state.layout = Layout.build(state.song, layoutOptions());
      el.exportBtn.disabled = false;
    } catch (error) {
      state.layout = null;
      el.exportBtn.disabled = true;
    }
    updateStats(state.song, state.layout);
    el.progressRange.max = String(Math.max(1, state.song.ticks));
    roll.draw();
  }

  // ---------- 图层 ----------

  function renderLayers() {
    var song = state.song;
    el.layerCard.hidden = false;
    el.layerList.textContent = '';
    el.addLayerBtn.disabled = song.layers.length >= Song.MAX_LAYERS;

    song.layers.forEach(function (layer, index) {
      var row = document.createElement('div');
      row.className = 'layer-row' + (index === state.activeLayer ? ' is-active' : '');

      var main = document.createElement('div');
      main.className = 'layer-main';

      var swatch = document.createElement('span');
      swatch.className = 'layer-swatch';
      swatch.style.background = roll.colors[index % roll.colors.length];
      main.appendChild(swatch);

      var name = document.createElement('span');
      name.className = 'layer-name';
      name.textContent = layer.name;
      name.title = layer.name + ' · ' + layer.notes.length + ' 个音符';
      main.appendChild(name);

      var select = document.createElement('select');
      Song.INSTRUMENTS.forEach(function (instrument) {
        var option = document.createElement('option');
        option.value = instrument.id;
        option.textContent = instrument.label;
        option.selected = instrument.id === layer.instrument;
        select.appendChild(option);
      });
      select.addEventListener('change', function () {
        commitEdit(function () {
          Song.setLayerInstrument(song, index, select.value);
        }, 'instrument-' + index);
        renderLayers();
        var picked = Song.instrumentById(select.value);
        setStatus('「' + layer.name + '」切换为 ' + picked.label + '，垫方块 ' + picked.blockLabel + '（' + picked.block + '）', 'ok');
      });
      main.appendChild(select);

      row.appendChild(main);

      var sub = document.createElement('div');
      sub.className = 'layer-sub';

      var chip = document.createElement('span');
      chip.className = 'block-chip';
      renderBlockChip(chip, Song.instrumentById(layer.instrument));
      sub.appendChild(chip);

      var mute = document.createElement('button');
      mute.type = 'button';
      mute.className = 'icon-btn' + (layer.muted ? ' is-on' : '');
      mute.title = layer.muted ? '取消静音' : '静音这个声部';
      mute.setAttribute('aria-label', layer.muted ? '取消静音' : '静音');
      mute.innerHTML = layer.muted
        ? '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M17 9l4 6m0-6l-4 6"/></svg>'
        : '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16 8.5a5 5 0 0 1 0 7"/></svg>';
      mute.addEventListener('click', function (event) {
        event.stopPropagation();
        layer.muted = !layer.muted;
        renderLayers();
        refreshLayout();
        setStatus(layer.muted ? '「' + layer.name + '」已静音（导出同样跳过）' : '「' + layer.name + '」已恢复', 'ok');
      });
      sub.appendChild(mute);

      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'icon-btn';
      remove.title = '删除这个声部';
      remove.setAttribute('aria-label', '删除声部');
      remove.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
      remove.disabled = song.layers.length <= 1;
      remove.addEventListener('click', function (event) {
        event.stopPropagation();
        commitEdit(function () { Song.removeLayer(state.song, index); }, 'remove-layer-' + index);
        state.activeLayer = Math.min(state.activeLayer, state.song.layers.length - 1);
        renderLayers();
        setStatus('已删除「' + layer.name + '」', 'ok');
      });
      sub.appendChild(remove);

      row.appendChild(sub);

      row.addEventListener('click', function () {
        state.activeLayer = index;
        state.selected = null;
        roll.setSelected(null);
        if (!state.selected) {
          state.brushInstrument = layer.instrument;
          el.brushInstrument.value = layer.instrument;
        }
        renderLayers();
      });

      el.layerList.appendChild(row);
    });
  }

  // 把"这个声部底下垫什么方块"直接标在界面上，导出与试听都以它为准
  function renderBlockChip(chip, instrument) {
    chip.textContent = '';
    var dot = document.createElement('span');
    dot.className = 'block-dot';
    dot.style.background = instrument.blockColor;
    var text = document.createElement('span');
    text.textContent = instrument.blockLabel;
    chip.appendChild(dot);
    chip.appendChild(text);
    chip.title = '垫方块：' + instrument.block + '（' + instrument.blockLabel + '）';
  }

  // ---------- 统计 ----------

  function updateStats(song, layout) {
    if (!layout) {
      el.statSize.textContent = '—';
      el.statBlocks.textContent = '—';
      el.statLayers.textContent = '0';
      el.statDuration.textContent = song ? song.durationSec.toFixed(1) + 's' : '—';
      el.statPalette.textContent = '—';
      el.statFolded.textContent = '—';
      el.warnLine.hidden = false;
      el.warnLine.textContent = '所有声部都被静音或没有音符，导出已禁用';
      return;
    }

    var size = layout.size;
    el.statSize.textContent = size.x + ' × ' + size.y + ' × ' + size.z;
    el.statBlocks.textContent = formatNumber(layout.blockCount);
    el.statLayers.textContent = String(layout.layerCount);
    el.statDuration.textContent = song.durationSec.toFixed(1) + 's';
    el.statPalette.textContent = formatNumber(layout.palette.length);
    el.statFolded.textContent = formatNumber(song.stats.foldedNotes + song.stats.clampedNotes);

    var warnings = [];
    if (state.audioWarning) warnings.push(state.audioWarning);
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

  // ---------- 撤销 / 重做 ----------

  function pushHistory(key) {
    if (!state.song) return;
    var now = Date.now();
    var scope = (key || '').split('-')[0];

    // 拖动会连续触发移动，同一类操作在 600ms 内只留一个快照，撤销才不会一格一格退
    if (scope && scope === state.lastHistoryScope && now - state.lastHistoryAt < 600) {
      state.lastHistoryAt = now;
      return;
    }

    state.lastHistoryScope = scope;
    state.lastHistoryAt = now;

    state.history = state.history.slice(0, state.historyIndex + 1);
    state.history.push(Song.cloneSnapshot(state.song));
    if (state.history.length > HISTORY_LIMIT) state.history.shift();
    state.historyIndex = state.history.length - 1;
    updateHistoryButtons();
  }

  function updateHistoryButtons() {
    el.undoBtn.disabled = state.historyIndex <= 0;
    el.redoBtn.disabled = state.historyIndex >= state.history.length - 1;
  }

  function undo() {
    if (state.historyIndex <= 0) return;
    state.historyIndex -= 1;
    Song.applySnapshot(state.song, state.history[state.historyIndex]);
    state.activeLayer = Math.min(state.activeLayer, state.song.layers.length - 1);
    state.selected = null;
    roll.setSelected(null);
    renderLayers();
    refreshLayout();
    updateHistoryButtons();
    setStatus('已撤销', 'ok');
  }

  function redo() {
    if (state.historyIndex >= state.history.length - 1) return;
    state.historyIndex += 1;
    Song.applySnapshot(state.song, state.history[state.historyIndex]);
    state.activeLayer = Math.min(state.activeLayer, state.song.layers.length - 1);
    state.selected = null;
    roll.setSelected(null);
    renderLayers();
    refreshLayout();
    updateHistoryButtons();
    setStatus('已重做', 'ok');
  }

  function commitEdit(mutator, historyKey) {
    if (!state.song) return;
    pushHistory(historyKey);
    mutator();
    refreshLayout();
    roll.setSong(state.song);
  }

  // ---------- 编辑 ----------

  function previewKey(key, instrument) {
    if (!state.player) {
      state.player = Synth.createPlayer();
      state.player.setSampleBank(state.sampleBank);
    }
    var layer = state.song.layers[state.activeLayer] || state.song.layers[0];
    state.player.previewNote(key, instrument || state.brushInstrument || (layer ? layer.instrument : 'harp'));
  }

  function addNoteAt(tick, key) {
    if (!state.song) return;
    var layer = state.song.layers[state.activeLayer];
    if (!layer) return;

    var instrument = state.brushInstrument || layer.instrument;
    var added = false;
    commitEdit(function () {
      added = Song.addNote(state.song, state.activeLayer, tick, key, 100, instrument);
    }, 'add-' + state.activeLayer);

    if (added) {
      previewKey(key, instrument);
      setStatus('已在「' + layer.name + '」加上 ' + Song.noteName(key + Song.PITCH_MIN_MIDI) +
        '（' + Song.instrumentById(instrument).label + '）', 'ok');
    } else {
      setStatus('这个位置已经有音符了', 'error');
    }
  }

  function selectNote(layerIndex, note) {
    if (!state.song || !note) return;
    state.selected = { layerIndex: layerIndex, note: note };
    roll.setSelected(layerIndex, note);

    if (note.instrument) {
      state.brushInstrument = note.instrument;
      el.brushInstrument.value = note.instrument;
    }

    setStatus('已选中 ' + Song.noteName(note.key + Song.PITCH_MIN_MIDI) +
      '（' + Song.instrumentById(state.brushInstrument).label + '），换「画笔」音色即可只改这个音符', 'ok');
  }

  function applyBrushInstrument(instrumentId) {
    state.brushInstrument = instrumentId;

    if (!state.selected || !state.song) return;

    var layer = state.song.layers[state.selected.layerIndex];
    var index = layer ? layer.notes.indexOf(state.selected.note) : -1;
    if (index === -1) {
      state.selected = null;
      roll.setSelected(null);
      return;
    }

    var note = state.selected.note;
    commitEdit(function () {
      Song.setNoteInstrument(state.song, state.selected.layerIndex, index, instrumentId);
    }, 'note-instrument-' + state.selected.layerIndex + '-' + index);

    roll.setSelected(state.selected.layerIndex, note);
    previewKey(note.key, instrumentId);

    var picked = Song.instrumentById(instrumentId);
    setStatus('这个音符改用「' + picked.label + '」，下方垫 ' + picked.blockLabel + '（' + picked.block + '）', 'ok');
  }

  function moveNoteTo(layerIndex, noteIndex, tick, key) {
    if (!state.song) return;
    commitEdit(function () {
      Song.moveNote(state.song, layerIndex, noteIndex, tick, key);
    }, 'move-' + layerIndex + '-' + tick + '-' + key);
  }

  function deleteNoteAt(layerIndex, noteIndex) {
    if (!state.song) return;
    var layer = state.song.layers[layerIndex];
    if (!layer || !layer.notes[noteIndex]) return;

    var removed = layer.notes[noteIndex];
    var wasSelected = state.selected && state.selected.note === removed;
    commitEdit(function () {
      Song.removeNote(state.song, layerIndex, noteIndex);
    }, 'delete-' + layerIndex + '-' + noteIndex);

    if (wasSelected) {
      state.selected = null;
      roll.setSelected(null);
    }

    setStatus('已删除 ' + Song.noteName(removed.key + Song.PITCH_MIN_MIDI), 'ok');
  }

  // ---------- 播放 ----------

  function ensurePlayer() {
    if (!state.player) {
      state.player = Synth.createPlayer();
      state.player.setSampleBank(state.sampleBank);
      state.player.setOnStop(function () {
        cancelAnimationFrame(state.raf);
        state.raf = null;
        roll.setPlayhead(null);
        updateTransport();
      });
    }
    return state.player;
  }

  function updateTransport() {
    var playing = state.player ? state.player.isPlaying() : false;
    el.playBtn.setAttribute('aria-pressed', playing ? 'true' : 'false');
    el.playBtn.innerHTML = playing
      ? '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5v14M15 5v14"/></svg>暂停'
      : '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l11 7-11 7V5z"/></svg>试听';
    el.playBtn.disabled = !state.song;
    el.stopBtn.disabled = !state.song;
  }

  function togglePlayback() {
    if (!state.song) return;
    var player = ensurePlayer();

    if (player.isPlaying()) {
      state.pausedTick = Math.min(state.song.ticks, Math.round(player.tick()));
      player.pause();
      cancelAnimationFrame(state.raf);
      state.raf = null;
      roll.setPlayhead(state.pausedTick);
      updateTransport();
      return;
    }

    var fromTick = state.pausedTick >= state.song.ticks ? 0 : state.pausedTick;
    player.play(state.song, { fromTick: fromTick, loop: el.loopToggle.checked });
    updateTransport();

    var loop = function () {
      if (!player.isPlaying()) return;
      var tick = Math.min(state.song.ticks, player.tick());
      roll.setPlayhead(tick);
      el.progressRange.value = String(Math.round(tick));
      state.raf = requestAnimationFrame(loop);
    };
    state.raf = requestAnimationFrame(loop);
  }

  function stopPlayback() {
    if (state.player) state.player.stop();
    state.pausedTick = 0;
    el.progressRange.value = '0';
    roll.setPlayhead(null);
    updateTransport();
  }

  function seekTo(tick) {
    if (!state.song) return;
    var target = Math.max(0, Math.min(state.song.ticks - 1, Math.round(tick)));
    state.pausedTick = target;
    roll.setPlayhead(target);

    if (state.player && state.player.isPlaying()) {
      state.player.play(state.song, { fromTick: target, loop: el.loopToggle.checked });
    }
  }

  // ---------- 导出 ----------

  function autoTune() {
    if (!state.parsed) return;
    var offset = Song.suggestTranspose(state.parsed);
    el.transpose.value = String(offset);
    saveSettings(readSettings());
    rebuild();
    setStatus('已按旋律中位音高移调 ' + (offset > 0 ? '+' : '') + offset + ' 半音', 'ok');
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

  function exportNbs() {
    if (!state.song) return;
    var settings = readSettings();

    try {
      var built = NBS.write(state.song, {
        name: settings.songName || state.fileName || '未命名乐曲',
        author: settings.songAuthor || 'Notavox',
        description: '由 Notavox 网页版生成'
      });
      var name = sanitizeFileName(settings.songName || state.fileName) + '.nbs';
      download(built.bytes, name);
      setStatus('已导出 ' + name + '（' + formatNumber(built.noteCount) + ' 个音符）', 'ok');
    } catch (error) {
      setStatus(error.message || '导出 .nbs 失败', 'error');
    }
  }

  function exportDatapack() {
    if (!state.song || !state.layout) return;
    var settings = readSettings();
    setStatus('正在打包数据包 …');

    var built;
    try {
      built = Structure.buildNbt(state.layout, { mcVersion: settings.mcVersion });
    } catch (error) {
      setStatus(error.message || '生成结构失败', 'error');
      return;
    }

    Litematica.gzip(built.bytes).then(function (compressed) {
      var pack = Structure.buildDatapack(compressed, {
        mcVersion: settings.mcVersion,
        name: settings.songName || state.fileName,
        namespace: 'notavox'
      });
      var fileName = sanitizeFileName(settings.songName || state.fileName) + '-datapack.zip';
      download(pack.zip, fileName);
      setStatus('已导出 ' + fileName + '，游戏内执行 /function ' + pack.functionName, 'ok');
    }).catch(function (error) {
      setStatus(error.message || '压缩失败', 'error');
    });
  }

  // ---------- 音效包 ----------

  function loadSamples(files) {
    if (!files || !files.length) return;
    setStatus('正在加载音效包 …');

    SampleBank.load(getAudioContext(), files).then(function (result) {
      state.sampleBank = result.bank;
      if (state.player) state.player.setSampleBank(result.bank);

      if (result.loaded.length) {
        var text = '已加载 ' + result.loaded.length + '/16 种音色（试听与游戏一致）';
        if (result.missing.length) text += ' · 缺失：' + result.missing.join('、');
        el.sampleStatus.textContent = text;
        setStatus('音效包已加载：' + result.loaded.length + ' 种音色', 'ok');
      } else {
        el.sampleStatus.textContent = '未识别到音符盒采样，请选择 note_block 文件夹';
        setStatus('没有识别到 harp.ogg 等采样文件', 'error');
      }
    }).catch(function (error) {
      setStatus('音效包加载失败：' + (error.message || '未知错误'), 'error');
    });
  }

  // ---------- 事件绑定 ----------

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
  el.autoTuneBtn.addEventListener('click', autoTune);
  el.playBtn.addEventListener('click', togglePlayback);
  el.stopBtn.addEventListener('click', stopPlayback);
  el.undoBtn.addEventListener('click', undo);
  el.redoBtn.addEventListener('click', redo);
  el.exportBtn.addEventListener('click', exportLitematic);
  el.nbsExportBtn.addEventListener('click', exportNbs);
  el.datapackBtn.addEventListener('click', exportDatapack);

  el.addLayerBtn.addEventListener('click', function () {
    if (!state.song) return;
    var layer = null;
    commitEdit(function () { layer = Song.addLayer(state.song, 'harp'); }, 'add-layer');
    if (!layer) {
      setStatus('最多 6 个声部', 'error');
      return;
    }
    state.activeLayer = state.song.layers.length - 1;
    renderLayers();
    setStatus('已添加「' + layer.name + '」，在卷帘空白处点击即可加音符', 'ok');
  });

  el.sampleFolderBtn.addEventListener('click', function () { el.sampleFolderInput.click(); });
  el.sampleFilesBtn.addEventListener('click', function () { el.sampleFilesInput.click(); });
  el.sampleFolderInput.addEventListener('change', function () {
    loadSamples(el.sampleFolderInput.files);
    el.sampleFolderInput.value = '';
  });
  el.sampleFilesInput.addEventListener('change', function () {
    loadSamples(el.sampleFilesInput.files);
    el.sampleFilesInput.value = '';
  });

  el.loopToggle.addEventListener('change', function () {
    saveSettings(readSettings());
    if (state.player) state.player.setLoop(el.loopToggle.checked);
  });

  el.progressRange.addEventListener('input', function () {
    seekTo(Number(el.progressRange.value));
  });

  el.zoomRange.addEventListener('input', function () {
    roll.setZoom(Number(el.zoomRange.value));
  });

  [el.transpose, el.maxLayers, el.durationLimit, el.mcVersion, el.trimSilence, el.layoutMode, el.rowTicks].forEach(function (input) {
    input.addEventListener('change', function () {
      saveSettings(readSettings());
      if (state.parsed) rebuild();
    });
  });

  [el.audioScale, el.audioSensitivity, el.audioEmphasis].forEach(function (input) {
    input.addEventListener('change', function () {
      saveSettings(readSettings());
      if (state.audioData) {
        analyseAudio();
      } else if (state.parsed) {
        rebuild();
      }
    });
  });

  [el.songName, el.songAuthor].forEach(function (input) {
    input.addEventListener('change', function () { saveSettings(readSettings()); });
  });

  roll.setHandlers({
    add: addNoteAt,
    move: moveNoteTo,
    delete: deleteNoteAt,
    select: selectNote
  });

  Song.INSTRUMENTS.forEach(function (instrument) {
    var option = document.createElement('option');
    option.value = instrument.id;
    option.textContent = instrument.label;
    el.brushInstrument.appendChild(option);
  });
  el.brushInstrument.value = state.brushInstrument;
  el.brushInstrument.addEventListener('change', function () {
    applyBrushInstrument(el.brushInstrument.value);
  });

  document.getElementById('roll').addEventListener('wheel', function (event) {
    event.preventDefault();
    roll.scrollBy(event.deltaX || event.deltaY);
  }, { passive: false });

  document.addEventListener('keydown', function (event) {
    var target = event.target;
    var tag = target ? target.tagName : '';
    var typing = tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON';
    if (typing) return;

    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo(); else undo();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
      event.preventDefault();
      redo();
      return;
    }
    if (event.code === 'Space') {
      event.preventDefault();
      togglePlayback();
    }
  });

  window.addEventListener('resize', function () { roll.resize(); });

  window.addEventListener('beforeunload', function () {
    if (state.player) state.player.stop();
  });

  applySettings(loadSettings());
  roll.resize();
  updateTransport();
  updateHistoryButtons();
  setStatus('等待导入文件');
})();
