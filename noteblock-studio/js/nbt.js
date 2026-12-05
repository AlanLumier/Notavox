// NBT 写入器：输出大端序未压缩 NBT 字节流，供 .litematic 等结构文件使用。
// 只用 BigInt 处理 64 位字段，避免位打包后的 long 数组丢精度。
(function (root) {
  'use strict';

  var TYPE = {
    end: 0,
    byte: 1,
    short: 2,
    int: 3,
    long: 4,
    float: 5,
    double: 6,
    byteArray: 7,
    string: 8,
    list: 9,
    compound: 10,
    intArray: 11,
    longArray: 12
  };

  function Writer() {
    this.buffer = new Uint8Array(4096);
    this.view = new DataView(this.buffer.buffer);
    this.pos = 0;
  }

  Writer.prototype.ensure = function (extra) {
    if (this.pos + extra <= this.buffer.length) return;
    var size = this.buffer.length;
    while (size < this.pos + extra) size *= 2;
    var next = new Uint8Array(size);
    next.set(this.buffer.subarray(0, this.pos));
    this.buffer = next;
    this.view = new DataView(next.buffer);
  };

  Writer.prototype.u8 = function (value) {
    this.ensure(1);
    this.view.setUint8(this.pos, value & 0xff);
    this.pos += 1;
  };

  Writer.prototype.i16 = function (value) {
    this.ensure(2);
    this.view.setInt16(this.pos, value);
    this.pos += 2;
  };

  Writer.prototype.i32 = function (value) {
    this.ensure(4);
    this.view.setInt32(this.pos, value);
    this.pos += 4;
  };

  Writer.prototype.i64 = function (value) {
    this.ensure(8);
    this.view.setBigInt64(this.pos, BigInt.asIntN(64, BigInt(value)));
    this.pos += 8;
  };

  Writer.prototype.f32 = function (value) {
    this.ensure(4);
    this.view.setFloat32(this.pos, value);
    this.pos += 4;
  };

  Writer.prototype.f64 = function (value) {
    this.ensure(8);
    this.view.setFloat64(this.pos, value);
    this.pos += 8;
  };

  Writer.prototype.utf = function (text) {
    var bytes = utf8(text);
    this.i16(bytes.length);
    this.ensure(bytes.length);
    this.buffer.set(bytes, this.pos);
    this.pos += bytes.length;
  };

  Writer.prototype.result = function () {
    return this.buffer.subarray(0, this.pos);
  };

  var encoder = new TextEncoder();

  function utf8(text) {
    return encoder.encode(String(text));
  }

  function writePayload(writer, tag) {
    switch (tag.t) {
      case 'byte':
        writer.u8(tag.v);
        break;
      case 'short':
        writer.i16(tag.v);
        break;
      case 'int':
        writer.i32(tag.v);
        break;
      case 'long':
        writer.i64(tag.v);
        break;
      case 'float':
        writer.f32(tag.v);
        break;
      case 'double':
        writer.f64(tag.v);
        break;
      case 'string':
        writer.utf(tag.v);
        break;
      case 'byteArray':
        writer.i32(tag.v.length);
        for (var i = 0; i < tag.v.length; i += 1) writer.u8(tag.v[i]);
        break;
      case 'intArray':
        writer.i32(tag.v.length);
        for (var j = 0; j < tag.v.length; j += 1) writer.i32(tag.v[j]);
        break;
      case 'longArray':
        writer.i32(tag.v.length);
        for (var k = 0; k < tag.v.length; k += 1) writer.i64(tag.v[k]);
        break;
      case 'list': {
        var items = tag.v.items || [];
        writer.u8(TYPE[tag.v.element] === undefined ? TYPE.compound : TYPE[tag.v.element]);
        writer.i32(items.length);
        for (var m = 0; m < items.length; m += 1) writePayload(writer, items[m]);
        break;
      }
      case 'compound': {
        var names = Object.keys(tag.v);
        for (var n = 0; n < names.length; n += 1) {
          var child = tag.v[names[n]];
          writer.u8(TYPE[child.t]);
          writer.utf(names[n]);
          writePayload(writer, child);
        }
        writer.u8(TYPE.end);
        break;
      }
      default:
        throw new Error('未知 NBT 类型: ' + tag.t);
    }
  }

  // 根标签固定为 compound，名字留空（结构文件约定）
  function write(rootTag) {
    var writer = new Writer();
    writer.u8(TYPE.compound);
    writer.utf('');
    writePayload(writer, rootTag);
    return writer.result();
  }

  root.NBT = {
    TYPE: TYPE,
    write: write,
    byte: function (v) { return { t: 'byte', v: v }; },
    short: function (v) { return { t: 'short', v: v }; },
    int: function (v) { return { t: 'int', v: v }; },
    long: function (v) { return { t: 'long', v: v }; },
    string: function (v) { return { t: 'string', v: String(v) }; },
    compound: function (v) { return { t: 'compound', v: v || {} }; },
    list: function (element, items) { return { t: 'list', v: { element: element, items: items || [] } }; },
    intArray: function (v) { return { t: 'intArray', v: v }; },
    longArray: function (v) { return { t: 'longArray', v: v }; }
  };
})(globalThis);
