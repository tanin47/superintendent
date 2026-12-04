SET NAMES utf8mb4;
SET SESSION cte_max_recursion_depth = 10000;
USE super_dev;

CREATE TABLE customers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(100) NOT NULL UNIQUE,
  country VARCHAR(50) NOT NULL,
  signed_up_at DATETIME NOT NULL,
  is_active BOOLEAN NOT NULL,
  notes TEXT
);

INSERT INTO customers (name, email, country, signed_up_at, is_active, notes)
WITH RECURSIVE seq (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < 200),
names AS (
  SELECT
    i,
    ELT(1 + i % 10, 'Ava', 'Ben', 'Chloe', 'David', 'Emma', 'Farid', 'Grace', 'Hiro', 'Isla', 'Jonas') AS f,
    ELT(1 + (i * 7) % 10, 'Garcia', 'Smith', 'Tanaka', 'Müller', 'Okafor', 'Rossi', 'Nguyen', 'Kowalski', 'Silva', 'Chen') AS l
  FROM seq
)
SELECT
  CONCAT(f, ' ', l),
  CONCAT(LOWER(f), i, '@example.com'),
  ELT(1 + i % 6, 'US', 'UK', 'Germany', 'Japan', 'Brazil', 'Thailand'),
  TIMESTAMP('2024-01-01') + INTERVAL ((i * 37) % 700) DAY + INTERVAL ((i * 7919) % 86400) SECOND,
  i % 7 <> 0,
  CASE WHEN i % 5 = 0 THEN 'VIP' WHEN i % 11 = 0 THEN 'Prefers email' END
FROM names
ORDER BY i;

CREATE TABLE products (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  category VARCHAR(50) NOT NULL,
  price DECIMAL(10, 2) NOT NULL,
  in_stock BOOLEAN NOT NULL,
  released_on DATE NOT NULL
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
  id INT AUTO_INCREMENT PRIMARY KEY,
  customer_id INT NOT NULL,
  product_id INT NOT NULL,
  quantity INT NOT NULL,
  total DECIMAL(12, 2) NOT NULL,
  status VARCHAR(20) NOT NULL,
  ordered_at DATETIME NOT NULL,
  shipped_on DATE,
  FOREIGN KEY (customer_id) REFERENCES customers (id),
  FOREIGN KEY (product_id) REFERENCES products (id)
);

INSERT INTO orders (customer_id, product_id, quantity, total, status, ordered_at, shipped_on)
WITH RECURSIVE seq (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < 5000),
o AS (
  SELECT
    i,
    1 + (i * 31) % 200 AS customer_id,
    1 + (i * 17) % 20 AS product_id,
    1 + i % 5 AS quantity,
    ELT(1 + i % 5, 'pending', 'paid', 'shipped', 'delivered', 'refunded') AS status,
    TIMESTAMP('2025-01-01') + INTERVAL ((i * 53) % 700) DAY + INTERVAL ((i * 3571) % 86400) SECOND AS ordered_at
  FROM seq
)
SELECT
  o.customer_id,
  o.product_id,
  o.quantity,
  o.quantity * p.price,
  o.status,
  o.ordered_at,
  CASE WHEN o.status IN ('shipped', 'delivered') THEN DATE(o.ordered_at + INTERVAL (1 + o.i % 4) DAY) END
FROM o
JOIN products AS p ON p.id = o.product_id
ORDER BY o.i;

CREATE TABLE column_types (
  id INT AUTO_INCREMENT PRIMARY KEY,
  tinyint_col TINYINT,
  smallint_col SMALLINT,
  int_col INT,
  bigint_col BIGINT,
  unsigned_bigint_col BIGINT UNSIGNED,
  decimal_col DECIMAL(12, 4),
  float_col FLOAT,
  double_col DOUBLE,
  boolean_col BOOLEAN,
  bit_col BIT(8),
  char_col CHAR(3),
  varchar_col VARCHAR(50),
  text_col TEXT,
  date_col DATE,
  time_col TIME,
  datetime_col DATETIME,
  timestamp_col TIMESTAMP NULL,
  year_col YEAR,
  json_col JSON,
  blob_col BLOB,
  enum_col ENUM('small', 'medium', 'large'),
  set_col SET('red', 'green', 'blue')
);

INSERT INTO column_types (tinyint_col, smallint_col, int_col, bigint_col, unsigned_bigint_col, decimal_col, float_col, double_col, boolean_col, bit_col, char_col, varchar_col, text_col, date_col, time_col, datetime_col, timestamp_col, year_col, json_col, blob_col, enum_col, set_col) VALUES
  (1, 42, 42, 9007199254740993, 18446744073709551615, 1234.5678, 3.14, 2.718281828459045, true, b'10101010', 'abc', 'Hello', 'Plain text', '2025-06-15', '13:45:30', '2025-06-15 13:45:30', '2025-06-15 13:45:30', 2025, '{"a": 1, "b": [1, 2]}', x'DEADBEEF', 'medium', 'red,blue'),
  (-128, -32768, -2147483648, -9223372036854775808, 0, -0.0001, -1.5, 1e300, false, b'0', 'xy', 'Ünïcödé 日本語 🎉', REPEAT('A long line of text. ', 30), '1999-12-31', '-838:59:59', '1970-01-01 00:00:00', '2038-01-19 03:14:07', 1901, '[]', x'', 'small', ''),
  (NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
