#!/usr/bin/env python3
"""Generate a synthetic ArduCopter flight as both a DataFlash .bin log and a
MAVLink .tlog, for testing and for the app's "Load sample flight" button.

Usage: python3 tools/make_sample_logs.py <out_dir>
Needs pymavlink only for the .tlog (pip install pymavlink).
"""
import math, os, struct, sys

HOME = (51.20431, -1.82270, 132.0)   # lat, lon, alt MSL (open ground)
GPS_HZ = 5
START_GPS_WEEK = 2343                 # 2024-12-01 era
START_GPS_MS = 3 * 86400000 + 10 * 3600000  # Wednesday 10:00 GPS time

FMTS = {
    # name: (id, format, columns)
    'MSG':  (91, 'QZ', 'TimeUS,Message'),
    'MODE': (92, 'QMBB', 'TimeUS,Mode,ModeNum,Rsn'),
    'ORGN': (93, 'QBLLe', 'TimeUS,Type,Lat,Lng,Alt'),
    'GPS':  (94, 'QBBIHBcLLeffffB', 'TimeUS,I,Status,GMS,GWk,NSats,HDop,Lat,Lng,Alt,Spd,GCrs,VZ,Yaw,U'),
    'POS':  (95, 'QLLfff', 'TimeUS,Lat,Lng,Alt,RelHomeAlt,RelOriginAlt'),
    'ATT':  (96, 'QccccCCCCB', 'TimeUS,DesRoll,Roll,DesPitch,Pitch,DesYaw,Yaw,ErrRP,ErrYaw,AEKF'),
    'BAT':  (97, 'QBfffffcfB', 'TimeUS,Inst,Volt,VoltR,Curr,CurrTot,EnrgTot,Temp,Res,RemPct'),
    'IMU':  (98, 'QBffffff', 'TimeUS,I,GyrX,GyrY,GyrZ,AccX,AccY,AccZ'),
}
SCALE = {'c': 100, 'C': 100, 'e': 100, 'E': 100, 'L': 1e7}
PACK = {'Q': 'Q', 'B': 'B', 'M': 'B', 'I': 'I', 'H': 'H', 'c': 'h', 'C': 'H', 'L': 'i', 'e': 'i', 'E': 'I',
        'f': 'f', 'Z': '64s', 'N': '16s', 'n': '4s'}


def fmt_msg(name):
    mid, f, cols = FMTS[name]
    length = 3 + struct.calcsize('<' + ''.join(PACK[c] for c in f))
    return b'\xa3\x95\x80' + struct.pack('<BB4s16s64s', mid, length, name.encode(), f.encode(), cols.encode())


def msg(name, *vals):
    mid, f, _ = FMTS[name]
    out = []
    for c, v in zip(f, vals):
        if c in SCALE:
            v = int(round(v * SCALE[c]))
        elif c in 'ZnN':
            v = v.encode()
        elif c in 'QBMIH':
            v = int(round(v))
        out.append(v)
    return b'\xa3\x95' + bytes([mid]) + struct.pack('<' + ''.join(PACK[c] for c in f), *out)


def offset(lat, lon, north, east):
    dlat = north / 6378137.0
    dlon = east / (6378137.0 * math.cos(math.radians(lat)))
    return lat + math.degrees(dlat), lon + math.degrees(dlon)


def route():
    """Waypoints (north, east, alt_rel, mode) in metres from home."""
    wps = [(0, 0, 0, 'Loiter'), (0, 0, 40, 'Loiter')]
    # lawnmower survey 300 m x 200 m
    for k in range(5):
        e = 60 + k * 50
        wps += [(80, e, 45, 'Auto'), (280, e, 45, 'Auto')] if k % 2 == 0 else [(280, e, 45, 'Auto'), (80, e, 45, 'Auto')]
    wps += [(380, 150, 60, 'Auto'), (300, -60, 60, 'Auto'), (0, 0, 30, 'RTL'), (0, 0, 0, 'Land')]
    return wps


def simulate():
    wps = route()
    dt = 1.0 / GPS_HZ
    states = []
    t = 20.0  # seconds since boot when GPS gets a fix
    n, e, a = 0.0, 0.0, 0.0
    # 15 s on the ground with jitter
    for i in range(int(15 * GPS_HZ)):
        states.append((t, n + 0.3 * math.sin(i), e + 0.3 * math.cos(i * 1.3), 0.0, 0.0, 0.0, 0, 'Loiter'))
        t += dt
    for w in range(1, len(wps)):
        tn, te, ta, mode = wps[w]
        horiz_speed = 9.0 if mode == 'Auto' else 6.0
        while True:
            dn, de, da = tn - n, te - e, ta - a
            dh = math.hypot(dn, de)
            if dh < 0.5 and abs(da) < 0.3:
                break
            step_h = min(dh, horiz_speed * dt)
            step_v = max(-2.5 * dt, min(2.5 * dt, da))
            if dh > 0:
                n += dn / dh * step_h
                e += de / dh * step_h
            a += step_v
            crs = (math.degrees(math.atan2(de, dn)) + 360) % 360 if dh > 0.5 else (states[-1][5] if states else 0)
            states.append((t, n, e, a, step_h / dt, crs, step_v / dt, mode))
            t += dt
    for i in range(int(10 * GPS_HZ)):
        states.append((t, n, e, 0.0, 0.0, states[-1][5], 0, 'Land'))
        t += dt
    return states


MODE_NUM = {'Loiter': 5, 'Auto': 3, 'RTL': 6, 'Land': 9}


