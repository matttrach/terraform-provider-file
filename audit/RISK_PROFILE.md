# Risk profile (DRAFT)

> DRAFT: every importance and usage number below is a starting estimate. Check them against JIRA
> tickets and the product manager, then remove this line.

The local review orchestrator (`make local-review`) gives this file to the impact rater for every
confirmed finding. The rater uses it to estimate the percent of provider users a defect affects
and whether those users are important. Keep it under 8000 characters; anything after that is cut.

## Product

`rancher/file` is a Terraform provider that manages files on the machine running Terraform. Most
users write one or more generated files (configs, keys, kubeconfigs, inventories) as part of a
larger Rancher or infrastructure module. A defect usually reaches users through a module, not
through configuration they wrote by hand.

## Resources and data sources

Usage is the estimated percent of provider users whose configurations use the entry point. The
numbers overlap: one configuration can use several entry points.

| Entry point                      | Importance | Usage | Why                                                                                          |
| -------------------------------- | ---------- | ----- | -------------------------------------------------------------------------------------------- |
| file_local                       | HIGH       | ~90%  | The core resource. Almost every user writes at least one file with it.                       |
| file_local (protected, HMAC id)  | HIGH       | ~15%  | Few users, but they protect secrets. Failures can expose or lose sensitive content.          |
| file_local_directory             | MED        | ~30%  | Manages a whole directory. Every file inside is temporary or owned by Terraform (by design). |
| file_local_snapshot              | MED        | ~20%  | Keeps a copy of a file's contents across runs, usually to survive file changes or deletions. |
| file_local_snapshot (compressed) | MED        | ~10%  | Snapshots stored compressed.                                                                 |
| data.file_local                  | MED        | ~25%  | Reads a file into the configuration.                                                         |
| data.file_local_directory        | LOW        | ~10%  | Lists or reads a directory.                                                                  |
| data.file_local_snapshot         | LOW        | ~10%  | Reads a stored snapshot.                                                                     |
| Import by id or path             | LOW        | ~5%   | Used once, when adopting existing files.                                                     |
| Shared code (provider, utils)    | HIGH       | 100%  | Code every resource runs (provider setup, path and permission handling, hashing).            |

## User stories

These are the product map use cases (Gherkin rules in `features/users/`, plus the large
`linux-release` workflow in `product-map/map.json`), with their importance to the product.

| User story            | Importance | What the user does                                                                   |
| --------------------- | ---------- | ------------------------------------------------------------------------------------ |
| config-file           | HIGH       | Ensures a config file exists on a server with the given contents and permissions.    |
| relay-server-info     | HIGH       | Writes server details (address, user) from other infrastructure to a local file.     |
| import                | LOW        | Adopts an existing file into state by id or path.                                    |
| restore-from-snapshot | MED        | Stores file contents in state and restores the file when it changes or goes missing. |
| refresh-on-demand     | MED        | Takes a new snapshot only when a trigger changes.                                    |
| compressed-snapshots  | LOW        | Same as restore-from-snapshot, stored compressed.                                    |
| several-versions      | LOW        | Keeps several snapshots of one file in one configuration.                            |
| key-required          | HIGH       | Changes a protected file; the HMAC key comes from config or TF_FILE_HMAC_SECRET_KEY. |
| keyless-unchanged     | HIGH       | Plans and applies without the key while the protected file does not change.          |
| directory-tree        | MED        | Manages a directory and its nested files.                                            |
| directory-record      | MED        | Records a directory's files and permissions.                                         |
| linux-release         | HIGH       | Uses the released Linux binary from the Terraform registry.                          |

## Important users

Mark `important_users` true when a defect reaches any of these groups:

- **Downstream Rancher Terraform modules** (for example the relay-server-info pattern: writing
  infrastructure outputs to a local file for later steps). A break here reaches many end users at
  once and blocks provisioning pipelines.
- **Protected file users.** They store secrets; any defect that leaks, corrupts or silently
  rewrites protected content matters regardless of how few users there are.
- **Users upgrading with existing state.** A defect that breaks existing resources on upgrade
  (state migration, changed ids, unexpected replacement) hits users who did nothing wrong.

Users of tooling only (CI, scripts, docs, tests in this repository) are not provider users. A defect
there affects maintainers, not the product.

## Expected behavior (not defects)

- Destroying or recreating `file_local_directory` removes the files in that directory.
- Plans and applies that change a protected file fail without the HMAC key. Plans and applies that
  do not change it succeed without the key (least privilege).
- Only a key the person running Terraform supplies (the argument or `TF_FILE_HMAC_SECRET_KEY`)
  authorizes a change; the key saved in state never does. Terraform sends no configuration on
  destroy, so destroying or replacing a protected file needs the key in `TF_FILE_HMAC_SECRET_KEY`.

## Thresholds

| Impact | When                                                     |
| ------ | -------------------------------------------------------- |
| HIGH   | More than 50% of users, or any important users affected. |
| MED    | More than 10% of users.                                  |
| LOW    | 10% of users or fewer, and no important users.           |

## Outcomes

- All three ratings HIGH (degree, risk, impact): blocker. Do not merge until fixed.
- All three LOW: backlog. Address it, but do not block.
- Impact of 10% of users or fewer and risk not HIGH: not worked automatically.
- Anything else: fixed in score order while budget remains; the rest needs human review.
