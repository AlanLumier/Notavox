// 页面交互：MIDI / 音频 → 建曲 → 排版 → 试听 → 导出，全程在本地完成。
(function () {
  'use strict';

  var SETTINGS_KEY = 'noteblock-studio.settings';
  var DEFAULT_SETTINGS = {
    songName: '',
    songAuthor: '',
    mcVersion: '1.20.1',
    transpose: 0,
    maxLayers: 3,
    durationLimit: 90,
    trimSilence: true,
    scale: 'off',
    sensitivity: 'normal',
    emphasis: 'melody'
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
    trimSilence: document.getElementById('trimSilence'),
    audioScale: document.getElementById('audioScale'),
    audioSensitivity: document.getElementById('audioSensitivity'),
    audioEmphasis: document.getElementById('audioEmphasis'),
    rebuildBtn: document.getElementById('rebuildBtn'),
    layerCard: document.getElementById('layerCard'),
    layerList: document.getElementById('layerList'),
    sampleFolderBtn: document.getElementById('sampleFolderBtn'),
    sampleFilesBtn: document.getElementById('sampleFilesBtn'),
    sampleFolderInput: document.getElementById('sampleFolderInput'),
    sampleFilesInput: document.getElementById('sampleFilesInput'),
    sampleStatus: document.getElementById('sampleStatus'),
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
    fileType: '',
    audioData: null,
    audioWarning: '',
    sampleBank: null,
    audioContext: null,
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
    el.trimSilence.checked = settings.trimSilence !== false;
    el.audioScale.value = settings.scale || 'off';
    el.audioSensitivity.value = settings.sensitivity || 'normal';
    el.audioEmphasis.value = settings.emphasis || 'melody';
  }

  function readSettings() {
    return {
      songName: el.songName.value.trim(),
      songAuthor: el.songAuthor.value.trim(),
      mcVersion: el.mcVersion.value,
      transpose: Number(el.transpose.value) || 0,
      maxLayers: Number(el.maxLayers.value) || 3,
      durationLimit: Number(el.durationLimit.value) || 90,
      trimSilence: el.trimSilence.checked,
      scale: el.audioScale.value,
      sensitivity: el.audioSensitivity.value,
      emphasis: el.audioEmphasis.value
    };
  }

  function getAudioContext() {
    if (!state.audioContext) {
      state.audioContext = new (window.AudioContext || window.webkitAudioContext)();
    }
    return state.audioContext;
  }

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
      if (looksLikeMidi(bytes)) {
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

  function handleMidi(bytes, fileName) {
    try {
      var parsed = MIDI.parse(bytes);
      if (!parsed.noteCount) throw new Error('这个文件里没有音符');
      state.audioData = null;
      state.audioWarning = '';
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

    // 音高过于集中通常意味着算法锁在了低音或鼓点上，先提示而不是让用户自己猜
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
    state.fileName = fileName.replace(/\.[^.]+$/, '');
    state.fileType = type;
    renderFileMeta(fileName, parsed, type);
    rebuild();
  }

  function resetParsed(message) {
    state.parsed = null;
    setStatus(message, 'error');
  }

  function renderFileMeta(name, parsed, type) {
    el.fileMeta.hidden = false;
    el.metaName.textContent = name;
    el.metaType.textContent = type;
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
        durationLimitSec: settings.durationLimit,
        trimSilence: settings.trimSilence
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
        var picked = Song.instrumentById(select.value);
        layer.instrumentBlock = picked.block;
        state.layout = Layout.build(song, {});
        updateStats(song, state.layout);
        renderBlockChip(chip, picked);
        roll.draw();
        setStatus('音色切换为「' + picked.label + '」，垫方块改为 ' + picked.blockLabel + '（' + picked.block + '）', 'ok');
      });
      row.appendChild(select);

      var chip = document.createElement('span');
      chip.className = 'block-chip';
      renderBlockChip(chip, Song.instrumentById(layer.instrument));

      name.after(chip);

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

  function updateStats(song, layout) {
    var size = layout.size;
    el.statSize.textContent = size.x + ' × ' + size.y + ' × ' + size.z;
    el.statBlocks.textContent = formatNumber(layout.blockCount);
    el.statLayers.textContent = String(layout.layerCount);
    el.statDuration.textContent = song.durationSec.toFixed(1) + 's';
    el.statPalette.textContent = formatNumber(layout.palette.length);
    el.statFolded.textContent = formatNumber(song.stats.foldedNotes + song.stats.clampedNotes);

    var warnings = [];
    if (state.audioWarning) {
      warnings.push(state.audioWarning);
    }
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
      state.player.setSampleBank(state.sampleBank);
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
  el.autoTuneBtn.addEventListener('click', autoTune);
  el.playBtn.addEventListener('click', startPlayback);
  el.stopBtn.addEventListener('click', stopPlayback);
  el.exportBtn.addEventListener('click', exportLitematic);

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

  el.zoomRange.addEventListener('input', function () {
    roll.setZoom(Number(el.zoomRange.value));
  });

  [el.transpose, el.maxLayers, el.durationLimit, el.mcVersion, el.trimSilence].forEach(function (input) {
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
    event.preventDefault();
    roll.scrollBy(event.deltaX || event.deltaY);
  }, { passive: false });

  window.addEventListener('resize', function () { roll.resize(); });

  window.addEventListener('beforeunload', function () {
    if (state.player) state.player.stop();
  });

  applySettings(loadSettings());
  roll.resize();
  setStatus('等待导入文件');
})();