def write_bin(path, states):
    b = bytearray()
    b += b'\xa3\x95\x80' + struct.pack('<BB4s16s64s', 128, 89, b'FMT', b'BBnNZ', b'Type,Length,Name,Format,Columns')
    for name in FMTS:
        b += fmt_msg(name)
    b += msg('MSG', 1000, 'ArduCopter V4.5.7 (sample)')
    b += msg('MSG', 1100, 'Frame: QUAD/X')
    b += msg('ORGN', 19_000_000, 1, HOME[0], HOME[1], HOME[2])
    last_mode = None
    cap = 5200.0
    used = 0.0
    for idx, (t, n, e, a, spd, crs, vz, mode) in enumerate(states):
        us = int(t * 1e6)
        if mode != last_mode:
            b += msg('MODE', us - 1000, MODE_NUM[mode], MODE_NUM[mode], 1)
            last_mode = mode
        lat, lon = offset(HOME[0], HOME[1], n, e)
        gms = START_GPS_MS + int((t - 20.0) * 1000)
        b += msg('GPS', us, 0, 3, gms, START_GPS_WEEK, 17, 0.62, lat, lon, HOME[2] + a, spd, crs, -vz, 0, 1)
        b += msg('POS', us + 500, lat, lon, HOME[2] + a, a, a)
        b += msg('ATT', us + 700, 0, 0, 0, 0, crs, crs, 0.01, 0.02, 1)
        b += msg('IMU', us + 800, 0, 0.0, 0.0, 0.0, 0.0, 0.0, -9.81)
        if idx % 2 == 0:
            curr = 0.4 if a <= 0.05 else 14.0 + spd * 0.6
            used += curr * (2.0 / GPS_HZ) / 3.6  # mAh
            pct = max(0, 100 - used / cap * 100)
            volt = 16.8 - (16.8 - 14.4) * (100 - pct) / 100 - curr * 0.012
            b += msg('BAT', us + 900, 0, volt, volt + 0.1, curr, used, used * 0.015, 25.0, 0.012, pct)
    with open(path, 'wb') as f:
        f.write(b)


def write_tlog(path, states):
    from pymavlink.dialects.v20 import ardupilotmega as mavlink2
    import io
    class Sink(io.BytesIO):
        pass
    sink = Sink()
    mav = mavlink2.MAVLink(sink, srcSystem=1, srcComponent=1)
    gcs = mavlink2.MAVLink(sink, srcSystem=255, srcComponent=190)
    unix0 = 315964800 + START_GPS_WEEK * 604800 + START_GPS_MS / 1000 - 18 - 20.0
    out = bytearray()

    def emit(t, m, who=mav):
        nonlocal out
        buf = m.pack(who)
        out += struct.pack('>Q', int((unix0 + t) * 1e6)) + buf

    used = 0.0
    for idx, (t, n, e, a, spd, crs, vz, mode) in enumerate(states):
        lat, lon = offset(HOME[0], HOME[1], n, e)
        if idx % GPS_HZ == 0:
            emit(t, mavlink2.MAVLink_heartbeat_message(2, 3, 217, MODE_NUM[mode], 4, 3))
            emit(t, mavlink2.MAVLink_heartbeat_message(6, 8, 0, 0, 0, 3), gcs)
            curr = 0.4 if a <= 0.05 else 14.0 + spd * 0.6
            used += curr / 3.6
            pct = max(0, int(100 - used / 5200 * 100))
            volt = 16.8 - 2.4 * (100 - pct) / 100
            emit(t, mavlink2.MAVLink_sys_status_message(onboard_control_sensors_present=0, onboard_control_sensors_enabled=0,
                 onboard_control_sensors_health=0, load=200, voltage_battery=int(volt * 1000), current_battery=int(curr * 100),
                 battery_remaining=pct, drop_rate_comm=0, errors_comm=0, errors_count1=0, errors_count2=0, errors_count3=0, errors_count4=0))
        if idx == 0:
            emit(t, mavlink2.MAVLink_statustext_message(6, b'ArduCopter V4.5.7 (sample)'))
        emit(t, mavlink2.MAVLink_gps_raw_int_message(int(t * 1e6), 3, int(lat * 1e7), int(lon * 1e7),
                                                     int((HOME[2] + a) * 1000), 62, 90, int(spd * 100), int(crs * 100), 17))
        vn = spd * math.cos(math.radians(crs))
        ve = spd * math.sin(math.radians(crs))
        emit(t + 0.01, mavlink2.MAVLink_global_position_int_message(int(t * 1000), int(lat * 1e7), int(lon * 1e7),
             int((HOME[2] + a) * 1000), int(a * 1000), int(vn * 100), int(ve * 100), int(-vz * 100), int(crs * 100) % 36000))
        emit(t + 0.02, mavlink2.MAVLink_vfr_hud_message(airspeed=spd, groundspeed=spd, heading=int(crs) % 360, throttle=40,
                                                          alt=HOME[2] + a, climb=vz))
    with open(path, 'wb') as f:
        f.write(out)


if __name__ == '__main__':
    out_dir = sys.argv[1] if len(sys.argv) > 1 else '.'
    os.makedirs(out_dir, exist_ok=True)
    st = simulate()
    write_bin(os.path.join(out_dir, 'sample_flight.bin'), st)
    try:
        write_tlog(os.path.join(out_dir, 'sample_flight.tlog'), st)
    except ImportError:
        print('pymavlink not installed: skipped .tlog')
    print('states:', len(st), 'duration s:', round(st[-1][0] - st[0][0], 1))
