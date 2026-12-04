USE super_dev;
GO

IF OBJECT_ID('dbo.customers') IS NULL
BEGIN
  CREATE TABLE dbo.customers (
    id INT IDENTITY PRIMARY KEY,
    name NVARCHAR(100) NOT NULL,
    email NVARCHAR(100) NOT NULL UNIQUE,
    country NVARCHAR(50) NOT NULL,
    signed_up_at DATETIME2(0) NOT NULL,
    is_active BIT NOT NULL,
    notes NVARCHAR(MAX)
  );

  WITH seq AS (
    SELECT TOP (200) CAST(ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS INT) AS i FROM sys.all_objects
  ),
  names AS (
    SELECT
      i,
      CHOOSE(1 + i % 10, N'Ava', N'Ben', N'Chloe', N'David', N'Emma', N'Farid', N'Grace', N'Hiro', N'Isla', N'Jonas') AS f,
      CHOOSE(1 + (i * 7) % 10, N'Garcia', N'Smith', N'Tanaka', N'Müller', N'Okafor', N'Rossi', N'Nguyen', N'Kowalski', N'Silva', N'Chen') AS l
    FROM seq
  )
  INSERT INTO dbo.customers (name, email, country, signed_up_at, is_active, notes)
  SELECT
    f + N' ' + l,
    LOWER(f) + CAST(i AS NVARCHAR(10)) + N'@example.com',
    CHOOSE(1 + i % 6, N'US', N'UK', N'Germany', N'Japan', N'Brazil', N'Thailand'),
    DATEADD(SECOND, (i * 7919) % 86400, DATEADD(DAY, (i * 37) % 700, CAST('2024-01-01' AS DATETIME2(0)))),
    CASE WHEN i % 7 <> 0 THEN 1 ELSE 0 END,
    CASE WHEN i % 5 = 0 THEN N'VIP' WHEN i % 11 = 0 THEN N'Prefers email' END
  FROM names
  ORDER BY i;
END;
GO

IF OBJECT_ID('dbo.products') IS NULL
BEGIN
  CREATE TABLE dbo.products (
    id INT IDENTITY PRIMARY KEY,
    name NVARCHAR(100) NOT NULL,
    category NVARCHAR(50) NOT NULL,
    price DECIMAL(10, 2) NOT NULL,
    in_stock BIT NOT NULL,
    released_on DATE NOT NULL
  );

  INSERT INTO dbo.products (name, category, price, in_stock, released_on) VALUES
    (N'Notebook', N'Stationery', 4.50, 1, '2023-02-01'),
    (N'Gel Pen', N'Stationery', 1.25, 1, '2023-02-01'),
    (N'Desk Lamp', N'Home', 39.99, 1, '2023-05-15'),
    (N'Coffee Mug', N'Kitchen', 12.00, 1, '2023-03-10'),
    (N'French Press', N'Kitchen', 34.95, 0, '2023-08-20'),
    (N'Mechanical Keyboard', N'Electronics', 129.00, 1, '2024-01-12'),
    (N'Wireless Mouse', N'Electronics', 29.99, 1, '2024-01-12'),
    (N'USB-C Hub', N'Electronics', 49.50, 1, '2024-03-03'),
    (N'Monitor Stand', N'Home', 59.00, 0, '2024-04-18'),
    (N'Backpack', N'Bags', 79.00, 1, '2024-06-01'),
    (N'Tote Bag', N'Bags', 18.00, 1, '2024-06-01'),
    (N'Water Bottle', N'Kitchen', 22.50, 1, '2024-07-07'),
    (N'Noise-Cancelling Headphones', N'Electronics', 249.99, 1, '2024-09-09'),
    (N'Plant Pot', N'Home', 15.75, 1, '2024-10-02'),
    (N'Sketchbook', N'Stationery', 9.95, 1, '2024-11-11'),
    (N'Standing Desk', N'Home', 499.00, 0, '2025-01-20'),
    (N'Webcam', N'Electronics', 69.00, 1, '2025-02-14'),
    (N'Tea Sampler', N'Kitchen', 27.00, 1, '2025-03-21'),
    (N'Laptop Sleeve', N'Bags', 35.00, 1, '2025-05-05'),
    (N'Café Blend Beans', N'Kitchen', 16.40, 1, '2025-06-30');
