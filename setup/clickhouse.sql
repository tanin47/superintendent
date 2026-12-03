CREATE DATABASE IF NOT EXISTS super_dev;
CREATE USER IF NOT EXISTS super_dev_user IDENTIFIED BY 'dev';
GRANT ALL ON super_dev.* TO super_dev_user;
