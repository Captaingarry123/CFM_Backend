# 1. Modular monolith plus four separate services

Date: 2026-12-05. Status: accepted (Ganesh left the choice to the builder).

## Context
8 departments, 60+ role portals, one account per client, a small team with no
dedicated operations staff, and a fixed deadline.

## Decision
One codebase and one deployable API, split into strict modules (one per
department). Separate services only where the workload is different:
background worker, ship sync, report/PDF generation, partner hub.

## Why not microservices
20+ services, each with its own deployment, database and failure modes, times one
AWS account per client, is more than this team can run or debug. A module can be
split out later if it really needs to scale on its own; merging services back is
much harder.

## Consequences
Modules must not reach into each other's tables. They call each other's service
functions. Reviews should reject cross-module SQL.
