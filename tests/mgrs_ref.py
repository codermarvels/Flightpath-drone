import json, random, sys, mgrs
random.seed(7)
m = mgrs.MGRS()
pts = [(51.5007, -0.1246), (-33.8568, 151.2153), (60.0, 5.0), (78.2, 15.6), (0.0001, 0.0001), (-0.0001, -179.9999), (83.9, -30), (-79.9, 100)]
pts += [(random.uniform(-79.99, 83.99), random.uniform(-180, 179.9999)) for _ in range(20000)]
out = []
for la, lo in pts:
    out.append([la, lo, m.toMGRS(la, lo, MGRSPrecision=5)])
json.dump(out, sys.stdout)
