// Downloads DataFlash logs from an ArduPilot flight controller over USB
// (serial / MAVLink), using the standard LOG_REQUEST_LIST / LOG_REQUEST_DATA
// protocol - the same one Mission Planner, QGroundControl and MAVProxy use.
'use strict';
const { SerialPort } = require('serialport');
const { EventEmitter } = require('events');

const MSG = {
  HEARTBEAT: { id: 0, len: 9, crc: 50 },
  SYS_STATUS: { id: 1, len: 43, crc: 124 },
  PARAM_REQUEST_READ: { id: 20, len: 20, crc: 214 },
  PARAM_VALUE: { id: 22, len: 25, crc: 220 },
  COMMAND_LONG: { id: 76, len: 33, crc: 152 },
  STATUSTEXT: { id: 253, len: 54, crc: 83 },
  LOG_REQUEST_LIST: { id: 117, len: 6, crc: 128 },
  LOG_ENTRY: { id: 118, len: 14, crc: 56 },
  LOG_REQUEST_DATA: { id: 119, len: 12, crc: 116 },
  LOG_DATA: { id: 120, len: 97, crc: 134 },
  LOG_REQUEST_END: { id: 122, len: 2, crc: 203 },
};
const BY_ID = {};
for (const k in MSG) BY_ID[MSG[k].id] = { name: k, ...MSG[k] };

// USB vendor IDs of common ArduPilot flight controllers (used to spot a drone
// without opening the port). Any port can still be tried manually.
const KNOWN_VIDS = new Set(['1209', '2dae', '26ac', '0483', '3162', '27ac', '35a7', '1fc9', '2341', '10c4', '0403', '1546']);

const GCS_SYS = 255, GCS_COMP = 190, CHUNK = 90;

function crcAccum(b, crc) {
  let tmp = b ^ (crc & 0xff);
  tmp = (tmp ^ (tmp << 4)) & 0xff;
  return ((crc >> 8) ^ (tmp << 8) ^ (tmp << 3) ^ (tmp >> 4)) & 0xffff;
}

function encode(def, payload, seq) {
  // MAVLink v2 frame, payload not truncated (receivers accept full length)
  const n = payload.length;
  const f = Buffer.alloc(10 + n + 2);
  f[0] = 0xfd; f[1] = n; f[2] = 0; f[3] = 0; f[4] = seq & 0xff;
  f[5] = GCS_SYS; f[6] = GCS_COMP;
  f[7] = def.id & 0xff; f[8] = (def.id >> 8) & 0xff; f[9] = (def.id >> 16) & 0xff;
  payload.copy(f, 10);
  let crc = 0xffff;
  for (let i = 1; i < 10 + n; i++) crc = crcAccum(f[i], crc);
  crc = crcAccum(def.crc, crc);
  f.writeUInt16LE(crc, 10 + n);
  return f;
}

// Streaming MAVLink v1/v2 parser; emits only messages we know (CRC-checked).
class Parser {
  constructor(onMsg) { this.buf = Buffer.alloc(0); this.onMsg = onMsg; }
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    let i = 0;
    const b = this.buf;
    while (i < b.length) {
      const stx = b[i];
      if (stx !== 0xfe && stx !== 0xfd) { i++; continue; }
      const v2 = stx === 0xfd, hdr = v2 ? 10 : 6;
      if (i + hdr > b.length) break;
      const plen = b[i + 1];
      const sig = v2 && (b[i + 2] & 1) ? 13 : 0;
      const total = hdr + plen + 2 + sig;
      if (i + total > b.length) break;
      const id = v2 ? (b[i + 7] | (b[i + 8] << 8) | (b[i + 9] << 16)) : b[i + 5];
      const def = BY_ID[id];
      if (!def) { i += 1; continue; }
      let crc = 0xffff;
      for (let k = i + 1; k < i + hdr + plen; k++) crc = crcAccum(b[k], crc);
      crc = crcAccum(def.crc, crc);
      if (crc !== b.readUInt16LE(i + hdr + plen)) { i += 1; continue; }
      const p = Buffer.alloc(Math.max(def.len, plen));
      b.copy(p, 0, i + hdr, i + hdr + plen);
      const sys = v2 ? b[i + 5] : b[i + 3], comp = v2 ? b[i + 6] : b[i + 4];
      this.onMsg(def.name, p, sys, comp);
      i += total;
    }
    this.buf = b.subarray(i);
    if (this.buf.length > 4096) this.buf = this.buf.subarray(this.buf.length - 512);
  }
}

class LogLink extends EventEmitter {
  constructor(path) {
    super();
    this.path = path;
    this.seq = 0;
    this.target = null; // {sys, comp, type, autopilot}
    this.parser = new Parser((name, p, sys, comp) => this._onMsg(name, p, sys, comp));
  }

