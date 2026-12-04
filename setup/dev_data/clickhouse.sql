CREATE TABLE super_dev.customers (
  id UInt32,
  name String,
  email String,
  country LowCardinality(String),
  signed_up_at DateTime,
  is_active Bool,
  notes Nullable(String)
) ENGINE = MergeTree ORDER BY id;

INSERT INTO super_dev.customers
SELECT
  i,
  concat(f, ' ', l),
  concat(lower(f), toString(i), '@example.com'),
  ['US', 'UK', 'Germany', 'Japan', 'Brazil', 'Thailand'][1 + i % 6],
  toDateTime('2024-01-01 00:00:00') + toIntervalDay((i * 37) % 700) + toIntervalSecond((i * 7919) % 86400),
  i % 7 != 0,
  multiIf(i % 5 = 0, 'VIP', i % 11 = 0, 'Prefers email', NULL)
FROM (
  SELECT
    toUInt32(number + 1) AS i,
    ['Ava', 'Ben', 'Chloe', 'David', 'Emma', 'Farid', 'Grace', 'Hiro', 'Isla', 'Jonas'][1 + i % 10] AS f,
    ['Garcia', 'Smith', 'Tanaka', 'Müller', 'Okafor', 'Rossi', 'Nguyen', 'Kowalski', 'Silva', 'Chen'][1 + (i * 7) % 10] AS l
  FROM numbers(200)
);

CREATE TABLE super_dev.products (
  id UInt32,
  name String,
  category LowCardinality(String),
  price Decimal(10, 2),
  in_stock Bool,
  released_on Date
) ENGINE = MergeTree ORDER BY id;

INSERT INTO super_dev.products VALUES
  (1, 'Notebook', 'Stationery', 4.50, true, '2023-02-01'),
  (2, 'Gel Pen', 'Stationery', 1.25, true, '2023-02-01'),
  (3, 'Desk Lamp', 'Home', 39.99, true, '2023-05-15'),
  (4, 'Coffee Mug', 'Kitchen', 12.00, true, '2023-03-10'),
  (5, 'French Press', 'Kitchen', 34.95, false, '2023-08-20'),
  (6, 'Mechanical Keyboard', 'Electronics', 129.00, true, '2024-01-12'),
  (7, 'Wireless Mouse', 'Electronics', 29.99, true, '2024-01-12'),
  (8, 'USB-C Hub', 'Electronics', 49.50, true, '2024-03-03'),
  (9, 'Monitor Stand', 'Home', 59.00, false, '2024-04-18'),
  (10, 'Backpack', 'Bags', 79.00, true, '2024-06-01'),
  (11, 'Tote Bag', 'Bags', 18.00, true, '2024-06-01'),
  (12, 'Water Bottle', 'Kitchen', 22.50, true, '2024-07-07'),
  (13, 'Noise-Cancelling Headphones', 'Electronics', 249.99, true, '2024-09-09'),
  (14, 'Plant Pot', 'Home', 15.75, true, '2024-10-02'),
  (15, 'Sketchbook', 'Stationery', 9.95, true, '2024-11-11'),
  (16, 'Standing Desk', 'Home', 499.00, false, '2025-01-20'),
  (17, 'Webcam', 'Electronics', 69.00, true, '2025-02-14'),
  (18, 'Tea Sampler', 'Kitchen', 27.00, true, '2025-03-21'),
  (19, 'Laptop Sleeve', 'Bags', 35.00, true, '2025-05-05'),
  (20, 'Café Blend Beans', 'Kitchen', 16.40, true, '2025-06-30');

CREATE TABLE super_dev.orders (
  id UInt32,
  customer_id UInt32,
  product_id UInt32,
  quantity UInt32,
  total Decimal(12, 2),
  status LowCardinality(String),
  ordered_at DateTime,
  shipped_on Nullable(Date)
) ENGINE = MergeTree ORDER BY id;

INSERT INTO super_dev.orders
SELECT
  o.i,
  o.customer_id,
  o.product_id,
  o.quantity,
  toDecimal64(o.quantity * p.price, 2),
  o.status,
  o.ordered_at,
  if(o.status IN ('shipped', 'delivered'), toDate(o.ordered_at + toIntervalDay(1 + o.i % 4)), NULL)
FROM (
  SELECT
    toUInt32(number + 1) AS i,
    toUInt32(1 + (i * 31) % 200) AS customer_id,
    toUInt32(1 + (i * 17) % 20) AS product_id,
    toUInt32(1 + i % 5) AS quantity,
    ['pending', 'paid', 'shipped', 'delivered', 'refunded'][1 + i % 5] AS status,
    toDateTime('2025-01-01 00:00:00') + toIntervalDay((i * 53) % 700) + toIntervalSecond((i * 3571) % 86400) AS ordered_at
  FROM numbers(5000)
) AS o
JOIN super_dev.products AS p ON p.id = o.product_id;

CREATE TABLE super_dev.column_types (
  id UInt32,
  int8_col Nullable(Int8),
  int32_col Nullable(Int32),
  int64_col Nullable(Int64),
  uint64_col Nullable(UInt64),
  float32_col Nullable(Float32),
  float64_col Nullable(Float64),
  decimal_col Nullable(Decimal(12, 4)),
  bool_col Nullable(Bool),
  string_col Nullable(String),
  fixed_string_col Nullable(FixedString(3)),
  date_col Nullable(Date),
  date32_col Nullable(Date32),
  datetime_col Nullable(DateTime),
  datetime64_col Nullable(DateTime64(3)),
  uuid_col Nullable(UUID),
  ipv4_col Nullable(IPv4),
  enum_col Nullable(Enum8('small' = 1, 'medium' = 2, 'large' = 3)),
  array_col Array(Int32),
  map_col Map(String, Int32),
  tuple_col Tuple(name String, score Float64)
) ENGINE = MergeTree ORDER BY id;

INSERT INTO super_dev.column_types VALUES
  (1, 1, 42, 9007199254740993, 18446744073709551615, 3.14, 2.718281828459045, 1234.5678, true, 'Plain text', 'abc', '2025-06-15', '2025-06-15', '2025-06-15 13:45:30', '2025-06-15 13:45:30.123', 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', '192.168.1.1', 'medium', [1, 2, 3], {'a': 1, 'b': 2}, ('Ava', 9.5)),
  (2, -128, -2147483648, -9223372036854775808, 0, -1.5, 1e300, -0.0001, false, 'Ünïcödé 日本語 🎉', 'xy', '1970-01-01', '1900-01-01', '1970-01-01 00:00:00', '2299-12-31 23:59:59.999', '00000000-0000-0000-0000-000000000000', '0.0.0.0', 'small', [], {}, ('', 0)),
  (3, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, [], {}, ('', 0));