END;
GO

IF OBJECT_ID('dbo.orders') IS NULL
BEGIN
  CREATE TABLE dbo.orders (
    id INT IDENTITY PRIMARY KEY,
    customer_id INT NOT NULL REFERENCES dbo.customers (id),
    product_id INT NOT NULL REFERENCES dbo.products (id),
    quantity INT NOT NULL,
    total DECIMAL(12, 2) NOT NULL,
    status NVARCHAR(20) NOT NULL,
    ordered_at DATETIME2(0) NOT NULL,
    shipped_on DATE
  );

  WITH seq AS (
    SELECT TOP (5000) CAST(ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS INT) AS i
    FROM sys.all_objects AS a CROSS JOIN sys.all_objects AS b
  ),
  o AS (
    SELECT
      i,
      1 + (i * 31) % 200 AS customer_id,
      1 + (i * 17) % 20 AS product_id,
      1 + i % 5 AS quantity,
      CHOOSE(1 + i % 5, N'pending', N'paid', N'shipped', N'delivered', N'refunded') AS status,
      DATEADD(SECOND, (i * 3571) % 86400, DATEADD(DAY, (i * 53) % 700, CAST('2025-01-01' AS DATETIME2(0)))) AS ordered_at
    FROM seq
  )
  INSERT INTO dbo.orders (customer_id, product_id, quantity, total, status, ordered_at, shipped_on)
  SELECT
    o.customer_id,
    o.product_id,
    o.quantity,
    o.quantity * p.price,
    o.status,
    o.ordered_at,
    CASE WHEN o.status IN (N'shipped', N'delivered') THEN CAST(DATEADD(DAY, 1 + o.i % 4, o.ordered_at) AS DATE) END
  FROM o
  JOIN dbo.products AS p ON p.id = o.product_id
  ORDER BY o.i;
END;
GO

IF OBJECT_ID('dbo.column_types') IS NULL
BEGIN
  CREATE TABLE dbo.column_types (
    id INT IDENTITY PRIMARY KEY,
    tinyint_col TINYINT,
    smallint_col SMALLINT,
    int_col INT,
    bigint_col BIGINT,
    decimal_col DECIMAL(12, 4),
    real_col REAL,
    float_col FLOAT,
    money_col MONEY,
    bit_col BIT,
    char_col CHAR(3),
    varchar_col VARCHAR(50),
    nvarchar_col NVARCHAR(100),
    nvarchar_max_col NVARCHAR(MAX),
    date_col DATE,
    time_col TIME(0),
    datetime_col DATETIME,
    datetime2_col DATETIME2(3),
    datetimeoffset_col DATETIMEOFFSET(0),
    uniqueidentifier_col UNIQUEIDENTIFIER,
    varbinary_col VARBINARY(16),
    xml_col XML
  );

  INSERT INTO dbo.column_types (tinyint_col, smallint_col, int_col, bigint_col, decimal_col, real_col, float_col, money_col, bit_col, char_col, varchar_col, nvarchar_col, nvarchar_max_col, date_col, time_col, datetime_col, datetime2_col, datetimeoffset_col, uniqueidentifier_col, varbinary_col, xml_col) VALUES
    (1, 42, 42, 9007199254740993, 1234.5678, 3.14, 2.718281828459045, 19.99, 1, 'abc', 'Hello', N'Plain text', N'Plain text', '2025-06-15', '13:45:30', '2025-06-15 13:45:30', '2025-06-15 13:45:30.123', '2025-06-15 13:45:30 +07:00', 'A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11', 0xDEADBEEF, N'<item id="1">Hello</item>'),
    (255, -32768, -2147483648, -9223372036854775808, -0.0001, -1.5, 1e300, -922337203685477.5808, 0, 'xy', 'ASCII only', N'Ünïcödé 日本語 🎉', REPLICATE(CAST(N'A long line of text. ' AS NVARCHAR(MAX)), 30), '0001-01-01', '00:00:00', '1753-01-01 00:00:00', '9999-12-31 23:59:59.999', '2038-01-19 03:14:07 +00:00', '00000000-0000-0000-0000-000000000000', 0x, N'<empty/>'),
    (NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
END;
GO
