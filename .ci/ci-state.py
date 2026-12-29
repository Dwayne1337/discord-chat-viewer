#!/usr/bin/env python3
"""Run in an isolated persistent checkout on a policy-selected Docker volume.

Only tracked source and fresh Git metadata are synchronized from Woodpecker's
authenticated checkout. Unchanged files keep their timestamps; build outputs,
compiler state, SDK state and dependency stores remain on NVMe.
"""
import argparse
import filecmp
import fcntl
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import time
from urllib.parse import urlsplit, urlunsplit


def relative(value):
    path = Path(value)
    if path.is_absolute() or not path.parts or '..' in path.parts:
        raise ValueError('invalid relative path')
    return path


def safe_target(root, value):
    path = root / relative(value)
    # A previous build may have left a symlink where a source directory belongs.
    for parent in reversed(path.parents):
        if parent == root or root in parent.parents:
            if parent.is_symlink():
                parent.unlink()
            parent.mkdir(exist_ok=True)
    return path


def remove(path):
    if path.is_symlink() or path.is_file():
        path.unlink()
    elif path.exists():
        shutil.rmtree(path)


def synchronize(source, workspace, state):
    manifest = subprocess.check_output(
        ['git', '-C', str(source), 'ls-files', '--cached', '--recurse-submodules', '-z'])
    names = {p.decode() for p in manifest.split(b'\0') if p}
    record = state / 'tracked.json'
    previous = set(json.loads(record.read_text())) if record.exists() else set()
    for name in previous - names:
        target = safe_target(workspace, name)
        remove(target)
    metadata = {Path('.git')}
    copied = 0
    for name in sorted(names):
        original = source / relative(name)
        target = safe_target(workspace, name)
        # A gitlink is not a regular file. Its recursive files are listed above.
        if not original.is_symlink() and original.is_dir():
            continue
        for parent in Path(name).parents:
            if (source / parent / '.git').is_file():
                metadata.add(parent / '.git')
        if original.is_symlink():
            link = os.readlink(original)
            if target.is_symlink() and os.readlink(target) == link:
                continue
            remove(target)
            target.symlink_to(link)
        else:
            if target.is_file() and not target.is_symlink() and filecmp.cmp(original, target, shallow=False):
                # Executable bits can change independently of content.
                mode = original.stat().st_mode & 0o777
                if target.stat().st_mode & 0o777 != mode:
                    target.chmod(mode)
                continue
            remove(target)
            shutil.copy2(original, target)
        copied += 1
    for name in metadata:
        original = source / name
        target = safe_target(workspace, str(name))
        remove(target)
        if original.is_dir():
            shutil.copytree(original, target, symlinks=True)
        else:
            shutil.copy2(original, target)
    # Do not keep checkout authentication in persistent Git metadata.
    configs = [workspace / '.git/config']
    modules = workspace / '.git/modules'
    if modules.exists():
        configs.extend(modules.rglob('config'))
    for config in configs:
        if not config.is_file():
            continue
        values = subprocess.run(['git', 'config', '--file', str(config), '--get-regexp',
                                 r'^(remote\..*\.(url|pushurl)|http\..*extraheader|credential\..*)$'],
                                capture_output=True, text=True, check=False)
        for entry in values.stdout.splitlines():
            key, _, value = entry.partition(' ')
            if key.startswith('remote.'):
                url = urlsplit(value)
                if url.scheme in ('http', 'https') and '@' in url.netloc:
                    clean = urlunsplit(url._replace(netloc=url.netloc.rsplit('@', 1)[1]))
                    subprocess.run(['git', 'config', '--file', str(config), '--replace-all', key, clean], check=True)
            else:
                subprocess.run(['git', 'config', '--file', str(config), '--unset-all', key], check=False)
    # The copied index still contains the original checkout's inode/ctime
    # cache. JGit can report that as dirty even when native Git sees identical
    # content. Refresh each submodule and the root without touching source mtimes.
    for gitfile in sorted(metadata, key=lambda path: -len(path.parts)):
        result = subprocess.run(['git', '-C', str(workspace / gitfile.parent),
                                 'update-index', '--refresh'], capture_output=True)
        # Status 1 means actual tracked edits, which must remain dirty. Fatal
        # metadata/I/O failures still fail the run rather than hiding them.
        if result.returncode not in (0, 1):
            raise subprocess.CalledProcessError(result.returncode, result.args,
                                                result.stdout, result.stderr)
    record.write_text(json.dumps(sorted(names)))
    return copied, len(names)


