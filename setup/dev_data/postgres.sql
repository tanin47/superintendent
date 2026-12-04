\connect super_dev
SET ROLE super_dev_user;

CREATE TABLE customers (
  id serial PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL UNIQUE,
  country text NOT NULL,
  signed_up_at timestamp NOT NULL,
  is_active boolean NOT NULL,
  notes text
);

INSERT INTO customers (name, email, country, signed_up_at, is_active, notes)
SELECT
  f || ' ' || l,
  lower(f) || i || '@example.com',
  (ARRAY['US', 'UK', 'Germany', 'Japan', 'Brazil', 'Thailand'])[1 + i % 6],
  timestamp '2024-01-01' + ((i * 37) % 700) * interval '1 day' + ((i * 7919) % 86400) * interval '1 second',
  i % 7 <> 0,
  CASE WHEN i % 5 = 0 THEN 'VIP' WHEN i % 11 = 0 THEN 'Prefers email' END
FROM generate_series(1, 200) AS i,
LATERAL (
  SELECT
    (ARRAY['Ava', 'Ben', 'Chloe', 'David', 'Emma', 'Farid', 'Grace', 'Hiro', 'Isla', 'Jonas'])[1 + i % 10] AS f,
    (ARRAY['Garcia', 'Smith', 'Tanaka', 'Müller', 'Okafor', 'Rossi', 'Nguyen', 'Kowalski', 'Silva', 'Chen'])[1 + (i * 7) % 10] AS l
) AS n
ORDER BY i;

CREATE TABLE products (
  id serial PRIMARY KEY,
  name text NOT NULL,
  category text NOT NULL,
  price numeric(10, 2) NOT NULL,
  in_stock boolean NOT NULL,
  released_on date NOT NULL
);

INSERT INTO products (name, category, price, in_stock, released_on) VALUES
  ('Notebook', 'Stationery', 4.50, true, '2023-02-01'),
  ('Gel Pen', 'Stationery', 1.25, true, '2023-02-01'),
  ('Desk Lamp', 'Home', 39.99, true, '2023-05-15'),
  ('Coffee Mug', 'Kitchen', 12.00, true, '2023-03-10'),
  ('French Press', 'Kitchen', 34.95, false, '2023-08-20'),
  ('Mechanical Keyboard', 'Electronics', 129.00, true, '2024-01-12'),
  ('Wireless Mouse', 'Electronics', 29.99, true, '2024-01-12'),
  ('USB-C Hub', 'Electronics', 49.50, true, '2024-03-03'),
  ('Monitor Stand', 'Home', 59.00, false, '2024-04-18'),
  ('Backpack', 'Bags', 79.00, true, '2024-06-01'),
  ('Tote Bag', 'Bags', 18.00, true, '2024-06-01'),
  ('Water Bottle', 'Kitchen', 22.50, true, '2024-07-07'),
  ('Noise-Cancelling Headphones', 'Electronics', 249.99, true, '2024-09-09'),
  ('Plant Pot', 'Home', 15.75, true, '2024-10-02'),
  ('Sketchbook', 'Stationery', 9.95, true, '2024-11-11'),
  ('Standing Desk', 'Home', 499.00, false, '2025-01-20'),
  ('Webcam', 'Electronics', 69.00, true, '2025-02-14'),
  ('Tea Sampler', 'Kitchen', 27.00, true, '2025-03-21'),
  ('Laptop Sleeve', 'Bags', 35.00, true, '2025-05-05'),
  ('Café Blend Beans', 'Kitchen', 16.40, true, '2025-06-30');

CREATE TABLE orders (
  id serial PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES customers (id),
  product_id integer NOT NULL REFERENCES products (id),
  quantity integer NOT NULL,
  total numeric(12, 2) NOT NULL,
  status text NOT NULL,
  ordered_at timestamp NOT NULL,
  shipped_on date
);

INSERT INTO orders (customer_id, product_id, quantity, total, status, ordered_at, shipped_on)
SELECT
  o.customer_id,
  o.product_id,
  o.quantity,
  o.quantity * p.price,
  o.status,
  o.ordered_at,
  CASE WHEN o.status IN ('shipped', 'delivered') THEN (o.ordered_at + (1 + o.i % 4) * interval '1 day')::date END
FROM (
  SELECT
    i,
    1 + (i * 31) % 200 AS customer_id,
    1 + (i * 17) % 20 AS product_id,
    1 + i % 5 AS quantity,
    (ARRAY['pending', 'paid', 'shipped', 'delivered', 'refunded'])[1 + i % 5] AS status,
    timestamp '2025-01-01' + ((i * 53) % 700) * interval '1 day' + ((i * 3571) % 86400) * interval '1 second' AS ordered_at
  FROM generate_series(1, 5000) AS i
) AS o
JOIN products AS p ON p.id = o.product_id
ORDER BY o.i;

CREATE TABLE column_types (
  id serial PRIMARY KEY,
  smallint_col smallint,
  integer_col integer,
  bigint_col bigint,
  numeric_col numeric(12, 4),
  real_col real,
  double_col double precision,
  boolean_col boolean,
  char_col char(3),
  varchar_col varchar(50),
  text_col text,
  date_col date,
  time_col time,
  timestamp_col timestamp,
  timestamptz_col timestamptz,
  interval_col interval,
  uuid_col uuid,
  json_col json,
  jsonb_col jsonb,
  bytea_col bytea,
  int_array_col integer[],
  text_array_col text[],
  inet_col inet
);

INSERT INTO column_types (smallint_col, integer_col, bigint_col, numeric_col, real_col, double_col, boolean_col, char_col, varchar_col, text_col, date_col, time_col, timestamp_col, timestamptz_col, interval_col, uuid_col, json_col, jsonb_col, bytea_col, int_array_col, text_array_col, inet_col) VALUES
  (1, 42, 9007199254740993, 1234.5678, 3.14, 2.718281828459045, true, 'abc', 'Hello', 'Plain text', '2025-06-15', '13:45:30', '2025-06-15 13:45:30', '2025-06-15 13:45:30+07', '1 day 2 hours', 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', '{"a": 1, "b": [1, 2]}', '{"name": "Ava", "tags": ["x", "y"]}', '\xdeadbeef', '{1,2,3}', '{"red","green"}', '192.168.1.1'),
  (-32768, -2147483648, -9223372036854775808, -0.0001, -1.5, 1e300, false, 'xy', 'Ünïcödé 日本語 🎉', repeat('A long line of text. ', 30), '1999-12-31', '00:00:00', '1970-01-01 00:00:00', '2038-01-19 03:14:07+00', '-3 months', '00000000-0000-0000-0000-000000000000', '[]', '{}', '\x', '{}', '{"comma, inside","quote \" inside"}', '::1'),
  (NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
