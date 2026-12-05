// 布局层：把 tick×层 的网格映射成音符盒 + 中继器时钟链。
// 每个 tick 占 2 个方块：中继器(延迟 1 红石刻=0.1s) → 音符盒；音符盒被充能时发声，
// 同时作为导体继续给下一个中继器供能，一条链就是一个声部的节拍线。
(function (root) {
  'use strict';

  var AIR = { name: 'minecraft:air', props: null };
  var STONE = { name: 'minecraft:stone', props: null };

  function stateKey(state) {
    if (!state.props) return state.name;
    var names = Object.keys(state.props).sort();
    var out = state.name + '[';
    for (var i = 0; i < names.length; i += 1) {
      out += (i ? ',' : '') + names[i] + '=' + state.props[names[i]];
    }
    return out + ']';
  }

  function build(song, options) {
    var opts = options || {};
    var activeLayers = song.layers.filter(function (layer) { return layer.notes.length > 0 && !layer.muted; });
    if (!activeLayers.length) throw new Error('没有可导出的音符');

    var ticks = song.ticks;
    // x: 时间轴（每 tick 2 格）+ 起点 2 格；y: 支撑层 / 逻辑层 / 拉杆层；z: 每条声部占 2 格
    var shiftX = 2;
    var sizeX = ticks * 2 + 2;
    var sizeY = 3;
    var sizeZ = (activeLayers.length - 1) * 2 + 1;

    var palette = [AIR];
    var paletteIndex = {};
    paletteIndex[stateKey(AIR)] = 0;

    var grid = new Int32Array(sizeX * sizeZ * sizeY);

    function indexOf(state) {
      var key = stateKey(state);
      if (paletteIndex[key] === undefined) {
        paletteIndex[key] = palette.length;
        palette.push(state);
      }
      return paletteIndex[key];
    }

    function set(x, y, z, state) {
      if (x < 0 || x >= sizeX || y < 0 || y >= sizeY || z < 0 || z >= sizeZ) return;
      grid[x + z * sizeX + y * sizeX * sizeZ] = indexOf(state);
    }

    var noteStates = {};
    function noteState(instrument, key) {
      var cacheKey = instrument + ':' + key;
      if (!noteStates[cacheKey]) {
        noteStates[cacheKey] = {
          name: 'minecraft:note_block',
          props: { instrument: instrument, note: String(key), powered: 'false' }
        };
      }
      return noteStates[cacheKey];
    }

    var repeaterState = {
      name: 'minecraft:repeater',
      props: { facing: 'east', delay: '1', locked: 'false', powered: 'false' }
    };
    var dustState = { name: 'minecraft:redstone_wire', props: { power: '0' } };
    var leverState = { name: 'minecraft:lever', props: { face: 'floor', facing: 'north', powered: 'false' } };

    activeLayers.forEach(function (layer, layerIndex) {
      var z = layerIndex * 2;

      // 起拍：拉杆 → 石块 → 一条横跨所有声部的红石粉干线
      set(0, 1, z, STONE);
      set(1, 1, z, dustState);
      set(1, 0, z, STONE);

      var noteTicks = {};
      layer.notes.forEach(function (note) { noteTicks[note.tick] = note; });

      for (var tick = 0; tick < ticks; tick += 1) {
        var x = shiftX + tick * 2;

        set(x, 1, z, repeaterState);
        set(x, 0, z, STONE);

        var note = noteTicks[tick];
        if (note) {
          // 音符自带音色时优先用它，垫方块随音色走
          var instrumentId = note.instrument || layer.instrument;
          var instrument = root.Song && root.Song.instrumentById
            ? root.Song.instrumentById(instrumentId)
            : null;
          var blockName = instrument ? instrument.block : layer.instrumentBlock;

          set(x + 1, 1, z, noteState(instrumentId, note.key));
          set(x + 1, 0, z, { name: blockName, props: null });
        } else {
          // 空拍也必须有方块支撑链路的走势，用石台保持结构稳定
          set(x + 1, 0, z, STONE);
        }
      }
    });

    // 红石粉干线把每条声部的起点连起来，一次拉杆让所有声部同时开始
    for (var wireZ = 0; wireZ < sizeZ; wireZ += 1) {
      set(1, 1, wireZ, dustState);
      set(1, 0, wireZ, STONE);
    }
    set(0, 2, 0, leverState);
    set(0, 1, 0, STONE);

    var blockCount = 0;
    for (var i = 0; i < grid.length; i += 1) {
      if (grid[i] !== 0) blockCount += 1;
    }

    return {
      size: { x: sizeX, y: sizeY, z: sizeZ },
      palette: palette,
      grid: grid,
      blockCount: blockCount,
      layerCount: activeLayers.length,
      ticks: ticks
    };
  }

  root.Layout = { build: build, stateKey: stateKey };
})(globalThis);
