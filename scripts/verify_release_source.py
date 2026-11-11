#!/usr/bin/env python3
"""Verify published ERP source bytes without reading runtime data or credentials."""
import argparse
import hashlib
import json
from pathlib import Path
import sys


DEFAULT_ROOTS = [
    'docker-compose.yml', 'package.json', 'package-lock.json', '.gitattributes',
    '.gitignore', '.prettierignore', '.prettierrc', 'eslint.config.mjs', 'README.md',
    'backend', 'frontend', 'mobile', 'scripts',
]
RUNTIME_DIRECTORIES = {'.git', 'node_modules', 'dist', 'coverage', 'logs', 'backups', 'uploads'}


def runtime_environment(name):
    return (name == '.env' or name.startswith('.env.')) and not name.endswith('.example')


def source_order(value):
    # JavaScript's Array.sort (used by releaseSnapshot.js) compares UTF-16 units.
    return value.encode('utf-16-be')


def release_roots(value):
    roots = json.loads(value) if value else DEFAULT_ROOTS
    if not isinstance(roots, list) or not roots or not all(isinstance(root, str) for root in roots) or len(roots) != len(set(roots)):
        raise ValueError('Release roots must be a nonempty, unique JSON array')
    for root in roots:
        if not isinstance(root, str) or not root or root.startswith('/') or '\\' in root or ':' in root:
            raise ValueError('Invalid release root')
        if any(part in ('', '.', '..') for part in root.split('/')):
            raise ValueError('Release roots must stay inside the release directory')
    return roots


def selected_roots(roots, scope):
    if scope == 'all':
        return roots
    # The legacy frontend-only deployment leaves backend and mobile untouched.
    return [root for root in roots if root not in ('backend', 'mobile')]


def collect(directory, roots, allow_runtime):
    base = Path(directory).absolute()
    if base.is_symlink() or not base.is_dir():
        raise ValueError('Release directory must be a real directory')
    files = {}
    directories = []

    def visit(relative):
        absolute = base / relative
        name = absolute.name
        if allow_runtime and (runtime_environment(name) or
                              (name in RUNTIME_DIRECTORIES and (absolute.is_dir() or absolute.is_symlink()))):
            return
        if absolute.is_symlink():
            raise ValueError('Release source contains a symlink: ' + relative)
        if absolute.is_dir():
            if name in RUNTIME_DIRECTORIES:
                raise ValueError('Archive contains a runtime directory: ' + relative)
            directories.append(relative)
            for child in sorted(absolute.iterdir(), key=lambda item: source_order(item.name)):
                visit(relative + '/' + child.name)
        elif absolute.is_file():
            if runtime_environment(name):
                raise ValueError('Archive contains runtime environment data: ' + relative)
            digest = hashlib.sha256()
            with absolute.open('rb') as source:
                for chunk in iter(lambda: source.read(1024 * 1024), b''):
                    digest.update(chunk)
            files[relative] = digest.hexdigest()
        else:
            raise ValueError('Missing or unsupported release source: ' + relative)

    for root in roots:
        visit(root)
    return files, directories


def fingerprint(files):
    digest = hashlib.sha256()
    for relative in sorted(files, key=source_order):
        digest.update((relative + '\0' + files[relative] + '\n').encode('utf-8'))
    return digest.hexdigest()


def in_roots(relative, roots):
    return any(relative == root or relative.startswith(root + '/') for root in roots)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', help='Immutable extracted archive to verify first')
    parser.add_argument('--target', help='Deployed directory; runtime files are excluded')
    parser.add_argument('--expected-hash')
    parser.add_argument('--expected-files', type=int)
    parser.add_argument('--roots-json')
    parser.add_argument('--scope', choices=['all', 'frontend'], default='all')
    parser.add_argument('--list-files0', action='store_true', help='Emit selected source paths for a private rollback backup')
    args = parser.parse_args(argv)
    roots = release_roots(args.roots_json)
    selected = selected_roots(roots, args.scope)

    if args.list_files0:
        if not args.target or args.source or args.expected_hash or args.expected_files is not None:
            parser.error('--list-files0 requires only --target and optional scope/roots')
        files, directories = collect(args.target, selected, allow_runtime=True)
        for relative in sorted([*directories, *files], key=source_order):
            sys.stdout.buffer.write(relative.encode('utf-8') + b'\0')
        return 0

    if not args.expected_hash or len(args.expected_hash) != 64 or any(c not in '0123456789abcdef' for c in args.expected_hash):
        parser.error('--expected-hash must be a SHA-256 digest')
    if not args.source and not args.target:
        parser.error('--source or --target is required')
    if not args.source and args.scope != 'all':
        parser.error('A target-only fingerprint requires --scope all')

    expected, _ = collect(args.source or args.target, roots, allow_runtime=not bool(args.source))
    actual_hash = fingerprint(expected)
    if actual_hash != args.expected_hash:
        raise ValueError('Source fingerprint mismatch: expected ' + args.expected_hash + ', found ' + actual_hash)
    if args.expected_files is not None and len(expected) != args.expected_files:
        raise ValueError('Source file count mismatch')
    verified_files = len(expected)
    selected_hash = actual_hash
    if args.source and args.target:
        wanted = {name: digest for name, digest in expected.items() if in_roots(name, selected)}
        deployed, _ = collect(args.target, selected, allow_runtime=True)
        missing = sorted(set(wanted) - set(deployed), key=source_order)
        extra = sorted(set(deployed) - set(wanted), key=source_order)
        changed = sorted((name for name in set(wanted) & set(deployed) if wanted[name] != deployed[name]), key=source_order)
        if missing or extra or changed:
            raise ValueError('Deployed source differs from archive: ' + json.dumps(
                {'missing': missing[:50], 'extra': extra[:50], 'changed': changed[:50]}, ensure_ascii=False))
        verified_files = len(wanted)
        selected_hash = fingerprint(deployed)
    print(json.dumps({'success': True, 'sourceHash': actual_hash, 'fileCount': len(expected),
                      'scope': args.scope, 'verifiedFiles': verified_files,
                      'selectedSourceHash': selected_hash, 'targetVerified': bool(args.target)}))
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
