CREATE DATABASE IF NOT EXISTS super_dev;
CREATE USER IF NOT EXISTS 'super_dev_user'@'%' IDENTIFIED BY 'dev';
GRANT ALL PRIVILEGES ON super_dev.* TO 'super_dev_user'@'%';

CREATE DATABASE IF NOT EXISTS super_test;
CREATE USER IF NOT EXISTS 'super_test_user'@'%' IDENTIFIED BY 'test';
GRANT ALL PRIVILEGES ON super_test.* TO 'super_test_user'@'%';
