#!/usr/bin/env node
// USB drone diagnostic. Run from the project folder:  node tools/usb-diagnose.js
// Lists every serial port, listens on each for a few seconds and reports what
// the drone is sending (ArduPilot MAVLink, PX4, Betaflight, nothing...).
'use strict';
const os = require('os');
const fs = require('fs');

console.log('Flight Path Analyser - USB diagnostic');
console.log('OS:', os.platform(), os.release(), '| Node', process.version, '| arch', process.arch);

let SerialPort, Parser, encode, MSG;
try {
  ({ SerialPort } = require('serialport'));
  ({ Parser, encode, MSG } = require('../electron/mavlink-logs.js'));
} catch (e) {
  console.log('\n!! The serialport module did not load:', e.message);
  console.log('   Fix: run "npm install" in the Flightpath-drone folder, then try again.');
  process.exit(1);
}

const AUTOPILOT = { 3: 'ArduPilot', 12: 'PX4', 0: 'generic', 8: 'none (ground station / component)' };
const TYPE = { 1: 'Plane', 2: 'Quadcopter', 4: 'Helicopter', 10: 'Rover', 13: 'Hexacopter', 14: 'Octocopter', 15: 'Tricopter', 6: 'Ground station' };

function listen(path, ms) {
  return new Promise((resolve) => {
    const r = { path, bytes: 0, first: Buffer.alloc(0), heartbeats: [], error: null, v1: 0, v2: 0 };
    const parser = new Parser((name, p, sys, comp) => {
      if (name === 'HEARTBEAT') r.heartbeats.push({ sys, comp, type: p[4], autopilot: p[5] });
    });
    const port = new SerialPort({ path, baudRate: 115200, autoOpen: false });
    port.on('data', (d) => {
      r.bytes += d.length;
      if (r.first.length < 96) r.first = Buffer.concat([r.first, d]).subarray(0, 96);
      for (const b of d) { if (b === 0xfe) r.v1++; else if (b === 0xfd) r.v2++; }
      parser.push(d);
    });
    port.on('error', (e) => { r.error = r.error || e.message; });
    port.open((err) => {
      if (err) { r.error = err.message; return resolve(r); }
      // say hello as a ground station; some setups only talk once they hear one
      const hb = Buffer.alloc(9); hb[4] = 6; hb[5] = 8; hb[8] = 3;
      let seq = 0;
      const send = () => { try { port.write(encode(MSG.HEARTBEAT, hb, seq++)); } catch { /* ignore */ } };
      send(); const t = setInterval(send, 1000);
      setTimeout(() => { clearInterval(t); port.close(() => resolve(r)); }, ms);
    });
  });
}

// Reads the drone's logging settings and health (onboard logging problems).
async function loggingCheck(path) {
  const { LogLink } = require('../electron/mavlink-logs.js');
  console.log('\n== Logging check on ' + path + ' ==');
  const link = new LogLink(path);
  const texts = [];
  let sys = null;
  link.on('STATUSTEXT', (p) => texts.push(p.subarray(1, 51).toString('latin1').replace(/\0.*$/, '')));
  link.on('SYS_STATUS', (p) => { sys = { present: p.readUInt32LE(0), enabled: p.readUInt32LE(4), health: p.readUInt32LE(8) }; });
  try { await link.open(5000); } catch (e) { console.log('  Could not reconnect: ' + e.message); return; }
  const P = {};
  for (const n of ['LOG_BACKEND_TYPE', 'LOG_BITMASK', 'LOG_DISARMED', 'LOG_FILE_DSRMROT']) P[n] = await link.getParam(n);
  link.requestMessage(1); // SYS_STATUS
  await new Promise((r) => setTimeout(r, 1500));
  let logs = null;
  try { logs = await link.listLogs(5000); } catch (e) { logs = 'error: ' + e.message; }
  await link.close();

  const bt = P.LOG_BACKEND_TYPE;
  const btText = bt == null ? 'no reply' : [bt & 1 ? 'SD card (File)' : '', bt & 2 ? 'MAVLink' : '', bt & 4 ? 'Onboard flash (Block)' : ''].filter(Boolean).join(' + ') || 'NONE (logging off)';
  console.log('  LOG_BACKEND_TYPE = ' + bt + '  -> ' + btText);
  console.log('  LOG_BITMASK      = ' + P.LOG_BITMASK + (P.LOG_BITMASK === 0 ? '  -> nothing selected to log' : ''));
  console.log('  LOG_DISARMED     = ' + P.LOG_DISARMED + (P.LOG_DISARMED === 0 ? '  -> logs only while ARMED' : ''));
  const LOGBIT = 0x01000000;
  if (sys) {
    const st = !(sys.present & LOGBIT) ? 'not reported' : !(sys.enabled & LOGBIT) ? 'present, not enabled' : (sys.health & LOGBIT) ? 'OK' : 'FAILING';
    console.log('  Logging health   = ' + st);
  } else console.log('  Logging health   = (no SYS_STATUS received)');
  console.log('  Logs on drone    = ' + (Array.isArray(logs) ? logs.length + (logs.length ? ' (' + logs.map((l) => '#' + l.id + ' ' + l.size + 'B').join(', ') + ')' : '') : logs));
  if (texts.length) console.log('  Messages from drone: ' + texts.join(' | '));

  console.log('\n  What this means:');
  if (bt != null && !(bt & 4)) console.log('  * Logs are NOT going to the onboard flash. With no SD card nothing is saved.\n    Fix: set LOG_BACKEND_TYPE = 4 (Block) in QGroundControl/Mission Planner, write it, reboot the drone.');
  else if (P.LOG_BITMASK === 0) console.log('  * LOG_BITMASK is 0, so nothing is logged. Set it to a normal value (e.g. 176126 for Copter) and reboot.');
  else if (Array.isArray(logs) && !logs.length) console.log('  * Logging is set up correctly but no flight has been recorded yet.\n    Logs start when the drone is ARMED (LOG_DISARMED=0). Arm it (props off) for ~30 s, disarm, then download.');
  else console.log('  * Logging looks fine.');
}

