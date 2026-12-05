// 极简 ZIP 写入器：只做「存储」不压缩（数据包体积本来就小），避免引入第三方库。
(function (root) {
  'use strict';

  var table = null;
  var encoder = new TextEncoder();

  function crc32(bytes) {
    if (!table) {
      table = new Uint32Array(256);
      for (var i = 0; i < 256; i += 1) {
        var value = i;
        for (var bit = 0; bit < 8; bit += 1) {
          value = (value & 1) ? (0xEDB88320 ^ (value >>> 1)) : (value >>> 1);
        }
        table[i] = value >>> 0;
      }
    }

    var crc = 0xFFFFFFFF;
    for (var j = 0; j < bytes.length; j += 1) {
      crc = (crc >>> 8) ^ table[(crc ^ bytes[j]) & 0xff];
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function toBytes(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    return encoder.encode(String(data));
  }

  function create(entries) {
    var items = entries.map(function (entry) {
      var data = toBytes(entry.data);
      return {
        name: encoder.encode(entry.name),
        data: data,
        crc: crc32(data)
      };
    });

    var localSize = 0;
    var centralSize = 0;
    items.forEach(function (item) {
      localSize += 30 + item.name.length + item.data.length;
      centralSize += 46 + item.name.length;
    });

    var out = new Uint8Array(localSize + centralSize + 22);
    var view = new DataView(out.buffer);
    var pos = 0;

    function u16(value) { view.setUint16(pos, value, true); pos += 2; }
    function u32(value) { view.setUint32(pos, value >>> 0, true); pos += 4; }
    function raw(bytes) { out.set(bytes, pos); pos += bytes.length; }

    var offsets = [];
    items.forEach(function (item) {
      offsets.push(pos);
      u32(0x04034b50);
      u16(20);
      u16(0x0800); // 文件名 UTF-8
      u16(0);      // 存储方式：0 = 不压缩
      u16(0);
      u16(0);
      u32(item.crc);
      u32(item.data.length);
      u32(item.data.length);
      u16(item.name.length);
      u16(0);
      raw(item.name);
      raw(item.data);
    });

    var centralStart = pos;
    items.forEach(function (item, index) {
      u32(0x02014b50);
      u16(20);
      u16(20);
      u16(0x0800);
      u16(0);
      u16(0);
      u16(0);
      u32(item.crc);
      u32(item.data.length);
      u32(item.data.length);
      u16(item.name.length);
      u16(0);
      u16(0);
      u16(0);
      u16(0);
      u32(0);
      u32(offsets[index]);
      raw(item.name);
    });

    var centralSizeActual = pos - centralStart;
    u32(0x06054b50);
    u16(0);
    u16(0);
    u16(items.length);
    u16(items.length);
    u32(centralSizeActual);
    u32(centralStart);
    u16(0);

    return out;
  }

  root.Zip = { create: create, crc32: crc32 };
})(globalThis);
