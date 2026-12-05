import struct, sys, os

def read_names(path):
    data = open(path, 'rb').read()
    num_tables = struct.unpack('>H', data[4:6])[0]
    tables = {}
    for i in range(num_tables):
        off = 12 + i * 16
        tag = data[off:off+4].decode('latin1')
        offset = struct.unpack('>I', data[off+8:off+12])[0]
        length = struct.unpack('>I', data[off+12:off+16])[0]
        tables[tag] = (offset, length)
    noff, _ = tables['name']
    count, string_offset = struct.unpack('>HH', data[noff+2:noff+6])
    res = {}
    for i in range(count):
        p = noff + 6 + i * 12
        pid, eid, lid, nid, length, offset = struct.unpack('>HHHHHH', data[p:p+12])
        s = data[noff+string_offset+offset: noff+string_offset+offset+length]
        if pid == 3:
            try:
                s = s.decode('utf-16-be')
            except Exception:
                continue
        else:
            s = s.decode('latin1', 'ignore')
        if nid in (1, 2, 4, 6, 16, 17) and pid == 3 and lid == 0x409:
            res.setdefault(nid, set()).add(s)
    return res

for f in sorted(os.listdir(sys.argv[1])):
    if not f.lower().endswith(('.ttf', '.otf')):
        continue
    n = read_names(os.path.join(sys.argv[1], f))
    print(f, '| family(1)=', sorted(n.get(1, [])), '| subfamily(2)=', sorted(n.get(2, [])),
          '| full(4)=', sorted(n.get(4, [])), '| typo(16)=', sorted(n.get(16, [])))
