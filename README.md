Superintendent
===============


How to develop
----------------

1. Run `./setup/setup_db.sh` to set up the dev and test database. 
  - Modify the command to use the right user with `-U` if needed. 
2. Run `npm install`
3. Run `npm start` to start the app in the dev mode where the frontend is hot-reloaded. The backend isn't tho.
4. Run `npm run wdio` to run the app tests
