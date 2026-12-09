# Demo on a single VM

The whole stack on one VM with Docker Compose. Sized for an Oracle Cloud Always Free Ampere A1 instance with
2 OCPUs and 6 GB; the stack uses about 1.5 GB, so it runs on any arm64 or amd64 host with 3 GB or more.

```
 Browser ──HTTPS──▶ Caddy (web app, /api proxy, certificate) ──▶ app ──▶ Postgres, Redis, MongoDB, Kafka
                                                                   ├──▶ KMS emulator (master key from a seed file)
                                                                   ├──▶ file store (KYC documents, S3 API)
                                                                   └──▶ stub authorizer and notifier
 nightly: reset.sh wipes the data stores; the app seeds the demo contacts again
```

Only ports 80 and 443 are published. Mailpit and Grafana listen on the VM's loopback address and are reached through
an SSH tunnel. Nothing runs outside the VM: KYC documents stay on its disk, in a file store that Caddy exposes only
for presigned download links.

| Memory limit | Service |
|---|---|
| 1 GB | app (heap 75% of it) |
| 768 MB | Kafka (heap 384 MB) |
| 512 MB | MongoDB (cache 256 MB) |
| 384 MB each | Postgres, Prometheus, Tempo, Grafana |
| 128 MB or less | Redis, Caddy, Mailpit, KMS emulator, file store, stub |

## One-time setup

**VM.** Ubuntu 24.04 (aarch64 for A1), boot volume of 100 GB. In the subnet's security list, allow TCP 80 and 443
from anywhere and TCP 22 from where you deploy (GitHub's runners have no fixed addresses, so the *Deploy demo*
workflow needs 22 open; the deploy key can only run `deploy.sh`). Oracle's Ubuntu images also reject new
connections in iptables except on port 22:

```bash
sudo iptables -L INPUT --line-numbers        # note the number of the REJECT rule
sudo iptables -I INPUT <that number> -p tcp -m multiport --dports 80,443 -m state --state NEW -j ACCEPT
sudo netfilter-persistent save
```

**Packages and user.**

```bash
sudo apt update && sudo apt install -y docker.io docker-compose-v2 git
sudo useradd --system --create-home --home-dir /opt/paywallet --shell /bin/bash --groups docker deploy
sudo -u deploy git clone https://github.com/dedezza1D/paywallet.git /opt/paywallet/repo
```

**Secrets**, generated on the VM, each file `chmod 600` and owned by `deploy`. Keep a copy of both in a password
manager: the KMS seed is the only way to read the encrypted fields in the database.

- `/opt/paywallet/.env` from `env.example`
- `/opt/paywallet/kms-seed.yaml` from `kms-seed.example.yaml` (its `KeyId` is also `KMS_KEY_ID` in `.env`)

**Domain.** Point the host name in `SITE_ADDRESS` at the VM's public address (for a DuckDNS name, on duckdns.org).
Caddy gets and renews the certificate on its own.

**Deploy key.** Generate an ed25519 key pair on your machine and add the public key to
`/opt/paywallet/.ssh/authorized_keys` as:

```
command="/opt/paywallet/repo/deploy/vm/deploy.sh",restrict ssh-ed25519 AAAA... deploy-demo
```

Repository secrets for the workflow: `DEMO_SSH_KEY` (the private key), `DEMO_SSH_TARGET` (`deploy@<host>`) and
`DEMO_SSH_KNOWN_HOSTS` (`ssh-keyscan <host>`). Repository variable for the uptime check: `DEMO_URL`
(`https://<host>`).

**Nightly reset.** Anyone can open a throwaway account from the sign-in page (`DEMO_ENABLED`), so the data is wiped
every night at 04:00, KYC documents included, and the app seeds the demo contacts again on start. Nothing in the demo
outlives a day, which is why it has no backups. The script also replaces `JWT_PRIVATE_KEY` in `.env`: user ids start
over after a wipe, and a token signed with the old key would belong to whoever gets its id next. That key changing
every night is expected; the copy in the password manager is not needed for it.

```bash
sudo cp /opt/paywallet/repo/deploy/vm/systemd/paywallet-reset.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now paywallet-reset.timer
```

To wipe right away, `sudo systemctl start paywallet-reset.service`. The API is down for a minute or two while the
data stores start again.

## Deploying

After the *Container and chart* workflow publishes the images of a commit on `main`, run *Deploy demo* with the
first 12 characters of the commit, or on the VM:

```bash
sudo -u deploy /opt/paywallet/repo/deploy/vm/deploy.sh <commit>
```

The script checks that the commit is on `main`, checks it out (so the Compose file matches the images), pulls, and
waits until every service is healthy. The deployed commit is in `/opt/paywallet/deployed`.

## Inbox and dashboards

```bash
ssh -L 8025:127.0.0.1:8025 -L 3000:127.0.0.1:3000 <you>@<host>
```

Then http://localhost:8025 (Mailpit) and http://localhost:3000 (Grafana, `admin` and `GRAFANA_ADMIN_PASSWORD`).

## Free tier limits

- A quota policy in the root compartment keeps the tenancy within the Always Free compute and block storage
  allowance, so a paid shape or extra storage cannot be created by mistake:

  ```
  zero compute-core quotas in tenancy
  set compute-core quota standard-a1-core-count to 2 in tenancy
  zero compute-memory quotas in tenancy
  set compute-memory quota standard-a1-memory-count to 12 in tenancy
  set block-storage quota total-storage-gb to 200 in tenancy
  set block-storage quota backup-count to 5 in tenancy
  ```

  It covers compute and block storage only; the account itself is charged only after an upgrade to Pay As You Go.
- Oracle may reclaim an Always Free instance that stays below 20% of CPU (95th percentile), network and memory for
  seven days; with 6 GB this stack keeps memory use above that, on 12 GB it would stay below. An account nobody
  signs in to for 30 days may be considered abandoned.
- Create the instance within the Always Free allowance (2 OCPUs and 12 GB in total), even during the trial: larger
  A1 instances are disabled when the trial ends.
- "Out of host capacity" means no free A1 capacity in the home region at the moment; try again later.
