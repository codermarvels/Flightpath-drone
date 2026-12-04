/* Flight Path Analyser - UI */
(function () {
  'use strict';
  var G = window.FPGeo, P = window.FPParsers, F = window.FPFlight, X = window.FPExport;
  var $ = function (id) { return document.getElementById(id); };

  var ESRI_IMG = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
  var ESRI_LBL = 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';
  var OSM = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

  // ---------------------------------------------------------------- map
  var map = L.map('map', { preferCanvas: true, zoomControl: true, attributionControl: true }).setView([51.5, -0.1], 5);
  var sat = L.tileLayer(ESRI_IMG, { maxZoom: 20, maxNativeZoom: 19, attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics' }).addTo(map);
  var labels = L.tileLayer(ESRI_LBL, { maxZoom: 20, maxNativeZoom: 19, opacity: 0.9 }).addTo(map);
  var street = L.tileLayer(OSM, { maxZoom: 20, maxNativeZoom: 19, attribution: '&copy; OpenStreetMap contributors' });
  L.control.layers({ 'Satellite': sat, 'Street map': street }, { 'Place labels': labels }, { position: 'topright' }).addTo(map);

  // Tell the user when map imagery can't be fetched (offline / blocked), instead of a blank map.
  var tileOk = 0, tileErr = 0;
  function mapWarn(show) {
    var el = $('mapWarn');
    if (!show) { el.hidden = true; return; }
    el.innerHTML = '<strong>Map imagery isn’t loading.</strong> ' +
      (navigator.onLine === false ? 'This laptop is offline.' : 'Check the laptop’s internet connection, VPN or firewall.') +
      ' The flight path, grid references and exports still work.';
    el.hidden = false;
  }
  [sat, street, labels].forEach(function (l) {
    l.on('tileload', function () { tileOk++; mapWarn(false); });
    l.on('tileerror', function () { tileErr++; if (tileErr >= 4 && tileOk === 0) mapWarn(true); });
  });
  window.addEventListener('online', function () { tileErr = 0; sat.redraw(); labels.redraw(); });
  window.addEventListener('offline', function () { mapWarn(true); });
  L.control.scale({ imperial: false }).addTo(map);

  var pathLayer = L.layerGroup().addTo(map);
  var markerLayer = L.layerGroup().addTo(map);
  var hoverMarker = L.circleMarker([0, 0], { radius: 7, color: '#fff', weight: 2, fillColor: '#0b6bcb', fillOpacity: 1, interactive: false });
  var droneMarker = null;

  var flight = null, fileName = '', current = 0, pinned = false;

  // ---------------------------------------------------------------- loading
  function setStatus(msg, isErr) { var s = $('loadStatus'); s.textContent = msg || ''; s.className = 'status' + (isErr ? ' error' : ''); }

  function loadBuffer(buf, name) {
    setStatus('Reading ' + name + '…');
    setTimeout(function () {
      try {
        var raw = P.detectAndParse(buf, name);
        var f = F.build(raw);
        fileName = name;
        showFlight(f);
        $('welcome').hidden = true;
      } catch (e) {
        console.error(e);
        $('welcome').hidden = false;
        setStatus('Could not read “' + name + '”: ' + e.message, true);
      }
    }, 20);
  }

  function loadFile(file) {
    var r = new FileReader();
    r.onload = function () { loadBuffer(r.result, file.name); };
    r.onerror = function () { setStatus('Could not open file.', true); };
    r.readAsArrayBuffer(file);
  }

  function openPicker() {
    if (window.fpDesktop && window.fpDesktop.openLogDialog) {
      window.fpDesktop.openLogDialog().then(function (res) { if (res) loadBuffer(res.data, res.name); });
    } else $('fileInput').click();
  }
  $('btnOpen').onclick = openPicker;
  $('btnOpen2').onclick = openPicker;
  $('fileInput').onchange = function (e) { if (e.target.files[0]) loadFile(e.target.files[0]); e.target.value = ''; };
  $('btnSample').onclick = function () {
    var b64 = window.FP_SAMPLE_BIN, bin = atob(b64), u8 = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    loadBuffer(u8.buffer, 'sample_flight.bin');
  };

  // drag & drop
  var dragDepth = 0;
  window.addEventListener('dragenter', function (e) { e.preventDefault(); dragDepth++; $('dropHint').hidden = false; });
  window.addEventListener('dragleave', function () { if (--dragDepth <= 0) { dragDepth = 0; $('dropHint').hidden = true; } });
  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('drop', function (e) {
    e.preventDefault(); dragDepth = 0; $('dropHint').hidden = true;
    var f = e.dataTransfer.files[0]; if (f) loadFile(f);
  });

  // ---------------------------------------------------------------- colour
  var RAMP = ['#2c7bb6', '#00a6ca', '#00ccbc', '#90eb9d', '#ffff8c', '#f9d057', '#f29e2e', '#e76818', '#d7191c'];
  function colourFor(v, lo, hi) {
    if (!isFinite(v) || hi <= lo) return RAMP[0];
    var k = Math.max(0, Math.min(RAMP.length - 1, Math.floor((v - lo) / (hi - lo) * RAMP.length)));
    return RAMP[k];
  }

  function drawPath() {
    pathLayer.clearLayers();
    var pts = flight.points, mode = $('colorBy').value;
    var key = mode === 'speed' ? 'speed' : 'altRel';
    var lo = Infinity, hi = -Infinity;
    pts.forEach(function (p) { if (p[key] < lo) lo = p[key]; if (p[key] > hi) hi = p[key]; });
    // dark casing under the line keeps it visible over bright imagery
    L.polyline(pts.map(function (p) { return [p.lat, p.lon]; }), { color: '#000', opacity: 0.45, weight: 7, interactive: false }).addTo(pathLayer);
    if (mode === 'none') {
      L.polyline(pts.map(function (p) { return [p.lat, p.lon]; }), { color: '#ffd400', weight: 3.5, interactive: false }).addTo(pathLayer);
      $('legend').hidden = true;
      return;
    }
    // group consecutive points with the same colour into one polyline
    var run = [[pts[0].lat, pts[0].lon]], col = colourFor(pts[0][key], lo, hi);
    for (var i = 1; i < pts.length; i++) {
      var c = colourFor(pts[i][key], lo, hi);
      run.push([pts[i].lat, pts[i].lon]);
      if (c !== col || i === pts.length - 1) {
        L.polyline(run, { color: col, weight: 3.5, interactive: false }).addTo(pathLayer);
        run = [[pts[i].lat, pts[i].lon]]; col = c;
      }
    }
    var unit = key === 'speed' ? ' m/s' : ' m';
    $('legend').innerHTML = '<div>' + (key === 'speed' ? 'Ground speed' : 'Altitude above home') + '</div>' +
      '<div class="bar" style="background:linear-gradient(90deg,' + RAMP.join(',') + ')"></div>' +
      '<div class="ends"><span>' + lo.toFixed(0) + unit + '</span><span>' + hi.toFixed(0) + unit + '</span></div>';
    $('legend').hidden = false;
  }

  function pin(colour, label) {
    return L.divIcon({ className: '', iconSize: [22, 22], iconAnchor: [11, 11],
      html: '<div style="width:22px;height:22px;border-radius:50%;background:' + colour + ';border:3px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;color:#fff;font:700 10px sans-serif">' + label + '</div>' });
  }
  function droneIcon(heading) {
    return L.divIcon({ className: 'drone-icon', iconSize: [30, 30], iconAnchor: [15, 15],
      html: '<svg width="30" height="30" viewBox="0 0 30 30" style="transform:rotate(' + (heading || 0) + 'deg)"><path d="M15 2 L25 26 L15 20 L5 26 Z" fill="#0b6bcb" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>' });
  }

  function showFlight(f) {
    flight = f; current = 0; pinned = false; stop();
    drawPath();
    markerLayer.clearLayers();
    var pts = f.points, first = pts[0], last = pts[pts.length - 1];
    if (f.home) L.marker([f.home.lat, f.home.lon], { icon: pin('#5f6368', 'H'), title: 'Home' }).addTo(markerLayer)
      .bindTooltip('Home<br>' + G.toMGRS(f.home.lat, f.home.lon).text);
    L.marker([first.lat, first.lon], { icon: pin('#1fa34a', 'S'), title: 'Start' }).addTo(markerLayer).bindTooltip('Start');
    L.marker([last.lat, last.lon], { icon: pin('#d93025', 'E'), title: 'End' }).addTo(markerLayer).bindTooltip('End');
    droneMarker = L.marker([first.lat, first.lon], { icon: droneIcon(first.heading), interactive: false, zIndexOffset: 1000 }).addTo(markerLayer);
    hoverMarker.addTo(markerLayer);
    map.fitBounds(L.latLngBounds(pts.map(function (p) { return [p.lat, p.lon]; })).pad(0.15));

    ['colorBy', 'btnExport', 'btnPlay', 'playSpeed', 'slider'].forEach(function (id) { $(id).disabled = false; });
    $('slider').max = pts.length - 1; $('slider').value = 0;
    renderSummary();
    selectPoint(0, true);
    document.title = fileName + ' — Flight Path Analyser';
  }

  // ---------------------------------------------------------------- panels
  function kv(k, v) { return '<div class="k">' + k + '</div><div class="v">' + v + '</div>'; }
  function n(v, d, unit) { return v == null || !isFinite(v) ? '—' : Number(v).toFixed(d) + (unit || ''); }
  function fmtDate(ms) {
    if (ms == null) return 'unknown';
    var d = new Date(ms);
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' +
      d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }
  function fmtClock(s) { s = Math.max(0, Math.round(s)); var m = Math.floor(s / 60), r = s % 60; return m + ':' + (r < 10 ? '0' : '') + r; }

  function renderSummary() {
    var s = flight.summary;
    $('summary').className = 'kv';
    $('summary').innerHTML =
      kv('File', '<span title="' + fileName + '">' + fileName + '</span>') +
      kv('Vehicle', flight.firmware || flight.vehicle) +
      kv('Date', fmtDate(s.start)) +
      kv('Duration', X.fmtDuration(s.duration)) +
      kv('Distance', s.distance >= 1000 ? (s.distance / 1000).toFixed(2) + ' km' : s.distance.toFixed(0) + ' m') +
      kv('Max altitude', n(s.maxAlt, 1, ' m') + ' <span class="muted">above home</span>') +
      kv('Max speed', n(s.maxSpeed, 1, ' m/s') + ' <span class="muted">(' + n(s.maxSpeed * 3.6, 0, ' km/h') + ')</span>') +
      kv('Max from home', n(s.maxHomeDist, 0, ' m')) +
      (s.minVolt ? kv('Lowest battery', n(s.minVolt, 2, ' V')) : '') +
      kv('Flight modes', s.modes.join(', ') || '—');
  }

  function renderPoint(p) {
    var m = G.toMGRS(p.lat, p.lon);
    var html =
      '<div class="grid-ref"><div><div class="lbl">Grid ref (MGRS, 10-figure)</div><div class="val" id="gridVal">' + m.text + '</div></div>' +
      '<button id="btnCopyGr" title="Copy grid reference">Copy</button></div>' +
      kv('Time (UTC)', p.utc != null ? new Date(p.utc).toISOString().slice(11, 19) : '—') +
      kv('Local time', p.utc != null ? new Date(p.utc).toLocaleTimeString() : '—') +
      kv('Elapsed', fmtClock(p.t)) +
      '<div class="sep"></div>' +
      kv('Latitude', p.lat.toFixed(7) + '°') +
      kv('Longitude', p.lon.toFixed(7) + '°') +
      kv('Lat (DMS)', G.toDMS(p.lat, true)) +
      kv('Long (DMS)', G.toDMS(p.lon, false)) +
      '<div class="sep"></div>' +
      kv('Altitude (home)', n(p.altRel, 1, ' m')) +
      kv('Altitude (MSL)', n(p.altMsl, 1, ' m')) +
      kv('Ground speed', n(p.speed, 1, ' m/s') + ' <span class="muted">(' + n(p.speed * 3.6, 0, ' km/h') + ')</span>') +
      kv('Climb rate', n(p.vz, 1, ' m/s')) +
      kv('Heading', n(p.heading, 0, '°')) +
      kv('From home', n(p.homeDist, 0, ' m')) +
      '<div class="sep"></div>' +
      kv('Battery', n(p.volt, 2, ' V') + (p.batPct != null ? ' · ' + Math.round(p.batPct) + '%' : '')) +
      kv('Current', n(p.curr, 1, ' A')) +
      kv('Satellites', p.sats != null ? p.sats + (p.hdop != null ? ' (HDOP ' + p.hdop.toFixed(2) + ')' : '') : '—') +
      kv('Flight mode', p.mode || '—');
    var el = $('point'); el.className = 'kv'; el.innerHTML = html;
    $('btnCopyGr').onclick = function () {
      var b = this;
      navigator.clipboard.writeText(m.text).then(function () { b.textContent = 'Copied'; setTimeout(function () { b.textContent = 'Copy'; }, 1200); });
    };
  }

  function selectPoint(i, moveDrone) {
    if (!flight) return;
    i = Math.max(0, Math.min(flight.points.length - 1, i));
    current = i;
    var p = flight.points[i];
    renderPoint(p);
    if (moveDrone) {
      droneMarker.setLatLng([p.lat, p.lon]);
      droneMarker.setIcon(droneIcon(p.heading));
      $('slider').value = i;
    }
    $('playTime').textContent = fmtClock(p.t) + ' / ' + fmtClock(flight.summary.duration);
  }

  // ---------------------------------------------------------------- hover / click on path
  function nearest(latlng, maxPx) {
    var cp = map.latLngToContainerPoint(latlng), best = -1, bestD = maxPx * maxPx;
    var pts = flight.points;
    for (var i = 0; i < pts.length; i++) {
      var q = map.latLngToContainerPoint([pts[i].lat, pts[i].lon]);
      var dx = q.x - cp.x, dy = q.y - cp.y, d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }
  var raf = 0, lastMove = null;
  map.on('mousemove', function (e) {
    if (!flight || playing) return;
    lastMove = e.latlng;
    if (raf) return;
    raf = requestAnimationFrame(function () {
      raf = 0;
      var i = nearest(lastMove, 14);
      if (i >= 0) {
        var p = flight.points[i];
        hoverMarker.setLatLng([p.lat, p.lon]).setStyle({ opacity: 1, fillOpacity: 1 });
        hoverMarker.bindTooltip(G.toMGRS(p.lat, p.lon).text + '<br>' + n(p.altRel, 0, ' m') + ' · ' + n(p.speed, 1, ' m/s'),
          { className: 'pt-tip', direction: 'top', offset: [0, -8] }).openTooltip();
        map.getContainer().style.cursor = 'pointer';
        if (!pinned) selectPoint(i, false);
      } else {
        hoverMarker.setStyle({ opacity: 0, fillOpacity: 0 }).closeTooltip();
        map.getContainer().style.cursor = '';
        if (!pinned) selectPoint(current = +$('slider').value, false);
      }
    });
  });
  map.on('click', function (e) {
    if (!flight) return;
    var i = nearest(e.latlng, 14);
    if (i >= 0) { pinned = true; selectPoint(i, true); }
    else { pinned = false; }
  });

  // ---------------------------------------------------------------- playback
  var playing = false, lastTs = 0, simT = 0;
  function stop() { playing = false; $('btnPlay').textContent = '▶'; }
  function tick(ts) {
    if (!playing) return;
    var dt = (ts - lastTs) / 1000; lastTs = ts;
    simT += dt * +$('playSpeed').value;
    var pts = flight.points, i = current;
    while (i + 1 < pts.length && pts[i + 1].t <= simT) i++;
    selectPoint(i, true);
    if (i >= pts.length - 1) { stop(); return; }
    var p = pts[i];
    if (!map.getBounds().pad(-0.1).contains([p.lat, p.lon])) map.panTo([p.lat, p.lon]);
    requestAnimationFrame(tick);
  }
  function togglePlay() {
    if (!flight) return;
    if (playing) { stop(); return; }
    if (current >= flight.points.length - 1) current = 0;
    pinned = true; playing = true; $('btnPlay').textContent = '❚❚';
    hoverMarker.setStyle({ opacity: 0, fillOpacity: 0 }).closeTooltip();
    simT = flight.points[current].t; lastTs = performance.now();
    requestAnimationFrame(tick);
  }
  $('btnPlay').onclick = togglePlay;
  $('slider').oninput = function () { pinned = true; selectPoint(+this.value, true); if (playing) simT = flight.points[current].t; };
  document.addEventListener('keydown', function (e) {
    if (!flight || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range') return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    if (e.key === 'ArrowRight') { pinned = true; selectPoint(current + 1, true); }
    if (e.key === 'ArrowLeft') { pinned = true; selectPoint(current - 1, true); }
  });

  $('colorBy').onchange = function () { if (flight) drawPath(); };

  // ---------------------------------------------------------------- export
  $('btnExport').onclick = function (e) { e.stopPropagation(); $('exportMenu').hidden = !$('exportMenu').hidden; };
  document.addEventListener('click', function () { $('exportMenu').hidden = true; });
  function baseName() { return fileName.replace(/\.[^.]+$/, '') || 'flight'; }
  function save(blob, name) {
    if (window.fpDesktop && window.fpDesktop.saveFile) {
      blob.arrayBuffer().then(function (ab) { window.fpDesktop.saveFile(name, ab); });
      return;
    }
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
  }
  Array.prototype.forEach.call(document.querySelectorAll('#exportMenu button'), function (b) {
    b.onclick = function () {
      $('exportMenu').hidden = true;
      var fmt = b.getAttribute('data-fmt'), base = baseName();
      if (fmt === 'csv') save(new Blob([X.toCSV(flight)], { type: 'text/csv' }), base + '.csv');
      if (fmt === 'gpx') save(new Blob([X.toGPX(flight, base)], { type: 'application/gpx+xml' }), base + '.gpx');
      if (fmt === 'kml') save(new Blob([X.toKML(flight, base)], { type: 'application/vnd.google-earth.kml+xml' }), base + '.kml');
      if (fmt === 'kmz') save(X.toKMZ(flight, base), base + '.kmz');
      if (fmt === 'pdf') {
        var btn = $('btnExport'); btn.textContent = 'Building PDF…'; btn.disabled = true;
        var interval = flight.summary.duration > 1800 ? 30 : 10;
        X.toPDF(flight, fileName, ESRI_IMG, interval).then(function (blob) { save(blob, base + '_report.pdf'); })
          .catch(function (err) { alert('PDF export failed: ' + err.message); })
          .then(function () { btn.textContent = 'Export ▾'; btn.disabled = false; });
      }
    };
  });

  // ---------------------------------------------------------------- desktop (Electron): SD card detection
  if (window.fpDesktop && window.fpDesktop.onCardLogs) {
    window.fpDesktop.onCardLogs(function (info) {
      var b = $('sdBanner');
      if (!info || !info.logs.length) { b.hidden = true; return; }
      var newest = info.logs[0];
      b.innerHTML = 'SD card “' + info.volume + '” detected: ' + info.logs.length + ' flight log' + (info.logs.length > 1 ? 's' : '') +
        '. Newest: <strong>' + newest.name + '</strong> (' + new Date(newest.mtime).toLocaleString() + ')' +
        ' <button id="btnLoadNewest" class="primary">Load newest</button> <button id="btnPickCard">Choose…</button>';
      b.hidden = false;
      $('btnLoadNewest').onclick = function () { window.fpDesktop.readLog(newest.path).then(function (ab) { loadBuffer(ab, newest.name); }); };
      $('btnPickCard').onclick = openPicker;
    });
  }
  // ---------------------------------------------------------------- desktop: USB download (MAVLink)
  var U = window.fpDesktop && window.fpDesktop.usb;
  if (U) U.available().then(function (ok) { if (ok) initUsb(); });

  function initUsb() {
    var busy = false;
    $('btnUsb').hidden = false;
    function cleanErr(e) { return String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
    function status(msg, cls) { var s = $('usbStatus'); s.textContent = msg; s.className = 'usb-status' + (cls ? ' ' + cls : ''); }
    function fmtSize(b) { return b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB'; }
    function fmtEta(s) { s = Math.round(s); return s >= 60 ? Math.floor(s / 60) + ' min ' + (s % 60) + ' s' : s + ' s'; }

    function openModal() {
      $('usbModal').hidden = false; $('usbList').hidden = true; $('usbProgress').hidden = true;
      status('Looking for the drone on USB…');
      U.connect().then(function (info) {
        status('Connected: ' + info.type + ' on ' + info.port + '. Reading the list of flights…', 'ok');
        return U.list().then(function (logs) { showList(info, logs); });
      }).catch(function (e) {
        status(cleanErr(e), 'error');
        var retry = document.createElement('button'); retry.textContent = 'Try again'; retry.style.marginLeft = '8px';
        retry.onclick = openModal; $('usbStatus').appendChild(retry);
      });
    }

    function showList(info, logs) {
      if (!logs.length) { status('Connected to ' + info.type + ', but there are no logs on the drone.', 'ok'); return; }
      status('Connected: ' + info.type + ' on ' + info.port + ' · ' + logs.length + ' log' + (logs.length > 1 ? 's' : ''), 'ok');
      var rows = logs.map(function (l) {
        var when = l.timeUtc ? new Date(l.timeUtc * 1000).toLocaleString() : '<span class="muted">no GPS time</span>';
        return '<tr><td>#' + l.id + '</td><td>' + when + '</td><td>' + fmtSize(l.size) + '</td>' +
          '<td><button data-id="' + l.id + '"' + (l === logs[0] ? ' class="primary"' : '') + '>Download</button></td></tr>';
      }).join('');
      $('usbList').innerHTML = '<table><thead><tr><th>Log</th><th>Date</th><th>Size</th><th></th></tr></thead><tbody>' + rows + '</tbody></table>';
      $('usbList').hidden = false;
      Array.prototype.forEach.call($('usbList').querySelectorAll('button[data-id]'), function (b) {
        b.onclick = function () {
          var id = +b.getAttribute('data-id');
          download(logs.filter(function (l) { return l.id === id; })[0]);
        };
      });
    }

    function download(entry) {
      if (busy) return;
      busy = true;
      $('usbList').hidden = true; $('usbProgress').hidden = false; $('usbBar').style.width = '0';
      $('usbPText').textContent = 'Starting download of log #' + entry.id + ' (' + fmtSize(entry.size) + ')…';
      U.download(entry).then(function (res) {
        busy = false;
        closeModal();
        loadBuffer(res.data, res.name);
        if (res.savedPath) {
          var b = $('sdBanner');
          b.innerHTML = 'Log #' + entry.id + ' downloaded and saved to <code>' + res.savedPath.replace(/</g, '&lt;') + '</code>';
          b.hidden = false; setTimeout(function () { b.hidden = true; }, 12000);
        }
      }).catch(function (e) {
        busy = false;
        $('usbProgress').hidden = true; $('usbList').hidden = false;
        status(cleanErr(e), 'error');
      });
    }

    function closeModal() {
      if (busy) U.cancel();
      $('usbModal').hidden = true;
      U.disconnect(); // free the port for QGroundControl etc.
    }

    U.onProgress(function (p) {
      var pct = p.size ? p.bytes / p.size * 100 : 0;
      $('usbBar').style.width = pct.toFixed(1) + '%';
      $('usbPText').textContent = fmtSize(p.bytes) + ' of ' + fmtSize(p.size) + ' · ' + (p.rate / 1024).toFixed(0) + ' KB/s · ' +
        (p.rate > 0 ? fmtEta((p.size - p.bytes) / p.rate) + ' left' : '');
    });
    U.onLost(function () { if (!$('usbModal').hidden) status('The drone was disconnected.', 'error'); });
    U.onPorts(function (ports) {
      var b = $('sdBanner');
      if (ports.length && $('usbModal').hidden && !flight) {
        b.innerHTML = 'Flight controller detected on USB. <button id="btnUsbBanner" class="primary">Download logs</button>';
        b.hidden = false; $('btnUsbBanner').onclick = openModal;
      } else if (!ports.length && $('btnUsbBanner')) b.hidden = true;
    });

    $('btnUsb').onclick = openModal;
    $('usbClose').onclick = closeModal;
    $('usbCancel').onclick = function () { U.cancel(); };
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('usbModal').hidden) closeModal(); });
  }
  // ---------------------------------------------------------------- desktop: photos & videos import
  var MD = window.fpDesktop && window.fpDesktop.media;
  if (MD) initMedia();

  function initMedia() {
    var vols = [], sel = null, dest = '', busy = false;
    $('btnMedia').hidden = false;
    function st(msg, cls) { var s = $('mediaStatus'); s.textContent = msg; s.className = 'usb-status' + (cls ? ' ' + cls : ''); }
    function size(b) { return b >= 1073741824 ? (b / 1073741824).toFixed(2) + ' GB' : b >= 1048576 ? (b / 1048576).toFixed(0) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB'; }
    function errText(e) { return String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }

    function open() {
      $('mediaModal').hidden = false;
      ['mediaList', 'mediaDestRow', 'mediaProgress', 'mediaActions', 'mediaReveal'].forEach(function (id) { $(id).hidden = true; });
      $('mediaGo').hidden = false; $('mediaGo').disabled = false;
      st('Looking for SD cards and cameras…');
      MD.scan().then(function (v) {
        vols = v;
        if (!vols.length) { st('No photos or videos found. Insert the camera SD card (or connect the camera), then try again.', 'error'); addRetry(); return; }
        st(vols.length === 1 ? 'Found 1 card with photos/videos.' : 'Found ' + vols.length + ' cards with photos/videos. Choose one.', 'ok');
        $('mediaList').innerHTML = '<table><thead><tr><th></th><th>Card</th><th>Photos</th><th>Videos</th><th>Size</th></tr></thead><tbody>' +
          vols.map(function (v, i) {
            return '<tr data-i="' + i + '"><td><input type="radio" name="mvol" value="' + i + '"' + (i === 0 ? ' checked' : '') + '></td><td>' +
              v.name.replace(/</g, '&lt;') + (v.last ? '<div class="muted small">latest ' + new Date(v.last).toLocaleDateString() + '</div>' : '') + '</td><td>' + v.photos + '</td><td>' + v.videos + '</td><td>' + size(v.bytes) + '</td></tr>';
          }).join('') + '</tbody></table>';
        Array.prototype.forEach.call($('mediaList').querySelectorAll('input[name=mvol]'), function (r) { r.onchange = function () { pick(+r.value); }; });
        $('mediaList').hidden = false; $('mediaDestRow').hidden = false; $('mediaActions').hidden = false;
        pick(0);
      }).catch(function (e) { st(errText(e), 'error'); addRetry(); });
    }
    function addRetry() { var b = document.createElement('button'); b.textContent = 'Try again'; b.style.marginLeft = '8px'; b.onclick = open; $('mediaStatus').appendChild(b); }
    function pick(i) {
      sel = vols[i]; dest = sel.defaultDest; $('mediaDest').textContent = dest;
      $('mediaGo').textContent = 'Import all ' + sel.count + ' files (' + size(sel.bytes) + ')';
    }

    $('mediaChange').onclick = function () { MD.chooseDest(dest).then(function (d) { if (d) { dest = d; $('mediaDest').textContent = d; } }); };
    $('mediaGo').onclick = function () {
      if (!sel || busy) return;
      busy = true;
      $('mediaGo').disabled = true; $('mediaChange').disabled = true; $('mediaList').hidden = true;
      $('mediaProgress').hidden = false; $('mediaBar').style.width = '0'; $('mediaPText').textContent = 'Starting…';
      st('Copying from ' + sel.name + '…');
      var t0 = Date.now();
      MD.import(sel.path, dest).then(function (r) {
        busy = false; $('mediaChange').disabled = false;
        $('mediaProgress').hidden = true; $('mediaGo').hidden = true; $('mediaReveal').hidden = false;
        var msg = (r.cancelled ? 'Stopped. ' : 'Done. ') + r.copied + ' copied' + (r.skipped ? ', ' + r.skipped + ' already imported (skipped)' : '') +
          (r.failed.length ? ', ' + r.failed.length + ' failed (' + r.failed.slice(0, 3).map(function (f) { return f.file; }).join(', ') + (r.failed.length > 3 ? '…' : '') + ')' : '') +
          ' · ' + Math.round((Date.now() - t0) / 1000) + ' s';
        st(msg, r.failed.length || r.cancelled ? 'error' : 'ok');
      }).catch(function (e) { busy = false; $('mediaChange').disabled = false; $('mediaGo').disabled = false; st(errText(e), 'error'); });
    };
    MD.onProgress(function (p) {
      $('mediaBar').style.width = (p.total ? p.bytes / p.total * 100 : 0).toFixed(1) + '%';
      $('mediaPText').textContent = p.index + ' of ' + p.count + ' files done · ' + size(p.bytes) + ' of ' + size(p.total) + ' · ' + p.file;
    });
    $('mediaReveal').onclick = function () { MD.reveal(dest); };
    $('mediaCancel').onclick = function () { MD.cancel(); };
    function close() { if (busy) { if (!confirm('Stop copying?')) return; MD.cancel(); } $('mediaModal').hidden = true; }
    $('mediaClose').onclick = close;
    $('btnMedia').onclick = open;
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('mediaModal').hidden) close(); });
  }
})();
