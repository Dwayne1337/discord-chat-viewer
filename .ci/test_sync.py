"""Exercise the persistent checkout with a disposable tracked directory link."""
import runpy
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

synchronize = runpy.run_path(str(Path(__file__).with_name('ci-state.py')))['synchronize']
with TemporaryDirectory() as directory:
    root = Path(directory)
    source, workspace = root / 'source', root / 'workspace'
    subprocess.run(['git', 'init', '-q', source], check=True)
    workspace.mkdir()
    for name in ('first', 'second'):
        (source / name).mkdir()
        (source / name / 'data').write_text(name)
        link = source / 'current'
        link.unlink(missing_ok=True)
        link.symlink_to(name)
        subprocess.run(['git', '-C', source, 'add', '.'], check=True)
        synchronize(source, workspace, root)
        if (workspace / 'current').readlink() != Path(name):
            raise AssertionError('stale link after checkout refresh')