def clean_state(state, explicit, environment):
    if not explicit and environment.get('CI_CLEAN_BUILD') != 'true':
        return
    marker = state / '.clean-pipeline'
    identity = None
    if not explicit and environment.get('CI_PIPELINE_NUMBER'):
        identity = json.dumps([environment.get(key, '') for key in
                               ('CI_PIPELINE_NUMBER', 'CI_PIPELINE_CREATED', 'CI_PIPELINE_STARTED')])
        if marker.is_file() and marker.read_text() == identity:
            return
    for name in ['workspace', 'home', 'tracked.json']:
        remove(state / name)
    if identity is not None:
        marker.write_text(identity)
    else:
        remove(marker)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--export', dest='exports', action='append', default=[])
    parser.add_argument('--clean', action='store_true')
    parser.add_argument('--variant', default='')
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ['--'] else args.command
    if not command:
        parser.error('command required after --')
    state = Path('/ci-state')
    if not state.is_mount():
        raise SystemExit('ci-state requires its policy-selected persistent volume')
    volume = state
    if args.variant:
        if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,63}', args.variant):
            parser.error('invalid workspace variant')
        state = volume / 'variants' / args.variant
        state.mkdir(parents=True, exist_ok=True)
    source = Path.cwd().resolve()
    started = time.monotonic()
    with (state / '.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        print(f'CI_STATE lock_wait_seconds={time.monotonic()-started:.3f}', flush=True)
        # A clean pipeline clears a shared workflow only once, preserving
        # artifacts passed between its later sequential steps.
        clean_state(state, args.clean, os.environ)
        workspace = state / 'workspace'
        workspace.mkdir(exist_ok=True)
        home = state / 'home'
        home.mkdir(exist_ok=True)
        reused = (state / 'tracked.json').exists()
        changed, total = synchronize(source, workspace, state)
        (volume / '.last-used').touch()
        # Cache APT payloads for matrix-specific packages that cannot share a
        # single prepared filesystem. Docker's cleanup hook targets /var/cache,
        # so the explicit archive directory on the volume survives.
        apt = home / '.cache/apt/archives'
        (apt / 'partial').mkdir(parents=True, exist_ok=True)
        apt_config = home / '.cache/apt/config'
        apt_config.write_text('Dir::Cache::archives "' + str(apt) + '";\n')
        environment = dict(os.environ, APT_CONFIG=str(apt_config), HOME=str(home), CI_WORKSPACE=str(workspace),
                           CI_PERSISTENT_STATE=str(state),
                           GRADLE_USER_HOME=str(home / '.gradle'),
                           PUB_CACHE=str(home / '.pub-cache'),
                           BUN_INSTALL_CACHE_DIR=str(home / '.bun/install/cache'),
                           XDG_CACHE_HOME=str(home / '.cache'),
                           DOTNET_CLI_HOME=str(home / '.dotnet'),
                           npm_config_cache=str(home / '.npm'),
                           PIP_CACHE_DIR=str(home / '.cache/pip'),
                           UV_CACHE_DIR=str(home / '.cache/uv'),
                           NUGET_PACKAGES=str(home / '.nuget/packages'),
                           CCACHE_DIR=str(home / '.cache/ccache'),
                           GOCACHE=str(home / '.cache/go-build'),
                           GOMODCACHE=str(home / 'go/pkg/mod'))
        print(f'CI_STATE reused={str(reused).lower()} source_updated={changed}/{total} setup_seconds={time.monotonic()-started:.3f}', flush=True)
        build_started = time.monotonic()
        result = subprocess.call(command, cwd=workspace, env=environment)
        print(f'CI_STATE command_seconds={time.monotonic()-build_started:.3f} exit={result}', flush=True)
        for name in args.exports:
            original = workspace / relative(name)
            if original.exists():
                target = safe_target(source, name)
                remove(target)
                if original.is_dir():
                    shutil.copytree(original, target, symlinks=True)
                else:
                    shutil.copy2(original, target)
        (volume / '.last-used').touch()
        return result if result >= 0 else 128-result


if __name__ == '__main__':
    raise SystemExit(main())
