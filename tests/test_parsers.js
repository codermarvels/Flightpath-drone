// Node test: parses sample logs and cross-checks against pymavlink output.
// Run: python3 tools/make_sample_logs.py samples && node tests/test_parsers.js
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
require('../app/js/geo.js'); const P = require('../app/js/parsers.js'); const F = require('../app/js/flight.js');
const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exitCode = 1; } else console.log('ok -', m); };
const dir = path.join(__dirname, '..', 'samples');
function load(f) { const b = fs.readFileSync(path.join(dir, f)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); }

const binRaw = P.detectAndParse(load('sample_flight.bin'), 'sample_flight.bin');
const bin = F.build(binRaw);
const tlRaw = P.detectAndParse(load('sample_flight.tlog'), 'sample_flight.tlog');
const tl = F.build(tlRaw);

// reference from pymavlink
const ref = JSON.parse(execFileSync('python3', ['-c', `
import json
from pymavlink import DFReader, mavutil
r=DFReader.DFReader_binary('${dir}/sample_flight.bin'); g=[]
while True:
    m=r.recv_msg()
    if m is None: break
    if m.get_type()=='GPS': g.append([m.Lat,m.Lng,m.Alt,m.Spd])
c=mavutil.mavlink_connection('${dir}/sample_flight.tlog'); p=[]
while True:
    m=c.recv_match(type='GLOBAL_POSITION_INT')
    if m is None: break
    p.append([m.lat/1e7,m.lon/1e7,m.relative_alt/1000])
print(json.dumps({'gps':g,'gpi':p}))`]).toString());

assert(binRaw.firmware.startsWith('ArduCopter'), 'bin firmware detected: ' + binRaw.firmware);
assert(bin.points.length === ref.gps.length, `bin GPS count ${bin.points.length} == pymavlink ${ref.gps.length}`);
let maxErr = 0; bin.points.forEach((p, i) => { const r = ref.gps[i]; maxErr = Math.max(maxErr, Math.abs(p.lat - r[0]), Math.abs(p.lon - r[1]), Math.abs(p.altMsl - r[2]) / 1e5, Math.abs(p.speed - r[3]) / 1e5); });
assert(maxErr < 1e-6, 'bin values match pymavlink (max err ' + maxErr + ')');
assert(tl.points.length === ref.gpi.length, `tlog position count ${tl.points.length} == pymavlink ${ref.gpi.length}`);
maxErr = 0; tl.points.forEach((p, i) => { const r = ref.gpi[i]; maxErr = Math.max(maxErr, Math.abs(p.lat - r[0]), Math.abs(p.lon - r[1]), Math.abs(p.altRel - r[2]) / 1e5); });
assert(maxErr < 1e-6, 'tlog values match pymavlink (max err ' + maxErr + ')');
const s = bin.summary;
console.log('bin summary:', JSON.stringify({ start: new Date(s.start).toISOString(), dur: s.duration, dist: s.distance.toFixed(0), maxAlt: s.maxAlt, maxSpeed: s.maxSpeed.toFixed(1), home: s.maxHomeDist.toFixed(0), modes: s.modes, minV: s.minVolt && s.minVolt.toFixed(2) }));
console.log('tlog summary:', JSON.stringify({ start: new Date(tl.summary.start).toISOString(), dur: tl.summary.duration, dist: tl.summary.distance.toFixed(0), modes: tl.summary.modes }));
assert(Math.abs(s.start - tl.summary.start) < 50, 'bin GPS-time UTC agrees with tlog wall-clock time');
assert(Math.abs(s.distance - tl.summary.distance) / s.distance < 0.02, 'distance agrees between formats');
assert(s.modes.join() === 'Loiter,Auto,RTL,Land', 'flight modes decoded');
