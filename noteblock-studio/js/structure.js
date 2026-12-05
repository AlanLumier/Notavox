// 结构数据包导出：生成原版 structure NBT + 数据包，玩家用 /function 一条命令放置，
// 不装投影模组也能「一键生成」。
(function (root) {
  'use strict';

  // 目录在 1.21 改成了单数，pack_format 与 DataVersion 都随版本走
  var VERSIONS = {
    '1.20.1': { packFormat: 15, functionFolder: 'functions', structureFolder: 'structures', dataVersion: 3465 },
    '1.20.4': { packFormat: 26, functionFolder: 'functions', structureFolder: 'structures', dataVersion: 3700 },
    '1.21': { packFormat: 34, functionFolder: 'function', structureFolder: 'structure', dataVersion: 3953 },
    '1.21.1': { packFormat: 34, functionFolder: 'function', structureFolder: 'structure', dataVersion: 3955 }
  };

  function versionOf(mcVersion) {
    return VERSIONS[mcVersion] || VERSIONS['1.20.1'];
  }

  function sanitizeId(text) {
    var id = String(text || 'song')
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
    return id || 'song';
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

  function buildNbt(layout, options) {
    var opts = options || {};
    var version = versionOf(opts.mcVersion);
    var size = layout.size;

    var blocks = [];
    for (var y = 0; y < size.y; y += 1) {
      for (var z = 0; z < size.z; z += 1) {
        for (var x = 0; x < size.x; x += 1) {
          var index = layout.grid[x + z * size.x + y * size.x * size.z];
          if (!index) continue;
          blocks.push({
            t: 'compound',
            v: {
              pos: {
                t: 'list',
                v: { element: 'int', items: [{ t: 'int', v: x }, { t: 'int', v: y }, { t: 'int', v: z }] }
              },
              state: { t: 'int', v: index }
            }
          });
        }
      }
    }

    var rootTag = {
      t: 'compound',
      v: {
        DataVersion: { t: 'int', v: version.dataVersion },
        size: {
          t: 'list',
          v: { element: 'int', items: [{ t: 'int', v: size.x }, { t: 'int', v: size.y }, { t: 'int', v: size.z }] }
        },
        palette: { t: 'list', v: { element: 'compound', items: paletteToNbt(layout.palette) } },
        blocks: { t: 'list', v: { element: 'compound', items: blocks } },
        entities: { t: 'list', v: { element: 'compound', items: [] } }
      }
    };

    return {
      bytes: root.NBT.write(rootTag),
      blockCount: blocks.length,
      version: version
    };
  }

  // 结构文件需要 gzip，调用方传入压缩后的字节
  function buildDatapack(nbtGz, options) {
    var opts = options || {};
    var version = versionOf(opts.mcVersion);
    var namespace = opts.namespace || 'notavox';
    var id = sanitizeId(opts.name);
    var encoder = new TextEncoder();

    var mcmeta = JSON.stringify({
      pack: {
        pack_format: version.packFormat,
        description: 'Notavox 音符盒结构：' + (opts.name || id)
      }
    }, null, 2);

    var command = 'execute at @s run place structure ' + namespace + ':' + id + '\n';
    var entries = [
      { name: 'pack.mcmeta', data: encoder.encode(mcmeta) },
      {
        name: 'data/' + namespace + '/' + version.functionFolder + '/place_' + id + '.mcfunction',
        data: encoder.encode(command)
      },
      {
        name: 'data/' + namespace + '/' + version.structureFolder + '/' + id + '.nbt',
        data: nbtGz
      }
    ];

    return {
      zip: root.Zip.create(entries),
      id: id,
      namespace: namespace,
      version: version,
      functionName: namespace + ':place_' + id
    };
  }

  root.Structure = {
    VERSIONS: VERSIONS,
    versionOf: versionOf,
    sanitizeId: sanitizeId,
    buildNbt: buildNbt,
    buildDatapack: buildDatapack
  };
})(globalThis);
