# CI runners: where the checks run, and what a private repository pays for them

In a public repository GitHub's runners are free. In a private one they are billed by the
minute, and the checks this repository runs today would not fit a small budget. Two
repository variables move them off that bill. With neither set, nothing differs from
before, so a public repository leaves both alone.

## What the checks would cost

Measured from this repository's run history, 25 November to 25 December 2026, at GitHub's
list prices of 25 December 2026 for a private repository: Linux $0.006 a minute, Windows
$0.010, macOS $0.062. The Free plan includes $12 a month.

| What ran                                           | Minutes in 30 days                         | At those prices |
| -------------------------------------------------- | ------------------------------------------ | --------------- |
| `verify.yml`                                       | 4,826 Linux, 11,019 Windows, 11,087 macOS  | $827            |
| `cloud-check.yml` (three days, from 23 December)   | 22,215 Linux, 750 Windows, 30 macOS        | $143            |
| The nine releases, on `main` and `release/*`       | 1,102 Linux, 212 Windows, 590 macOS        | $45             |
| `production-heartbeat.yml`                         | 171 Linux                                  | $1              |
| Everything, with the one-off workflows of branches | 33,219 Linux, 12,938 Windows, 13,637 macOS | $1,174          |

One clean release is about $5.50, and $4.40 of it is the macOS update qualification with
its fixture builds. One clean pass of `verify.yml` is about $5.80, and $4.40 of it is the
two macOS test jobs. The cloud check alone kept about five Linux runners busy round the
clock.

## The two variables

Set them under Settings → Secrets and variables → Actions → Variables.

**`SOTY_LINUX_RUNNER`** is the label of the repository's own Linux runner, for example
`soty-linux`. The Linux jobs of `verify.yml` and `cloud-check.yml` go there; without it
they stay on `ubuntu-latest`. GitHub does not bill a minute that runs on a machine of
yours. It announced a charge of $0.002 a minute for such runners in December 2025 and
postponed it with no date, so read its billing page before counting on this.

**`SOTY_MAC_WINDOWS_CHECKS`**, set to `by-label`, keeps the Mac and Windows jobs of
`verify.yml` for the pull requests that ask for them:

- the label `verify-windows` runs `test-windows` and `build`;
- the label `verify-mac` runs `test-macos`, `build` and `coverage-macos`.

Adding a label starts a run at once. A push to `main` then runs the Linux jobs only. With
any other value the jobs run as before, on every pull request and on `main`.

The release and qualification workflows read neither variable: a release stays on
GitHub's runners, and its Linux half is about 40 minutes.

## One rule before anything else

**Never register a runner of your own with a public repository.** A pull request from a
fork runs its code on that machine. The runner belongs to a private repository, and
`SOTY_LINUX_RUNNER` is set there and nowhere else.

## What the Linux jobs expect of the machine

They were written against GitHub's `ubuntu-latest` image, and they use four things it
gives:

- `sudo` without a password: the jobs install `libarchive-tools` with `apt-get`, link
  `ffmpeg` into `/usr/local/bin`, and Playwright installs its browser's libraries;
- Homebrew at `/home/linuxbrew/.linuxbrew`, which the jobs call by that path for the
  `ffmpeg` the Macs use;
- Docker, for the local Supabase database of the `e2e` job;
- `git`, `curl`, `tar`, `unzip` and `zstd`, which the checkout, Node and cache actions use.

On a fresh Ubuntu 24.04 server, as `root`:

```bash
adduser --disabled-password --gecos '' runner
echo 'runner ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/runner
apt-get update
apt-get install -y build-essential curl git unzip zstd libarchive-tools
curl -fsSL https://get.docker.com | sh
usermod -aG docker runner
```

Then as `runner`:

```bash
NONINTERACTIVE=1 /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
/home/linuxbrew/.linuxbrew/bin/brew install ffmpeg
```

Then register the runner. Settings → Actions → Runners → New self-hosted runner → Linux
x64 shows the commands with a fresh token; run them as `runner`, give `config.sh` the
label with `--labels soty-linux`, and install it as a service with `sudo ./svc.sh install
runner` and `sudo ./svc.sh start`. The token is the owner's to paste: it is never written
into this repository, a script or a chat.

One runner process takes one job at a time, so the nine Linux jobs of one `verify.yml` run
wait in line on it. A second process on the same machine halves the wait, but two suites
then share one `ffmpeg` link and one set of ports: prove the suite green with one process
first.

## The order, for a private repository

1. Merge this change. Nothing moves until a variable is set.
2. Set `SOTY_MAC_WINDOWS_CHECKS` to `by-label`. From here a pull request runs its Mac and
   Windows jobs only with a label.
3. Prepare the server, register the runner, and set `SOTY_LINUX_RUNNER` to its label.
4. In the account's billing settings, give Actions a budget with "stop usage when budget
   limit is reached", so that a forgotten label cannot spend more than the budget.
5. Shorten what the release workflows keep: the Windows installer artifacts stay 90 days
   today, about 19 GB, which a private repository pays about $5 a month for.

For scale, at the prices above: a run with `verify-windows` is about $1, a run with
`verify-mac` about $6.60 with its coverage job, and the macOS update qualification of a
release about $4.40. What a release must pass is the runbook's to say
(`docs/PRODUCTION.md`); this page only says what each part costs.

## What is not proven

This was written on 26 December 2026 from the workflow files and the run history, on no
machine of our own. The server commands above have not been run, and no job of this
repository has yet run on a runner of its own. The first green `verify.yml` run there is
the proof; correct this page with what it took.
