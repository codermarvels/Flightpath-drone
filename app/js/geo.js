/* Geodesy helpers: lat/long -> UTM -> MGRS (10-figure), DMS, distances.
 * WGS84. MGRS uses the standard "AA" lettering scheme. Grid digits are
 * truncated (not rounded), per MGRS convention, so a 10-figure reference
 * identifies the 1 m square that contains the point. */
(function (root) {
  'use strict';

  var A = 6378137.0;               // WGS84 semi-major axis
  var F = 1 / 298.257223563;       // flattening
  var E2 = F * (2 - F);            // eccentricity squared
  var EP2 = E2 / (1 - E2);         // second eccentricity squared
  var K0 = 0.9996;
  var DEG = Math.PI / 180;

  var BANDS = 'CDEFGHJKLMNPQRSTUVWX';
  var COL_SETS = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'];
  var ROW_LETTERS = 'ABCDEFGHJKLMNPQRSTUV';

  function utmZone(lat, lon) {
    var zone = Math.floor((lon + 180) / 6) + 1;
    if (lon >= 180) zone = 60;
    // Norway exception
    if (lat >= 56 && lat < 64 && lon >= 3 && lon < 12) zone = 32;
    // Svalbard exceptions
    if (lat >= 72 && lat < 84) {
      if (lon >= 0 && lon < 9) zone = 31;
      else if (lon >= 9 && lon < 21) zone = 33;
      else if (lon >= 21 && lon < 33) zone = 35;
      else if (lon >= 33 && lon < 42) zone = 37;
    }
    return zone;
  }

  function latBand(lat) {
    if (lat < -80 || lat > 84) return null;
    if (lat >= 72) return 'X';
    return BANDS.charAt(Math.floor((lat + 80) / 8));
  }

  // Returns {zone, band, easting, northing, hemisphere}
  function toUTM(lat, lon) {
    var zone = utmZone(lat, lon);
    var lon0 = ((zone - 1) * 6 - 180 + 3) * DEG;
    var phi = lat * DEG, lam = lon * DEG;
    var sinPhi = Math.sin(phi), cosPhi = Math.cos(phi), tanPhi = Math.tan(phi);
    var N = A / Math.sqrt(1 - E2 * sinPhi * sinPhi);
    var T = tanPhi * tanPhi;
    var C = EP2 * cosPhi * cosPhi;
    var Aa = cosPhi * (lam - lon0);
    var e4 = E2 * E2, e6 = e4 * E2;
    var M = A * ((1 - E2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * phi
      - (3 * E2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * phi)
      + (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * phi)
      - (35 * e6 / 3072) * Math.sin(6 * phi));
    var easting = K0 * N * (Aa + (1 - T + C) * Math.pow(Aa, 3) / 6
      + (5 - 18 * T + T * T + 72 * C - 58 * EP2) * Math.pow(Aa, 5) / 120) + 500000;
    var northing = K0 * (M + N * tanPhi * (Aa * Aa / 2
      + (5 - T + 9 * C + 4 * C * C) * Math.pow(Aa, 4) / 24
      + (61 - 58 * T + T * T + 600 * C - 330 * EP2) * Math.pow(Aa, 6) / 720));
    if (lat < 0) northing += 10000000;
    return { zone: zone, band: latBand(lat), easting: easting, northing: northing, hemisphere: lat < 0 ? 'S' : 'N' };
  }

  function pad5(n) {
    var s = String(Math.floor(n) % 100000);
    while (s.length < 5) s = '0' + s;
    return s;
  }

  // Full MGRS reference, 10-figure (1 m). Returns object with parts + formatted string.
  function toMGRS(lat, lon) {
    if (!isFinite(lat) || !isFinite(lon) || lat < -80 || lat > 84) {
      return { text: 'N/A (polar / invalid)', valid: false };
    }
    var u = toUTM(lat, lon);
    var e100k = Math.floor(u.easting / 100000);
    var n100k = Math.floor(u.northing / 100000);
    var colSet = COL_SETS[(u.zone - 1) % 3];
    var colLetter = colSet.charAt(e100k - 1);
    var rowIdx = n100k % 20;
    if (u.zone % 2 === 0) rowIdx = (rowIdx + 5) % 20;
    var rowLetter = ROW_LETTERS.charAt(rowIdx);
    var gzd = u.zone + u.band;
    var sq = colLetter + rowLetter;
    var e = pad5(u.easting), n = pad5(u.northing);
    return {
      valid: true, gzd: gzd, square: sq, easting: e, northing: n,
      text: gzd + ' ' + sq + ' ' + e + ' ' + n,
      compact: gzd + sq + e + n
    };
  }

  function toDMS(deg, isLat) {
    var hemi = isLat ? (deg < 0 ? 'S' : 'N') : (deg < 0 ? 'W' : 'E');
    var a = Math.abs(deg);
    var d = Math.floor(a);
    var mFull = (a - d) * 60;
    var m = Math.floor(mFull);
    var s = (mFull - m) * 60;
    if (s >= 59.995) { s = 0; m += 1; }
    if (m >= 60) { m = 0; d += 1; }
    return d + '° ' + (m < 10 ? '0' : '') + m + '′ ' + (s < 10 ? '0' : '') + s.toFixed(2) + '″ ' + hemi;
  }

  // Great-circle distance in metres
  function haversine(lat1, lon1, lat2, lon2) {
    var R = 6371008.8;
    var dLat = (lat2 - lat1) * DEG, dLon = (lon2 - lon1) * DEG;
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  function bearing(lat1, lon1, lat2, lon2) {
    var p1 = lat1 * DEG, p2 = lat2 * DEG, dl = (lon2 - lon1) * DEG;
    var y = Math.sin(dl) * Math.cos(p2);
    var x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return (Math.atan2(y, x) / DEG + 360) % 360;
  }

  root.FPGeo = { toUTM: toUTM, toMGRS: toMGRS, toDMS: toDMS, haversine: haversine, bearing: bearing };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.FPGeo;
})(typeof window !== 'undefined' ? window : globalThis);
