# Security policy

## Reporting a vulnerability

Please do not open a public issue. Use the repository's private report instead:
[Report a vulnerability](https://github.com/0xrnp/groundplan/security/advisories/new).

Include what you did, what happened, and the version from `groundplan version`. This is a one-person
project, so replies are best effort. I will say whether I can reproduce it, and tell you when a fix is
released.

## What counts

groundplan connects to databases that matter to people, so the cases I care most about are:

- Anything that reads the rows of a table, or changes the database.
- A password, key or connection string that ends up in a message, a file or the page.
- A name or comment in the database that runs as code in the page.
- `groundplan open` answering another computer, or another website in your browser.

## Supported versions

Only the latest release gets fixes.
