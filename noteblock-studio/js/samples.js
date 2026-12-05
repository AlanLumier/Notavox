// 音符盒真实音效：从本机解压出的 note_block 采样里按文件名认领 16 种音色。
// 游戏内音符盒的音高是采样变速播放（pitch = 2^((note-12)/12)，基准音 F#4），
// 所以只要采样一致、换算一致，网页里听到的就和游戏里一致。
(function (root) {
  'use strict';

  var KNOWN = [
    'harp', 'bass', 'basedrum', 'snare', 'hat', 'bell', 'flute', 'chime',
    'guitar', 'xylophone', 'iron_xylophone', 'cow_bell', 'didgeridoo', 'bit', 'banjo', 'pling'
  ];

  function normalizeName(fileName) {
    var name = String(fileName).split(/[\\/]/).pop().toLowerCase();
    return name.replace(/\.ogg$/i, '');
  }

  function isKnown(instrumentId) {
    return KNOWN.indexOf(instrumentId) !== -1;
  }

  // 与游戏一致：note 12（F#4）原速播放，每差一个半音乘 2^(1/12)
  function playbackRateFor(key) {
    return Math.pow(2, (key - 12) / 12);
  }

  function create() {
    var buffers = {};

    return {
      get: function (instrumentId) { return buffers[instrumentId] || null; },
      has: function (instrumentId) { return Boolean(buffers[instrumentId]); },
      count: function () { return Object.keys(buffers).length; },
      loadedIds: function () { return Object.keys(buffers); },
      missingIds: function () {
        return KNOWN.filter(function (id) { return !buffers[id]; });
      },
      put: function (instrumentId, buffer) {
        if (isKnown(instrumentId)) buffers[instrumentId] = buffer;
      }
    };
  }

  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = function () { reject(reader.error || new Error('读取采样失败')); };
      reader.readAsArrayBuffer(file);
    });
  }

  // files 为用户选中的文件集合（支持整个 note_block 文件夹）
  function load(audioContext, files) {
    var bank = create();
    var tasks = [];

    Array.prototype.forEach.call(files, function (file) {
      if (!/\.ogg$/i.test(file.name)) return;
      var instrumentId = normalizeName(file.name);
      if (!isKnown(instrumentId)) return;

      tasks.push(readFile(file)
        .then(function (buffer) { return audioContext.decodeAudioData(buffer); })
        .then(function (decoded) { bank.put(instrumentId, decoded); })
        .catch(function () { /* 单个采样损坏不影响其它音色 */ }));
    });

    return Promise.all(tasks).then(function () {
      return { loaded: bank.loadedIds(), missing: bank.missingIds(), bank: bank };
    });
  }

  root.SampleBank = {
    KNOWN: KNOWN,
    create: create,
    load: load,
    normalizeName: normalizeName,
    playbackRateFor: playbackRateFor,
    isKnown: isKnown
  };
})(globalThis);