  open(timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
      // USB CDC ignores the baud rate; 115200 also suits telemetry radios.
      this.port = new SerialPort({ path: this.path, baudRate: 115200, autoOpen: false });
      this.port.on('data', (d) => this.parser.push(d));
      this.port.on('error', (e) => this.emit('error', e));
      this.port.on('close', () => this.emit('close'));
      this.port.open((err) => {
        if (err) return reject(err);
        this._hb = setInterval(() => this._sendHeartbeat(), 1000);
        this._sendHeartbeat();
        const t = setTimeout(() => { this.close(); reject(new Error('No MAVLink heartbeat from ' + this.path)); }, timeoutMs);
        this.once('vehicle', (v) => { clearTimeout(t); resolve(v); });
      });
    });
  }

  close() {
    clearInterval(this._hb);
    if (this.port && this.port.isOpen) {
      try { this._send(MSG.LOG_REQUEST_END, this._targetPayload()); } catch { /* ignore */ }
      return new Promise((r) => this.port.drain(() => this.port.close(() => r())));
    }
    return Promise.resolve();
  }

  _send(def, payload) {
    this.port.write(encode(def, payload, this.seq++));
  }

  _sendHeartbeat() {
    const p = Buffer.alloc(9);
    p[4] = 6; p[5] = 8; p[8] = 3; // MAV_TYPE_GCS, MAV_AUTOPILOT_INVALID, mavlink v3
    this._send(MSG.HEARTBEAT, p);
  }

  _targetPayload() {
    const p = Buffer.alloc(2);
    p[0] = this.target ? this.target.sys : 1; p[1] = this.target ? this.target.comp : 1;
    return p;
  }

  _onMsg(name, p, sys, comp) {
    if (name === 'HEARTBEAT') {
      const autopilot = p[5], type = p[4];
      // ignore other ground stations / non-autopilot components
      if (!this.target && autopilot !== 8 && type !== 6) {
        this.target = { sys, comp, type, autopilot };
        this.emit('vehicle', this.target);
      }
      return;
    }
    if (this.target && sys !== this.target.sys) return;
    this.emit(name, p);
  }

  // Reads one parameter by name. Resolves to a number, or null if no reply.
  getParam(name, timeoutMs = 2500) {
    return new Promise((resolve) => {
      let tries = 0, timer;
      const onVal = (p) => {
        const id = p.subarray(8, 24).toString('latin1').replace(/\0.*$/, '');
        if (id !== name) return;
        clearTimeout(timer); this.removeListener('PARAM_VALUE', onVal);
        resolve(p.readFloatLE(0));
      };
      const ask = () => {
        if (tries++ >= 3) { this.removeListener('PARAM_VALUE', onVal); return resolve(null); }
        const p = Buffer.alloc(20);
        p.writeInt16LE(-1, 0); p[2] = this.target.sys; p[3] = this.target.comp;
        p.write(name, 4, 16, 'latin1');
        this._send(MSG.PARAM_REQUEST_READ, p);
        timer = setTimeout(ask, timeoutMs / 3);
      };
      this.on('PARAM_VALUE', onVal);
      ask();
    });
  }

  // Asks the vehicle to send one message now (MAV_CMD_REQUEST_MESSAGE).
  requestMessage(msgId) {
    const p = Buffer.alloc(33);
    p.writeFloatLE(msgId, 0);
    p.writeUInt16LE(512, 28); p[30] = this.target.sys; p[31] = this.target.comp;
    this._send(MSG.COMMAND_LONG, p);
  }

  listLogs(timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const logs = new Map();
      let expected = null, timer;
      const finish = () => {
        this.removeListener('LOG_ENTRY', onEntry);
        clearTimeout(timer);
        resolve([...logs.values()].sort((a, b) => b.id - a.id));
      };
      const arm = () => { clearTimeout(timer); timer = setTimeout(() => (logs.size || expected === 0 ? finish() : (this.removeListener('LOG_ENTRY', onEntry), reject(new Error('The drone did not answer the log list request.')))), logs.size ? 1500 : timeoutMs); };
      const onEntry = (p) => {
        const e = { timeUtc: p.readUInt32LE(0), size: p.readUInt32LE(4), id: p.readUInt16LE(8), numLogs: p.readUInt16LE(10), lastLogNum: p.readUInt16LE(12) };
        expected = e.numLogs;
        if (e.numLogs === 0) return finish();
        if (e.size > 0) logs.set(e.id, e);
        if (logs.size >= expected) return finish();
        arm();
      };
      this.on('LOG_ENTRY', onEntry);
      this._send(MSG.LOG_REQUEST_END, this._targetPayload());
      const p = Buffer.alloc(6);
      p.writeUInt16LE(0, 0); p.writeUInt16LE(0xffff, 2); p[4] = this.target.sys; p[5] = this.target.comp;
      this._send(MSG.LOG_REQUEST_LIST, p);
      arm();
    });
  }

  // Downloads one log. Requests the whole thing, then re-requests any gaps.
  download(entry, onProgress) {
    const size = entry.size;
    const nChunks = Math.ceil(size / CHUNK);
    const got = new Uint8Array(nChunks);
    const data = Buffer.alloc(size);
    let received = 0, lastRx = Date.now(), cancelled = false, retries = 0;
    const start = Date.now();

    let reqEnd = size; // end offset of the range currently requested
    const request = (ofs, count) => {
      reqEnd = Math.min(size, ofs + count);
      const p = Buffer.alloc(12);
      p.writeUInt32LE(ofs, 0); p.writeUInt32LE(count, 4); p.writeUInt16LE(entry.id, 8);
      p[10] = this.target.sys; p[11] = this.target.comp;
      this._send(MSG.LOG_REQUEST_DATA, p);
    };
    // Range from the first missing chunk to the last missing chunk within the
    // next 200 chunks: re-fetching a few good chunks beats extra round trips.
    let scanFrom = 0;
    const firstGap = () => {
      while (scanFrom < nChunks && got[scanFrom]) scanFrom++;
      if (scanFrom >= nChunks) return null;
      let last = scanFrom;
      for (let j = scanFrom; j < Math.min(nChunks, scanFrom + 200); j++) if (!got[j]) last = j;
      return [scanFrom * CHUNK, (last - scanFrom + 1) * CHUNK];
    };

    return new Promise((resolve, reject) => {
      const done = (err) => {
        this.removeListener('LOG_DATA', onData);
        clearInterval(watchdog);
        this._send(MSG.LOG_REQUEST_END, this._targetPayload());
        err ? reject(err) : resolve(data);
      };
      const onData = (p) => {
        if (p.readUInt16LE(4) !== entry.id) return;
        const ofs = p.readUInt32LE(0), count = p[6];
        if (ofs % CHUNK !== 0 || ofs >= size) return;
        const ci = ofs / CHUNK;
        lastRx = Date.now();
        if (!got[ci]) {
          p.copy(data, ofs, 7, 7 + Math.min(count, size - ofs));
          got[ci] = 1; received++;
          retries = 0;
        }
        if (onProgress && (received % 50 === 0 || received === nChunks)) {
          const secs = (Date.now() - start) / 1000;
          onProgress({ bytes: Math.min(size, received * CHUNK), size, rate: received * CHUNK / Math.max(secs, 0.001) });
        }
        if (received === nChunks) return done();
        // end of the requested range: immediately ask for what is still missing
        if (count < CHUNK || ofs + CHUNK >= reqEnd) { const g = firstGap(); if (g) request(g[0], g[1]); }
      };
      const watchdog = setInterval(() => {
        if (cancelled) return done(new Error('Download cancelled'));
        if (Date.now() - lastRx > 1000) {
          if (++retries > 15) return done(new Error('The drone stopped sending data.'));
          const g = firstGap(); if (g) request(g[0], g[1]);
          lastRx = Date.now();
        }
      }, 250);
      this.on('LOG_DATA', onData);
      this.cancel = () => { cancelled = true; };
      request(0, 0xffffffff);
    });
  }
}

