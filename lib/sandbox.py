#!/usr/bin/env python3
"""Landlock sandbox launcher for ZVXAY Panel bots/console commands.

Usage: sandbox.py --bot-dir DIR --allow-file FILE ... -- command [args...]

The child can read/write only its own bot folder. System folders needed
to run python/node/pip/npm are read+execute only. Everything else --
panel db.json (password hashes, session secret, API key), other users'
bot folders, panel source, /proc of other processes -- is denied by the
kernel, even if bot code or a console command tries ../../ paths,
symlinks, or absolute paths.

If Landlock is unavailable on the host kernel we FAIL CLOSED and
refuse to run: without the sandbox, user bot code (same OS user as
the panel) could read the panel database and other users' files, and
env scrubbing + console allowlist alone cannot stop that. An operator
who knowingly accepts that risk can set PANEL_ALLOW_UNSANDBOXED=1 on
the PANEL process (engine.js forwards only that one flag).
"""
import ctypes
import os
import resource
import sys

# Landlock syscall numbers are the same on x86_64/aarch64/riscv64.
SYS_CREATE_RULESET = 444
SYS_ADD_RULE = 445
SYS_RESTRICT_SELF = 446
LANDLOCK_CREATE_RULESET_VERSION = 1
LANDLOCK_RULE_PATH_BENEATH = 1

# FS access bits (include/uapi/linux/landlock.h)
EXECUTE = 1 << 0
WRITE_FILE = 1 << 1
READ_FILE = 1 << 2
READ_DIR = 1 << 3
REMOVE_DIR = 1 << 4
REMOVE_FILE = 1 << 5
MAKE_CHAR = 1 << 6
MAKE_DIR = 1 << 7
MAKE_REG = 1 << 8
MAKE_SOCK = 1 << 9
MAKE_FIFO = 1 << 10
MAKE_BLOCK = 1 << 11
MAKE_SYM = 1 << 12
REFER = 1 << 13       # ABI 2
TRUNCATE = 1 << 14    # ABI 3
IOCTL_DEV = 1 << 15   # ABI 5

READ_EXEC = EXECUTE | READ_FILE | READ_DIR


def handled_fs(abi):
    bits = (EXECUTE | WRITE_FILE | READ_FILE | READ_DIR | REMOVE_DIR |
            REMOVE_FILE | MAKE_CHAR | MAKE_DIR | MAKE_REG | MAKE_SOCK |
            MAKE_FIFO | MAKE_BLOCK | MAKE_SYM)
    if abi >= 2:
        bits |= REFER
    if abi >= 3:
        bits |= TRUNCATE
    if abi >= 5:
        bits |= IOCTL_DEV
    return bits


class RulesetAttr(ctypes.Structure):
    _fields_ = [("handled_access_fs", ctypes.c_uint64),
                ("handled_access_net", ctypes.c_uint64),
                ("scoped", ctypes.c_uint64)]


class PathBeneathAttr(ctypes.Structure):
    _fields_ = [("allowed_access", ctypes.c_uint64),
                ("parent_fd", ctypes.c_int32),
                ("_pad", ctypes.c_uint32)]


