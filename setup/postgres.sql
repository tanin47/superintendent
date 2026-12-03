CREATE USER super_dev_user WITH PASSWORD 'dev';
CREATE DATABASE super_dev;
GRANT ALL PRIVILEGES ON DATABASE super_dev to super_dev_user;
ALTER ROLE super_dev_user superuser;

CREATE USER super_test_user WITH PASSWORD 'test';
CREATE DATABASE super_test;
GRANT ALL PRIVILEGES ON DATABASE super_test to super_test_user;
ALTER ROLE super_test_user superuser;
