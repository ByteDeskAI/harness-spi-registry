---
type: Guide
title: Build a client from a contract
description: Search a registry, verify a revision and generate code with a lockfile.
status: stable
tags: [registry, overview, harness-spi]
generated:
  by: "process:registry-guide"
  at: "2026-12-12T22:28:00Z"
stale_after: "2027-06-12T00:00:00Z"
---

# Build a client from a contract

A contract describes the operations an application may call. A technology compatibility kit (TCK) contains example checks for implementations. The registry stores these documents. A provider supplies the behavior at runtime.

```text
Registry → version list → contract + TCK → SHA-256 checks
                                               ↓
Application ← generated client + lockfile ← code generator
```

## Find and inspect

After [installation](installation.md), use the following commands from a checkout. From another directory, replace the entry point with its absolute path.

```sh
node scripts/registry.mts search --query messaging
node scripts/registry.mts providers --query agent-messaging
node scripts/registry.mts versions --id agent-messaging@1
node scripts/registry.mts inspect --id agent-messaging@1 --version 1.3.0
```

The channel `@1` expresses compatibility. The revision `1.3.0` selects exact bytes. Inspect the operation schemas, trust label, publisher, lifecycle and negative TCK cases. When no version is requested, inspection selects the latest stable revision or the registry's latest fallback.

## Generate and pin

```sh
node scripts/registry.mts generate --mode develop --id agent-messaging@1 --version 1.3.0 --lang ts --out messaging-client
node scripts/registry.mts verify --dir messaging-client
```

Change `ts` to `go` or `py` and choose another unused output directory for each client. Inspect the generated models and bindings, review generated code before use and connect a provider appropriate for your environment. No provider is invoked by the plugin. See the [framework developer guide](https://harness-spi.helms.ai/docs) for provider integration.

Commit the generated Harness SPI lockfile alongside the client. Verification re-fetches the pinned revision from the configured registry and compares its URLs and hashes with the lock. An integrity check compares bytes against the registry's own declarations. It cannot establish that the registry itself is trustworthy. Verify publisher identity separately.

If a hash differs or a version was yanked, stop and investigate. For upgrades, inspect the new revision, generate into a fresh directory and compare the results before replacing your current client.

See [all actions](reference.md) and [propose a contract](contribute.md).
