/* Turns parsed ArduPilot log messages into a flight track + summary. */
(function (root) {
  'use strict';
  var G = root.FPGeo || (typeof require !== 'undefined' ? require('./geo.js') : null);

  var GPS_EPOCH_UNIX = 315964800; // 1980-01-06
  var LEAP_SECONDS = 18;          // GPS-UTC since 2017

  var COPTER_MODES = { 0: 'Stabilize', 1: 'Acro', 2: 'AltHold', 3: 'Auto', 4: 'Guided', 5: 'Loiter', 6: 'RTL',
    7: 'Circle', 9: 'Land', 11: 'Drift', 13: 'Sport', 14: 'Flip', 15: 'AutoTune', 16: 'PosHold', 17: 'Brake',
    18: 'Throw', 19: 'Avoid_ADSB', 20: 'Guided_NoGPS', 21: 'Smart_RTL', 22: 'FlowHold', 23: 'Follow',
    24: 'ZigZag', 25: 'SystemID', 26: 'Autorotate', 27: 'Auto RTL', 28: 'Turtle' };
  var PLANE_MODES = { 0: 'Manual', 1: 'Circle', 2: 'Stabilize', 3: 'Training', 4: 'Acro', 5: 'FBWA', 6: 'FBWB',
    7: 'Cruise', 8: 'Autotune', 10: 'Auto', 11: 'RTL', 12: 'Loiter', 13: 'Takeoff', 14: 'Avoid_ADSB', 15: 'Guided',
    17: 'QStabilize', 18: 'QHover', 19: 'QLoiter', 20: 'QLand', 21: 'QRTL', 22: 'QAutotune', 23: 'QAcro',
    24: 'Thermal', 25: 'Loiter to QLand' };
  var ROVER_MODES = { 0: 'Manual', 1: 'Acro', 3: 'Steering', 4: 'Hold', 5: 'Loiter', 6: 'Follow', 7: 'Simple',
    10: 'Auto', 11: 'RTL', 12: 'SmartRTL', 15: 'Guided' };

  function modeTable(vehicle) {
    if (/plane/i.test(vehicle)) return PLANE_MODES;
    if (/rover/i.test(vehicle)) return ROVER_MODES;
    return COPTER_MODES;
  }

  // Walks a time-sorted stream and returns the latest record at or before t.
  function stepper(arr, key) {
    var idx = -1;
    return function (t) {
      if (!arr || !arr.length) return null;
      while (idx + 1 < arr.length && arr[idx + 1][key] <= t) idx++;
      return idx >= 0 ? arr[idx] : arr[0];
    };
  }

  function inst0(arr) {
    if (!arr) return arr;
    return arr.filter(function (r) {
      var i = r.I !== undefined ? r.I : r.Instance !== undefined ? r.Instance : r.Inst;
      return i === undefined || i === 0;
    });
  }

  function fromBin(raw) {
    var m = raw.msgs;
    var gps = inst0(m.GPS) || [];
    var pts = [];
    var modes = modeTable(raw.vehicle);
    var pos = m.POS, baro = inst0(m.BARO), att = m.ATT, bat = inst0(m.BAT), curr = m.CURR, mode = m.MODE;
    var sPos = stepper(pos, 'TimeUS'), sBaro = stepper(baro, 'TimeUS'), sAtt = stepper(att, 'TimeUS'),
      sBat = stepper(bat || curr, 'TimeUS'), sMode = stepper(mode, 'TimeUS');

    // home: AHRS home origin if logged
    var home = null;
    (m.ORGN || []).forEach(function (o) { if (o.Type === 1 && o.Lat) home = { lat: o.Lat, lon: o.Lng, alt: o.Alt }; });

    var utcOffsetMs = null;
    for (var i = 0; i < gps.length; i++) {
      var g = gps[i];
      if (g.Status < 3) continue;
      var lat = g.Lat, lon = g.Lng !== undefined ? g.Lng : g.Lon;
      if (!lat && !lon) continue;
      if (utcOffsetMs === null && g.GWk) {
        var utcMs = (GPS_EPOCH_UNIX + g.GWk * 604800 - LEAP_SECONDS) * 1000 + g.GMS;
        utcOffsetMs = utcMs - g.TimeUS / 1000;
      }
      var t = g.TimeUS;
      var p = sPos(t), b = sBaro(t), a = sAtt(t), bt = sBat(t), md = sMode(t);
      var altRel = p && p.RelHomeAlt !== undefined ? p.RelHomeAlt : (b ? b.Alt : null);
      var pt = {
        tUs: t, lat: lat, lon: lon,
        altMsl: g.Alt, altRel: altRel,
        speed: g.Spd, vz: g.VZ !== undefined ? -g.VZ : null,
        heading: a ? (a.Yaw + 360) % 360 : g.GCrs,
        sats: g.NSats, hdop: g.HDop,
        volt: bt ? (bt.Volt !== undefined ? bt.Volt : bt.Vcc) : null,
        curr: bt ? bt.Curr : null,
        batPct: bt && bt.RemPct !== undefined ? bt.RemPct : null,
        mode: md ? (modes[md.Mode] || modes[md.ModeNum] || ('Mode ' + md.Mode)) : null
      };
      pts.push(pt);
    }
    if (!home && pts.length) home = { lat: pts[0].lat, lon: pts[0].lon, alt: pts[0].altMsl };
    // If no relative altitude source, derive from GPS vs home
    pts.forEach(function (p) {
      if (p.altRel === null || p.altRel === undefined) p.altRel = home && home.alt != null ? p.altMsl - home.alt : 0;
      p.utc = utcOffsetMs !== null ? utcOffsetMs + p.tUs / 1000 : null;
    });
    return finish(pts, home, raw);
  }

  function fromTlog(raw) {
    var m = raw.msgs;
    var gpi = m.GLOBAL_POSITION_INT || [];
    var hb = (m.HEARTBEAT || []).filter(function (h) { return h.autopilot === 3 && h._comp === 1; });
    var vehicle = raw.vehicle;
    if (!vehicle && hb.length) vehicle = hb[0].type === 1 ? 'ArduPlane' : hb[0].type === 10 ? 'ArduRover' : 'ArduCopter';
    raw.vehicle = vehicle;
    var modes = modeTable(vehicle);
    var sSys = stepper(m.SYS_STATUS, '_t'), sHb = stepper(hb, '_t'), sGps = stepper(m.GPS_RAW_INT, '_t'),
      sHud = stepper(m.VFR_HUD, '_t'), sBs = stepper(m.BATTERY_STATUS, '_t');
    var pts = [];
    gpi.forEach(function (r) {
      if (!r.lat && !r.lon) return;
      var t = r._t;
      var s = sSys(t), h = sHb(t), g = sGps(t), hud = sHud(t), bs = sBs(t);
      if (g && g.fix_type < 3) return;
      var pct = s && s.remaining >= 0 ? s.remaining : (bs && bs.remaining >= 0 ? bs.remaining : null);
      pts.push({
        tUs: t, utc: t / 1000, lat: r.lat, lon: r.lon,
        altMsl: r.alt, altRel: r.relative_alt,
        speed: hud ? hud.groundspeed : Math.sqrt(r.vx * r.vx + r.vy * r.vy),
        vz: -r.vz,
        heading: r.hdg !== 65535 ? r.hdg / 100 : (hud ? hud.heading : null),
        sats: g ? g.sats : null, hdop: null,
        volt: s ? s.voltage : null, curr: s ? s.current : null, batPct: pct,
        mode: h ? (modes[h.custom_mode] || ('Mode ' + h.custom_mode)) : null
      });
    });
    var home = pts.length ? { lat: pts[0].lat, lon: pts[0].lon, alt: pts[0].altMsl - pts[0].altRel } : null;
    return finish(pts, home, raw);
  }

  function finish(pts, home, raw) {
    if (!pts.length) throw new Error('No GPS positions with a 3D fix were found in this log.');
    var t0 = pts[0].tUs;
    var dist = 0, maxAlt = -Infinity, maxSpd = 0, maxHome = 0, minVolt = Infinity;
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i];
      p.i = i;
      p.t = (p.tUs - t0) / 1e6;
      if (i > 0) {
        var q = pts[i - 1];
        var d = G.haversine(q.lat, q.lon, p.lat, p.lon);
        // ignore GPS jitter while stationary on the ground
        if (p.speed > 0.3 || d > 2) dist += d;
      }
      p.dist = dist;
      p.homeDist = home ? G.haversine(home.lat, home.lon, p.lat, p.lon) : 0;
      if (p.altRel > maxAlt) maxAlt = p.altRel;
      if (p.speed > maxSpd) maxSpd = p.speed;
      if (p.homeDist > maxHome) maxHome = p.homeDist;
      if (p.volt > 1 && p.volt < minVolt) minVolt = p.volt;
    }
    var last = pts[pts.length - 1];
    var modesUsed = [];
    pts.forEach(function (p) { if (p.mode && modesUsed.indexOf(p.mode) < 0) modesUsed.push(p.mode); });
    return {
      points: pts,
      home: home,
      vehicle: raw.vehicle || 'ArduPilot',
      firmware: raw.firmware || '',
      source: raw.kind,
      summary: {
        start: pts[0].utc, end: last.utc,
        duration: last.t,
        distance: dist,
        maxAlt: maxAlt,
        maxSpeed: maxSpd,
        maxHomeDist: maxHome,
        minVolt: isFinite(minVolt) ? minVolt : null,
        modes: modesUsed,
        count: pts.length
      }
    };
  }

  function build(raw) {
    return raw.kind === 'tlog' ? fromTlog(raw) : fromBin(raw);
  }

  root.FPFlight = { build: build };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.FPFlight;
})(typeof window !== 'undefined' ? window : globalThis);
