"""Exercise the bundled CLI using a real terminal and output-driven barriers."""
import fcntl
import json
import os
import pty
import select
import signal
import struct
import subprocess
import sys
import termios
import time
import zipfile

bun, cli, fixture, output = sys.argv[1:]
for shutdown in ('quit', 'SIGTERM'):
    master, slave = pty.openpty()
    original = termios.tcgetattr(slave)
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 32, 120, 0, 0))
    process = subprocess.Popen([bun, cli, fixture], stdin=slave, stdout=slave, stderr=slave, env={**os.environ, 'NO_COLOR':'1', 'TERM':'xterm-256color'})
    transcript = bytearray()
    def until(marker):
        start = len(transcript)
        deadline = time.monotonic()+10
        while marker not in transcript[start:]:
            assert time.monotonic()<deadline, (marker, bytes(transcript).decode(errors='replace'))
            if select.select([master], [], [], max(0,deadline-time.monotonic()))[0]:
                chunk = os.read(master,65536)
                assert chunk, (marker, bytes(transcript).decode(errors='replace'))
                transcript.extend(chunk)
            else:
                raise AssertionError((marker, process.poll(), bytes(transcript).decode(errors='replace')))
    try:
        until(b'first')
        # Resize must repaint and preserve the usable dashboard.
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 28, 100, 0, 0))
        process.send_signal(signal.SIGWINCH)
        until(b'first')
        if shutdown == 'quit':
            os.write(master,b'ae')
            until(b'Export')
            os.write(master,output.encode()+b'\r')
            until(b'Saved')
            with zipfile.ZipFile(output) as archive:
                assert archive.testzip() is None
                assert 'Messages/c1/messages-1.json' in archive.namelist()
                assert json.loads(archive.read('Messages/index.json')) == {'1':'1','2':'2','3':'3'}
                assert 'Messages/c4/channel.json' in archive.namelist()
                assert 'Messages/c5/channel.json' in archive.namelist()
            os.write(master,b'q')
        else:
            process.send_signal(signal.SIGTERM)
        until(b'\x1b[?1049l')
        assert process.wait(timeout=5) == 0
        assert termios.tcgetattr(slave) == original, 'terminal flags were not restored'
        for marker in (b'\x1b[?1000l',b'\x1b[?1006l',b'\x1b[?2004l',b'\x1b[?25h'):
            assert marker in transcript
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=5)
        os.close(master)
        os.close(slave)
print('Bundled PTY select/export/resize/quit/SIGTERM and terminal restoration passed')
