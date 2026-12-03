#!/usr/bin/env python3
"""Simulated ArduPilot flight controller on a virtual serial port (pty), for
testing USB log download without a drone. Uses pymavlink's own MAVLink code.

Prints the serial device path on the first line, then serves:
  HEARTBEAT (1 Hz), LOG_REQUEST_LIST -> LOG_ENTRY, LOG_REQUEST_DATA -> LOG_DATA,
  LOG_REQUEST_END. Randomly drops LOG_DATA packets (--drop) to exercise
  gap recovery.

Usage: python3 tests/mock_vehicle.py samples/sample_flight.bin [--drop 0.03]
"""
import os, pty, random, select, sys, threading, time, tty
from pymavlink.dialects.v20 import ardupilotmega as mavlink2

log_path = sys.argv[1]
drop = float(sys.argv[sys.argv.index('--drop') + 1]) if '--drop' in sys.argv else 0.0
random.seed(1)

LOGS = {
    3: open(log_path, 'rb').read(),
    2: bytes(random.getrandbits(8) for _ in range(5000)),
    1: bytes(random.getrandbits(8) for _ in range(1234)),
}
TIMES = {3: 1733306382, 2: 1733220000, 1: 0}

master, slave = pty.openpty()
tty.setraw(slave)
print(os.ttyname(slave), flush=True)


class Out:
    def write(self, b):
        os.write(master, b)


lock = threading.Lock()
mav = mavlink2.MAVLink(Out(), srcSystem=1, srcComponent=1)
stream = {'id': None, 'ofs': 0, 'end': 0}
cur_id = [None]


def send(m):
    with lock:
        mav.send(m)


def heartbeat():
    while True:
        send(mavlink2.MAVLink_heartbeat_message(2, 3, 81, 5, 3, 3))
        time.sleep(1)


def streamer():
    while True:
        s = stream
        if s['id'] is not None and s['ofs'] < s['end']:
            data = LOGS[s['id']]
            ofs = s['ofs']
            chunk = data[ofs:ofs + 90]
            s['ofs'] = ofs + 90
            if s['ofs'] >= s['end']:
                s['id'] = None
            if random.random() >= drop or len(chunk) < 90:
                payload = list(chunk) + [0] * (90 - len(chunk))
                send(mavlink2.MAVLink_log_data_message(cur_id[0], ofs, len(chunk), payload))
            time.sleep(0.0005)
        else:
            time.sleep(0.005)


threading.Thread(target=heartbeat, daemon=True).start()
threading.Thread(target=streamer, daemon=True).start()

parser = mavlink2.MAVLink(None)
parser.robust_parsing = True
while True:
    r, _, _ = select.select([master], [], [], 0.5)
    if not r:
        continue
    try:
        buf = os.read(master, 4096)
    except OSError:
        break
    for m in parser.parse_buffer(buf) or []:
        t = m.get_type()
        if t == 'LOG_REQUEST_LIST':
            ids = sorted(LOGS)
            for i in ids:
                send(mavlink2.MAVLink_log_entry_message(i, len(ids), max(ids), TIMES[i], len(LOGS[i])))
        elif t == 'LOG_REQUEST_DATA':
            data = LOGS.get(m.id)
            if data is None:
                continue
            end = len(data) if m.count == 0xFFFFFFFF else min(len(data), m.ofs + m.count)
            cur_id[0] = m.id
            stream.update(id=m.id, ofs=m.ofs, end=end)
        elif t == 'LOG_REQUEST_END':
            stream['id'] = None
