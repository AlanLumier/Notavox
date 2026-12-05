// 布局层：把 tick×层 的网格映射成音符盒 + 中继器时钟链。
// 两种排布：
//   straight（直链）—— 一条 X 轴长链，结构极长但接线最简单；
//   folded（蛇形）  —— 每行 K 个 tick 折返，用红石粉做零延迟转角，长度缩到 1/K。
// 每个 tick 占 2 格：中继器(1 红石刻) → 音符盒，音符盒被充能发声兼作导体。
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

  function repeaterState(facing) {
    return {
      name: 'minecraft:repeater',
      props: { facing: facing, delay: '1', locked: 'false', powered: 'false' }
    };
  }

  var DUST = { name: 'minecraft:redstone_wire', props: { power: '0' } };
  var LEVER = { name: 'minecraft:lever', props: { face: 'floor', facing: 'north', powered: 'false' } };

  function build(song, options) {
    var opts = options || {};
    var fold = Boolean(opts.fold);
    var rowTicks = Math.max(2, Math.min(256, opts.rowTicks || 32));

    var activeLayers = song.layers.filter(function (layer) { return layer.notes.length > 0 && !layer.muted; });
    if (!activeLayers.length) throw new Error('没有可导出的音符');

    var context = createContext();
    return fold
      ? buildFolded(song, activeLayers, rowTicks, context)
      : buildStraight(song, activeLayers, context);
  }

  function createContext() {
    var palette = [AIR];
    var paletteIndex = {};
    paletteIndex[stateKey(AIR)] = 0;
    var grid = null;
    var events = [];
    var size = { x: 0, y: 0, z: 0 };
    var noteStates = {};

    function indexOf(state) {
      var key = stateKey(state);
      if (paletteIndex[key] === undefined) {
        paletteIndex[key] = palette.length;
        palette.push(state);
      }
      return paletteIndex[key];
    }

    return {
      palette: palette,
      size: size,
      reset: function (nextSize) {
        size.x = nextSize.x;
        size.y = nextSize.y;
        size.z = nextSize.z;
        grid = new Int32Array(size.x * size.y * size.z);
      },
      set: function (x, y, z, state) {
        if (x < 0 || x >= size.x || y < 0 || y >= size.y || z < 0 || z >= size.z) return;
        grid[x + z * size.x + y * size.x * size.z] = indexOf(state);
      },
      noteState: function (instrument, key) {
        var cacheKey = instrument + ':' + key;
        if (!noteStates[cacheKey]) {
          noteStates[cacheKey] = {
            name: 'minecraft:note_block',
            props: { instrument: instrument, note: String(key), powered: 'false' }
          };
        }
        return noteStates[cacheKey];
      },
      addEvent: function (event) { events.push(event); },
      finish: function (extra) {
        var blockCount = 0;
        for (var i = 0; i < grid.length; i += 1) {
          if (grid[i] !== 0) blockCount += 1;
        }
        return {
          size: { x: size.x, y: size.y, z: size.z },
          palette: palette,
          grid: grid,
          blockCount: blockCount,
          layerCount: extra.layerCount,
          ticks: extra.ticks,
          layout: extra.layout,
          events: events
        };
      }
    };
  }

  // ---------- 直链 ----------

  function buildStraight(song, activeLayers, ctx) {
    var ticks = song.ticks;
    var shiftX = 2;
    var sizeX = ticks * 2 + 2;
    var sizeY = 3;
    var sizeZ = (activeLayers.length - 1) * 2 + 1;

    ctx.reset({ x: sizeX, y: sizeY, z: sizeZ });

    var east = repeaterState('east');

    activeLayers.forEach(function (layer, layerIndex) {
      var z = layerIndex * 2;

      var noteTicks = {};
      layer.notes.forEach(function (note) { noteTicks[note.tick] = note; });

      for (var tick = 0; tick < ticks; tick += 1) {
        var x = shiftX + tick * 2;
        ctx.set(x, 1, z, east);
        ctx.set(x, 0, z, STONE);

        var note = noteTicks[tick];
        if (note) {
          var instrumentId = note.instrument || layer.instrument;
          var instrument = root.Song && root.Song.instrumentById ? root.Song.instrumentById(instrumentId) : null;
          ctx.addEvent({ layer: layerIndex, tick: tick, x: x + 1, z: z });
          ctx.set(x + 1, 1, z, ctx.noteState(instrumentId, note.key));
          ctx.set(x + 1, 0, z, { name: instrument ? instrument.block : layer.instrumentBlock, props: null });
        } else {
          ctx.set(x + 1, 0, z, STONE);
        }
      }
    });

    // 起拍干线：连接所有声部的起点，一次拉杆全部开始
    for (var wireZ = 0; wireZ < sizeZ; wireZ += 1) {
      ctx.set(1, 1, wireZ, DUST);
      ctx.set(1, 0, wireZ, STONE);
    }
    for (var layerIndex = 0; layerIndex < activeLayers.length; layerIndex += 1) {
      ctx.set(0, 1, layerIndex * 2, STONE);
    }
    ctx.set(0, 2, 0, LEVER);

    return ctx.finish({ layerCount: activeLayers.length, ticks: ticks, layout: 'straight' });
  }

  // ---------- 蛇形折叠 ----------
  // 行内：中继器→音符盒交替；行尾用 3 格红石粉折返（粉无延迟，不会影响节奏）。
  // 起始总线放在最外侧一列，只在每个声部起点处开口，避免和折返粉串电。
  function buildFolded(song, activeLayers, rowTicks, ctx) {
    var ticks = song.ticks;
    var rows = Math.ceil(ticks / rowTicks);
    var rowCells = rowTicks * 2;
    var spanZ = (rows - 1) * 2 + 3;
    var layerGap = 2;

    var offsetX = 2; // 每行第一个中继器所在列（世界坐标）
    var sizeX = rowCells + 5; // x: -2（拉杆）… rowCells + 2（东侧转角）
    var sizeY = 3;
    var sizeZ = (activeLayers.length - 1) * (spanZ + layerGap) + spanZ;

    ctx.reset({ x: sizeX, y: sizeY, z: sizeZ });

    // 世界坐标含负数列，统一平移 2 格后再写入网格
    function put(x, y, z, state) {
      ctx.set(x + 2, y, z, state);
    }

    var east = repeaterState('east');
    var west = repeaterState('west');
    var maxBase = (activeLayers.length - 1) * (spanZ + layerGap);

    // 起始总线：最外侧一列，只在各声部起点开口
    for (var busZ = 0; busZ <= maxBase; busZ += 1) {
      put(offsetX - 3, 1, busZ, DUST);
      put(offsetX - 3, 0, busZ, STONE);
    }

    // 拉杆放在第一个声部起点
    put(offsetX - 4, 1, 0, STONE);
    put(offsetX - 4, 2, 0, LEVER);

    activeLayers.forEach(function (layer, layerIndex) {
      var base = layerIndex * (spanZ + layerGap);

      var noteTicks = {};
      layer.notes.forEach(function (note) { noteTicks[note.tick] = note; });

      // 该声部起点接入总线
      put(offsetX - 2, 1, base, DUST);
      put(offsetX - 2, 0, base, STONE);
      put(offsetX - 1, 1, base, DUST);
      put(offsetX - 1, 0, base, STONE);

      for (var row = 0; row < rows; row += 1) {
        var z = base + row * 2;
        var eastbound = row % 2 === 0;
        var repeaters = eastbound ? east : west;

        var rowStartTick = row * rowTicks;
        if (rowStartTick >= ticks) break;
        var rowEndTick = Math.min(ticks, rowStartTick + rowTicks);

        for (var tick = rowStartTick; tick < rowEndTick; tick += 1) {
          var k = tick - rowStartTick;
          var repeaterX;
          var noteX;

          if (eastbound) {
            repeaterX = offsetX + k * 2;
            noteX = offsetX + k * 2 + 1;
          } else {
            repeaterX = offsetX + rowCells - 1 - k * 2;
            noteX = offsetX + rowCells - 2 - k * 2;
          }

          put(repeaterX, 1, z, repeaters);
          put(repeaterX, 0, z, STONE);

          var note = noteTicks[tick];
          if (note) {
            var instrumentId = note.instrument || layer.instrument;
            var instrument = root.Song && root.Song.instrumentById ? root.Song.instrumentById(instrumentId) : null;
            ctx.addEvent({ layer: layerIndex, tick: tick, x: noteX + 2, z: z });
            put(noteX, 1, z, ctx.noteState(instrumentId, note.key));
            put(noteX, 0, z, { name: instrument ? instrument.block : layer.instrumentBlock, props: null });
          } else {
            put(noteX, 0, z, STONE);
          }
        }

        // 行尾折返：3 格红石粉，零延迟，下一行从对侧继续
        if (row < rows - 1 && rowEndTick < ticks) {
          var turnX = eastbound ? offsetX + rowCells : offsetX - 1;
          for (var dz = 0; dz < 3; dz += 1) {
            put(turnX, 1, z + dz, DUST);
            put(turnX, 0, z + dz, STONE);
          }
        }
      }
    });

    return ctx.finish({
      layerCount: activeLayers.length,
      ticks: ticks,
      layout: 'folded'
    });
  }
  root.Layout = { build: build, stateKey: stateKey, repeaterState: repeaterState };
})(globalThis);