function devFallback() {
  // Used if the OS port listing fails (e.g. udevadm missing on some Linux systems)
  const fs = require('fs');
  const re = process.platform === 'darwin' ? /^cu\.(usbmodem|usbserial|SLAB|wchusbserial)/ : /^tty(ACM|USB)\d+$/;
  let names = [];
  try { names = fs.readdirSync('/dev').filter((n) => re.test(n)); } catch { /* ignore */ }
  return names.map((n) => ({ path: '/dev/' + n }));
}

async function listCandidatePorts() {
  let ports;
  try { ports = await SerialPort.list(); } catch { ports = devFallback(); }
  return ports
    .filter((p) => !/Bluetooth|debug-console|wlan/i.test(p.path))
    .map((p) => ({
      path: process.platform === 'darwin' ? p.path.replace('/dev/tty.', '/dev/cu.') : p.path,
      vendorId: (p.vendorId || '').toLowerCase(), productId: (p.productId || '').toLowerCase(),
      manufacturer: p.manufacturer || '',
      likely: KNOWN_VIDS.has((p.vendorId || '').toLowerCase()) || /usbmodem|usbserial|ttyACM|ttyUSB|SLAB|wchusb/i.test(p.path),
    }))
    .sort((a, b) => b.likely - a.likely);
}

// Finds the first port that answers with an autopilot heartbeat.
async function connectAny(ports, extraPaths = []) {
  const paths = [...extraPaths, ...ports.map((p) => p.path)];
  const errors = [];
  for (const path of [...new Set(paths)]) {
    const link = new LogLink(path);
    try { const v = await link.open(3000); return { link, vehicle: v }; } catch (e) { errors.push(path + ': ' + e.message); }
  }
  throw new Error(paths.length ? 'No drone answered on: ' + errors.join('; ') : 'No USB serial devices found. Is the drone plugged in and powered?');
}

module.exports = { LogLink, listCandidatePorts, connectAny, encode, Parser, MSG };
