# Internal Pilot Plan – Saffiorfik

The application is **not ready** for an internal pilot with real data. This plan defines what must be true first. Task IDs refer to DEVELOPER_TASK_LIST.md.

## 1. Scope

**Recommended first pilot:** one workshop team (about 3–5 technicians, 1 leader, 1 finance user) using login, machines, QR, customers, work orders, time registration, approval and payroll export. Run in parallel with the current process for at least one full payroll period.

**Second stage:** inventory, invoicing and the uninvoiced-work overview.

**Out of scope:** rental, purchasing, compliance, e-learning, AI, multiple companies.

## 2. Entry requirements

- All P0 tasks done.
- P1-1 to P1-9, P1-13, P1-14, P1-16, P1-17 done for stage one; P1-10 to P1-12 and P1-15 for stage two.
- HTTPS on the company server, reachable from workshop phones.
- A named pilot owner and a support contact.
- Employees informed about what time data is recorded and who sees it.
- Agreement with finance on export format, rounding, overtime and rates.

## 3. Acceptance criteria

| Area | Criterion |
|---|---|
| Access | Each user has a personal account; disabled users lose access immediately; no mock login |
| Roles | Technicians see only their own time and cannot approve; finance functions are restricted |
| Shared data | A change on one device is visible on another after refresh |
| Timer | Start/stop in at most two taps; a second concurrent timer is refused |
| Approval | Leader approves or returns entries; approved entries are locked |
| Payroll | Export totals equal approved hours and match the parallel process; re-export is refused |
| Invoicing (stage 2) | Each line traces to its source; duplicate billing is refused; finance reconciles a sample |
| Inventory (stage 2) | Consumption reduces stock once; a count reconciles with the ledger |
| Recovery | A restore from backup has been demonstrated |
| Audit | Approvals and corrections show who, when and what |
| Mobile | The core flow works on the phones actually used |
| Stability | No open critical defects |

## 4. Execution

1. Internal acceptance test with test data.
2. Load master data and train users.
3. Parallel run with weekly feedback.
4. Reconcile at period end.
5. Go/no-go decision by the owner.

## 5. Success measures

Agree targets before starting, for example: share of hours registered in the system, time to approval, number of corrections, and zero unexplained payroll differences.

## 6. Rollback

The existing process stays authoritative during the parallel run. Stop the pilot on data loss, unexplained payroll differences or an access-control failure. Export all pilot data before switching back.
