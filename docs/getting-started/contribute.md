---
type: Guide
title: Contribute a contract
description: Prepare a data-only proposal and open a reviewed draft pull request.
status: stable
tags: [registry, contribute, harness-spi]
generated:
  by: "process:registry-guide"
  at: "2026-12-12T22:28:00Z"
stale_after: "2027-06-12T00:00:00Z"
---

# Contribute a contract

Start with [discovery](overview.md). Check whether the registry advertises a contribution policy and whether an existing contract could cover your use case.

```text
Scaffold → edit → lint + validate → preview → explicit approval
                                                ↓
Registry ← main workflow ← maintainer review ← draft PR
```

## Author a pair

```sh
node scripts/registry.mts init --mode develop --id @helms-ai/community-example@1 --out draft
node scripts/registry.mts validate --mode develop --dir draft
node scripts/registry.mts prepare --mode contribute --dir draft
```

Replace the sample operation and assertions in `contract.json` and `tck.json` with meaningful behavior and negative cases. Match the ID and version, use two-space JSON with a final newline, and keep each file within 250,000 bytes. For an existing contract, use `diff --mode develop --before prior --dir draft` with two local directories. Preserve previous revisions. A breaking change needs a new channel.

## Review and submit

Read both displayed files including every example, description and hint. Check that you can license the contents and that no credentials or private data will be shared. Verify the advertised repository, branch and proposed path. The hosted destination is [Helms-AI/harness-spi-community](https://github.com/Helms-AI/harness-spi-community) on main.

Only after approving this exact public disclosure, authenticate GitHub CLI and supply the digest from the preview.

```sh
node scripts/registry.mts submit --mode contribute --dir draft --approve "$REVIEWED_DIGEST"
node scripts/registry.mts status --mode contribute --number "$PR_NUMBER"
```

Submission creates or uses your public fork, adds a new branch and opens a draft PR. Only the contract and TCK become file changes. Complete the checklist and request review. Changing the registry, destination, path or either file invalidates approval. If GitHub reports a fork or branch error, check the fork and existing PRs before retrying. The plugin never force-pushes or merges.

After review, the hosted workflow checks compatibility, publishes the pair at community trust and verifies the immutable bytes. PR status reports the review and merge state. Check the registry separately for publication.

## Other registries and offline handoff

For another registry, verify its advertised repository independently and explicitly set `--repository https://github.com/owner/repo` on submit and status. Automated proposals require an active public GitHub.com repository and the supported policy. Without that method, export the files for manual delivery.

```sh
node scripts/registry.mts export --mode develop --dir draft --out handoff
```

Review [permissions and configuration](reference.md) before enabling a writing mode.