(async () => {
  let ports = [];
  try { ports = await SerialPort.list(); } catch (e) { console.log('Port listing failed:', e.message); }
  console.log('\n== Serial ports seen by the system ==');
  if (!ports.length) console.log('  (none)');
  for (const p of ports) {
    console.log(`  ${p.path}  vendor=${p.vendorId || '-'} product=${p.productId || '-'}  ${p.manufacturer || ''} ${p.serialNumber ? 'sn=' + p.serialNumber : ''}`);
  }
  if (os.platform() === 'darwin') {
    let cu = [];
    try { cu = fs.readdirSync('/dev').filter((n) => n.startsWith('cu.')); } catch { /* ignore */ }
    console.log('\n== /dev/cu.* devices ==\n  ' + (cu.join('\n  ') || '(none)'));
  }

  const paths = [...new Set(ports.map((p) => os.platform() === 'darwin' ? p.path.replace('/dev/tty.', '/dev/cu.') : p.path))]
    .filter((p) => !/Bluetooth|debug-console|wlan/i.test(p))
    .concat(process.argv.slice(2)); // extra port paths can be given on the command line
  if (!paths.length) {
    console.log('\nRESULT: No USB serial device found.');
    console.log(' - Check the cable is a DATA cable (many USB cables are charge-only). Try another cable/port.');
    console.log(' - Plug into the flight controller\'s own USB socket, not the battery/charging port.');
    console.log(' - Some USB-C adapters/hubs do not pass data; try a direct port.');
    process.exit(0);
  }

  console.log('\n== Listening on each port for 5 seconds ==');
  let found = false;
  for (const path of paths) {
    process.stdout.write(`  ${path} ... `);
    const r = await listen(path, 5000);
    if (r.error) {
      console.log('ERROR: ' + r.error);
      if (/busy|lock|access denied|permission/i.test(r.error)) console.log('     -> Another program has the port open. Quit QGroundControl / Mission Planner / Betaflight Configurator and try again.');
      continue;
    }
    console.log(`${r.bytes} bytes received`);
    if (r.heartbeats.length) {
      const h = r.heartbeats.find((x) => x.autopilot !== 8) || r.heartbeats[0];
      if (!found && h.autopilot !== 8) found = path;
      console.log(`     MAVLink heartbeat: system ${h.sys}, component ${h.comp}, autopilot=${AUTOPILOT[h.autopilot] || h.autopilot}, type=${TYPE[h.type] || h.type}`);
    } else if (r.bytes) {
      const ascii = r.first.toString('latin1').replace(/[^\x20-\x7e]/g, '.');
      console.log('     No MAVLink heartbeat. First bytes:');
      console.log('     hex:   ' + r.first.toString('hex').replace(/(..)/g, '$1 ').trim());
      console.log('     text:  ' + ascii);
      if (r.v1 + r.v2 > 3) console.log('     (looks like MAVLink-ish data but no valid heartbeat - maybe a different baud rate or a radio link)');
      if (/\$X|\$M[<>]/.test(ascii)) console.log('     -> This looks like Betaflight/INAV (MSP protocol), not ArduPilot.');
    } else {
      console.log('     Nothing received. The device is silent on this port.');
    }
  }
  if (found) await loggingCheck(found);
  console.log('\nRESULT: ' + (found
    ? 'Drone found - the app should detect it. If it still does not, send this whole output.'
    : 'No ArduPilot drone answered. Please send this whole output so it can be diagnosed.'));
})();
