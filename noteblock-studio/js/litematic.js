// .litematic 打包：Litematica v5 结构（Region + 调色板 + 位打包的 BlockStates），整体 gzip。
// 位打包沿用原版结构文件的规则：每个 long 放下 floor(64/bits) 项，不跨 long；顺序 x → z → y。
(function (root) {
  'use strict';

  var DATA_VERSIONS = {
    '1.20.1': 3465,
    '1.20.4': 3700,
    '1.21': 3953,
    '1.21.1': 3955
  };

  function bitsFor(paletteSize) {
    var bits = 2;
    while ((1 << bits) < paletteSize) bits += 1;
    return bits;
  }

  function packGrid(grid, paletteSize) {
    var bits = bitsFor(paletteSize);
    var perLong = Math.floor(64 / bits);
    var longCount = Math.ceil(grid.length / perLong);
    var out = new Array(longCount);

    for (var i = 0; i < longCount; i += 1) {
      var value = 0n;
      for (var j = 0; j < perLong; j += 1) {
        var index = i * perLong + j;
        if (index >= grid.length) break;
        value |= BigInt(grid[index]) << BigInt(j * bits);
      }
      out[i] = value;
    }

    return out;
  }

  function paletteToNbt(palette) {
    return palette.map(function (state) {
      var entry = { Name: { t: 'string', v: state.name } };

      if (state.props && Object.keys(state.props).length) {
        var props = {};
        Object.keys(state.props).forEach(function (key) {
          props[key] = { t: 'string', v: String(state.props[key]) };
        });
        entry.Properties = { t: 'compound', v: props };
      }

      return { t: 'compound', v: entry };
    });
  }

  function build(song, layout, options) {
    var opts = options || {};
    var name = opts.name || '未命名乐曲';
    var author = opts.author || 'Notavox';
    var mcVersion = opts.mcVersion || '1.20.1';
    var dataVersion = DATA_VERSIONS[mcVersion] || DATA_VERSIONS['1.20.1'];
    var now = BigInt(Date.now());

    var size = layout.size;
    var totalVolume = size.x * size.y * size.z;

    var metadata = {
      Name: { t: 'string', v: name },
      Author: { t: 'string', v: author },
      Description: {
        t: 'string',
        v: '由 Noteblock Studio (Notavox) 生成：' + song.durationSec.toFixed(1) + ' 秒，' +
          layout.layerCount + ' 声部，' + layout.ticks + ' tick'
      },
      RegionCount: { t: 'int', v: 1 },
      TotalVolume: { t: 'int', v: totalVolume },
      TotalBlocks: { t: 'int', v: layout.blockCount },
      EnclosingSize: {
        t: 'compound',
        v: {
          x: { t: 'int', v: size.x },
          y: { t: 'int', v: size.y },
          z: { t: 'int', v: size.z }
        }
      },
      TimeCreated: { t: 'long', v: now },
      TimeModified: { t: 'long', v: now }
    };

    var region = {
      Position: {
        t: 'compound',
        v: { x: { t: 'int', v: 0 }, y: { t: 'int', v: 0 }, z: { t: 'int', v: 0 } }
      },
      Size: {
        t: 'compound',
        v: { x: { t: 'int', v: size.x }, y: { t: 'int', v: size.y }, z: { t: 'int', v: size.z } }
      },
      BlockStatePalette: { t: 'list', v: { element: 'compound', items: paletteToNbt(layout.palette) } },
      BlockStates: { t: 'longArray', v: packGrid(layout.grid, layout.palette.length) },
      TileEntities: { t: 'list', v: { element: 'compound', items: [] } },
      Entities: { t: 'list', v: { element: 'compound', items: [] } }
    };

    var rootTag = {
      t: 'compound',
      v: {
        MinecraftDataVersion: { t: 'int', v: dataVersion },
        Version: { t: 'int', v: 5 },
        Metadata: { t: 'compound', v: metadata },
        Regions: { t: 'compound', v: { Main: { t: 'compound', v: region } } }
      }
    };

    return {
      bytes: root.NBT.write(rootTag),
      dataVersion: dataVersion,
      bits: bitsFor(layout.palette.length),
      paletteSize: layout.palette.length
    };
  }

  function gzip(bytes) {
    if (typeof CompressionStream !== 'function') {
      return Promise.reject(new Error('当前浏览器不支持 CompressionStream，请使用较新的 Chrome / Edge / Firefox'));
    }
    var stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Response(stream).arrayBuffer().then(function (buffer) {
      return new Uint8Array(buffer);
    });
  }

  root.Litematica = {
    DATA_VERSIONS: DATA_VERSIONS,
    bitsFor: bitsFor,
    packGrid: packGrid,
    build: build,
    gzip: gzip
  };
})(globalThis);