def main():
    argv = sys.argv[1:]
    bot_dir = None
    allow_files = []
    i = 0
    while i < len(argv):
        if argv[i] == "--bot-dir" and i + 1 < len(argv):
            bot_dir = argv[i + 1]
            i += 2
        elif argv[i] == "--allow-file" and i + 1 < len(argv):
            allow_files.append(argv[i + 1])
            i += 2
        elif argv[i] == "--":
            i += 1
            break
        else:
            break
    cmd = argv[i:]
    if not bot_dir or not cmd:
        print("[panel] sandbox: missing bot dir or command", file=sys.stderr)
        return 2
    bot_dir = os.path.realpath(bot_dir)

    libc = ctypes.CDLL(None, use_errno=True)
    allow_unsandboxed = os.environ.get("PANEL_ALLOW_UNSANDBOXED") == "1"

    def fail_closed(msg):
        print(msg, file=sys.stderr)
        if allow_unsandboxed:
            print("[panel] WARNING: PANEL_ALLOW_UNSANDBOXED=1 — running "
                  "WITHOUT filesystem sandbox (private panel data is "
                  "reachable from bot code)", file=sys.stderr)
            os.execvp(cmd[0], cmd)
            return 127
        print("[panel] ERROR: refusing to run without sandbox — "
              "panel private data would be reachable from bot code. "
              "Use a host kernel with Landlock enabled.",
              file=sys.stderr)
        return 126

    abi = libc.syscall(SYS_CREATE_RULESET, None, 0,
                       LANDLOCK_CREATE_RULESET_VERSION)
    if abi < 1:
        return fail_closed(
            "[panel] Landlock sandbox unavailable on this host kernel")

    attr = RulesetAttr()
    attr.handled_access_fs = handled_fs(abi)
    # handled_access_net stays 0: bots need outbound internet + may bind
    # their own port (e.g. Flask). Network is not filesystem-private.
    if abi >= 6:
        # Scope: cannot signal processes outside the sandbox (panel,
        # other bots) or use abstract unix sockets of outside processes.
        attr.scoped = 0b11  # ABSTRACT_UNIX_SOCKET | SIGNAL
        size = ctypes.sizeof(attr)
    elif abi >= 4:
        size = 16
    else:
        size = 8
    ruleset_fd = libc.syscall(SYS_CREATE_RULESET, ctypes.byref(attr),
                              size, 0)
    if ruleset_fd < 0:
        err = ctypes.get_errno()
        return fail_closed(
            f"[panel] landlock_create_ruleset failed errno={err}")

    def add_rule(path, access):
        try:
            fd = os.open(path, os.O_PATH | os.O_CLOEXEC)
        except OSError:
            return
        try:
            rule = PathBeneathAttr()
            rule.allowed_access = access & attr.handled_access_fs
            rule.parent_fd = fd
            libc.syscall(SYS_ADD_RULE, ruleset_fd,
                         LANDLOCK_RULE_PATH_BENEATH,
                         ctypes.byref(rule), 0)
        finally:
            os.close(fd)

    # Own bot folder: full access.
    add_rule(bot_dir, attr.handled_access_fs)
    # System runtime: read + execute only (python, node, npm, libs).
    # NOT /etc or /opt wholesale: /etc can hold provider config and
    # /opt can hold other software/data — only the specific runtime
    # files below are readable.
    for p in ("/usr", "/lib", "/lib64", "/bin", "/sbin"):
        add_rule(p, READ_EXEC)
    for p in ("/etc/ssl", "/etc/ca-certificates", "/etc/pki",
              "/etc/fonts", "/etc/mime.types",
              # Debian python sitecustomize symlink target; NOT
              # /etc/pip.conf or /etc/npmrc (may hold registry creds).
              "/etc/python3",
              *("/etc/python3.%d" % v for v in range(8, 16))):
        add_rule(p, READ_EXEC)
    for p in ("/etc/resolv.conf", "/etc/hosts", "/etc/nsswitch.conf",
              "/etc/passwd", "/etc/group", "/etc/localtime",
              "/etc/timezone", "/etc/os-release", "/etc/services",
              # pip's vendored distro module reads these for its
              # User-Agent; public version strings, no secrets.
              "/etc/debian_version", "/etc/lsb-release",
              "/etc/protocols"):
        add_rule(p, READ_FILE)
    # Specific device files bots legitimately need.
    for p in ("/dev/null", "/dev/zero", "/dev/full", "/dev/urandom",
              "/dev/random", "/dev/tty"):
        add_rule(p, READ_FILE | WRITE_FILE | IOCTL_DEV)
    add_rule("/dev/pts", READ_FILE | WRITE_FILE | READ_DIR | IOCTL_DEV)
    # Own /proc/self only (maps, status) + cpu/mem info some libs read.
    # Other processes' /proc (panel environ!) stays denied.
    add_rule("/proc/self", READ_FILE | READ_DIR)
    for p in ("/proc/cpuinfo", "/proc/meminfo", "/proc/uptime",
              "/proc/stat", "/proc/loadavg"):
        add_rule(p, READ_FILE)
    # Explicit extra files (bundled pip.pyz, node binary if outside /usr).
    for p in allow_files:
        add_rule(p, READ_FILE | EXECUTE)

    # No new privileges, then enforce.
    libc.prctl(38, 1, 0, 0, 0)  # PR_SET_NO_NEW_PRIVS
    if libc.syscall(SYS_RESTRICT_SELF, ruleset_fd, 0) != 0:
        err = ctypes.get_errno()
        return fail_closed(
            f"[panel] landlock_restrict_self failed errno={err}")
    os.close(ruleset_fd)
    # Resource guardrails: no core dumps (could contain memory), cap
    # single-file size so one bot cannot fill the whole disk, private
    # file creation mode.
    try:
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_FSIZE,
                           (1024 * 1024 * 1024, 1024 * 1024 * 1024))
    except (ValueError, OSError):
        pass
    os.umask(0o077)
    os.chdir(bot_dir)
    os.execvp(cmd[0], cmd)
    return 127


if __name__ == "__main__":
    sys.exit(main())
