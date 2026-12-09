# Demo on a single VM

The whole stack on one VM with Docker Compose. Sized for an AWS EC2 t4g.small (2 vCPUs and 2 GB, arm64) on the
AWS Free plan, with 2 GB of swap and the observability profile off; the stack then uses about 1 GB. With Prometheus,
Tempo and Grafana it uses about 1.5 GB and needs a host with 3 GB or more. It runs on any arm64 or amd64 host.

```
 Browser ──HTTPS──▶ Caddy (web app, /api proxy, certificate) ──▶ app ──▶ Postgres, Redis, MongoDB, Kafka
                                                                   ├──▶ KMS emulator (master key from a seed file)
                                                                   ├──▶ file store (KYC documents, S3 API)
                                                                   ├──▶ Gmail over SMTP (codes and alerts, capped per day)
                                                                   └──▶ stub authorizer and notifier
 nightly: reset.sh wipes the data stores; the app seeds the demo contacts again
```

Only ports 80 and 443 are published. Grafana listens on the VM's loopback address and is reached through an SSH
tunnel. Apart from email, which goes out through a Gmail account kept for the demo, nothing runs outside the VM: KYC
documents stay on its disk, in a file store that Caddy exposes only for presigned download links.

| Memory limit | Service |
|---|---|
| 1 GB | app (heap 75% of it) |
| 768 MB | Kafka (heap 384 MB) |
| 512 MB | MongoDB (cache 256 MB) |
| 384 MB each | Postgres, Prometheus, Tempo, Grafana |
| 128 MB or less | Redis, Caddy, KMS emulator, file store, stub |

## One-time setup

**VM.** An EC2 t4g.small with Ubuntu Server 24.04 LTS (64-bit Arm) and a 20 GB gp3 root volume. Its security
group allows TCP 80 and 443 from anywhere, and TCP 22 from anywhere too: GitHub's runners have no fixed addresses,
so the *Deploy demo* workflow needs 22 open, and the deploy key can only run `deploy.sh`. Attach an Elastic IP so
the address, and the DNS name pointing at it, survive a stop and start. With 2 GB of memory the stack needs swap:

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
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

On a 2 GB instance, leave `COMPOSE_PROFILES` empty and set `TRACING_ENABLED=false` in `.env`.

**Email.** Confirmation codes, password resets and sign-in alerts go out through a Gmail account created only for the
demo, never a personal one. Turn on 2-Step Verification in that account, create an app password at
https://myaccount.google.com/apppasswords, and put the address and the 16 letters (without spaces) in
`SMTP_USERNAME` and `SMTP_PASSWORD`. Changing the account's password revokes its app passwords, so a new one is needed
after that. Emails are sent from the account's own address, since Gmail rewrites any other sender.

`MAIL_DAILY_LIMIT` (100 by default) caps the emails the app sends per UTC day, counted in Redis. Once it is spent,
sign-up, code resends and password resets answer that today's emails are used up instead of leaving the visitor
waiting for a code, and the sign-up page points to the demo account; sign-in alerts are skipped. The nightly reset
clears the count as well, so up to twice the limit can go out within 24 hours; keep that below Gmail's own limit of
about 500 a day.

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

## Dashboards

With the observability profile on:

```bash
ssh -L 3000:127.0.0.1:3000 <you>@<host>
```

Then http://localhost:3000 (Grafana, `admin` and `GRAFANA_ADMIN_PASSWORD`).

## Free plan limits

- The AWS Free plan never charges. It ends six months after sign-up or when the credits run out, whichever comes
  first; the account is then closed, and its resources are deleted 90 days later unless it is upgraded to the Paid
  plan. Upgrading is what would start charges.
- The Free plan offers only instance types marked *Free tier eligible*, t4g.small and c7i-flex.large among them;
  `aws ec2 describe-instance-types --filters Name=free-tier-eligible,Values=true` lists the current ones.
- Credits are spent by the hour on the instance, its public IPv4 address and its volume, whether the demo is busy or
  not. The sign-up credits cover a t4g.small for the plan's six months; a c7i-flex.large (2 vCPUs and 4 GB, amd64)
  spends them about four times as fast.
- A zero-spend budget in Billing and Cost Management sends an email as soon as anything is charged.
