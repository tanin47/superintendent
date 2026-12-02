# Superintendent landing-page demo

Story: Pagewell is a made-up SaaS. Stripe shows customers canceling because of "missing features", but not which feature. The product database knows which integrations each customer uses, but not who pays or who canceled. Joining the two shows the answer.

The planted answer: on 2026-06-01 the Slack integration moved from the Team plan to Business. Team customers who relied on Slack started canceling with `missing_features`.

## Files

- `generate.py`: seeded generator that always produces the same data. Run `python3 generate.py` to recreate the two files below.
- `pagewell.sql`: the product database, with `integrations` (2,350 rows: `customer_email, provider, connected_at`).
- `subscriptions.csv`: a Stripe export, 2,600 rows: `id, customer_email, plan, mrr, status, created_at, canceled_at, cancellation_reason`.

## Setup

```sh
cd test/demo
export PGPASSWORD=dev
psql -U postgres -h localhost -d postgres -c "DROP DATABASE IF EXISTS pagewell" -c "DROP ROLE IF EXISTS super_dev_user" -c "CREATE ROLE super_dev_user LOGIN PASSWORD 'dev'" -c "CREATE DATABASE pagewell"
psql -q -U postgres -h localhost -d pagewell -f pagewell.sql -c "GRANT SELECT ON ALL TABLES IN SCHEMA public TO super_dev_user"
```

Before each take, start from an empty project and keep `test/demo` open in Finder.

## Shot list

### 1. Drop the Stripe export
Drag `subscriptions.csv` onto the left panel. The `subscriptions` table opens with 2,600 rows.

### 2. Add Postgres
Add database → PostgreSQL. Name: `pagewell-prod`. Paste into Connection URL:

```
postgres://super_dev_user:dev@localhost:5432/pagewell
```

### 3. Download integrations
Open `pagewell-prod` → `integrations` → **Download to Workspace** → name `integrations`.

### 4. Join them
New Workspace query:

```sql
SELECT i.provider, s.cancellation_reason, count(*) AS canceled, sum(s.mrr) AS lost_mrr
FROM subscriptions s
JOIN integrations i ON i.customer_email = s.customer_email
WHERE s.status = 'canceled'
GROUP BY i.provider, s.cancellation_reason
ORDER BY canceled DESC
```

Expected top rows:

| provider     | cancellation_reason | canceled | lost_mrr |
|--------------|---------------------|----------|----------|
| slack        | missing_features    | 147      | 26367    |
| github       | unused              | 32       | 4271     |
| slack        | too_expensive       | 31       | 3564     |
| google_drive | too_expensive       | 28       | 6037     |
| github       | too_expensive       | 25       | 1305     |

Slack is only the third most used integration (504 customers, vs. 771 for GitHub and 730 for Google Drive), so its lead isn't just popularity.

### 5. Export
**Export CSV**. End frame.
