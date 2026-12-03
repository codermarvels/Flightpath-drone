// Tests USB log download against tests/mock_vehicle.py (pymavlink) on a virtual serial port.
// Run: node tests/test_usb_download.js
const { spawn } = require('child_process'), path = require('path'), fs = require('fs');
const { LogLink, listCandidatePorts } = require('../electron/mavlink-logs.js');
const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exitCode = 1; } else console.log('ok -', m); };
const sample = path.join(__dirname, '..', 'samples', 'sample_flight.bin');

(async () => {
  const mock = spawn('python3', [path.join(__dirname, 'mock_vehicle.py'), sample, '--drop', process.env.DROP || '0.03']);
  mock.stderr.on('data', (d) => process.stderr.write(d));
  const dev = await new Promise((r) => mock.stdout.once('data', (d) => r(d.toString().trim())));
  try {
    await listCandidatePorts(); // must not throw
    const link = new LogLink(dev);
    const v = await link.open(5000);
    assert(v.sys === 1 && v.autopilot === 3, 'heartbeat from ArduPilot vehicle (sys ' + v.sys + ')');
    const logs = await link.listLogs();
    assert(logs.length === 3 && logs[0].id === 3, 'listed 3 logs, newest first: ' + logs.map((l) => `#${l.id} ${l.size}B`).join(', '));
    const t0 = Date.now(); let lastP = null;
    const data = await link.download(logs[0], (p) => { lastP = p; });
    const want = fs.readFileSync(sample);
    assert(Buffer.compare(data, want) === 0, `log #3 downloaded byte-exact (${data.length} bytes, ${(process.env.DROP || '0.03') * 100}% packets dropped, ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    assert(lastP && lastP.bytes === want.length, 'progress reached 100%');
    const small = await link.download(logs[2]);
    assert(small.length === 1234, 'odd-sized log (1234 bytes) downloaded');
    // parse result with the app's own parser
    require('../app/js/geo.js'); const P = require('../app/js/parsers.js'), F = require('../app/js/flight.js');
    const f = F.build(P.detectAndParse(data.buffer.slice(data.byteOffset, data.byteOffset + data.length), 'x.bin'));
    assert(f.points.length === 1451, 'downloaded log parses into the flight (' + f.points.length + ' points)');
    await link.close();
  } catch (e) { console.error('FAIL:', e); process.exitCode = 1; }
  mock.kill();
})();
