import csv
import random
from datetime import date, datetime, timedelta

random.seed(20261125)

TODAY = date(2026, 11, 20)
PLAN_CHANGE = date(2026, 6, 1)

ADJ = ["Blue", "North", "Bright", "Copper", "Silver", "Quiet", "Swift", "Cedar", "Harbor", "Maple", "Iron", "Golden",
       "Lake", "Stone", "Pine", "River", "Summit", "Oak", "Fox", "Atlas", "Ember", "Juniper", "Tidal", "Willow"]
NOUN = ["Labs", "Studio", "Works", "Partners", "Analytics", "Health", "Logistics", "Media", "Foods", "Robotics",
        "Legal", "Design", "Capital", "Software", "Clinic", "Supply", "Energy", "Learning", "Travel", "Goods"]
FIRST = ["ana", "ben", "chloe", "david", "elena", "farah", "george", "hana", "ivan", "julia", "kenji", "lucas",
         "maya", "nina", "omar", "priya", "quinn", "rosa", "sam", "tara", "umar", "vera", "will", "yuki", "zoe"]
PLANS = [("Starter", 45), ("Team", 45), ("Business", 10)]
PROVIDERS = [("github", 34), ("google_drive", 30), ("slack", 22), ("jira", 14)]
REASONS = [("too_expensive", 30), ("unused", 28), ("switched_service", 16), ("too_complex", 9),
           ("missing_features", 6), ("customer_service", 4), ("other", 7)]


def pick(weighted):
    return random.choices([v for v, _ in weighted], [w for _, w in weighted])[0]


def rand_date(start, end):
    return start + timedelta(days=random.randint(0, (end - start).days))


def stamp(d):
    return datetime.combine(d, datetime.min.time()) + timedelta(seconds=random.randint(0, 86399))


subscriptions, integrations = [], []
for cid in range(1, 2601):
    company = f"{random.choice(ADJ)} {random.choice(NOUN)}"
    domain = company.lower().replace(" ", "") + ("" if random.random() < 0.7 else str(random.randint(2, 99))) + ".com"
    email = f"{random.choice(FIRST)}{cid}@{domain}"
    plan = pick(PLANS)
    seats = random.randint(1, 3) if plan == "Starter" else random.randint(5, 25) if plan == "Team" else random.randint(30, 200)
    mrr = 29 if plan == "Starter" else 12 * seats if plan == "Team" else 18 * seats
    created = rand_date(date(2025, 1, 1), date(2026, 10, 31))

    count = random.choices([0, 1, 2], [18, 74, 8])[0]
    providers = set()
    while len(providers) < count:
        providers.add(pick(PROVIDERS))

    canceled, reason = None, None
    if plan == "Team" and "slack" in providers and random.random() < 0.65:
        start = max(created + timedelta(days=14), PLAN_CHANGE)
        if start < TODAY:
            canceled = rand_date(start, TODAY)
            reason = "missing_features" if random.random() < 0.85 else pick(REASONS)
    if canceled is None and random.random() < {"Starter": 0.18, "Team": 0.07, "Business": 0.05}[plan]:
        start = created + timedelta(days=14)
        if start < TODAY:
            canceled = rand_date(start, TODAY)
            reason = pick(REASONS)

    subscriptions.append((
        f"sub_{random.getrandbits(64):016x}", email, plan, mrr,
        "canceled" if canceled else "active",
        stamp(created).strftime("%Y-%m-%dT%H:%M:%SZ"),
        stamp(canceled).strftime("%Y-%m-%dT%H:%M:%SZ") if canceled else "",
        reason or "",
    ))

    last = canceled or TODAY
    for p in sorted(providers):
        integrations.append((email, p, stamp(rand_date(created, min(created + timedelta(days=60), last)))))

subscriptions.sort(key=lambda r: r[5])
integrations.sort(key=lambda r: r[2])

with open("pagewell.sql", "w") as f:
    f.write("DROP TABLE IF EXISTS invoices;\nDROP TABLE IF EXISTS customers;\n")
    f.write("DROP TABLE IF EXISTS events;\nDROP TABLE IF EXISTS integrations;\n")
    f.write("""CREATE TABLE integrations (
  id serial PRIMARY KEY,
  customer_email text NOT NULL,
  provider text NOT NULL,
  connected_at timestamp NOT NULL
);
""")
    f.write("COPY integrations (customer_email, provider, connected_at) FROM stdin;\n")
    for r in integrations:
        f.write("\t".join(str(v) for v in r) + "\n")
    f.write("\\.\n")

with open("subscriptions.csv", "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["id", "customer_email", "plan", "mrr", "status", "created_at", "canceled_at", "cancellation_reason"])
    w.writerows(subscriptions)

print(len(subscriptions), "subscriptions,", len(integrations), "integrations")
