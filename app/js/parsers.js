/* ArduPilot log parsers.
 *  - DataFlash binary logs (.bin) written to the flight controller's SD card
 *    (APM/LOGS/*.BIN). Self-describing via FMT messages.
 *  - Telemetry logs (.tlog) recorded by a ground station (Mission Planner,
 *    QGroundControl): 8-byte big-endian timestamp + MAVLink v1/v2 frame.
 * Both produce a common "raw" structure consumed by flight.js. */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------- DataFlash
  var HEAD1 = 0xA3, HEAD2 = 0x95, FMT_ID = 128;
  var WANTED = { GPS: 1, POS: 1, BAT: 1, CURR: 1, BARO: 1, ATT: 1, MODE: 1, ORGN: 1, MSG: 1, PARM: 0, CTUN: 1 };

  // size (bytes) of each format character
  var FSIZE = { a: 64, b: 1, B: 1, h: 2, H: 2, i: 4, I: 4, f: 4, d: 8, n: 4, N: 16, Z: 64,
    c: 2, C: 2, e: 4, E: 4, L: 4, M: 1, q: 8, Q: 8 };

  function readStr(u8, off, len) {
    var s = '';
    for (var i = 0; i < len; i++) {
      var c = u8[off + i];
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s;
  }

  function makeDecoder(fmt, cols) {
    // returns function(dv, u8, off) -> object
    var fields = [], off = 0;
    for (var i = 0; i < fmt.length; i++) {
      var ch = fmt.charAt(i);
      if (!(ch in FSIZE)) return null;
      fields.push({ name: cols[i], ch: ch, off: off });
      off += FSIZE[ch];
    }
    return function (dv, u8, base) {
      var o = {};
      for (var j = 0; j < fields.length; j++) {
        var f = fields[j], p = base + f.off, v;
        switch (f.ch) {
          case 'b': v = dv.getInt8(p); break;
          case 'B': case 'M': v = dv.getUint8(p); break;
          case 'h': v = dv.getInt16(p, true); break;
          case 'H': v = dv.getUint16(p, true); break;
          case 'i': v = dv.getInt32(p, true); break;
          case 'I': v = dv.getUint32(p, true); break;
          case 'f': v = dv.getFloat32(p, true); break;
          case 'd': v = dv.getFloat64(p, true); break;
          case 'n': v = readStr(u8, p, 4); break;
          case 'N': v = readStr(u8, p, 16); break;
          case 'Z': v = readStr(u8, p, 64); break;
          case 'c': v = dv.getInt16(p, true) / 100; break;
          case 'C': v = dv.getUint16(p, true) / 100; break;
          case 'e': v = dv.getInt32(p, true) / 100; break;
          case 'E': v = dv.getUint32(p, true) / 100; break;
          case 'L': v = dv.getInt32(p, true) / 1e7; break;
          case 'q': v = Number(dv.getBigInt64(p, true)); break;
          case 'Q': v = Number(dv.getBigUint64(p, true)); break;
          case 'a': v = null; break; // int16[32] array - not needed
        }
        o[f.name] = v;
      }
      return o;
    };
  }

  function parseDataFlash(buffer) {
    var u8 = new Uint8Array(buffer);
    var dv = new DataView(buffer);
    var fmts = {};   // id -> {name, len, decode}
    fmts[FMT_ID] = { name: 'FMT', len: 89 };
    var out = {};    // name -> array of records
    var vehicle = '', firmware = '';
    var n = u8.length, i = 0, skipped = 0;

    while (i + 3 <= n) {
      if (u8[i] !== HEAD1 || u8[i + 1] !== HEAD2) { i++; skipped++; continue; }
      var id = u8[i + 2];
      var f = fmts[id];
      if (!f) { i++; skipped++; continue; }
      if (i + f.len > n) break;
      var p = i + 3;
      if (id === FMT_ID) {
        var type = u8[p], len = u8[p + 1];
        var name = readStr(u8, p + 2, 4);
        var format = readStr(u8, p + 6, 16);
        var cols = readStr(u8, p + 22, 64).split(',');
        var entry = { name: name, len: len };
        if (WANTED[name]) entry.decode = makeDecoder(format, cols);
        if (type !== FMT_ID) fmts[type] = entry;
      } else if (f.decode) {
        var rec = f.decode(dv, u8, p);
        (out[f.name] || (out[f.name] = [])).push(rec);
        if (f.name === 'MSG' && rec.Message) {
          var m = rec.Message;
          if (!firmware && /^(ArduCopter|ArduPlane|ArduRover|ArduSub|Blimp|AntennaTracker|APM:)/i.test(m)) firmware = m;
        }
      }
      i += f.len;
    }
    if (firmware) vehicle = firmware.split(' ')[0];
    return { kind: 'bin', msgs: out, firmware: firmware, vehicle: vehicle, skipped: skipped };
  }

  // ---------------------------------------------------------------- MAVLink tlog
  // CRC_EXTRA for the messages we decode.
  var MAV = {
    0:  { name: 'HEARTBEAT', len: 9, crc: 50 },
    1:  { name: 'SYS_STATUS', len: 31, crc: 124 },
    24: { name: 'GPS_RAW_INT', len: 30, crc: 24 },
    33: { name: 'GLOBAL_POSITION_INT', len: 28, crc: 104 },
    74: { name: 'VFR_HUD', len: 20, crc: 20 },
    147:{ name: 'BATTERY_STATUS', len: 36, crc: 154 },
    253:{ name: 'STATUSTEXT', len: 51, crc: 83 }
  };

  function crcAccum(b, crc) {
    var tmp = b ^ (crc & 0xff);
    tmp = (tmp ^ (tmp << 4)) & 0xff;
    return ((crc >> 8) ^ (tmp << 8) ^ (tmp << 3) ^ (tmp >> 4)) & 0xffff;
  }

  function decodeMav(id, d) {
    // d: DataView over a zero-padded payload of full length
    switch (id) {
      case 0: return { custom_mode: d.getUint32(0, true), type: d.getUint8(4), autopilot: d.getUint8(5), base_mode: d.getUint8(6) };
      case 1: return { voltage: d.getUint16(14, true) / 1000, current: d.getInt16(16, true) / 100, remaining: d.getInt8(30) };
      case 24: return { time_usec: Number(d.getBigUint64(0, true)), lat: d.getInt32(8, true) / 1e7, lon: d.getInt32(12, true) / 1e7,
        alt: d.getInt32(16, true) / 1000, vel: d.getUint16(24, true) / 100, cog: d.getUint16(26, true) / 100,
        fix_type: d.getUint8(28), sats: d.getUint8(29) };
      case 33: return { time_boot_ms: d.getUint32(0, true), lat: d.getInt32(4, true) / 1e7, lon: d.getInt32(8, true) / 1e7,
        alt: d.getInt32(12, true) / 1000, relative_alt: d.getInt32(16, true) / 1000,
        vx: d.getInt16(20, true) / 100, vy: d.getInt16(22, true) / 100, vz: d.getInt16(24, true) / 100, hdg: d.getUint16(26, true) };
      case 74: return { airspeed: d.getFloat32(0, true), groundspeed: d.getFloat32(4, true), alt: d.getFloat32(8, true),
        climb: d.getFloat32(12, true), heading: d.getInt16(16, true) };
      case 147: return { remaining: d.getInt8(35), voltage0: d.getUint16(10, true) / 1000, current: d.getInt16(30, true) / 100 };
      case 253: {
        var s = '';
        for (var k = 1; k < 51; k++) { var c = d.getUint8(k); if (!c) break; s += String.fromCharCode(c); }
        return { severity: d.getUint8(0), text: s };
      }
    }
    return null;
  }

  function parseTlog(buffer) {
    var u8 = new Uint8Array(buffer);
    var n = u8.length, i = 8;
    var out = {}, sysCount = {};
    var dvAll = new DataView(buffer);
    while (i < n) {
      var stx = u8[i];
      if (stx !== 0xFE && stx !== 0xFD) { i++; continue; }
      var v2 = stx === 0xFD;
      var hdr = v2 ? 10 : 6;
      if (i + hdr + 2 > n) break;
      var plen = u8[i + 1];
      var sig = v2 && (u8[i + 2] & 1) ? 13 : 0;
      var total = hdr + plen + 2 + sig;
      if (i + total > n) break;
      var sys = v2 ? u8[i + 5] : u8[i + 3];
      var comp = v2 ? u8[i + 6] : u8[i + 4];
      var id = v2 ? (u8[i + 7] | (u8[i + 8] << 8) | (u8[i + 9] << 16)) : u8[i + 5];
      var def = MAV[id];
      if (!def) { i++; continue; }
      // CRC check over header (excluding STX) + payload + crc_extra
      var crc = 0xffff;
      for (var k = i + 1; k < i + hdr + plen; k++) crc = crcAccum(u8[k], crc);
      crc = crcAccum(def.crc, crc);
      var got = u8[i + hdr + plen] | (u8[i + hdr + plen + 1] << 8);
      if (crc !== got) { i++; continue; }
      // timestamp precedes the frame
      var tUs = i >= 8 ? Number(dvAll.getBigUint64(i - 8, false)) : 0;
      var pay = new Uint8Array(Math.max(def.len, plen));
      pay.set(u8.subarray(i + hdr, i + hdr + plen));
      var rec = decodeMav(id, new DataView(pay.buffer));
      if (rec) {
        rec._t = tUs; rec._sys = sys; rec._comp = comp;
        (out[def.name] || (out[def.name] = [])).push(rec);
        if (id === 33) sysCount[sys] = (sysCount[sys] || 0) + 1;
      }
      i += total + 8; // skip next timestamp too
      // If next byte isn't a frame start, fall back to scanning from right after this frame.
      if (i < n && u8[i] !== 0xFE && u8[i] !== 0xFD) i -= 8;
    }
    // choose the vehicle system id (most GLOBAL_POSITION_INT)
    var best = null, bestN = -1;
    for (var s in sysCount) if (sysCount[s] > bestN) { bestN = sysCount[s]; best = +s; }
    if (best !== null) {
      for (var nm in out) out[nm] = out[nm].filter(function (r) { return r._sys === best; });
    }
    var fw = '';
    (out.STATUSTEXT || []).some(function (r) {
      if (/^(ArduCopter|ArduPlane|ArduRover|ArduSub)/.test(r.text)) { fw = r.text; return true; }
      return false;
    });
    return { kind: 'tlog', msgs: out, firmware: fw, vehicle: fw.split(' ')[0] || '' };
  }

  function detectAndParse(buffer, filename) {
    var ext = (filename || '').toLowerCase().split('.').pop();
    var u8 = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 4096));
    if (ext === 'tlog') return parseTlog(buffer);
    if (ext === 'bin') return parseDataFlash(buffer);
    // sniff
    for (var i = 0; i + 2 < u8.length; i++) {
      if (u8[i] === HEAD1 && u8[i + 1] === HEAD2 && u8[i + 2] === FMT_ID) return parseDataFlash(buffer);
    }
    return parseTlog(buffer);
  }

  root.FPParsers = { parseDataFlash: parseDataFlash, parseTlog: parseTlog, detectAndParse: detectAndParse };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.FPParsers;
})(typeof window !== 'undefined' ? window : globalThis);
