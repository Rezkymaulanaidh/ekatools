# Windows via WSL

Windows native is **not** supported: ekatools uses POSIX paths, bash scripts,
file modes (`0600`), and Linux/macOS keychain and process tools. On Windows,
run ekatools inside WSL 2 with a Linux distribution (Ubuntu is the tested
path). The standalone binary is the Linux x64 or arm64 build, installed with
`install.sh` inside WSL.

## Supported workflow

1. Install WSL 2 and Ubuntu from an elevated PowerShell:

   ```powershell
   wsl --install -d Ubuntu
   ```

2. Inside the Ubuntu shell, install the usual prerequisites (`curl`, `git`,
   and optionally Bun if you build from source):

   ```bash
   sudo apt-get update
   sudo apt-get install -y curl git ca-certificates
   curl -fsSL https://raw.githubusercontent.com/Rezkymaulanaidh/ekatools/main/install.sh | bash -s -- --channel pre-release
   export PATH="$HOME/.local/bin:$PATH"
   eka --version
   ```

3. Keep projects on the Linux filesystem, for example `~/projects/my-app`,
   not under `/mnt/c/...`. Linux paths give reliable `chmod 0600` permissions,
   fast file watching, and working git worktrees and SQLite locking.

4. Run the CLI and studio from WSL:

   ```bash
   cd ~/projects/my-app
   eka init --name my-app
   eka doctor
   eka open
   ```

   WSL 2 forwards loopback ports, so the printed `http://127.0.0.1:4321` URL
   opens in your Windows browser. If you use private-LAN mode
   (`eka open --host lan`), allow the WSL/Windows firewall prompt on the
   trusted network and open the exact printed URL.

## Notes and limitations

- **Paths:** use Linux paths and `/home/<user>` inside WSL. Project tools that
  expect Windows paths or `.exe` binaries are not translated; git, Bun, Node,
  agents, and deploy CLIs must be installed inside WSL.
- **OS keychain:** WSL usually has no desktop Secret Service session. Provider
  keys fall back to `.ekatools/.env.local` with mode `0600`, and `eka doctor`
  reports the storage source. If `secret-tool` and a keyring are available via
  D-Bus, the keychain path is used. You can also run `eka config set-key` and
  follow the reported fallback reason.
- **Docker sandbox:** Docker Desktop's WSL integration or Docker Engine inside
  WSL is required for `sandbox.mode: "docker"`; otherwise `eka doctor` and
  sandbox preflight report `SANDBOX_UNAVAILABLE`.
- **File permissions:** projects accessed through `/mnt/c` may show wrong
  `0600` modes or slow file watching, and git worktrees can behave
  inconsistently. Move the project into the WSL filesystem.
- **Installer and upgrades:** `install.sh` and `eka upgrade` use the Linux
  binary inside WSL; Windows `.exe` builds are not provided. `eka upgrade`
  delegates to the same installer on the selected channel.
- **Diagnostics:** `eka diagnostics` writes a local redacted bundle using WSL
  paths (home shortened to `~`); review it before attaching to an issue.
