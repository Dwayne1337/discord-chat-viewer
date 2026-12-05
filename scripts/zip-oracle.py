"""Independent ZIP fixtures and byte/CRC/inventory verification. No third-party modules."""
import hashlib
import json
from pathlib import Path
import sys
import zipfile

mode, directory = sys.argv[1:]
root = Path(directory)
if mode in ('generate', 'generate-pty'):
    for nested in ('', 'package/'):
        name = 'nested' if nested else 'flat'
        files = {
            'Account/user.json': {'id': 999, 'relationships': [{'user': {'id': 123, 'username': 'Alice'}}, {'id': 456, 'nickname': 'Bob'}]},
            'Messages/index.json': {'1': '1', '2': '2', '3': '3'},
            'Messages/c1/channel.json': {'id': 1, 'type': 3, 'recipients': [999, 123, 456]},
            'Messages/c1/messages-1.json': [{'ID': 557200000000000784, 'Timestamp': '2024-03-31 01:30:00', 'Contents': 'first'}],
            'Messages/c1/messages-2.json': {'messages': [{'id': '2', 'created_at': '2024-10-27T02:30:00+02:00', 'attachments': [{'url': 'fixture'}]}, {'id': '3', 'Contents': ''}]},
            'Messages/c2/channel.json': {'ID': '2', 'guild_id': '42'},
            'Messages/c2/messages.json': {'data': [{'id': '4', 'body': 'server', 'timestamp': 1711848600}]},
            'Servers/index.json': {'42': 'Community'},
            'Servers/42/channels.json': [{'id': '2', 'name': 'general'}],
            'Messages/c3/channel.json': {'type': 'DM', 'Recipients': [{'id': '999'}, {'id': '123'}]},
            'Messages/c3/messages.json': [],
            'Messages/c4/channel.json': {'type': 1},
            'Messages/c5/channel.json': {'type': 3},
        }
        with zipfile.ZipFile(root / (name + '.zip'), 'w', compression=zipfile.ZIP_DEFLATED) as z:
            for path, obj in files.items():
                z.writestr(nested + path, json.dumps(obj))
            z.writestr(nested + 'Messages/c1/broken.json', '{malformed')
            z.writestr(nested + 'Activity/bulk.txt', 'omit')
            for method in (() if mode == 'generate-pty' else (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)):
                for size in (4*1024*1024-1, 4*1024*1024, 4*1024*1024+1):
                    # All byte values, NULs, and non-UTF8 data on both copy paths.
                    payload = (bytes(range(256)) * (size//256+1))[:size]
                    z.writestr(nested + f'Messages/c1/{method}-{size}.bin', payload, compress_type=method)
    cutoff = 1793061000000 - 730*86400000
    with zipfile.ZipFile(root/'clock.zip', 'w') as z:
        z.writestr('Messages/index.json', json.dumps({'10':'before','11':'equal','12':'after'}))
        for channel, delta in ((10,-1),(11,0),(12,1)):
            z.writestr(f'Messages/c{channel}/messages.json', json.dumps([{'ID':str(channel),'timestamp':cutoff+delta,'Contents':'boundary'}]))
elif mode == 'verify-clock':
    for zone in ('UTC','Europe-Berlin'):
        with zipfile.ZipFile(root/(zone+'.zip')) as z:
            assert set(z.namelist()) == {'Messages/index.json','Messages/c10/messages.json'}
            assert json.loads(z.read('Messages/index.json')) == {'10':'before'}
    print('CLI strict inactivity boundary passed in both timezones')
elif mode == 'verify':
    for name in ('flat', 'nested'):
        prefix = 'package/' if name == 'nested' else ''
        with zipfile.ZipFile(root/(name+'.zip')) as source, zipfile.ZipFile(root/(name+'-out.zip')) as output:
            assert output.testzip() is None, 'CRC mismatch'
            expected = {p for p in source.namelist() if '/c2/' not in p and '/c3/' not in p and '/c4/' not in p and '/c5/' not in p and 'Activity/' not in p}
            assert set(output.namelist()) == expected
            assert json.loads(output.read(prefix+'Messages/index.json')) == {'1': '1'}
            for p in expected:
                if p.endswith('.bin') or p.endswith('broken.json'):
                    assert hashlib.sha256(source.read(p)).digest() == hashlib.sha256(output.read(p)).digest(), p
            rows = json.loads(output.read(prefix+'Messages/c1/messages-1.json'))
            assert rows[0]['ID'] == '557200000000000784'
    print('Independent ZIP inventory, hashes, CRC and exact IDs passed')
else:
    raise ValueError(mode)
