IF DB_ID('super_dev') IS NULL CREATE DATABASE super_dev;
IF DB_ID('super_test') IS NULL CREATE DATABASE super_test;
GO

IF SUSER_ID('super_dev_user') IS NULL CREATE LOGIN super_dev_user WITH PASSWORD = 'dev', CHECK_POLICY = OFF, DEFAULT_DATABASE = super_dev;
IF SUSER_ID('super_test_user') IS NULL CREATE LOGIN super_test_user WITH PASSWORD = 'test', CHECK_POLICY = OFF, DEFAULT_DATABASE = super_test;
GO

USE super_dev;
IF USER_ID('super_dev_user') IS NULL CREATE USER super_dev_user FOR LOGIN super_dev_user;
ALTER ROLE db_owner ADD MEMBER super_dev_user;
GO

USE super_test;
IF USER_ID('super_test_user') IS NULL CREATE USER super_test_user FOR LOGIN super_test_user;
ALTER ROLE db_owner ADD MEMBER super_test_user;
GO
