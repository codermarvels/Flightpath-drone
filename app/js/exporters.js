/* Export: CSV, GPX, KML, KMZ, PDF report. */
(function (root) {
  'use strict';
  var G = root.FPGeo;

  function iso(ms) { return ms != null ? new Date(ms).toISOString() : ''; }
  function esc(s) { return String(s).replace(/[<>&"']/g, function (c) { return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]; }); }
  function fx(v, d) { return v == null || !isFinite(v) ? '' : Number(v).toFixed(d); }

  function fmtDuration(s) {
    s = Math.round(s);
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return (h ? h + 'h ' : '') + m + 'm ' + (sec < 10 ? '0' : '') + sec + 's';
  }

  function toCSV(flight) {
    var rows = ['time_utc,elapsed_s,latitude,longitude,mgrs_10fig,alt_rel_m,alt_msl_m,speed_ms,climb_ms,heading_deg,battery_v,battery_pct,sats,mode,dist_from_home_m'];
    flight.points.forEach(function (p) {
      rows.push([iso(p.utc), fx(p.t, 1), fx(p.lat, 7), fx(p.lon, 7), G.toMGRS(p.lat, p.lon).text, fx(p.altRel, 1), fx(p.altMsl, 1),
        fx(p.speed, 2), fx(p.vz, 2), fx(p.heading, 0), fx(p.volt, 2), p.batPct == null ? '' : p.batPct, p.sats == null ? '' : p.sats,
        p.mode || '', fx(p.homeDist, 1)].join(','));
    });
    return rows.join('\n');
  }

  function toGPX(flight, name) {
    var out = ['<?xml version="1.0" encoding="UTF-8"?>',
      '<gpx version="1.1" creator="Flight Path Analyser" xmlns="http://www.topografix.com/GPX/1/1">',
      '<metadata><name>' + esc(name) + '</name></metadata>', '<trk><name>' + esc(name) + '</name><trkseg>'];
    flight.points.forEach(function (p) {
      out.push('<trkpt lat="' + fx(p.lat, 7) + '" lon="' + fx(p.lon, 7) + '"><ele>' + fx(p.altMsl, 1) + '</ele>' +
        (p.utc != null ? '<time>' + iso(p.utc) + '</time>' : '') + '</trkpt>');
    });
    out.push('</trkseg></trk></gpx>');
    return out.join('\n');
  }

  function toKML(flight, name) {
    var pts = flight.points, first = pts[0], last = pts[pts.length - 1];
    var coords = pts.map(function (p) { return fx(p.lon, 7) + ',' + fx(p.lat, 7) + ',' + fx(p.altMsl, 1); }).join(' ');
    function pm(label, p, style) {
      return '<Placemark><name>' + esc(label) + '</name><styleUrl>#' + style + '</styleUrl><description>' +
        esc(G.toMGRS(p.lat, p.lon).text) + '</description><Point><coordinates>' + fx(p.lon, 7) + ',' + fx(p.lat, 7) + ',0</coordinates></Point></Placemark>';
    }
    var h = flight.home;
    return ['<?xml version="1.0" encoding="UTF-8"?>',
      '<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>' + esc(name) + '</name>',
      '<Style id="path"><LineStyle><color>ff00d7ff</color><width>3</width></LineStyle><PolyStyle><color>4000d7ff</color></PolyStyle></Style>',
      '<Style id="start"><IconStyle><color>ff00c000</color></IconStyle></Style>',
      '<Style id="end"><IconStyle><color>ff0000e0</color></IconStyle></Style>',
      '<Style id="home"><IconStyle><color>ffffffff</color></IconStyle></Style>',
      '<Placemark><name>Flight path</name><styleUrl>#path</styleUrl><LineString><extrude>1</extrude><tessellate>1</tessellate>',
      '<altitudeMode>absolute</altitudeMode><coordinates>' + coords + '</coordinates></LineString></Placemark>',
      pm('Start', first, 'start'), pm('End', last, 'end'), h ? pm('Home', { lat: h.lat, lon: h.lon }, 'home') : '',
      '</Document></kml>'].join('\n');
  }

  // --- minimal ZIP (store, no compression) for KMZ
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(u8) { var c = 0xFFFFFFFF; for (var i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function zipStore(name, data) {
    var nameB = new TextEncoder().encode(name), crc = crc32(data), n = data.length;
    var lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, n, true); lh.setUint32(22, n, true); lh.setUint16(26, nameB.length, true);
    var cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint32(16, crc, true);
    cd.setUint32(20, n, true); cd.setUint32(24, n, true); cd.setUint16(28, nameB.length, true);
    var cdOff = 30 + nameB.length + n;
    var end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, 1, true); end.setUint16(10, 1, true);
    end.setUint32(12, 46 + nameB.length, true); end.setUint32(16, cdOff, true);
    return new Blob([lh, nameB, data, cd, nameB, end], { type: 'application/vnd.google-earth.kmz' });
  }
  function toKMZ(flight, name) { return zipStore('doc.kml', new TextEncoder().encode(toKML(flight, name))); }

  // --- map snapshot: draws Esri tiles + path onto a canvas (no screen capture needed)
  function lonToX(lon, z) { return (lon + 180) / 360 * 256 * Math.pow(2, z); }
  function latToY(lat, z) { var s = Math.sin(lat * Math.PI / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 256 * Math.pow(2, z); }

  function renderSnapshot(flight, W, H, tileUrl) {
    var pts = flight.points;
    var minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
    pts.forEach(function (p) { minLat = Math.min(minLat, p.lat); maxLat = Math.max(maxLat, p.lat); minLon = Math.min(minLon, p.lon); maxLon = Math.max(maxLon, p.lon); });
    var z = 19;
    while (z > 2 && (lonToX(maxLon, z) - lonToX(minLon, z) > W * 0.85 || latToY(minLat, z) - latToY(maxLat, z) > H * 0.85)) z--;
    var cx = (lonToX(minLon, z) + lonToX(maxLon, z)) / 2, cy = (latToY(minLat, z) + latToY(maxLat, z)) / 2;
    var ox = cx - W / 2, oy = cy - H / 2;
    var canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#2b2f33'; ctx.fillRect(0, 0, W, H);
    var jobs = [];
    for (var tx = Math.floor(ox / 256); tx <= Math.floor((ox + W) / 256); tx++) {
      for (var ty = Math.floor(oy / 256); ty <= Math.floor((oy + H) / 256); ty++) {
        (function (tx, ty) {
          jobs.push(new Promise(function (res) {
            var img = new Image(); img.crossOrigin = 'anonymous';
            img.onload = function () { ctx.drawImage(img, tx * 256 - ox, ty * 256 - oy); res(); };
            img.onerror = function () { res(); };
            img.src = tileUrl.replace('{z}', z).replace('{x}', tx).replace('{y}', ty);
          }));
        })(tx, ty);
      }
    }
    var timeout = new Promise(function (res) { setTimeout(res, 8000); });
    return Promise.race([Promise.all(jobs), timeout]).then(function () {
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 6; drawPath();
      ctx.strokeStyle = '#ffd400'; ctx.lineWidth = 3; drawPath();
      function drawPath() {
        ctx.beginPath();
        pts.forEach(function (p, i) { var x = lonToX(p.lon, z) - ox, y = latToY(p.lat, z) - oy; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
        ctx.stroke();
      }
      function dot(p, col) {
        var x = lonToX(p.lon, z) - ox, y = latToY(p.lat, z) - oy;
        ctx.beginPath(); ctx.arc(x, y, 8, 0, 2 * Math.PI); ctx.fillStyle = col; ctx.fill();
        ctx.lineWidth = 2.5; ctx.strokeStyle = '#fff'; ctx.stroke();
      }
      dot(pts[0], '#1fa34a'); dot(pts[pts.length - 1], '#d93025');
      ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.font = '12px sans-serif';
      ctx.fillText('Imagery © Esri, Maxar, Earthstar Geographics', 8, H - 8);
      try { return canvas.toDataURL('image/jpeg', 0.88); } catch (e) { return null; }
    });
  }

  function toPDF(flight, name, tileUrl, intervalS) {
    var jsPDF = root.jspdf.jsPDF;
    var doc = new jsPDF({ unit: 'mm', format: 'a4' });
    var s = flight.summary;
    var W = 210, M = 14;
    return renderSnapshot(flight, 1400, 900, tileUrl).then(function (img) {
      doc.setFont('helvetica', 'bold'); doc.setFontSize(16);
      doc.text('Flight Path Report', M, 18);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(110);
      doc.text(name + '  •  ' + (flight.firmware || flight.vehicle), M, 24);
      doc.setTextColor(0);
      var y = 30;
      if (img) { doc.addImage(img, 'JPEG', M, y, W - 2 * M, (W - 2 * M) * 900 / 1400); y += (W - 2 * M) * 900 / 1400 + 6; }
      else { doc.text('(Map snapshot unavailable offline)', M, y + 6); y += 12; }
      var first = flight.points[0], last = flight.points[flight.points.length - 1];
      var rows = [
        ['Date / start (UTC)', s.start != null ? new Date(s.start).toISOString().replace('T', ' ').slice(0, 19) : 'unknown'],
        ['Duration', fmtDuration(s.duration)],
        ['Total distance', (s.distance / 1000).toFixed(2) + ' km'],
        ['Max altitude (rel. home)', s.maxAlt.toFixed(1) + ' m'],
        ['Max ground speed', s.maxSpeed.toFixed(1) + ' m/s (' + (s.maxSpeed * 3.6).toFixed(0) + ' km/h)'],
        ['Max distance from home', s.maxHomeDist.toFixed(0) + ' m'],
        ['Flight modes', s.modes.join(', ') || '-'],
        ['Start grid ref', G.toMGRS(first.lat, first.lon).text],
        ['End grid ref', G.toMGRS(last.lat, last.lon).text]
      ];
      if (flight.home) rows.push(['Home grid ref', G.toMGRS(flight.home.lat, flight.home.lon).text]);
      doc.autoTable({ startY: y, body: rows, theme: 'plain', styles: { fontSize: 9, cellPadding: 1.2 },
        columnStyles: { 0: { fontStyle: 'bold', cellWidth: 55 } }, margin: { left: M, right: M } });

      // waypoint table sampled every intervalS seconds (plus final point)
      var tbl = [], nextT = 0;
      flight.points.forEach(function (p, i) {
        if (p.t >= nextT || i === flight.points.length - 1) {
          tbl.push([p.utc != null ? new Date(p.utc).toISOString().slice(11, 19) : fx(p.t, 0) + ' s', fx(p.lat, 6), fx(p.lon, 6),
            G.toMGRS(p.lat, p.lon).text, fx(p.altRel, 1), fx(p.speed, 1), p.mode || '']);
          nextT = p.t + intervalS;
        }
      });
      doc.addPage();
      doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
      doc.text('Waypoints (every ' + intervalS + ' s)', M, 16);
      doc.autoTable({ startY: 20, head: [['Time (UTC)', 'Latitude', 'Longitude', 'MGRS (10-fig)', 'Alt m', 'Spd m/s', 'Mode']],
        body: tbl, styles: { fontSize: 8, cellPadding: 1.1 }, headStyles: { fillColor: [33, 37, 41] }, margin: { left: M, right: M } });
      var pages = doc.getNumberOfPages();
      for (var i = 1; i <= pages; i++) {
        doc.setPage(i); doc.setFontSize(8); doc.setTextColor(130);
        doc.text('Designed by Marvels87', M, 290);
        doc.text('Page ' + i + ' of ' + pages, W - M, 290, { align: 'right' });
      }
      return doc.output('blob');
    });
  }

  root.FPExport = { toCSV: toCSV, toGPX: toGPX, toKML: toKML, toKMZ: toKMZ, toPDF: toPDF, fmtDuration: fmtDuration };
})(typeof window !== 'undefined' ? window : globalThis);
